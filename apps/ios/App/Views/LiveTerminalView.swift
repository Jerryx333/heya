import SwiftUI
import UIKit

/// The toolbar button on a running task's page that opens its real terminal.
struct LiveTerminalButton: View {
    let client: APIClient
    let panel: TaskPanelModel
    @State private var open = false

    var body: some View {
        Button { open = true } label: {
            Image(systemName: "terminal").font(.geist(15)).foregroundStyle(Palette.ink)
        }
        .accessibilityLabel(L.terminal.openTaskTerminal)
        .fullScreenCover(isPresented: $open) { LiveTerminalView(client: client, panel: panel) }
    }
}

/// Watch by default; the box and the key row work while watching; 「接管」 sends the keyboard straight in.
struct LiveTerminalView: View {
    let panel: TaskPanelModel
    @State private var model: LiveTerminalModel
    @State private var draft = ""
    @State private var retry = 0
    @State private var confirmInterrupt = false
    @State private var typing = false
    @FocusState private var boxFocused: Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @ScaledMetric(relativeTo: .footnote) private var baseSize: CGFloat = 12

    init(client: APIClient, panel: TaskPanelModel) {
        self.panel = panel
        _model = State(initialValue: LiveTerminalModel(client: client, task: panel.id))
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            GeometryReader { geometry in
                screen(in: geometry.size)
                    .onAppear { remember(geometry.size) }
                    .onChange(of: geometry.size) { _, size in remember(size); Task { await resize(size) } }
            }
            if let message = model.message {
                HStack {
                    Text(message).font(.geist(14)).foregroundStyle(Palette.ink)
                    Spacer()
                    Button(L.terminal.reconnect) { retry += 1 }.foregroundStyle(Palette.ink)
                }.padding(.horizontal, 16).padding(.vertical, 8).background(Palette.card)
            }
            keyRow
            if model.mode == .watch { box } else { takeoverBar }
        }
        .background(Palette.ground.ignoresSafeArea())
        .onChange(of: model.mode) { _, mode in typing = mode == .control; if mode == .control { boxFocused = false } }
        .task(id: "\(scenePhase == .active)-\(model.mode == .control)-\(retry)") {
            // Background or a lock ends the stream; taking over ends with it.
            guard scenePhase == .active else { if model.mode == .control { model.setMode(.watch) }; return }
            await model.connect(control: model.mode == .control)
        }
        .confirmationDialog(L.terminal.confirmInterrupt, isPresented: $confirmInterrupt, titleVisibility: .visible) {
            Button(L.terminal.interrupt, role: .destructive) { Task { await model.keys(["ctrl+c"]) } }
            Button(L.common.cancel, role: .cancel) {}
        } message: { Text(L.terminal.interruptNote) }
    }

    private var header: some View {
        HStack(spacing: 12) {
            Button { dismiss() } label: { Image(systemName: "chevron.down").font(.geist(16)).foregroundStyle(Palette.ink) }
                .hitArea(width: 44, height: 44).accessibilityLabel(L.terminal.closeTerminal)
            VStack(alignment: .leading, spacing: 2) {
                Text(L.terminal.taskTitle(panel.id)).font(.geist(16, .semibold)).foregroundStyle(Palette.ink)
                Text(stateLine).font(.geist(12)).foregroundStyle(Palette.ink2)
            }
            Spacer()
            if model.mode == .watch {
                Button(L.terminal.takeControl) { model.setMode(.control) }.buttonStyle(OutlineButtonStyle()).frame(width: 76)
                    .disabled(!model.connected)
                    .accessibilityHint(L.terminal.controlHint)
            } else {
                Button(L.terminal.watchOnly) { model.setMode(.watch) }.buttonStyle(PrimaryButtonStyle()).frame(width: 104)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
        .background(Palette.nav)
    }

    private var stateLine: String {
        guard model.connected else { return model.message == nil ? L.terminal.connecting : L.terminal.notConnected }
        let level = model.mode == .control ? L.terminal.controlling : L.terminal.watching
        return model.blocked ? L.terminal.waitingChoice(level) : level
    }

    // MARK: Screen

    private func cell(_ size: CGFloat) -> CGSize {
        let font = UIFont(name: Typeface.faceName(.regular, mono: true), size: size) ?? .monospacedSystemFont(ofSize: size, weight: .regular)
        return CGSize(width: ("M" as NSString).size(withAttributes: [.font: font]).width, height: font.lineHeight)
    }
    /// Watching draws at the terminal's own grid, shrunk to fit the width down to a floor; taking over at the base size.
    private var fontSize: CGFloat {
        guard model.mode == .watch else { return baseSize }
        let width = lastSize.width - 16, unit = cell(10).width / 10
        return max(7, min(baseSize, width / max(1, CGFloat(model.emulator.cols) * unit)))
    }
    @State private var lastSize = CGSize(width: 390, height: 600)
    private func remember(_ size: CGSize) {
        lastSize = size
        let unit = cell(baseSize)
        model.phoneGrid = (max(20, min(400, Int((size.width - 16) / unit.width))), max(5, min(200, Int((size.height - 8) / unit.height))))
    }
    private func resize(_ size: CGSize) async {
        guard model.mode == .control else { return }
        await model.resizeControl(cols: model.phoneGrid.cols, rows: model.phoneGrid.rows)
    }

    private func screen(in size: CGSize) -> some View {
        let _ = model.version
        let emulator = model.emulator, lines = emulator.lines, size = fontSize
        let cursorRow = (emulator.usingAlternate ? 0 : emulator.scrollback.count) + emulator.cursorY
        return ScrollView([.vertical, .horizontal]) {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(lines.indices, id: \.self) { index in
                    Text(TerminalText.line(lines[index], cursor: emulator.cursorVisible && index == cursorRow ? emulator.cursorX : nil))
                        .font(.custom(Typeface.faceName(.regular, mono: true), fixedSize: size))
                        .lineLimit(1).fixedSize()
                        .id(index)
                }
            }
            .padding(8)
            .textSelection(.enabled)
        }
        .defaultScrollAnchor(.bottomLeading)
        .background(Palette.card2)
        .overlay { if model.mode == .control { KeyCatcher(active: typing) { model.type($0) }.frame(width: 1, height: 1).opacity(0.01) } }
        .accessibilityLabel(L.terminal.output)
    }

    // MARK: Input

    private var keyRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                key("Esc", "esc", L.terminal.escapeKey) // l10n:content 实体键帽名和终端协议
                key("Tab", "tab", L.terminal.tabKey) // l10n:content 实体键帽名和终端协议
                key("↑", "up", L.terminal.upArrow)
                key("↓", "down", L.terminal.downArrow)
                key("Enter", "enter", L.terminal.enterKey) // l10n:content 实体键帽名和终端协议
                ForEach(["1", "2", "3"], id: \.self) { key($0, $0, L.terminal.option($0)) }
                Menu {
                    Button(L.terminal.left) { Task { await model.keys(["left"]) } }
                    Button(L.terminal.right) { Task { await model.keys(["right"]) } }
                    Button("Shift+Tab") { Task { await model.keys(["shift+tab"]) } } // l10n:content 键盘按键名和终端协议
                    Button("y") { Task { await model.keys(["y"]) } }
                    Button("n") { Task { await model.keys(["n"]) } }
                    Button(L.terminal.interruptMenu, role: .destructive) { confirmInterrupt = true }
                } label: {
                    Image(systemName: "ellipsis").font(.geist(15)).foregroundStyle(Palette.ink).frame(width: 44, height: 36)
                        .background(Palette.card, in: RoundedRectangle(cornerRadius: 6)).overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Palette.buttonLine))
                }.accessibilityLabel(L.terminal.moreKeys)
            }.padding(.horizontal, 12).padding(.vertical, 6)
        }
        .disabled(!model.connected)
        .background(Palette.nav)
    }

    private func key(_ title: String, _ name: String, _ label: String) -> some View {
        Button { Task { await model.keys([name]) } } label: {
            Text(title).font(.geistMono(14)).foregroundStyle(Palette.ink).frame(minWidth: 44, minHeight: 36).padding(.horizontal, 4)
                .background(Palette.card, in: RoundedRectangle(cornerRadius: 6)).overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Palette.buttonLine))
        }.accessibilityLabel(label)
    }

    /// The task's own message box, or (while the program waits on a choice) a line filled in without Enter.
    private var box: some View {
        HStack(spacing: 8) {
            TextField(model.blocked ? L.terminal.fillPlaceholder : L.terminal.messagePlaceholder, text: $draft, axis: .vertical)
                .lineLimit(1...4).font(.geist(16)).focused($boxFocused)
                .padding(.horizontal, 12).padding(.vertical, 8)
                .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.line2))
            Button {
                let text = draft
                Task {
                    let done = model.blocked ? await model.paste(text) : await panel.send(text, source: .composer)
                    if done { draft = "" }
                }
            } label: {
                Image(systemName: model.blocked ? "text.insert" : "arrow.up").font(.geist(16, .semibold)).foregroundStyle(Palette.onAccent)
                    .frame(width: 36, height: 36).background(Circle().fill(Palette.accent))
            }
            .hitArea(width: 44, height: 44)
            .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || panel.busy)
            .accessibilityLabel(model.blocked ? L.terminal.fillIn : L.chat.send)
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(Palette.nav)
    }

    private var takeoverBar: some View {
        HStack {
            Image(systemName: "keyboard").accessibilityHidden(true)
            Text(L.terminal.controlNote).font(.geist(13))
            Spacer()
            Button(typing ? L.terminal.hideKeyboard : L.terminal.keyboard) { typing.toggle() }.foregroundStyle(Palette.ink)
        }
        .foregroundStyle(Palette.ink2)
        .padding(.horizontal, 16).padding(.vertical, 10)
        .background(Palette.nav)
    }
}

