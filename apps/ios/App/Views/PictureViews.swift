import Photos
import SwiftUI
import UIKit

// Pictures in the chat: tiles in bubbles and under heya's messages, the strip of picked pictures above the field,
// and the full-screen viewer with saving and sharing.

/// Decoded, downsized pictures for drawing, by picture and size.
@MainActor
enum PictureLoader {
    /// The pictures kept, bounded by their pixels' bytes, not their count: past `budget`, those shown longest
    /// ago go first. A tile's picture now keeps the rows its tile needs.
    private static var held: [String: (image: CGImage, cost: Int, used: UInt64)] = [:]
    private static var heldBytes = 0
    private static var tick: UInt64 = 0
    static let budget = 96 << 20
    /// The decodings on their way, so that a picture asked for twice meanwhile decodes once.
    private static var decoding: [String: Task<CGImage?, Never>] = [:]

    /// What a tile's picture keeps at most, some 8 MB: a long screenshot keeps the rows of its tile, not all of it.
    static let tilePixels = 2_000_000
    /// What the viewer keeps of a picture at most, some 48 MB: a long screenshot whole, to read zoomed in. Fitted by
    /// its long edge to 2048, one 1280×4000 kept 655 pixels across and blurred.
    static let viewerPixels = 12_000_000

    static func cachedImage(_ key: String, short: Int, maxPixels: Int) -> CGImage? {
        let key = cacheKey(key, short: short, maxPixels: maxPixels)
        guard var entry = held[key] else { return nil }
        tick += 1
        entry.used = tick
        held[key] = entry
        return entry.image
    }

    private static func cacheKey(_ key: String, short: Int, maxPixels: Int) -> String { "\(key)@\(short)/\(maxPixels)" }

    private static func keep(_ image: CGImage, key: String) {
        let cost = image.bytesPerRow * image.height
        tick += 1
        if let old = held.updateValue((image, cost, tick), forKey: key) { heldBytes -= old.cost }
        heldBytes += cost
        while heldBytes > budget, held.count > 1,
              let oldest = held.filter({ $0.key != key }).min(by: { $0.value.used < $1.value.used }) {
            heldBytes -= oldest.value.cost
            held[oldest.key] = nil
        }
    }

    /// Forgets every picture kept, for tests.
    static func forgetAll() {
        held = [:]
        heldBytes = 0
    }

    static var keptBytes: Int { heldBytes }

    /// The picture's bytes: from the attachment cache (or server), from the queued message's file, or a picked one's
    /// own. Without a cache an attachment cannot be read.
    static func data(_ picture: ChatPicture, cache: AttachmentCache?) async throws -> Data {
        switch picture {
        case let .attachment(id):
            guard let cache else { throw ImagePrepError.unreadable }
            return try await cache.data(for: id)
        case let .file(url, _, _):
            return try await Task.detached { try Data(contentsOf: url) }.value
        case let .draft(_, prepared):
            return prepared.data
        }
    }

    /// With `short` pixels on the shorter side and at most `maxPixels` (ImagePrep.longEdge), decoded off the main
    /// thread.
    static func image(_ picture: ChatPicture, short: Int, maxPixels: Int, cache: AttachmentCache) async throws -> CGImage {
        if let held = cachedImage(picture.id, short: short, maxPixels: maxPixels) { return held }
        let data = try await data(picture, cache: cache)
        return try await decode(data, key: picture.id, short: short, maxPixels: maxPixels)
    }

    /// `kept` false leaves it out of the pictures kept: the viewer holds its own, too large to keep many.
    static func decode(_ data: Data, key: String, short: Int, maxPixels: Int, kept: Bool = true) async throws -> CGImage {
        if let held = cachedImage(key, short: short, maxPixels: maxPixels) { return held }
        let cacheKey = cacheKey(key, short: short, maxPixels: maxPixels)
        let task = decoding[cacheKey] ?? Task.detached(priority: .userInitiated) { () -> CGImage? in
            guard let size = ImagePrep.pixelSize(data) else { return nil }
            return ImagePrep.thumbnail(data, maxEdge: ImagePrep.longEdge(for: size, shortEdge: short, maxPixels: maxPixels))
        }
        decoding[cacheKey] = task
        let image = await task.value
        decoding[cacheKey] = nil
        guard let image else { throw ImagePrepError.unreadable }
        if kept { keep(image, key: cacheKey) }
        return image
    }
}

