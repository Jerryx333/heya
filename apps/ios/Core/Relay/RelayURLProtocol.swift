import Foundation

/// Carries every request of a `URLSession` whose configuration lists it in `protocolClasses` through the relay
/// instead of the network: the request goes out as tunnel frames (`0x10` head, `0x11` body in 64 KiB chunks,
/// `0x12` end), the response comes back as `0x20` (head), `0x21` (body, handed on chunk by chunk, so an SSE stream
/// arrives as it is written), `0x22` (end) or `0x23` (error). Stopping a request early sends `0x13`.
///
/// The URL's scheme and host only pick the transport (see `register`); what reaches heya is the method, the path
/// with its query exactly as in the URL (the string the device signature covers) and the headers.
final class RelayURLProtocol: URLProtocol {
    private static let registryLock = NSLock()
    private static var registry: [String: RelayTransport] = [:]

    /// Requests to `baseURL`'s host and port go through `transport`.
    static func register(_ transport: RelayTransport, for baseURL: URL) {
        registryLock.lock()
        registry[key(baseURL)] = transport
        registryLock.unlock()
    }

    static func unregister(_ baseURL: URL) {
        registryLock.lock()
        registry[key(baseURL)] = nil
        registryLock.unlock()
    }

    static func transport(for url: URL) -> RelayTransport? {
        registryLock.lock()
        defer { registryLock.unlock() }
        return registry[key(url)]
    }

    private static func key(_ url: URL) -> String {
        "\((url.host ?? "").lowercased()):\(url.port ?? (url.scheme == "http" ? 80 : 443))"
    }

    /// Not passed on: hop-by-hop headers the host drops anyway, and `Accept-Encoding`, so heya answers uncompressed
    /// (nothing here inflates a body).
    private static let dropped: Set<String> = ["host", "connection", "content-length", "transfer-encoding", "keep-alive",
                                               "upgrade", "te", "trailer", "accept-encoding"]

    override class func canInit(with request: URLRequest) -> Bool {
        guard let scheme = request.url?.scheme?.lowercased() else { return false }
        return scheme == "http" || scheme == "https"
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    private let queue = DispatchQueue(label: "heya.relay.protocol")
    private let lock = NSLock()
    private var stopped = false
    private var stream: (RelayConnection, UInt32)?
    private var finished = false
    /// For `RelayTrace`, all on `queue` but `began` and `opened`: when the request started, when it got a stream,
    /// when its head came, the bytes so far, and whether it is an event stream (traced at its head, not its end).
    private let began = RelayTrace.now()
    private let tracePath: String
    private var openedMs = 0
    private var headMs = 0
    private var bytes = 0
    private var eventStream = false

    override init(request: URLRequest, cachedResponse: CachedURLResponse?, client: (any URLProtocolClient)?) {
        tracePath = RelayTrace.template(request.url.map(Self.target(of:)) ?? "/")
        super.init(request: request, cachedResponse: cachedResponse, client: client)
    }

    /// Slow ones and failures only: the task page polls every 3 seconds.
    private func trace(_ outcome: String) {
        let total = RelayTrace.ms(since: began)
        guard outcome != "ok" || total >= 400 || openedMs >= 100 else { return }
        let node = lock.withLock { stream?.0.node } ?? "-"
        RelayTrace.log("req \(request.httpMethod ?? "GET") \(tracePath) \(outcome) node=\(node) stream=\(openedMs) head=\(headMs) total=\(total) bytes=\(bytes)")
    }

    override func startLoading() {
        guard let url = request.url, let transport = Self.transport(for: url) else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        }
        guard let body = Self.body(of: request) else {
            client?.urlProtocol(self, didFailWithError: URLError(.dataLengthExceedsMaximum))
            return
        }
        let method = request.httpMethod ?? "GET"
        let path = Self.target(of: url)
        let headers = (request.allHTTPHeaderFields ?? [:])
            .filter { !Self.dropped.contains($0.key.lowercased()) && !$0.key.lowercased().hasPrefix("proxy-") }
            .sorted { $0.key < $1.key }
            .map { ($0.key, $0.value) }
        let ref = WeakProtocol(self)
        Task {
            do {
                let opened = try await transport.start(method: method, path: path, headers: headers, body: body) { event in
                    ref.value?.enqueue(event, url: url)
                }
                if let loader = ref.value { loader.opened(opened) } else { await opened.0.cancel(opened.1) }
            } catch {
                ref.value?.enqueue(.failure(error as? RelayError ?? .closed), url: url)
            }
        }
    }