/// Cells to an attributed line: runs of one style, the cursor drawn as inverse.
enum TerminalText {
    static func line(_ row: [TermCell], cursor: Int?) -> AttributedString {
        var out = AttributedString()
        var run = "", runStyle: TermStyle?
        func flush() {
            guard let style = runStyle, !run.isEmpty else { return }
            var part = AttributedString(run)
            let inverse = style.inverse
            let fg = color(style.fg, bold: style.bold) ?? Palette.ink, bg = color(style.bg, bold: false)
            part.foregroundColor = inverse ? (bg ?? Palette.card2) : (style.dim ? Palette.ink2 : fg)
            if inverse { part.backgroundColor = fg } else if let bg { part.backgroundColor = bg }
            if style.underline { part.underlineStyle = .single }
            out += part; run = ""
        }
        for (x, cell) in row.enumerated() where !cell.continuation {
            var style = cell.style
            if x == cursor { style.inverse.toggle() }
            if style != runStyle { flush(); runStyle = style }
            run += cell.text.isEmpty ? " " : cell.text
        }
        flush()
        return out
    }

    /// The 16 colours, kept quiet (the owner's eyes: apps/ios/AGENTS.md「视觉」); 256-colour and RGB as given.
    private static let base: [UInt32] = [0x2B2B2B, 0xB0544A, 0x5E8A5A, 0x9C7B3C, 0x4F6F96, 0x86608E, 0x4F8A8A, 0xBDBDBD,
                                          0x6B6B6B, 0xC56B60, 0x74A06F, 0xB59353, 0x6A88AE, 0x9E78A6, 0x66A2A2, 0xE6E6E6]
    static func color(_ color: TermColor?, bold: Bool) -> Color? {
        guard let color else { return nil }
        switch color.kind {
        case let .index(i):
            if i < 16 { return hex(base[Int(bold && i < 8 ? i + 8 : i)]) }
            if i < 232 {
                let n = Int(i) - 16, steps: [Double] = [0, 95, 135, 175, 215, 255]
                return Color(red: steps[n / 36] / 255, green: steps[(n / 6) % 6] / 255, blue: steps[n % 6] / 255)
            }
            let level = Double(8 + (Int(i) - 232) * 10) / 255
            return Color(red: level, green: level, blue: level)
        case let .rgb(r, g, b): return Color(red: Double(r) / 255, green: Double(g) / 255, blue: Double(b) / 255)
        }
    }
    private static func hex(_ value: UInt32) -> Color {
        Color(red: Double((value >> 16) & 0xFF) / 255, green: Double((value >> 8) & 0xFF) / 255, blue: Double(value & 0xFF) / 255)
    }
}

