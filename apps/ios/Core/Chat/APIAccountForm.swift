import Foundation
import Observation

/// A transient form. The key is never persisted and is cleared on every submission, even failure.
@MainActor @Observable
final class APIAccountForm {
    var agent = "claude"
    var baseUrl = ""
    var key = ""
    var smallModel = ""
    var label = ""
    private(set) var sending = false
    private var messageText: DeferredText?
    private(set) var message: String? {
        get { messageText?.value }
        set { messageText = newValue.map { DeferredText(verbatim: $0) } }
    }
    var ready: Bool { !sending && !clean(baseUrl).isEmpty && !clean(key).isEmpty && !clean(smallModel).isEmpty }
    private func clean(_ value: String) -> String { value.trimmingCharacters(in: .whitespacesAndNewlines) }

    func submit(client: APIClient) async -> Bool {
        guard ready else { return false }
        sending = true
        message = nil
        let change = AIAccountChange.addAPI(agent: agent, baseUrl: clean(baseUrl), smallModel: clean(smallModel), key: clean(key), label: clean(label))
        key = ""
        defer { sending = false }
        do { try await client.changeAccount(change); return true }
        catch {
            // Never display an arbitrary server message from a request containing a secret.
            messageText = DeferredText(L.account.addFailed)
            return false
        }
    }
}
