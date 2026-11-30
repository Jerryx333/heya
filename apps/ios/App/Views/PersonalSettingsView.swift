import SwiftUI

struct PersonalSettingsView: View {
    let client: APIClient
    @State private var name = ""
    @State private var habits = ""
    @State private var loaded = false
    @State private var habitsLoaded = false
    @State private var habitsInvalid = false
    @State private var habitsFailure = ""
    @State private var busy = false
    @State private var failure = ""
    @State private var base = ""
    @State private var managed = false
    @State private var saved: PersonalSaveResult?

    var body: some View {
        List {
            Section {
                TextField(L.personal.nameHint, text: $name)
                    .accessibilityLabel(L.personal.name)
                    .disabled(busy || !loaded || managed)
                if managed { Text(L.personal.managed).foregroundStyle(Palette.ink2) }
                Button(L.personal.saveName) { Task { await save(habits: false) } }
                    .disabled(busy || !loaded || managed)
            } header: { Text(L.personal.name).textCase(nil) }
            .listRowBackground(Palette.card)
            Section {
                TextEditor(text: $habits).frame(minHeight: 180)
                    .accessibilityLabel(L.personal.habits)
                    .disabled(busy || !habitsLoaded)
                Text(L.personal.count(habits.unicodeScalars.count)).foregroundStyle(habits.unicodeScalars.count > 4000 ? Palette.danger : Palette.ink2)
                if habits.unicodeScalars.count > 4000 { Text(L.personal.tooLong).foregroundStyle(Palette.danger) }
                Button(L.personal.saveHabits) { Task { await save(habits: true) } }
                    .disabled(busy || !habitsLoaded || habits.unicodeScalars.count > 4000)
                if habitsInvalid {
                    Text(L.personal.invalid).foregroundStyle(Palette.danger)
                    Button(L.personal.reset) { Task { await resetHabits() } }.disabled(busy)
                } else if !habitsFailure.isEmpty {
                    Text(L.personal.loadFailed).foregroundStyle(Palette.danger)
                    Button(L.common.retry) { Task { await loadHabits() } }.disabled(busy)
                }
            } header: { Text(L.personal.habits).textCase(nil) }
              footer: { SettingsFooter(text: L.personal.safety) }
            .listRowBackground(Palette.card)
            if busy { ProgressView() }
            if !failure.isEmpty {
                Text(failureText).foregroundStyle(Palette.danger)
                if !loaded { Button(L.common.retry) { Task { await load() } }.disabled(busy) }
            }
            if let saved {
                Text(saved.message).foregroundStyle(Palette.ink2)
            }
        }
        .font(.geist(16)).foregroundStyle(Palette.ink)
        .scrollContentBackground(.hidden).background(Palette.ground)
        .navigationTitle(L.personal.title).navigationBarTitleDisplayMode(.inline)
        .task { await load() }
    }
    private var failureText: String {
        switch failure {
        case "habits-changed": return L.personal.changed
        case "habits-invalid": return L.personal.invalid
        case "habits-busy": return L.personal.busy
        case "call-name-managed": return L.personal.managed
        case "call-name-too-long": return L.personal.nameLong
        case "call-name-invalid": return L.personal.nameInvalid
        case "call-name-reserved": return L.personal.nameReserved
        case "load": return L.personal.loadFailed
        default: return L.personal.saveFailed
        }
    }
    private func load() async {
        guard !busy else { return }
        busy = true; failure = ""
        defer { busy = false }
        do {
            let n = try await client.personalName()
            name = n.callName; managed = n.callNameManaged; loaded = true
        } catch { failure = (error as? APIError)?.code ?? "load" }
        await loadHabits()
    }
    private func loadHabits() async {
        do {
            let h = try await client.personalHabits()
            habits = h.text; base = h.base; habitsLoaded = true
            habitsInvalid = false; habitsFailure = ""
        } catch {
            habitsFailure = (error as? APIError)?.code ?? "load"
            habitsInvalid = habitsFailure == "habits-invalid"
        }
    }
    private func resetHabits() async {
        guard !busy && habitsInvalid else { return }
        busy = true
        defer { busy = false }
        do {
            applySaved(try await client.savePersonal(habits: true, value: "", base: "", reset: true))
        } catch { failure = (error as? APIError)?.code ?? "save" }
    }

    private func save(habits savingHabits: Bool) async {
        guard !busy && (savingHabits ? habitsLoaded : loaded) else { return }
        busy = true; failure = ""; saved = nil
        defer { busy = false }
        do {
            applySaved(try await client.savePersonal(habits: savingHabits, value: savingHabits ? habits : name.trimmingCharacters(in: .whitespacesAndNewlines), base: base))
        } catch {
            failure = (error as? APIError)?.code ?? "save"
            if (error as? APIError)?.status == 409 {
                do { base = try await client.personalHabits().base }
                catch { /* Keep the draft and old base when the refresh fails. */ }
                failure = "habits-changed"
            }
        }
    }

    private func applySaved(_ result: PersonalSaveResult) {
        switch result {
        case .habits(let current):
            habits = current.text; base = current.base; habitsLoaded = true
            habitsInvalid = false; habitsFailure = ""
        case .name(let current):
            name = current.callName; managed = current.callNameManaged
        }
        failure = ""; saved = result
    }
}