/// One to four pictures of a message: one keeps its shape (within limits), more go in a grid of squares.
struct PictureGrid: View {
    let pictures: [ChatPicture]
    let cache: AttachmentCache
    var alignment: HorizontalAlignment = .leading
    let onOpen: (Int) -> Void

    static let width: CGFloat = 240
    private static let gap: CGFloat = 4

    var body: some View {
        if pictures.count == 1, let picture = pictures.first {
            let size = singleSize(picture)
            tile(picture, index: 0)
                .frame(width: size.width, height: size.height)
        } else {
            let side = (Self.width - Self.gap) / 2
            LazyVGrid(columns: [GridItem(.fixed(side), spacing: Self.gap), GridItem(.fixed(side), spacing: Self.gap)],
                      alignment: alignment, spacing: Self.gap) {
                // By place, not by picture: a queued picture that has just been uploaded turns from a file into an
                // attachment, and its tile keeps showing it meanwhile.
                ForEach(Array(pictures.enumerated()), id: \.offset) { index, picture in
                    tile(picture, index: index)
                        .frame(width: side, height: side)
                }
            }
            .frame(width: Self.width)
        }
    }

    private func tile(_ picture: ChatPicture, index: Int) -> some View {
        // The tile's shorter side at its largest: one alone is at most 240 across its short side, squares half that.
        PictureTile(picture: picture, cache: cache, label: pictures.count > 1 ? L.picture.imagePosition(index + 1, pictures.count) : L.picture.image,
                    shortSide: pictures.count > 1 ? (Self.width - Self.gap) / 2 : Self.width) {
            onOpen(index)
        }
    }

    /// Its own shape when known (between 9:16 and 2:1), 4:3 until then; at most 240 wide and 320 high.
    private func singleSize(_ picture: ChatPicture) -> CGSize {
        var aspect: CGFloat = 4 / 3
        switch picture {
        case let .attachment(id):
            if let size = cache.sizes[id], size.height > 0 { aspect = size.width / size.height }
        case let .file(_, width, height):
            if height > 0 { aspect = CGFloat(width) / CGFloat(height) }
        case let .draft(_, prepared):
            if prepared.height > 0 { aspect = CGFloat(prepared.width) / CGFloat(prepared.height) }
        }
        aspect = min(max(aspect, 9 / 16), 2)
        let height = min(320, Self.width / aspect)
        return CGSize(width: (height * aspect).rounded(), height: height.rounded())
    }
}

/// A picture cut to its tile: a quiet placeholder while it loads, a line and a retry when it cannot be fetched.
/// Tapping it opens the viewer, or tries again after a failure.
struct PictureTile: View {
    let picture: ChatPicture
    let cache: AttachmentCache
    let label: String
    var shortSide: CGFloat = PictureGrid.width
    let onOpen: () -> Void
    @Environment(\.displayScale) private var scale

    @State private var image: CGImage?
    @State private var failed = false
    @State private var attempt = 0

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous)
        // The shape takes the tile's size; the picture fills it and is cut to it.
        shape.fill(Palette.card2)
            .overlay {
                if let image {
                    Image(decorative: image, scale: 1)
                        .resizable()
                        .scaledToFill()
                } else if failed {
                    VStack(spacing: 4) {
                        Image(systemName: "photo")
                            .font(.system(size: 18))
                        Text(L.picture.loadRetry)
                            .font(.geist(11.5))
                    }
                    .foregroundStyle(Palette.ink2)
                } else {
                    Spinner()
                }
            }
            .clipShape(shape)
        .overlay(shape.strokeBorder(Palette.line, lineWidth: 1))
        .contentShape(shape)
        .onTapGesture {
            if failed { attempt += 1 } else { onOpen() }
        }
        .task(id: "\(picture.id)#\(attempt)") { await load() }
        .accessibilityElement()
        .accessibilityLabel(failed ? L.picture.unavailable(label) : label)
        .accessibilityAddTraits(.isButton)
        .accessibilityHint(failed ? L.common.retry : L.picture.openFull)
    }

    private func load() async {
        let short = Int((shortSide * max(scale, 2)).rounded(.up))
        failed = false
        if let held = PictureLoader.cachedImage(picture.id, short: short, maxPixels: PictureLoader.tilePixels) {
            image = held
            return
        }
        do {
            image = try await PictureLoader.image(picture, short: short, maxPixels: PictureLoader.tilePixels, cache: cache)
        } catch {
            guard !(error is CancellationError) else { return }
            image = nil
            failed = true
        }
    }
}

