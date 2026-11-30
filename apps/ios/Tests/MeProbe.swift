import Foundation
import XCTest
@testable import Heya

/// Tests only: one signed `GET /api/me` through a v2 tunnel, to drive the relay end to end without an `APIClient`.
/// (Until  the app sent it while the six digits were checked; signing in is enough now.)
struct MeProbe {
    let transport: RelayTransport
    let device: String
    let signer: RequestSigner
    var timeout: TimeInterval = 20

    enum Answer: Equatable {
        case me(MeResponse)
        /// heya refused: `pending` while the Mac has not allowed it, `revoked` once it said no.
        case refused(status: Int, code: String)
    }

    func me() async throws -> Answer {
        let path = "/api/me"
        let headers = try signer.headers(method: "GET", path: path, body: nil, deviceId: device)
            .sorted { $0.key < $1.key }.map { ($0.key, $0.value) }
        let box = ResponseBox()
        let timer = Task {
            try await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
            box.fail(RelayError.timedOut)
        }
        let sending = Task {
            do {
                let (connection, stream) = try await transport.start(method: "GET", path: path, headers: headers, body: Data()) { box.take($0) }
                box.sent(connection, stream)
            } catch {
                box.fail(error)
            }
        }
        defer {
            timer.cancel()
            sending.cancel()
            box.cancelStream()
        }
        // Timing out or being cancelled answers at once; the stream on the Mac is cancelled after.
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { box.wait($0) }
        } onCancel: {
            box.fail(CancellationError())
        }
    }
}

/// Collects one tunnelled response.
private final class ResponseBox: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<MeProbe.Answer, Error>?
    /// Set when the answer came before anyone waited (or the wait was given up before it began).
    private var early: Result<MeProbe.Answer, Error>?
    private var stream: (RelayConnection, UInt32)?
    private var status = 0

    func wait(_ c: CheckedContinuation<MeProbe.Answer, Error>) {
        lock.lock()
        if let early {
            lock.unlock()
            c.resume(with: early)
            return
        }
        continuation = c
        lock.unlock()
    }

    func sent(_ connection: RelayConnection, _ id: UInt32) {
        lock.lock()
        stream = (connection, id)
        lock.unlock()
    }

    func cancelStream() {
        lock.lock()
        let s = stream
        stream = nil
        lock.unlock()
        if let (connection, id) = s { Task { await connection.cancel(id) } }
    }
    private var body = Data()

    func take(_ event: RelayStreamEvent) {
        lock.lock()
        switch event {
        case let .head(status, _):
            self.status = status
            lock.unlock()
        case let .data(chunk):
            if body.count < 64 * 1024 { body.append(chunk) }
            lock.unlock()
        case .end:
            let status = self.status, body = self.body
            lock.unlock()
            finish(status: status, body: body)
        case let .failure(error):
            lock.unlock()
            fail(error)
        }
    }

    private func finish(status: Int, body: Data) {
        if (200..<300).contains(status), let me = try? JSONDecoder().decode(MeResponse.self, from: body) {
            resume(.success(.me(me)))
        } else {
            struct Refusal: Decodable { var error: String? }
            let code = (try? JSONDecoder().decode(Refusal.self, from: body))?.error ?? String(status)
            resume(.success(.refused(status: status, code: code)))
        }
    }

    func fail(_ error: Error) { resume(.failure(error)) }

    /// The first answer wins; later ones (the timer after the reply, the reply after the timer) are dropped.
    private func resume(_ result: Result<MeProbe.Answer, Error>) {
        lock.lock()
        if early != nil {
            lock.unlock()
            return
        }
        early = result
        let c = continuation
        continuation = nil
        lock.unlock()
        c?.resume(with: result)
    }
}
