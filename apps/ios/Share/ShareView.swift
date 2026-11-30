import SwiftUI

/// The share sheet: the shared pictures to circle things on, a line of text, and 发送. After sending it says so and
/// closes; when it could not send it says why and offers 重试.
struct ShareView: View {
    @Bindable var model: ShareModel
    @FocusState private var typing: Bool

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider().overlay(Palette.line)
            content
        }
        .background(Palette.ground.ignoresSafeArea())
        .font(.geist(Metrics.bodySize))
        .foregroundStyle(Palette.ink)
        // Follows the reading size like the app, capped lower: the sheet also holds the pictures to draw on.
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .onAppear { LanguageStore.shared.refresh() }
        .task { await model.load() }
    }

    private var header: some View {
        ZStack {
            Text(L.share.sendToHeya).font(.geist(17, .semibold))
            HStack {
                Button(L.common.cancel) { model.cancel() }
                    .font(.geist(16))
                    .foregroundStyle(Palette.ink2)
                    .disabled(model.phase == .sending || model.phase == .sent)
                Spacer()
            }
        }
        .padding(.horizontal, 16)
        .frame(height: 52)
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .loading:
            Spacer()
            Spinner()
            Spacer()
        case .editing, .sending:
            editor
        case .sent:
            notice(symbol: "checkmark", tint: Palette.online, title: L.share.sentToHeya, detail: L.share.closingSoon)
        case .failed:
            VStack(spacing: 10) {
                notice(symbol: "exclamationmark", tint: Palette.danger, title: L.share.notSent, detail: model.failure?.value ?? L.share.sendFailed)
                Button(L.common.retry) { model.send() }.buttonStyle(PrimaryButtonStyle())
                Button(L.common.cancel) { model.cancel() }.buttonStyle(OutlineButtonStyle())
            }
            .padding(16)
        case let .notPaired(missing):
            VStack(spacing: 10) {
                notice(symbol: "lock", tint: Palette.ink2, title: L.share.notConnected, detail: missing.advice)
                Button(L.share.send) {}.buttonStyle(PrimaryButtonStyle(enabled: false)).disabled(true)
            }
            .padding(16)
        }
    }

    private func notice(symbol: String, tint: Color, title: String, detail: String) -> some View {
        VStack(spacing: 10) {
            Spacer()
            Image(systemName: symbol)
                .font(.system(size: 30, weight: .semibold))
                .foregroundStyle(tint)
            Text(title).font(.geist(18, .semibold)).foregroundStyle(Palette.inkStrong)
            Text(detail).foregroundStyle(Palette.ink2).multilineTextAlignment(.center)
            Spacer()
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    private var editor: some View {
        VStack(spacing: 12) {
            if model.images.isEmpty {
                Spacer(minLength: 0)
            } else {
                MarkupCanvas(image: $model.images[min(model.selected, model.images.count - 1)])
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .onTapGesture { typing = false }
                tools
            }
            if model.skipped > 0 {
                Text(L.share.skippedItems(model.skipped, ImagePrep.maxCount))
                    .font(.geist(13)).foregroundStyle(Palette.ink2)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            TextField(L.share.optionalMessage, text: $model.text, axis: .vertical)
                .lineLimit(1...6)
                .focused($typing)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).fill(Palette.card))
                .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.buttonLine, lineWidth: 1))
            if model.images.isEmpty { Spacer(minLength: 0) }
            Button {
                typing = false
                model.send()
            } label: {
                if model.phase == .sending { Spinner() } else { Text(L.share.send) }
            }
            .buttonStyle(PrimaryButtonStyle(enabled: model.canSend))
            .disabled(!model.canSend)
        }
        .padding(16)
        .disabled(model.phase == .sending)
    }

    private var tools: some View {
        HStack(spacing: 8) {
            if model.images.count > 1 {
                ForEach(model.images.indices, id: \.self) { index in
                    Button {
                        model.selected = index
                    } label: {
                        Image(decorative: model.images[index].image, scale: 1)
                            .resizable().scaledToFill()
                            .frame(width: 40, height: 40)
                            .clipShape(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous)
                                .strokeBorder(index == model.selected ? Palette.accent : Palette.line,
                                              lineWidth: index == model.selected ? 2 : 1))
                    }
                    .accessibilityLabel(L.share.imageNumber(index + 1))
                }
            }
            Spacer()
            Button(L.share.undo) { model.undo() }
                .buttonStyle(CardButtonStyle(compact: true))
                .disabled(model.images[model.selected].strokes.isEmpty)
            Button(L.share.clear) { model.clear() }
                .buttonStyle(CardButtonStyle(compact: true))
                .disabled(model.images[model.selected].strokes.isEmpty)
        }
    }
}

/// The selected picture, fitted into the space, with a red pen: a finger drag draws one stroke.
struct MarkupCanvas: View {
    @Binding var image: MarkedImage
    @State private var current: [CGPoint] = []

    var body: some View {
        GeometryReader { proxy in
            let size = fitted(in: proxy.size)
            let pen = max(size.width, size.height) * MarkedImage.penWidth
            Image(decorative: image.image, scale: 1)
                .resizable()
                .frame(width: size.width, height: size.height)
                .overlay {
                    Canvas { context, _ in
                        for stroke in image.strokes + [current] where !stroke.isEmpty {
                            var path = Path()
                            path.addLines(stroke.map { CGPoint(x: $0.x * size.width, y: $0.y * size.height) })
                            if stroke.count == 1 { path.addLine(to: CGPoint(x: stroke[0].x * size.width, y: stroke[0].y * size.height)) }
                            context.stroke(path, with: .color(Color(uiColor: MarkedImage.pen)),
                                           style: StrokeStyle(lineWidth: pen, lineCap: .round, lineJoin: .round))
                        }
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { value in
                            current.append(CGPoint(x: min(max(value.location.x / size.width, 0), 1),
                                                   y: min(max(value.location.y / size.height, 0), 1)))
                        }
                        .onEnded { _ in
                            if !current.isEmpty { image.strokes.append(current) }
                            current = []
                        }
                )
                .frame(width: proxy.size.width, height: proxy.size.height)
                .accessibilityLabel(L.share.annotationHint)
        }
    }

    private func fitted(in space: CGSize) -> CGSize {
        guard space.width > 0, space.height > 0 else { return .zero }
        let width = min(space.width, space.height * image.aspect)
        return CGSize(width: width, height: width / image.aspect)
    }
}
