import SwiftUI

struct TerminalView: View {
    @State private var model: TerminalModel
    @State private var retry = 0
    @Environment(\.scenePhase) private var scenePhase
    init(client: APIClient, session: String) { _model = State(initialValue: TerminalModel(client: client, session: session)) }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                Text(verbatim: model.screen).font(.geistMono(13)).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(16)
            }
            // Resolve the initial offset and content-size changes during layout. SwiftUI
            // follows the bottom while pinned there and preserves a user's scroll upward.
            .defaultScrollAnchor(.bottom)
            if let message = model.message {
                HStack {
                    Text(message).font(.geist(14))
                    Spacer()
                    Button(L.terminal.reconnect) { retry += 1 }.foregroundStyle(Palette.onAccent)
                }.padding().background(Palette.card)
            } else if !model.connected { ProgressView().padding() }
        }
        .foregroundStyle(Palette.ink).background(Palette.ground)
        .navigationTitle(model.session == "main" ? L.terminal.mainChat : L.terminal.taskTerminal)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: "\(scenePhase)-\(retry)") {
            guard scenePhase == .active else { return }
            await model.connect()
        }
    }
}
