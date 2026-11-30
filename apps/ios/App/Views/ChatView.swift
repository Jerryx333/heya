import PhotosUI
import SwiftUI

struct ChatView: View {
    let chat: ChatModel

    /// The box's words, kept when the page goes and when the App does: see `Drafts`.
    private var draft: String {
        get { chat.drafts.chat }
        nonmutating set { chat.drafts.chat = newValue }
    }
    @State private var showSeats = false
    @State private var finding = false
    @State private var atBottom = true
    /// The card lit after a jump; cleared after 1.8 s, so it lights only once.
    @State private var lit: JumpRequest?
    /// Until then, new content keeps the chat at the bottom even if the bottom marker left the screen for a moment:
    /// a new row settles its height after its first layout, and the pending bar can push in at the top in the same
    /// update.
    @State private var followUntil = Date.distantPast
    /// The spinner above the oldest loaded message is on screen: time for the page before.
    @State private var topVisible = false
    @State private var loadingOlder = false
    /// The pictures open full screen.
    @State private var viewing: PictureViewing?
    /// The list's height, and when the end of the chat last went out of sight: a list that gets shorter (the
    /// keyboard, picked pictures, a longer draft) keeps the end in view if it was.
    @State private var listHeight: CGFloat = 0
    @State private var bottomLeftAt = Date.distantPast
    /// Off once the owner has dragged up to read (as on a task); back on near the end.
    @State private var nearEnd = true
    @State private var jumpTick = 0
    @FocusState private var composerFocused: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// Reading back with nothing written: the send key becomes ↓ to the latest.
    private var reading: Bool {
        !nearEnd && !composerFocused && draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && chat.draftImages.isEmpty
    }

