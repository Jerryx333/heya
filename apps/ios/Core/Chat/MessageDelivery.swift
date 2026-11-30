import Foundation

// Sending a queued message, out of ChatModel.swift for its line limit.
extension ChatModel {
    var queuedMessageStatus: String {
        (client.versionGate?.refusal ?? connection.incompatibility)?.queuedMessage ?? L.chat.sending
    }

    /// One attempt at a queued message: pictures not uploaded yet go up first (each keeps its ID for every retry),
    /// then `POST /api/messages` with the same `clientId` as always.
    static func deliver(_ message: OutgoingMessage, client: APIClient, queue: SendQueue, cache: AttachmentCache) async -> SendResult {
        var message = message
        while true {
            var ids: [String] = []
            for (index, image) in message.pictures.enumerated() {
                if let id = image.uploadedId {
                    ids.append(id)
                    continue
                }
                guard let data = queue.files.read(image.file) else { return .rejected(reason: "l10n:imageMissing") }
                do {
                    let uploaded = try await client.uploadAttachment(data, mime: image.mime)
                    queue.setUploaded(clientId: message.clientId, index: index, id: uploaded.id)
                    cache.store(data, for: uploaded.id)
                    ids.append(uploaded.id)
                } catch {
                    return SendResult.classifyUpload(error)
                }
            }
            do {
                _ = try await client.sendMessage(clientId: message.clientId, text: message.text, quote: message.quote,
                                                 attachments: ids.isEmpty ? nil : ids)
                return .accepted
            } catch let error as APIError where error.status == 409 && error.code == "attachment" && !ids.isEmpty {
                // The message was not taken: the server would not use those uploads (cleaned up after a day, say).
                // Up again once, at once; a second refusal fails the message.
                guard queue.resetUploads(clientId: message.clientId),
                      let fresh = queue.items.first(where: { $0.clientId == message.clientId }) else {
                    return .rejected(reason: "l10n:imageUploadFailed")
                }
                message = fresh
            } catch {
                return SendResult.classify(error)
            }
        }
    }
}
