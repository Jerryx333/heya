import Photos
import SwiftUI
import UIKit

/// What the preview pages through: the whole library from `start` (a tap in the grid), or only the chosen ones
/// (「预览」 at the bottom). Chosen ones are held as ids so unchoosing one there keeps its page.
struct PhotoPreviewing: Identifiable {
    let id = UUID()
    let ids: [String]?
    let start: Int
}

/// Full screen, one picture at a time: pinch or double-tap to zoom, swipe with the system's paging to the next
///. The circle top right chooses the one shown; 「完成」 ends the picker with what is chosen.
struct PhotoPreview: View {
    @ObservedObject var library: PhotoLibrary
    let previewing: PhotoPreviewing
    @Binding var selection: PhotoSelection
    let onToggle: (String) -> Void
    /// true: finish the picker; false: back to the grid.
    let onClose: (Bool) -> Void
    @State private var index: Int?

    init(library: PhotoLibrary, previewing: PhotoPreviewing, selection: Binding<PhotoSelection>, onToggle: @escaping (String) -> Void,
         onClose: @escaping (Bool) -> Void) {
        self.library = library
        self.previewing = previewing
        _selection = selection
        self.onToggle = onToggle
        self.onClose = onClose
    }

    private var count: Int { previewing.ids?.count ?? library.count }

    private func asset(_ at: Int) -> PHAsset? {
        if let ids = previewing.ids {
            guard ids.indices.contains(at) else { return nil }
            return PHAsset.fetchAssets(withLocalIdentifiers: [ids[at]], options: nil).firstObject
        }
        return library.asset(at)
    }

    var body: some View {
        let shown = index ?? previewing.start
        let current = asset(shown)
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                Button { onClose(false) } label: {
                    Image(systemName: "chevron.left").font(.system(size: 19, weight: .semibold)).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .accessibilityLabel(L.common.back)
                Spacer()
                if let current {
                    PhotoCircle(number: selection.number(of: current.localIdentifier)) { onToggle(current.localIdentifier) }
                }
            }
            .overlay {
                if count > 1 { Text(verbatim: "\(shown + 1) / \(count)").font(.geistMono(14)).foregroundStyle(Palette.ink2) }
            }
            .foregroundStyle(Palette.inkStrong)
            .padding(.horizontal, 8)
            GeometryReader { proxy in
                ScrollView(.horizontal) {
                    LazyHStack(spacing: 0) {
                        ForEach(0..<count, id: \.self) { at in
                            PhotoPage(library: library, asset: asset(at), side: max(proxy.size.width, proxy.size.height))
                                .frame(width: proxy.size.width, height: proxy.size.height)
                                .id(at)
                        }
                    }
                    .scrollTargetLayout()
                }
                .scrollTargetBehavior(.paging)
                .scrollIndicators(.hidden)
                .scrollPosition(id: $index)
                // Set once it is on screen: set before, as an initial value, the first swipe did not page ( test).
                .onAppear { index = min(max(previewing.start, 0), max(count - 1, 0)) }
            }
            HStack {
                Spacer()
                PhotoDoneButton(count: selection.ids.count, limit: selection.limit) { onClose(true) }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 6)
        }
        .background(Palette.ground.ignoresSafeArea())
        .preferredColorScheme(.dark)
        .accessibilityAction(.escape) { onClose(false) }
    }
}

/// One page: the picture at screen size (sharp enough to zoom in a little way), loaded when paged near.
private struct PhotoPage: View {
    let library: PhotoLibrary
    let asset: PHAsset?
    let side: CGFloat
    @State private var image: CGImage?

    var body: some View {
        Group {
            if let image {
                ZoomableImage(image: image)
            } else {
                Spinner().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task(id: asset?.localIdentifier) {
            guard let asset else { return }
            // The screen's size in pixels (about 2600 across on a Pro, some 25 MB), as sharp as a zoomed screenshot
            // needs; one sharp image, not a blurry one first that would undo a zoom begun on it.
            for await shown in library.image(asset, side: side, exact: true) { image = shown.cgImage }
        }
    }
}
