import Photos
import PhotosUI
import SwiftUI
import UIKit

// Heya's own photo picker (): a tap on a picture opens it large to look at and
// zoom before choosing; only the circle in its corner chooses it. The system picker it replaces chose on a tap and
// showed nothing larger than a tile. Pictures come back in the order chosen.

/// The button that opens the picker; `onPick` gets one loader per chosen picture, in the order chosen, each reading
/// the original from the library when called.
struct PhotoPickButton<Label: View>: View {
    let limit: Int
    let onPick: ([() async throws -> Data]) -> Void
    @ViewBuilder let label: () -> Label
    @State private var open = false

    var body: some View {
        Button(action: { open = true }, label: label)
            .fullScreenCover(isPresented: $open) {
                PhotoPickerView(limit: limit) { loaders in
                    open = false
                    if !loaders.isEmpty { onPick(loaders) }
                }
            }
    }
}

/// Reading the library: what may be read, the pictures newest first, small and large images, the original bytes.
@MainActor
final class PhotoLibrary: NSObject, ObservableObject, PHPhotoLibraryChangeObserver {
    @Published private(set) var status: PHAuthorizationStatus = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    @Published private(set) var assets: PHFetchResult<PHAsset> = PHFetchResult()
    let images = PHCachingImageManager()
    private var watching = false

    var count: Int { assets.count }
    func asset(_ index: Int) -> PHAsset? { index >= 0 && index < assets.count ? assets.object(at: index) : nil }
    func index(of id: String) -> Int? {
        let found = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject
        guard let found else { return nil }
        let index = assets.index(of: found)
        return index == NSNotFound ? nil : index
    }

    /// Asks the first time; afterwards reads what was allowed (all, or the few chosen under 「部分照片」).
    func start() async {
        if status == .notDetermined {
            status = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
        }
        guard status == .authorized || status == .limited else { return }
        if !watching {
            watching = true
            PHPhotoLibrary.shared().register(self)
        }
        fetch()
    }

    func stop() {
        if watching { PHPhotoLibrary.shared().unregisterChangeObserver(self) }
        watching = false
        images.stopCachingImagesForAllAssets()
    }

    private func fetch() {
        let options = PHFetchOptions()
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        options.predicate = NSPredicate(format: "mediaType == %d", PHAssetMediaType.image.rawValue)
        assets = PHAsset.fetchAssets(with: options)
    }

    /// Pictures added, removed, or the 「部分照片」 choice changed: read the list again.
    nonisolated func photoLibraryDidChange(_ change: PHChange) {
        Task { @MainActor in
            status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
            if let details = change.changeDetails(for: assets) { assets = details.fetchResultAfterChanges } else { fetch() }
        }
    }

    /// An image about `size` points across (times the screen's scale); a quick blurry one may come first.
    func image(_ asset: PHAsset, side: CGFloat, exact: Bool = false, fill: Bool = false) -> AsyncStream<UIImage> {
        let manager = images
        return AsyncStream { continuation in
            let options = PHImageRequestOptions()
            options.deliveryMode = exact ? .highQualityFormat : .opportunistic
            options.resizeMode = .fast
            // The grid takes what is on the phone; only a picture opened large is fetched from iCloud.
            options.isNetworkAccessAllowed = exact
            let pixels = side * UIScreen.main.scale
            let id = manager.requestImage(for: asset, targetSize: CGSize(width: pixels, height: pixels), contentMode: fill ? .aspectFill : .aspectFit,
                                          options: options) { image, info in
                if let image { continuation.yield(image) }
                let degraded = (info?[PHImageResultIsDegradedKey] as? Bool) ?? false
                if !degraded || info?[PHImageErrorKey] != nil || (info?[PHImageCancelledKey] as? Bool) == true { continuation.finish() }
            }
            continuation.onTermination = { _ in manager.cancelImageRequest(id) }
        }
    }

    /// The original bytes, fetched from iCloud when only there, for ImagePrep to shrink as it does the system picker's.
    nonisolated static func data(_ id: String) async throws -> Data {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject else { throw ImagePrepError.unreadable }
        let options = PHImageRequestOptions()
        options.isNetworkAccessAllowed = true
        options.version = .current
        options.deliveryMode = .highQualityFormat
        // Removed from the draft meanwhile (its task cancelled): the request is cancelled too, so an iCloud
        // original stops downloading; the handler then comes back without data.
        let request = PhotoRequest()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                request.start(PHImageManager.default().requestImageDataAndOrientation(for: asset, options: options) { data, _, _, info in
                    let cancelled = (info?[PHImageCancelledKey] as? Bool) == true
                    if let data { continuation.resume(returning: data) } else {
                        continuation.resume(throwing: cancelled ? CancellationError() : ImagePrepError.unreadable)
                    }
                })
            }
        } onCancel: {
            request.cancel()
        }
    }

    /// 「部分照片」: the system sheet to change which pictures Heya may see.
    func manageLimited() {
        guard let top = Self.topController() else { return }
        PHPhotoLibrary.shared().presentLimitedLibraryPicker(from: top)
    }

    static func topController() -> UIViewController? {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
            ?? UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        var top = scene?.windows.first { $0.isKeyWindow }?.rootViewController ?? scene?.windows.first?.rootViewController
        while let presented = top?.presentedViewController { top = presented }
        return top
    }
}