// MARK: Picked pictures

/// Above the field: the pictures picked for the next message, each with a small remove button. A tap on one opens
/// it in the viewer, to zoom in before sending.
struct DraftStrip: View {
    let images: [DraftImage]
    let onRemove: (UUID) -> Void
    @State private var viewing: PictureViewing?

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 10) {
                ForEach(images) { image in
                    DraftTile(image: image, onOpen: { open(image.id) }) { onRemove(image.id) }
                }
            }
            .padding(.top, 8)
            .padding(.trailing, 8)
            .padding(.leading, 2)
        }
        .fullScreenCover(item: $viewing) { item in PictureViewer(viewing: item, cache: nil) { viewing = nil } }
    }

    /// The ready ones, swiped between as a sent message's are, starting at the one tapped.
    private func open(_ id: UUID) {
        let pictures = ChatPicture.of(images)
        guard let start = pictures.firstIndex(where: { if case let .draft(draft, _) = $0 { draft == id } else { false } }) else { return }
        viewing = PictureViewing(pictures: pictures, start: start)
    }
}

private struct DraftTile: View {
    let image: DraftImage
    let onOpen: () -> Void
    let onRemove: () -> Void
    @State private var preview: CGImage?

    private var ready: Bool {
        if case .ready = image.state { return true }
        return false
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous)
        Button(action: onOpen) {
            shape.fill(Palette.card2)
                .frame(width: 64, height: 64)
                .overlay {
                    switch image.state {
                    case .preparing:
                        Spinner()
                    case .ready:
                        if let preview {
                            Image(decorative: preview, scale: 1).resizable().scaledToFill()
                        }
                    case .failed:
                        Image(systemName: "exclamationmark.triangle")
                            .font(.system(size: 16))
                            .foregroundStyle(Palette.danger)
                    }
                }
                .clipShape(shape)
                .overlay(shape.strokeBorder(Palette.line, lineWidth: 1))
                .contentShape(shape)
        }
        .buttonStyle(PressStyle())
        .disabled(!ready)
        .accessibilityLabel(image.state == .preparing ? L.picture.preparing : L.picture.toSend)
        .accessibilityHint(ready ? L.picture.openFull : "")
        .overlay(alignment: .topTrailing) {
            Button(action: onRemove) {
                Image(systemName: "xmark")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundStyle(Palette.ground)
                    .frame(width: 20, height: 20)
                    .background(Circle().fill(Palette.ink.opacity(0.8)))
                    .frame(width: 32, height: 32)
                    .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
            .offset(x: 10, y: -10)
            .accessibilityLabel(L.picture.removeImage)
        }
        .task(id: image.state) {
            guard case let .ready(prepared) = image.state else { return }
            preview = try? await PictureLoader.decode(prepared.data, key: "draft-" + image.id.uuidString, short: 192, maxPixels: 192 * 576)
        }
        .accessibilityElement(children: .contain)
    }
}

// MARK: Viewer

/// What the viewer shows: the pictures of one message, starting at one of them.
struct PictureViewing: Identifiable, Equatable {
    let id = UUID()
    let pictures: [ChatPicture]
    let start: Int
}

/// Full screen, on a dark ground: swipe between the message's pictures, pinch or double-tap to zoom; save to the
/// photo library or share. The buttons have a bar of their own above the picture: laid over it, a light screenshot
/// hid the light ✕.
struct PictureViewer: View {
    let viewing: PictureViewing
    /// Where sent pictures are read from; nil for pictures not sent yet, which carry their bytes.
    let cache: AttachmentCache?
    let onClose: () -> Void

    @State private var index = 0
    @State private var loaded: [String: LoadedPicture] = [:]
    private enum Notice {
        case loadFailed, photosDenied, saved, saveFailed
        var text: String {
            switch self {
            case .loadFailed: L.picture.loadFailed
            case .photosDenied: L.picture.photosDenied
            case .saved: L.picture.saved
            case .saveFailed: L.picture.saveFailed
            }
        }
    }
    @State private var toast: Notice?

    struct LoadedPicture {
        let image: CGImage
        let data: Data
        let shareURL: URL?
    }