    var body: some View {
        column
            .sheet(isPresented: Binding(get: { chat.inbox != nil }, set: { if !$0 { chat.closeInbox() } })) {
                PendingSheet(chat: chat, onClose: { chat.closeInbox() }) { eventId in
                    chat.closeInbox()
                    chat.requestJump(to: eventId)
                }
            }
            .background(Palette.ground.ignoresSafeArea())
            .onChange(of: chat.showChatTick) {
                // A link from a reminder: the chat comes to the front.
                viewing = nil
            }
            .fullScreenCover(item: $viewing) { viewing in
                PictureViewer(viewing: viewing, cache: chat.attachments) { self.viewing = nil }
            }
            .task { await chat.seats.load() }
            .sheet(isPresented: $showSeats) { MainSeatSheet(chat: chat) }
            .sheet(isPresented: $finding) { FindSheet(chat: chat, place: .chat) { chat.openFind($0) } }
            .navigationTitle(L.find.fullHistory).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { composerFocused = false; finding = true } label: {
                        Image(systemName: "magnifyingglass").font(.geist(15)).foregroundStyle(Palette.ink)
                    }
                    .accessibilityLabel(L.find.searchConversation)
                }
                if !chat.seats.seats.isEmpty {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { composerFocused = false; showSeats = true } label: {
                            Text(verbatim: chat.seats.main?.label ?? L.seats.defaultValue).font(.geist(13)).foregroundStyle(Palette.ink2)
                        }
                        .accessibilityLabel(L.chat.mainSeat)
                    }
                }
            }
    }

    private var column: some View {
        let rows = chat.rows
        return VStack(spacing: 0) {
            Rectangle().fill(Palette.line).frame(height: 1)
            if chat.pendingCount > 0 {
                PendingBar(count: chat.pendingCount) {
                    // The keyboard would cover half of the list.
                    composerFocused = false
                    chat.openInbox()
                }
                    .padding(.horizontal, 16)
                    .padding(.top, 8)
                    .padding(.bottom, 2)
                    .transition(reduceMotion ? .identity : .opacity)
            }
            ScrollViewReader { proxy in
                list(rows: rows, proxy: proxy)
                .modifier(ReadingFold(folded: !nearEnd) { near in
                    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { nearEnd = near }
                })
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                    let shorter = height < listHeight - 0.5
                    listHeight = height
                    guard shorter, atBottom || Date().timeIntervalSince(bottomLeftAt) < 0.3 else { return }
                    // After this layout pass: a scroll asked for during it is dropped.
                    Task { @MainActor in follow(proxy, animated: false) }
                }
                .defaultScrollAnchor(.bottom)
                .scrollDismissesKeyboard(.interactively)
                // A tap in the chat puts the keyboard away, as on New task; alongside the rows' own taps.
                .simultaneousGesture(TapGesture().onEnded { composerFocused = false })
                .overlay { emptyState(rows: rows) }
                .onChange(of: chat.appendTick) {
                    // New rows at the bottom: follow them if the reader was already there (or just sent one).
                    guard atBottom || composerFocused || Date() < followUntil else { return }
                    follow(proxy, animated: true)
                }
                .onChange(of: chat.progressTick) {
                    // The status line under the chat grew or changed: keep it in view if the reader is at the bottom.
                    guard atBottom || Date() < followUntil else { return }
                    follow(proxy, animated: false)
                }
                .onChange(of: jumpTick) { follow(proxy, animated: true) }
                .onChange(of: chat.jumpRequest) { _, target in
                    guard let target else { return }
                    Task { await go(to: target, proxy: proxy) }
                }
                .onChange(of: rows.isEmpty) { _, empty in
                    if !empty { proxy.scrollTo(Self.bottomID, anchor: .bottom) }
                }
                .onChange(of: composerFocused) { _, focused in
                    guard focused else { return }
                    Task {
                        try? await Task.sleep(nanoseconds: 300_000_000) // after the keyboard is up
                        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) {
                            proxy.scrollTo(Self.bottomID, anchor: .bottom)
                        }
                    }
                }
            }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: chat.appendTick)
            Composer(draft: Bindable(chat.drafts).chat, focused: $composerFocused, images: chat.draftImages,
                     canSend: chat.canSend(draft), imageNote: chat.imageError,
                     toLatest: reading ? { jumpTick += 1 } : nil,
                     addImage: { chat.addDraftImage($0) }, removeImage: { chat.removeDraftImage($0) }) { text in
                if chat.send(text) { draft = "" }
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: chat.pendingCount > 0)
        // 要事's 回复: the entry quoted at the top of the box, over what was there.
        .onAppear(perform: takeHandoff)
        .onChange(of: chat.handoff) { takeHandoff() }
    }

    private func takeHandoff() {
        guard case let .chat(text)? = chat.takeHandoff({ if case .chat = $0 { true } else { false } }) else { return }
        let rest = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        draft = text + rest
        Task { composerFocused = true }
    }

    /// heya stops this round and the words come back to the box; with something already in the box, it stays.
    private func edit(_ text: String) {
        guard draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        if chat.progress?.phase.isRunning == true { chat.stopRound() }
        draft = text
        // After the tap that asked for it, which also puts the keyboard away.
        Task { composerFocused = true }
    }

    private static let bottomID = "bottom"
    private static let progressID = "progress"

    /// A `List`, so only the rows on screen exist: with 2000 messages in the simulator the first screen settled in
    /// about half a second and memory stayed under 50 MB while scrolling, where a plain stack of every row took about
    /// 2 s and over 600 MB. (A lazy stack is out: its height estimates sent the layout into a loop on iOS 26.) Rows
    /// keep their own look; the list adds no separators, insets or backgrounds.
    private func list(rows: [ChatRow], proxy: ScrollViewProxy) -> some View {
        List {
            Group {
                top(rows: rows, proxy: proxy)
                let lastOwner = rows.last { $0.isOwnerMessage }?.id
                ForEach(rows) { row in
                    ChatRowView(row: row, chat: chat, ring: lit?.rowId == row.id ? lit?.token : nil,
                                onOpenPictures: { viewing = $0 },
                                onEdit: row.id == lastOwner ? { edit($0) } : nil)
                }
                ProgressFooter(chat: chat)
                    .id(Self.progressID)
                // Within 12 points of the end counts as being at the bottom.
                Color.clear
                    .frame(height: 12)
                    .id(Self.bottomID)
                    .onAppear { atBottom = true }
                    .onDisappear {
                        atBottom = false
                        bottomLeftAt = Date()
                    }
                    .accessibilityHidden(true)
            }
            .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .environment(\.defaultMinListRowHeight, 0)
        .contentMargins(.top, 8, for: .scrollContent)
    }

    /// The page before the oldest loaded message, keeping the message that was on top where it was; again while
    /// the top is still in sight (a short page). A failed page waits until the top comes back into view.
    private func loadOlder(_ proxy: ScrollViewProxy) {
        guard !loadingOlder else { return }
        loadingOlder = true
        Task { @MainActor in
            let oldest = chat.timeline.oldestLoadedId
            let anchor = chat.rows.first { !$0.isDay }?.id
            await chat.loadOlder()
            if let anchor { proxy.scrollTo(anchor, anchor: .top) }
            try? await Task.sleep(nanoseconds: 150_000_000) // let the new rows lay out
            loadingOlder = false
            if topVisible, chat.timeline.hasOlder, chat.timeline.oldestLoadedId != oldest { loadOlder(proxy) }
        }
    }

    /// To the bottom now, and once more after the new rows and the bar above have been laid out.
    private func follow(_ proxy: ScrollViewProxy, animated: Bool) {
        followUntil = Date().addingTimeInterval(0.8)
        withAnimation(animated && !reduceMotion ? .easeOut(duration: 0.25) : nil) {
            proxy.scrollTo(Self.bottomID, anchor: .bottom)
        }
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 350_000_000)
            guard !atBottom else { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) {
                proxy.scrollTo(Self.bottomID, anchor: .bottom)
            }
        }
    }

    /// After the list (or a sheet) has slid away: load older pages if the card is not loaded yet, scroll to it, light
    /// it once.
    private func go(to target: JumpRequest, proxy: ScrollViewProxy) async {
        try? await Task.sleep(nanoseconds: 320_000_000)
        guard await chat.ensureLoaded(target.eventId) else { return }
        try? await Task.sleep(nanoseconds: 50_000_000) // let the loaded rows lay out
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.3)) {
            proxy.scrollTo(target.rowId, anchor: .center)
        }
        lit = target
        try? await Task.sleep(nanoseconds: 1_800_000_000)
        if lit == target { lit = nil }
    }

    /// At the top: a spinner that fetches the previous page when scrolled into view.
    @ViewBuilder
    private func top(rows: [ChatRow], proxy: ScrollViewProxy) -> some View {
        if chat.timeline.hasOlder {
            ProgressView()
                .controlSize(.small)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                .onAppear {
                    topVisible = true
                    loadOlder(proxy)
                }
                .onDisappear { topVisible = false }
        } else if !rows.isEmpty {
            Text(L.chat.noEarlier)
                .font(.geist(12))
                .foregroundStyle(Palette.ink2)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
        }
    }

    @ViewBuilder
    private func emptyState(rows: [ChatRow]) -> some View {
        if rows.isEmpty {
            VStack(spacing: 8) {
                if let error = chat.loadError {
                    Text(verbatim: error)
                } else if chat.connection == .live {
                    Text(L.chat.emptyChat)
                } else {
                    ProgressView().controlSize(.small)
                    Text(L.chat.connecting)
                }
            }
            .font(.geist(14))
            .foregroundStyle(Palette.ink2)
            .multilineTextAlignment(.center)
            .padding(32)
        }
    }
}
