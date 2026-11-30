import Foundation

/// What a share from another app starts with: a web page becomes its title and link, shared text stays as it is.
enum ShareText {
    static func initial(title: String?, url: URL?, text: String?) -> String {
        let title = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let text = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        var lines: [String] = []
        if let url {
            if !title.isEmpty && title != url.absoluteString { lines.append(title) }
            lines.append(url.absoluteString)
        } else if !title.isEmpty && title != text {
            lines.append(title)
        }
        if !text.isEmpty && text != url?.absoluteString && !lines.contains(text) { lines.append(text) }
        return lines.joined(separator: "\n")
    }
}

/// Sends one share as one chat message, signed as this phone like everything the app sends. Pictures go up first
/// and keep their IDs for every retry; the message keeps one `clientId`, so however often the owner retries, heya
/// gets it once.
final class ShareSender {
    let client: APIClient
    let clientId: String
    private var uploaded: [Int: String] = [:]

    init(client: APIClient, clientId: String = UUID().uuidString.lowercased()) {
        self.client = client
        self.clientId = clientId
    }

    /// `images` are JPEGs ready to upload, the same ones on every retry.
    func send(text: String, images: [Data]) async throws {
        var reuploaded = false
        while true {
            var ids: [String] = []
            for (index, data) in images.enumerated() {
                if let id = uploaded[index] {
                    ids.append(id)
                } else {
                    let id = try await client.uploadAttachment(data, mime: ImagePrep.mime).id
                    uploaded[index] = id
                    ids.append(id)
                }
            }
            do {
                _ = try await client.sendMessage(clientId: clientId, text: text, attachments: ids.isEmpty ? nil : ids)
                return
            } catch let error as APIError where error.status == 409 && error.code == "attachment" && !ids.isEmpty && !reuploaded {
                // The server would not take those uploads (cleaned up meanwhile): up again once.
                uploaded = [:]
                reuploaded = true
            }
        }
    }

    /// One line saying why it did not go out. Unlike the app, the extension does not retry by itself.
    static func reason(_ error: Error) -> String {
        guard let error = error as? APIError else {
            return (error as? LocalizedError)?.errorDescription ?? L.share.sendFailed
        }
        switch error {
        case .transport(.notConnectedToInternet), .transport(.networkConnectionLost), .transport(.dataNotAllowed):
            return L.share.offline
        // Through the account's relay (`RelayURLProtocol`): turned away as out of the account, or the relay lists
        // another key for the Mac than the one the app pinned; nothing was sent (codex-sol 第四轮).
        case .transport(.userAuthenticationRequired):
            return L.share.accountRemoved
        case .transport(.secureConnectionFailed):
            return L.share.keyChanged
        case .transport(.timedOut):
            return L.share.timeout
        case .transport:
            return L.share.unreachable
        default:
            if error.isRevoked { return L.share.phoneRemoved }
            return error.userMessage
        }
    }
}