/// An invisible view that takes the keyboard while taking over and turns keys into terminal bytes.
struct KeyCatcher: UIViewRepresentable {
    let active: Bool
    let send: (Data) -> Void

    func makeUIView(context: Context) -> CatcherView { let view = CatcherView(); view.send = send; return view }
    func updateUIView(_ view: CatcherView, context: Context) {
        view.send = send
        DispatchQueue.main.async {
            if active, !view.isFirstResponder { view.becomeFirstResponder() } else if !active, view.isFirstResponder { view.resignFirstResponder() }
        }
    }

    final class CatcherView: UIView, UIKeyInput {
        var send: (Data) -> Void = { _ in }
        override var canBecomeFirstResponder: Bool { true }
        var hasText: Bool { true }
        var autocorrectionType: UITextAutocorrectionType = .no
        var autocapitalizationType: UITextAutocapitalizationType = .none
        var spellCheckingType: UITextSpellCheckingType = .no
        var smartQuotesType: UITextSmartQuotesType = .no
        var smartDashesType: UITextSmartDashesType = .no
        var keyboardType: UIKeyboardType = .asciiCapable
        func insertText(_ text: String) { send(Data(text.replacingOccurrences(of: "\n", with: "\r").utf8)) }
        func deleteBackward() { send(Data([0x7F])) }
    }
}
