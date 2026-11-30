import Foundation
import Observation

/// The Toolkit page: the last daily check of `use` on each Mac, read again on open and on pull-down.
@MainActor @Observable
final class ToolkitModel {
    private let client: APIClient
    private(set) var toolkit: Toolkit?
    private(set) var loading = false
    /// Why it could not be read, as a code; nil when it was.
    private var failure: MacFailure?
    /// The code said in the language shown now.
    var message: String? { failure.map { $0 == .missing ? L.toolkit.noPage : $0.text } }

    init(client: APIClient) { self.client = client }

    func load() async {
        loading = true
        defer { loading = false }
        do {
            toolkit = try await client.toolkit()
            failure = nil
        } catch {
            let why = MacFailure(error)
            if why == .missing { toolkit = nil }
            failure = why
        }
    }
}

/// Why a call to the Mac failed, kept as a code so its words follow the language shown.
enum MacFailure: Equatable {
    /// 404: the Mac's Heya has no such page.
    case missing
    case unreachable
    /// The Mac's own code, else the HTTP status.
    case said(String)
    case unknown

    init(_ error: Error) {
        switch error {
        case APIError.http(404, _, _): self = .missing
        case APIError.transport: self = .unreachable
        case let APIError.http(status, code, _): self = .said(code ?? String(status))
        default: self = .unknown
        }
    }

    /// The general words; a page with its own words for `missing` says those instead.
    var text: String {
        switch self {
        case .unreachable: return L.api.cantReachMac
        case let .said(code): return L.api.macSaid(code)
        case .missing: return L.api.macSaid("404")
        case .unknown: return L.api.somethingWrong
        }
    }
}