    var body: some View {
        VStack(spacing: 0) {
            topBar
            TabView(selection: $index) {
                ForEach(Array(viewing.pictures.enumerated()), id: \.element.id) { offset, picture in
                    page(picture)
                        .tag(offset)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
        }
        .overlay(alignment: .bottom) {
            if let toast {
                Text(verbatim: toast.text)
                    .font(.geist(14, .medium))
                    .foregroundStyle(Palette.inkStrong)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).fill(Palette.card2))
                    .padding(.bottom, 28)
                    .transition(.opacity)
            }
        }
        .background(Palette.ground.ignoresSafeArea())
        .preferredColorScheme(.dark)
        .onAppear { index = min(max(viewing.start, 0), max(viewing.pictures.count - 1, 0)) }
        .onChange(of: index) { loaded = loaded.filter { near($0.key) } }
        .animation(.easeOut(duration: 0.2), value: toast)
    }

    private var current: ChatPicture? {
        viewing.pictures.indices.contains(index) ? viewing.pictures[index] : nil
    }

    /// Whether the picture is the one shown or beside it: the viewer holds only those, some 48 MB each at most, and
    /// reads the others again when swiped back to (twenty pictures whole were near a gigabyte).
    private func near(_ id: String) -> Bool {
        guard let offset = viewing.pictures.firstIndex(where: { $0.id == id }) else { return false }
        return abs(offset - index) <= 1
    }