/// One original being read, to cancel from another thread; a cancel before the request has an id cancels it as
/// soon as it gets one.
final class PhotoRequest: @unchecked Sendable {
    private let lock = NSLock()
    private var id: PHImageRequestID?
    private var cancelled = false

    func start(_ id: PHImageRequestID) {
        lock.lock(); self.id = id; let cancel = cancelled; lock.unlock()
        if cancel { PHImageManager.default().cancelImageRequest(id) }
    }

    func cancel() {
        lock.lock(); cancelled = true; let id = self.id; lock.unlock()
        if let id { PHImageManager.default().cancelImageRequest(id) }
    }
}

/// The grid, newest first, four across. `onDone` gets a loader per chosen picture in the order chosen, or none for
/// cancel. Without leave to read the library it falls back to the system picker, which needs none.
struct PhotoPickerView: View {
    let limit: Int
    let onDone: ([() async throws -> Data]) -> Void
    @State private var system: [PhotosPickerItem] = []
    @StateObject private var library = PhotoLibrary()
    @State private var selection: PhotoSelection
    @State private var preview: PhotoPreviewing?
    @State private var notice: String?

    init(limit: Int, onDone: @escaping ([() async throws -> Data]) -> Void) {
        self.limit = limit
        self.onDone = onDone
        _selection = State(initialValue: PhotoSelection(limit: limit))
    }

    var body: some View {
        VStack(spacing: 0) {
            topBar
            content
            if library.status == .authorized || library.status == .limited { bottomBar }
        }
        .background(Palette.ground.ignoresSafeArea())
        .overlay(alignment: .bottom) { if let notice { PhotoNotice(text: notice).padding(.bottom, 72) } }
        .animation(.easeOut(duration: 0.2), value: notice)
        .task { await library.start() }
        .fullScreenCover(item: $preview) { item in
            PhotoPreview(library: library, previewing: item, selection: $selection, onToggle: toggle) { done in
                preview = nil
                if done { finish(selection.ids) }
            }
        }
        .accessibilityAction(.escape) { finish([]) }
    }

