import SwiftUI

struct DeviceSettingsView: View {
    let chat: ChatModel
    var cloud: CloudModel?
    @State private var loadErrorText: DeferredText?
    private var loadError: String? { loadErrorText?.value }
    @State private var loading = false

    var body: some View {
        List {
            Section {
                if let cloud {
                    NavigationLink { CloudAccountView(cloud: cloud).pushedPage() } label: {
                        LabeledContent(L.devices.accountTitle, value: cloud.session?.signInLabel ?? "")
                    }
                } else {
                    Text(L.devices.unconfigured).foregroundStyle(Palette.ink2)
                }
            }
            Section {
                if let cloud {
                    if loading { ProgressView(L.devices.loading) }
                    if let loadError {
                        Text(loadError).foregroundStyle(Palette.danger)
                        Button(L.common.retry) { Task { await load() } }
                    } else if cloud.devices.isEmpty && !loading {
                        Text(L.devices.empty).foregroundStyle(Palette.ink2)
                    }
                    ForEach(cloud.devices) { device in
                        LabeledContent {
                            if device.platform == "windows" { Text(L.cloud.windowsKind) }
                        } label: {
                            Label(device.isSelf ? L.cloud.thisDevice(device.name) : device.name, systemImage: SettingsPresentation.deviceIcon(kind: device.kind, name: device.name))
                        }
                    }
                    NavigationLink(L.devices.manage) { CloudAccountView(cloud: cloud).pushedPage() }
                }
            } header: { Text(L.devices.myDevices) }
            Section {
                LabeledContent(L.devices.currentHost, value: currentHost)
                SettingsFooter(text: L.devices.switchOnMac)
            } header: { Text(L.devices.hostSwitching) } footer: {
                SettingsFooter(text: L.devices.hostFooter)
            }
            Section {
                NavigationLink { StatusView(chat: chat).pushedPage() } label: {
                    LabeledContent(L.devices.connectionStatus, value: chat.connection == .live ? L.devices.connected : L.devices.disconnected)
                }
            } header: { Text(L.devices.connectionDetails) }
        }
        .teamSettingsStyle(title: L.devices.title)
        .task { await load() }.refreshable { await load() }
    }

    private var currentHost: String {
        if let cloud, case let .ready(link) = cloud.stage { return link.hostName }
        return L.devices.disconnected
    }

    private func load() async {
        guard let cloud, !loading else { return }
        loading = true
        defer { loading = false }
        do { try await cloud.loadDevices(); loadErrorText = nil }
        catch { loadErrorText = DeferredText(CloudError.describe(error)) }
    }
}
