import SwiftUI

/// Settings, "状态": `GET /api/status` as labelled rows, worded like the Discord `/status`.
struct StatusView: View {
    let chat: ChatModel

    private enum Load {
        case loading
        case loaded(StatusReport, Date)
        case failed(DeferredText)
    }

    @State private var load: Load = .loading

    var body: some View {
        List {
            switch load {
            case .loading:
                HStack(spacing: 8) {
                    Spinner()
                    Text(L.status.loading).foregroundStyle(Palette.ink2)
                }
                .listRowBackground(Palette.card)
            case let .loaded(report, at):
                let sections = StatusFormat.sections(report)
                ForEach(Array(sections.enumerated()), id: \.offset) { _, section in
                    Section {
                        ForEach(Array(section.rows.enumerated()), id: \.offset) { _, row in
                            StatusRow(row: row)
                        }
                    } header: {
                        if let title = section.title { Text(verbatim: title).textCase(nil) }
                    }
                    .listRowBackground(Palette.card)
                }
                Section {
                } footer: {
                    Text(verbatim: L.status.loadedAt(Clock.time(at)))
                }
            case let .failed(message):
                Text(verbatim: message.value)
                    .foregroundStyle(Palette.danger)
                    .listRowBackground(Palette.card)
            }
        }
        .font(.geist(16))
        .scrollContentBackground(.hidden)
        .background(Palette.ground)
        .navigationTitle(L.status.state)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await fetch() }
        .task { await fetch() }
    }

    private func fetch() async {
        do {
            let report = try await chat.fetchStatus()
            load = .loaded(report, Date())
        } catch let error as APIError {
            load = .failed(DeferredText(error.status == 404 ? L.status.unsupported : error.userMessage))
        } catch {
            if !(error is CancellationError) { load = .failed(DeferredText(L.status.fetchFailed)) }
        }
    }
}

/// One status line: label on the left, value on the right; a context bar and a muted note below when given.
private struct StatusRow: View {
    let row: StatusFormat.Row

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            LabeledContent {
                HStack(spacing: 6) {
                    if let dot = row.dot {
                        Circle()
                            .fill(dot == .online ? Palette.online : Palette.ink3)
                            .frame(width: 7, height: 7)
                            .accessibilityHidden(true)
                    }
                    Text(verbatim: row.value)
                        .font(row.mono ? .geistMono(14) : .geist(15))
                        .foregroundStyle(Palette.ink)
                        .multilineTextAlignment(.trailing)
                        .textSelection(.enabled)
                }
            } label: {
                Text(verbatim: row.label).foregroundStyle(Palette.ink2)
            }
            if let meter = row.meter {
                ContextMeter(meter: meter)
            }
            if let note = row.note {
                Text(verbatim: note)
                    .font(.geist(12.5))
                    .foregroundStyle(Palette.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, row.meter != nil || row.note != nil ? 2 : 0)
    }
}

/// How full the context is: a 4pt bar in quiet ink on the second card color, with a hairline tick where heya
/// switches to a new session.
private struct ContextMeter: View {
    let meter: StatusFormat.Meter

    var body: some View {
        GeometryReader { proxy in
            let width = proxy.size.width
            ZStack(alignment: .leading) {
                Capsule().fill(Palette.card2)
                    .frame(height: 4)
                Capsule().fill(Palette.ink2.opacity(0.75))
                    .frame(width: max(4, width * meter.fraction), height: 4)
                if let mark = meter.mark {
                    Rectangle()
                        .fill(Palette.ink3)
                        .frame(width: 1.5, height: 10)
                        .offset(x: min(max(0, width * mark - 0.75), width - 1.5))
                }
            }
        }
        .frame(height: 10)
        .accessibilityElement()
        .accessibilityLabel(L.status.contextUsed(Int((meter.fraction * 100).rounded())))
    }
}