    private var topBar: some View {
        HStack {
            Button { finish([]) } label: {
                Image(systemName: "xmark").font(.system(size: 17, weight: .semibold)).frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel(L.common.cancel)
            Spacer()
        }
        .overlay { Text(L.picture.pickTitle).font(.geist(16, .medium)).foregroundStyle(Palette.inkStrong) }
        .foregroundStyle(Palette.inkStrong)
        .buttonStyle(PressStyle())
        .padding(.horizontal, 8)
    }

    @ViewBuilder
    private var content: some View {
        switch library.status {
        case .authorized, .limited:
            if library.count == 0 {
                let manage: (String, () -> Void)? = library.status == .limited ? (L.picture.pickManage, { library.manageLimited() }) : nil
                message(L.picture.pickEmpty, action: manage)
            } else {
                grid
            }
        case .notDetermined:
            Spinner().frame(maxWidth: .infinity, maxHeight: .infinity)
        default:
            let settings: (String, () -> Void) = (L.picture.pickOpenSettings, {
                if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
            })
            VStack(spacing: 0) {
                message(L.picture.pickDenied, action: settings)
                PhotosPicker(selection: $system, maxSelectionCount: max(limit, 1), selectionBehavior: .ordered, matching: .images,
                             preferredItemEncoding: .current) {
                    Text(L.picture.pickSystem).font(.geist(15)).foregroundStyle(Palette.ink2).frame(minHeight: 44)
                }
                .padding(.bottom, 40)
                .onChange(of: system) { _, items in
                    guard !items.isEmpty else { return }
                    library.stop()
                    onDone(items.prefix(limit).map { item in {
                        guard let data = try await item.loadTransferable(type: Data.self) else { throw ImagePrepError.unreadable }
                        return data
                    } })
                }
            }
        }
    }

    private func message(_ text: String, action: (String, () -> Void)?) -> some View {
        VStack(spacing: 14) {
            Image(systemName: "photo.on.rectangle").font(.system(size: 30)).foregroundStyle(Palette.ink2).accessibilityHidden(true)
            Text(verbatim: text).font(.geist(15)).foregroundStyle(Palette.ink).multilineTextAlignment(.center)
            if let action {
                Button(action.0, action: action.1).buttonStyle(CardButtonStyle())
            }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var grid: some View {
        GeometryReader { proxy in
            let spacing: CGFloat = 2
            let side = floor((proxy.size.width - spacing * 3) / 4)
            ScrollView {
                LazyVGrid(columns: Array(repeating: GridItem(.fixed(side), spacing: spacing), count: 4), spacing: spacing) {
                    ForEach(0..<library.count, id: \.self) { index in
                        if let asset = library.asset(index) {
                            PhotoCell(library: library, asset: asset, side: side, number: selection.number(of: asset.localIdentifier),
                                      dimmed: selection.isFull && !selection.contains(asset.localIdentifier),
                                      onOpen: { preview = PhotoPreviewing(ids: nil, start: index) },
                                      onToggle: { toggle(asset.localIdentifier) })
                        }
                    }
                }
                .padding(.bottom, spacing)
            }
        }
    }

    private var bottomBar: some View {
        HStack(spacing: 12) {
            Button(L.picture.pickPreview) {
                if !selection.ids.isEmpty { preview = PhotoPreviewing(ids: selection.ids, start: 0) }
            }
            .font(.geist(15))
            .foregroundStyle(selection.ids.isEmpty ? Palette.ink3 : Palette.ink)
            .disabled(selection.ids.isEmpty)
            .frame(minHeight: 44)
            if library.status == .limited {
                Button(L.picture.pickManage, action: library.manageLimited)
                    .font(.geist(15)).foregroundStyle(Palette.ink2).frame(minHeight: 44)
            }
            Spacer()
            PhotoDoneButton(count: selection.ids.count, limit: limit) { finish(selection.ids) }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 6)
        .background(Palette.nav.ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) { Rectangle().fill(Palette.line).frame(height: 1) }
    }

    /// Ends the picker: the library let go, the chosen handed on as loaders of the originals.
    private func finish(_ ids: [String]) {
        library.stop()
        onDone(ids.map { id in { try await PhotoLibrary.data(id) } })
    }

    private func toggle(_ id: String) {
        if selection.toggle(id) == .full { show(L.picture.maxImages(limit)) }
    }

    private func show(_ text: String) {
        notice = text
        Task {
            try? await Task.sleep(nanoseconds: 1_600_000_000)
            if notice == text { notice = nil }
        }
    }
}

/// One tile: tap the picture to look at it, tap the circle to choose it.
private struct PhotoCell: View {
    let library: PhotoLibrary
    let asset: PHAsset
    let side: CGFloat
    let number: Int?
    let dimmed: Bool
    let onOpen: () -> Void
    let onToggle: () -> Void
    @State private var image: UIImage?

    var body: some View {
        Rectangle().fill(Palette.card2)
            .overlay {
                if let image { Image(uiImage: image).resizable().scaledToFill() }
            }
            .frame(width: side, height: side)
            .clipped()
            .overlay { if number != nil { Color.black.opacity(0.25) } else if dimmed { Palette.ground.opacity(0.6) } }
            .contentShape(Rectangle())
            .onTapGesture(perform: onOpen)
            .overlay(alignment: .topTrailing) { PhotoCircle(number: number, action: onToggle).padding(2) }
            .task(id: asset.localIdentifier) {
                for await shown in library.image(asset, side: side, fill: true) { image = shown }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(number.map { L.picture.pickChosen($0) } ?? L.picture.image)
            .accessibilityAddTraits(.isButton)
            .accessibilityHint(L.picture.openFull)
            .accessibilityAction(named: number == nil ? L.picture.pickChoose : L.picture.pickUnchoose, onToggle)
    }
}

/// The corner circle: empty when not chosen, filled with the place in the order when chosen. 44pt to tap.
struct PhotoCircle: View {
    let number: Int?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ZStack {
                if let number {
                    Circle().fill(Palette.accent)
                    Text(verbatim: "\(number)").font(.geistMono(13, .medium)).foregroundStyle(Palette.onAccent)
                } else {
                    Circle().fill(Color.black.opacity(0.25))
                    Circle().strokeBorder(Color.white, lineWidth: 1.5)
                }
            }
            .frame(width: 24, height: 24)
            .frame(width: 44, height: 44, alignment: .topTrailing)
            .padding(.top, 4).padding(.trailing, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(number == nil ? L.picture.pickChoose : L.picture.pickUnchoose)
    }
}

struct PhotoDoneButton: View {
    let count: Int
    let limit: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(verbatim: count == 0 ? L.picture.pickDone : L.picture.pickDoneCount(count, limit))
        }
        .buttonStyle(CardButtonStyle(kind: .primary))
        .disabled(count == 0)
    }
}

struct PhotoNotice: View {
    let text: String

    var body: some View {
        Text(verbatim: text)
            .font(.geist(14, .medium))
            .foregroundStyle(Palette.inkStrong)
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            .background(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).fill(Palette.card2))
            .transition(.opacity)
    }
}
