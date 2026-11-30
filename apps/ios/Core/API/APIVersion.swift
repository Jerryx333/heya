import Foundation

enum APIIncompatibility: Equatable, Sendable {
    case backendTooOld
    case appTooOld

    var queuedMessage: String {
        switch self {
        case .backendTooOld: L.chat.sendAfterMacUpgrade
        case .appTooOld: L.chat.sendAfterAppUpgrade
        }
    }

    var message: String {
        switch self {
        case .backendTooOld: L.api.backendTooOld
        case .appTooOld: L.api.appTooOld
        }
    }
}

extension APIClient {
    /// The HTTP contract generation supported by Heya, independent of the app release.
    static let apiMajor = 1

    func checkAPIVersion() async throws {
        try await versionGate?.check(using: readAPIVersion)
    }

    private func readAPIVersion() async throws {
        let data: Data
        do {
            data = try await statusData()
        } catch let error as APIError where error.status == 404 {
            throw APIError.incompatible(.backendTooOld)
        }

        // Unlike Mac, which reports malformed version JSON as a bad response,
        // iOS refuses it with the same upgrade hint as a missing version.
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let major = object["apiMajor"] as? NSNumber,
              ["s", "i", "l", "q", "S", "I", "L", "Q"].contains(String(cString: major.objCType)),
              major.compare(NSNumber(value: Self.apiMajor)) != .orderedAscending else {
            throw APIError.incompatible(.backendTooOld)
        }
        if major.compare(NSNumber(value: Self.apiMajor)) == .orderedDescending {
            throw APIError.incompatible(.appTooOld)
        }
    }

    func authorize(_ request: URLRequest) async throws {
        try Task.checkCancellation()
        guard let versionGate,
              !(request.httpMethod == "GET" && request.url.map(RelayURLProtocol.target(of:)) == "/api/status") else { return }
        if try versionGate.needsInitialCheck() {
            try await checkAPIVersion()
            _ = try versionGate.needsInitialCheck()
        }
    }
}

/// A client owns one gate for its lifetime on a selected Mac. The first concurrent reads and the event stream
/// share the same status request. Only another version verdict can replace the last one.
final class APIVersionGate: @unchecked Sendable {
    private enum Verdict {
        case unchecked
        case compatible
        case incompatible(APIIncompatibility)
    }

    private let lock = NSLock()
    private var verdict: Verdict = .unchecked
    private var probe: Task<Void, Error>?
    private var retired = false

    var refusal: APIIncompatibility? {
        lock.withLock {
            if case let .incompatible(reason) = verdict { return reason }
            return nil
        }
    }

    func needsInitialCheck() throws -> Bool {
        try lock.withLock {
            if retired { throw CancellationError() }
            switch verdict {
            case .unchecked: return true
            case .compatible: return false
            case let .incompatible(reason): throw APIError.incompatible(reason)
            }
        }
    }

    func retire() {
        lock.withLock {
            retired = true
            probe?.cancel()
        }
    }

    func check(using read: @escaping () async throws -> Void) async throws {
        let current = try lock.withLock {
            if retired { throw CancellationError() }
            if let probe { return probe }
            let started = Task { try await self.run(read) }
            probe = started
            return started
        }
        try await current.value
        try Task.checkCancellation()
    }

    private func run(_ read: () async throws -> Void) async throws {
        let result: Result<Void, Error>
        do {
            try await read()
            result = .success(())
        } catch {
            result = .failure(error)
        }
        try lock.withLock {
            defer { probe = nil }
            guard !retired else { throw CancellationError() }
            switch result {
            case .success:
                verdict = .compatible
            case let .failure(APIError.incompatible(reason)):
                verdict = .incompatible(reason)
            case .failure:
                break
            }
        }
        try result.get()
    }
}
