import Foundation
import Observation

@MainActor @Observable
final class TerminalModel {
    private(set) var screen = ""
    private var messageText: DeferredText?
    private(set) var message: String? {
        get { messageText?.value }
        set { messageText = newValue.map { DeferredText(verbatim: $0) } }
    }
    private(set) var connected = false
    private(set) var ended = false
    private let client: APIClient
    let session: String

    init(client: APIClient, session: String) { self.client = client; self.session = session }

    /// Owned by the view's task; cancellation closes AsyncBytes when the page or foreground goes away.
    func connect() async {
        message = nil; ended = false; connected = false
        defer { connected = false }
        do {
            let bytes = try await client.openTerminal(session: session)
            try Task.checkCancellation()
            connected = true
            // Stop reading immediately on ended, even if the peer has not closed its socket yet.
            var parser = SSEParser()
            for try await byte in bytes {
                try Task.checkCancellation()
                for item in parser.feed([byte]) {
                    handle(item)
                    if ended { return }
                }
            }
            if !Task.isCancelled && !ended { messageText = DeferredText(L.connection.terminalDisconnected) }
        } catch is CancellationError {} catch {
            guard !Task.isCancelled else { return }
            if let api = error as? APIError {
                messageText = DeferredText(api.status == 404 ? L.api.sessionEnded : api.userMessage)
            } else { messageText = DeferredText(L.connection.terminalDisconnected) }
        }
    }

    func handle(_ item: SSEItem) {
        guard !ended, case let .frame(frame) = item else { return }
        if frame.event == "screen", let value = try? JSONDecoder().decode(TerminalScreen.self, from: Data(frame.data.utf8)), value.session == session {
            screen = value.text
        } else if frame.event == "ended", let value = try? JSONDecoder().decode(TerminalEnded.self, from: Data(frame.data.utf8)) {
            messageText = DeferredText(value.message); ended = true; connected = false
        }
    }
}