    private func enqueue(_ event: RelayStreamEvent, url: URL) {
        queue.async { self.handle(event, url: url) }
    }

    /// The request is on its stream; one stopped meanwhile is cancelled now.
    private func opened(_ opened: (RelayConnection, UInt32)) {
        let took = RelayTrace.ms(since: began)
        queue.async { self.openedMs = took }
        lock.lock()
        let cancelNow = stopped && !finished
        stream = opened
        lock.unlock()
        if cancelNow { Task { await opened.0.cancel(opened.1) } }
    }

    override func stopLoading() {
        lock.lock()
        stopped = true
        let open = finished ? nil : stream
        let early = !finished
        lock.unlock()
        // Given up before the end (a timeout, the page went away): how far it got.
        if early { queue.async { if !self.eventStream { self.trace("stopped") } } }
        if let (connection, id) = open {
            Task { await connection.cancel(id) }
        }
    }

    /// Runs on `queue`, in the order the frames came.
    private func handle(_ event: RelayStreamEvent, url: URL) {
        lock.lock()
        let ignore = stopped || finished
        if case .end = event { finished = true }
        if case .failure = event { finished = true }
        lock.unlock()
        guard !ignore else { return }
        switch event {
        case let .head(status, headers):
            headMs = RelayTrace.ms(since: began)
            eventStream = headers.contains { $0.name.lowercased() == "content-type" && $0.value.hasPrefix("text/event-stream") }
            if eventStream { RelayTrace.log("stream \(tracePath) \(status) stream=\(openedMs) head=\(headMs)") }
            var fields: [String: String] = [:]
            for header in headers {
                fields[header.name] = fields[header.name].map { $0 + ", " + header.value } ?? header.value
            }
            guard let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: fields) else {
                client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
                return
            }
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        case let .data(data):
            bytes += data.count
            client?.urlProtocol(self, didLoad: data)
        case .end:
            if !eventStream { trace("ok") }
            client?.urlProtocolDidFinishLoading(self)
        case let .failure(error):
            trace("failed-\(error)")
            client?.urlProtocol(self, didFailWithError: Self.urlError(error))
        }
    }

    /// What the rest of the app sees: the same `URLError`s as a direct connection would give.
    static func urlError(_ error: RelayError) -> URLError {
        switch error {
        case .refused, .host("upstream"): return URLError(.cannotConnectToHost)
        case .closed: return URLError(.networkConnectionLost)
        case .timedOut: return URLError(.timedOut)
        case .handshake, .decrypt, .hostKeyChanged: return URLError(.secureConnectionFailed)
        case .revoked: return URLError(.userAuthenticationRequired)
        case .host: return URLError(.badServerResponse)
        }
    }

    /// The request target as on the request line: percent-encoded path plus query, as signed.
    static func target(of url: URL) -> String {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return "/" }
        let path = parts.percentEncodedPath.isEmpty ? "/" : parts.percentEncodedPath
        return path + (parts.percentEncodedQuery.map { "?" + $0 } ?? "")
    }

    /// URLSession hands a protocol the body as a stream more often than as `httpBody`. Nil past 32 MiB.
    static func body(of request: URLRequest) -> Data? {
        if let body = request.httpBody { return body.count <= RelayFrame.maxBody ? body : nil }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 64 * 1024)
        while true {
            let n = stream.read(&buffer, maxLength: buffer.count)
            if n < 0 { return nil }
            if n == 0 { break }
            data.append(buffer, count: n)
            if data.count > RelayFrame.maxBody { return nil }
        }
        return data
    }
}

/// The protocol as the relay's callbacks see it: gone once URLSession lets go of it.
private final class WeakProtocol: @unchecked Sendable {
    weak var value: RelayURLProtocol?
    init(_ value: RelayURLProtocol) { self.value = value }
}
