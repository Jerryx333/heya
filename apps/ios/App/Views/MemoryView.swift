import SwiftUI

struct MemoryView: View {
    let client: APIClient
    @State private var query = ""
    @State private var archived = false
    @State private var cards: [MemoryCard] = []
    @State private var messageText: DeferredText?
    private var message: String? { messageText?.value }
    @State private var revision = 0

    var body: some View {
        VStack(spacing: 0) {
            Picker(L.memory.title, selection: $archived) {
                Text(L.memory.title).tag(false)
                Text(L.memory.archived).tag(true)
            }.pickerStyle(.segmented).padding()
            if !archived {
                TextField(L.memory.search, text: $query).textFieldStyle(.roundedBorder).padding(.horizontal).padding(.bottom, 10)
            }
            List {
                if let message { Text(message).foregroundStyle(Palette.danger) }
                if cards.isEmpty && message == nil { Text(L.memory.empty).foregroundStyle(Palette.ink2) }
                ForEach(cards) { card in
                    if archived {
                        VStack(alignment: .leading, spacing: 10) {
                            summary(card)
                            HStack {
                                Text(L.memory.remainingDays(card.remainingDays())).font(.geistMono(12)).foregroundStyle(Palette.ink2)
                                Spacer()
                                Button(L.memory.restore) { Task { await mutate(card, restore: true) } }
                                    .buttonStyle(.borderless).foregroundStyle(Palette.onAccent)
                            }
                        }.listRowBackground(Palette.card)
                    } else {
                        NavigationLink {
                            MemoryEditor(client: client, card: card) { revision += 1 }.pushedPage()
                        } label: { summary(card) }
                        .listRowBackground(Palette.card)
                        .swipeActions {
                            Button(L.common.delete, role: .destructive) { Task { await mutate(card, restore: false) } }
                                .tint(Palette.ink2)
                        }
                    }
                }
            }.scrollContentBackground(.hidden)
        }
        .font(.geist(16)).background(Palette.ground)
        .navigationTitle(L.memory.title).navigationBarTitleDisplayMode(.inline)
        .task(id: "\(archived)-\(query)-\(revision)") {
            if !archived && !query.isEmpty {
                do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
            }
            await fetch()
        }
        .refreshable { await fetch() }
    }

    private func summary(_ card: MemoryCard) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(card.subject).foregroundStyle(Palette.ink)
            Text(card.content).lineLimit(2).font(.geist(14)).foregroundStyle(Palette.ink2)
            Text(card.kindLabel).font(.geist(12)).foregroundStyle(Palette.ink2)
        }.padding(.vertical, 4)
    }

    private func fetch() async {
        do {
            let result = try await client.memory(q: archived ? "" : query, archived: archived)
            try Task.checkCancellation()
            cards = result; messageText = nil
        } catch is CancellationError {} catch { messageText = DeferredText((error as? APIError)?.userMessage ?? L.memory.loadFailed) }
    }

    private func mutate(_ card: MemoryCard, restore: Bool) async {
        do {
            if restore { _ = try await client.restoreMemory(id: card.id) }
            else { _ = try await client.archiveMemory(id: card.id) }
            revision += 1
        } catch let error as APIError {
            messageText = DeferredText(error.status == 404 ? L.memory.gone : error.userMessage)
            if error.status == 404 { cards.removeAll { $0.id == card.id } }
        } catch { messageText = DeferredText(L.memory.actionFailed) }
    }
}

struct MemoryEditor: View {
    let client: APIClient
    let card: MemoryCard
    let onSaved: () -> Void
    @State private var kind: String
    @State private var subject: String
    @State private var content: String
    @State private var when: String
    @State private var messageText: DeferredText?
    private var message: String? { messageText?.value }
    @State private var saving = false
    @Environment(\.dismiss) private var dismiss

    init(client: APIClient, card: MemoryCard, onSaved: @escaping () -> Void) {
        self.client = client; self.card = card; self.onSaved = onSaved
        _kind = State(initialValue: card.kind); _subject = State(initialValue: card.subject)
        _content = State(initialValue: card.content); _when = State(initialValue: card.when ?? "")
    }

    var body: some View {
        Form {
            Section {
                Picker(L.status.kind, selection: $kind) {
                    Text(L.api.preference).tag("preference"); Text(L.api.fact).tag("fact"); Text(L.api.event).tag("event")
                    if !["preference", "fact", "event"].contains(kind) { Text(L.api.unknownKind).tag(kind) }
                }
                TextField(L.memory.subject, text: $subject)
                TextField(L.memory.content, text: $content, axis: .vertical).lineLimit(3...12)
                TextField(L.memory.when, text: $when, axis: .vertical).lineLimit(1...3)
            }.listRowBackground(Palette.card)
            if let message { Text(message).foregroundStyle(Palette.danger).listRowBackground(Palette.card) }
        }
        .font(.geist(16)).scrollContentBackground(.hidden).background(Palette.ground)
        .navigationTitle(L.memory.edit).navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(saving ? L.memory.saving : L.common.save) { Task { await save() } }.disabled(saving).tint(Palette.online)
            }
        }
    }

    private func save() async {
        saving = true
        defer { saving = false }
        do {
            _ = try await client.editMemory(id: card.id, patch: MemoryPatch(kind: kind, subject: subject, content: content, when: when))
            onSaved(); dismiss()
        } catch let error as APIError {
            switch (error.status, error.code) {
            case (400, "invalid"): messageText = DeferredText(L.memory.invalid)
            case (404, _): messageText = DeferredText(L.memory.gone)
            case (409, "archived"): messageText = DeferredText(L.memory.isArchived)
            default: messageText = DeferredText(error.userMessage)
            }
        } catch { messageText = DeferredText(L.memory.saveFailed) }
    }
}
