import Foundation
import Observation

@MainActor @Observable
final class AIAccountsModel {
    private(set) var list: AIAccounts?
    private(set) var busy = false
    private var messageText: DeferredText?
    private(set) var message: String? {
        get { messageText?.value }
        set { messageText = newValue.map { DeferredText(verbatim: $0) } }
    }
    private let client: APIClient
    init(client: APIClient) { self.client = client }

    func load() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do { list = try await client.aiAccounts(); message = nil }
        catch { messageText = DeferredText((error as? APIError)?.userMessage ?? L.account.loadFailed) }
    }
    @discardableResult
    func change(_ change: AIAccountChange) async -> Bool {
        guard !busy else { return false }
        busy = true
        message = nil
        defer { busy = false }
        do { try await client.changeAccount(change) }
        catch {
            switch (error as? APIError)?.code {
            case "in-use": messageText = DeferredText(L.account.inUse)
            case "busy": messageText = DeferredText(L.account.busy)
            case "local-only": messageText = DeferredText(L.account.addOnMac)
            case "signed-out": messageText = DeferredText(L.account.loginOnMac)
            case "cli-missing": messageText = DeferredText(L.account.cliMissing)
            case "version-unknown": messageText = DeferredText(L.account.versionUnknown)
            case "too-old": messageText = DeferredText(L.account.tooOld)
            case "local-taken", "claude-taken": messageText = DeferredText(L.account.added)
            default: messageText = DeferredText((error as? APIError)?.userMessage ?? L.account.saveFailed)
            }
            return false
        }
        do { list = try await client.aiAccounts() }
        catch { messageText = DeferredText(L.account.savedLoadFailed) }
        return true
    }
}