    private var topBar: some View {
        HStack(spacing: 6) {
            Button(action: onClose) {
                Image(systemName: "xmark")
                    .font(.system(size: 19, weight: .semibold))
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(L.common.close)
            Spacer()
            if let picture = current, let shown = loaded[picture.id] {
                Button {
                    Task { await save(shown.data) }
                } label: {
                    Image(systemName: "square.and.arrow.down")
                        .font(.system(size: 17, weight: .medium))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(L.picture.savePhotos)
                if let url = shown.shareURL {
                    ShareLink(item: url, preview: SharePreview(L.picture.sharePreview, image: Image(decorative: shown.image, scale: 1))) {
                        Image(systemName: "square.and.arrow.up")
                            .font(.system(size: 17, weight: .medium))
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel(L.picture.share)
                }
            }
        }
        .foregroundStyle(Palette.inkStrong)
        .buttonStyle(PressStyle())
        .overlay {
            if viewing.pictures.count > 1 {
                Text(verbatim: "\(index + 1) / \(viewing.pictures.count)")
                    .font(.geistMono(14))
                    .foregroundStyle(Palette.ink2)
            }
        }
        .padding(.horizontal, 8)
    }

    @ViewBuilder
    private func page(_ picture: ChatPicture) -> some View {
        if let shown = loaded[picture.id] {
            ZoomableImage(image: shown.image)
        } else {
            ProgressView()
                .tint(Palette.ink2)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .task { await load(picture) }
        }
    }

    private func load(_ picture: ChatPicture) async {
        do {
            let data = try await PictureLoader.data(picture, cache: cache)
            let image = try await PictureLoader.decode(data, key: picture.id, short: .max, maxPixels: PictureLoader.viewerPixels,
                                                       kept: false)
            let url = await Task.detached { Self.shareFile(data, name: picture.id) }.value
            // Swiped on meanwhile: not one to hold.
            guard near(picture.id) else { return }
            loaded[picture.id] = LoadedPicture(image: image, data: data, shareURL: url)
        } catch {
            if !(error is CancellationError) { show(.loadFailed) }
        }
    }

    private func save(_ data: Data) async {
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard status == .authorized || status == .limited else {
            show(.photosDenied)
            return
        }
        do {
            try await PHPhotoLibrary.shared().performChanges {
                PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: nil)
            }
            show(.saved)
        } catch {
            show(.saveFailed)
        }
    }

    private func show(_ text: Notice) {
        toast = text
        Task {
            try? await Task.sleep(nanoseconds: 1_800_000_000)
            if toast == text { toast = nil }
        }
    }

    /// A copy in the temporary folder, named by what the bytes are, for the share sheet.
    nonisolated private static func shareFile(_ data: Data, name: String) -> URL? {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("heya-share", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appendingPathComponent("heya-\(name).\(fileExtension(data))")
        do {
            try data.write(to: url, options: .atomic)
            return url
        } catch {
            return nil
        }
    }

    nonisolated private static func fileExtension(_ data: Data) -> String {
        let head = [UInt8](data.prefix(12))
        if head.starts(with: [0x89, 0x50, 0x4E, 0x47]) { return "png" }
        if head.starts(with: [0x47, 0x49, 0x46]) { return "gif" }
        if head.count >= 12, head[0...3] == [0x52, 0x49, 0x46, 0x46], head[8...11] == [0x57, 0x45, 0x42, 0x50] { return "webp" }
        return "jpg"
    }
}

/// Pinch and double-tap zoom, with panning, through a scroll view. Only the picture is zoomed, not the bands beside
/// it, and a long screenshot goes far enough to read: double-tap brings it across the screen where tapped.
struct ZoomableImage: UIViewRepresentable {
    let image: CGImage

    func makeUIView(context: Context) -> ZoomView { ZoomView(image: image) }

    func updateUIView(_ view: ZoomView, context: Context) {
        view.accessibilityLabel = L.picture.image
        view.show(image)
    }

    final class ZoomView: UIScrollView, UIScrollViewDelegate {
        let imageView = UIImageView()
        /// The size the picture was last fitted to; another (the first layout, turning the phone) fits it again.
        private var fittedTo = CGSize.zero
        /// The zoom at which the picture fills the screen both ways: a long screenshot's, across.
        private var fillScale: CGFloat = 1

        init(image: CGImage) {
            super.init(frame: .zero)
            imageView.image = UIImage(cgImage: image)
            imageView.contentMode = .scaleToFill
            addSubview(imageView)
            delegate = self
            minimumZoomScale = 1
            maximumZoomScale = 4
            decelerationRate = .fast
            showsVerticalScrollIndicator = false
            showsHorizontalScrollIndicator = false
            contentInsetAdjustmentBehavior = .never
            backgroundColor = .clear
            let doubleTap = UITapGestureRecognizer(target: self, action: #selector(toggleZoom(_:)))
            doubleTap.numberOfTapsRequired = 2
            addGestureRecognizer(doubleTap)
            isAccessibilityElement = true
            accessibilityLabel = L.picture.image
            accessibilityTraits = .image
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("not used from a storyboard") }

        /// Another picture, fitted afresh; the same one again (the viewer drawn anew) keeps its zoom.
        func show(_ image: CGImage) {
            guard imageView.image?.cgImage !== image else { return }
            imageView.image = UIImage(cgImage: image)
            fittedTo = .zero
            setNeedsLayout()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            if bounds.size != fittedTo { fit() }
        }

        /// The whole picture, as large as it fits, in the middle.
        private func fit() {
            fittedTo = bounds.size
            guard let size = imageView.image?.size, size.width > 0, size.height > 0, bounds.width > 0, bounds.height > 0 else { return }
            zoomScale = 1
            let scale = min(bounds.width / size.width, bounds.height / size.height)
            let fitted = CGSize(width: size.width * scale, height: size.height * scale)
            imageView.frame = CGRect(origin: .zero, size: fitted)
            contentSize = fitted
            fillScale = max(bounds.width / fitted.width, bounds.height / fitted.height)
            // 4 times, or 3 times across for a long one: at 4 a 1206×20000 screenshot stayed under half the screen wide.
            maximumZoomScale = max(4, fillScale * 3)
            center()
            contentOffset = CGPoint(x: -contentInset.left, y: -contentInset.top)
        }

        /// Narrower or shorter than the screen: margins that keep it in the middle.
        private func center() {
            let x = max((bounds.width - contentSize.width) / 2, 0)
            let y = max((bounds.height - contentSize.height) / 2, 0)
            let inset = UIEdgeInsets(top: y, left: x, bottom: y, right: x)
            if contentInset != inset { contentInset = inset }
        }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { imageView }

        func scrollViewDidZoom(_ scrollView: UIScrollView) { center() }

        @objc private func toggleZoom(_ tap: UITapGestureRecognizer) {
            if zoomScale > minimumZoomScale + 0.01 {
                setZoomScale(minimumZoomScale, animated: true)
            } else {
                let scale = min(max(fillScale, 2.5), maximumZoomScale)
                let point = tap.location(in: imageView)
                let size = CGSize(width: bounds.width / scale, height: bounds.height / scale)
                zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height),
                     animated: true)
            }
        }
    }
}
