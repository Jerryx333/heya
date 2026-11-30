import CoreGraphics
import Foundation
import Observation
import UIKit
import UniformTypeIdentifiers

/// One shared picture, scaled down to what gets sent, with the owner's red strokes on top. Strokes are kept in
/// 0…1 coordinates of the picture, so they land in the same place whatever size it is drawn at.
struct MarkedImage: Identifiable {
    let id = UUID()
    let image: CGImage
    var strokes: [[CGPoint]] = []

    var aspect: CGFloat { CGFloat(image.width) / CGFloat(max(image.height, 1)) }
    /// Pen width as a share of the picture's long edge, on screen and in the file alike.
    static let penWidth: CGFloat = 0.008
    static let pen = UIColor(red: 0xE5 / 255, green: 0x32 / 255, blue: 0x2D / 255, alpha: 1)

    /// The picture with its strokes, as a JPEG within the attachment limits. The original stays untouched.
    func rendered() throws -> Data {
        let size = CGSize(width: image.width, height: image.height)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let ui = UIGraphicsImageRenderer(size: size, format: format).image { context in
            let cg = context.cgContext
            UIColor.white.setFill()
            cg.fill(CGRect(origin: .zero, size: size))
            UIImage(cgImage: image).draw(in: CGRect(origin: .zero, size: size))
            cg.setStrokeColor(Self.pen.cgColor)
            // At least 3 pixels, so a mark on a small picture still shows.
            cg.setLineWidth(max(max(size.width, size.height) * Self.penWidth, 3))
            cg.setLineCap(.round)
            cg.setLineJoin(.round)
            for stroke in strokes where !stroke.isEmpty {
                cg.beginPath()
                cg.move(to: CGPoint(x: stroke[0].x * size.width, y: stroke[0].y * size.height))
                for point in stroke.dropFirst() { cg.addLine(to: CGPoint(x: point.x * size.width, y: point.y * size.height)) }
                if stroke.count == 1 { cg.addLine(to: CGPoint(x: stroke[0].x * size.width, y: stroke[0].y * size.height)) }
                cg.strokePath()
            }
        }
        guard let jpeg = ui.jpegData(compressionQuality: 0.9) else { throw ImagePrepError.unreadable }
        return try ImagePrep.prepare(jpeg).data
    }
}

/// The share sheet's state: reads what was shared and the pairing, then sends it all as one message.
@MainActor
@Observable
final class ShareModel {
    enum Phase: Equatable {
        case loading
        case editing
        case sending
        case sent
        /// Why is in `failure`, kept as the error so its words follow the language shown.
        case failed
        /// Nothing to send with: not signed in to the Heya account (nor paired the old way), no Mac connected
        /// yet, or an old pairing not confirmed in the Mac terminal.
        case notPaired(MacLink.Missing)
    }

    private(set) var phase: Phase = .loading
    /// Why the last send failed.
    private(set) var failure: DeferredText?
    var text = ""
    var images: [MarkedImage] = []
    var selected = 0
    /// Shared items that could not be read (too many pictures, unreadable files).
    private(set) var skipped = 0

    var canSend: Bool {
        phase == .editing && (!images.isEmpty || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    @ObservationIgnored private let context: NSExtensionContext?
    @ObservationIgnored private var sender: ShareSender?
    /// Through the account's relay when signed in; closed when the extension goes.
    @ObservationIgnored private var link: MacLink?
    /// The files sent on the first try, sent again as they are on every retry.
    @ObservationIgnored private var payload: [Data]?

    @ObservationIgnored private let linkEnvironment: MacLink.Environment

    init(context: NSExtensionContext?, link: MacLink.Environment = MacLink.Environment()) {
        self.context = context
        linkEnvironment = link
    }

    deinit {
        if let link { Task { await link.close() } }
    }


    func load() async {
        switch MacLink.open(linkEnvironment) {
        case let .success(made):
            link = made
            sender = ShareSender(client: made.client)
        case let .failure(missing):
            phase = .notPaired(missing)
            return
        }
        await readItems()
        phase = .editing
    }

    private func readItems() async {
        var title: String?
        var url: URL?
        var sharedText: String?
        for item in (context?.inputItems as? [NSExtensionItem]) ?? [] {
            title = title ?? item.attributedContentText?.string ?? item.attributedTitle?.string
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                    guard images.count < ImagePrep.maxCount, let image = await Self.loadImage(provider) else {
                        skipped += 1
                        continue
                    }
                    images.append(MarkedImage(image: image))
                } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                    if url == nil, let found = await Self.loadURL(provider) {
                        if found.isFileURL { skipped += 1 } else { url = found }
                    }
                } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                    if sharedText == nil { sharedText = await Self.loadText(provider) }
                }
            }
        }
        text = ShareText.initial(title: title, url: url, text: sharedText)
    }

    func undo() {
        guard images.indices.contains(selected), !images[selected].strokes.isEmpty else { return }
        images[selected].strokes.removeLast()
    }

    func clear() {
        guard images.indices.contains(selected) else { return }
        images[selected].strokes.removeAll()
    }

    func send() {
        guard let sender, phase == .editing || phase == .failed else { return }
        phase = .sending
        Task {
            do {
                if payload == nil { payload = try images.map { try $0.rendered() } }
                try await sender.send(text: text.trimmingCharacters(in: .whitespacesAndNewlines), images: payload ?? [])
                phase = .sent
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                context?.completeRequest(returningItems: nil)
            } catch {
                failure = DeferredText(ShareSender.reason(error))
                phase = .failed
            }
        }
    }

    func cancel() {
        context?.cancelRequest(withError: NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError))
    }

    // MARK: Reading shared items

    /// Scaled down while reading, so four full-size photos stay well inside the extension's memory limit.
    private static func loadImage(_ provider: NSItemProvider) async -> CGImage? {
        await withCheckedContinuation { continuation in
            _ = provider.loadDataRepresentation(for: .image) { data, _ in
                continuation.resume(returning: data.flatMap { ImagePrep.thumbnail($0, maxEdge: ImagePrep.maxEdge) })
            }
        }
    }

    private static func loadURL(_ provider: NSItemProvider) async -> URL? {
        await withCheckedContinuation { continuation in
            _ = provider.loadObject(ofClass: URL.self) { url, _ in continuation.resume(returning: url) }
        }
    }

    private static func loadText(_ provider: NSItemProvider) async -> String? {
        await withCheckedContinuation { continuation in
            _ = provider.loadObject(ofClass: String.self) { text, _ in continuation.resume(returning: text) }
        }
    }
}
