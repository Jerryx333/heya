import SwiftUI

/// Device-signed controls for the currently connected computer; never sent as chat commands.
struct SwitchesSettingsView: View {
    let client: APIClient
    @State private var value: SettingsSwitches?
    @State private var busy = false
    @State private var failed = false

    var body: some View {
        Section {
            row(.handsoff, title: L.switches.handsoff, note: L.switches.handsoffNote, on: value?.handsoff ?? false)
            row(.privacyMask, title: L.switches.privacy, note: L.switches.privacyNote, on: value?.privacyMask ?? false)
            row(.autopilotDefault, title: L.switches.autopilotDefault, note: L.switches.autopilotDefaultNote, on: value?.autopilotDefault ?? false)
            if busy { ProgressView() }
            if failed {
                Text(L.switches.failed).foregroundStyle(Palette.danger)
                Button(L.common.retry) { Task { await load() } }.disabled(busy)
            }
        } header: {
            Text(L.switches.title).font(.geist(13)).foregroundStyle(Palette.ink2).textCase(nil)
        } footer: {
            Text(L.switches.machine(value?.machine ?? "")).font(.geist(12)).foregroundStyle(Palette.ink2)
        }
        .listRowBackground(Palette.card)
        .task { await load() }
    }
    private func row(_ key: SettingsSwitchKey, title: String, note: String, on: Bool) -> some View {
        Toggle(isOn: Binding(get: { on }, set: { next in Task { await save(key, on: next) } })) {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.geist(16)).foregroundStyle(Palette.ink)
                Text(note).font(.geist(12)).foregroundStyle(Palette.ink2)
            }
        }.disabled(busy || value == nil || failed).frame(minHeight: 44)
    }
    @MainActor private func load() async {
        guard !busy else { return }
        busy = true; failed = false
        defer { busy = false }
        do { value = try await client.settingsSwitches() } catch { failed = true }
    }
    @MainActor private func save(_ key: SettingsSwitchKey, on: Bool) async {
        guard !busy, value != nil, !failed else { return }
        busy = true
        defer { busy = false }
        do { value = try await client.saveSettingsSwitch(key, on: on) } catch { failed = true }
    }
}
