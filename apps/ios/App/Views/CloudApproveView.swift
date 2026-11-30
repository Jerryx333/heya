import SwiftUI

/// The account page's 「批准新设备」 (; the Mac has it under 设置 → Heya 账号): type the code a
/// new iPhone or Mac shows, see which device it is, then 批准 or 不批准. Nothing is let in before 批准.
struct CloudApproveSection: View {
    let cloud: CloudModel
    @State private var code = ""
    @State private var asking: DeviceApproval?
    @State private var working = false
    @State private var errorText: DeferredText?
    private var error: String? { errorText?.value }
    @State private var noteText: DeferredText?
    private var note: String? { noteText?.value }

    /// `asking`: the design demo's page with a device already shown.
    init(cloud: CloudModel, asking: DeviceApproval? = nil) {
        self.cloud = cloud
        _asking = State(initialValue: asking)
        _code = State(initialValue: asking?.code ?? "")
    }

    var body: some View {
        Section {
            if let device = asking?.asking {
                Text(verbatim: L.cloud.approvalRequest(device.name, device.kindWord))
                    .foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Button { Task { await approve() } } label: {
                    if working { ProgressView() } else { Text(L.cloud.approve) }
                }
                .disabled(working)
                Button(L.cloud.deny, role: .destructive) {
                    noteText = DeferredText(L.cloud.deniedDevice(device.name))
                    reset()
                }
                .disabled(working)
            } else {
                TextField("", text: $code, prompt: Text(verbatim: "ABCD-EFGH").foregroundStyle(Palette.ink2))
                    .font(.geistMono(Metrics.bodySize))
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .accessibilityLabel(L.cloud.newDeviceCode)
                    .disabled(working)
                Button { Task { await show() } } label: {
                    if working { ProgressView() } else { Text(L.cloud.show) }
                }
                .disabled(working || CloudModel.normalizedCode(code).isEmpty)
            }
            if let error { Text(verbatim: error).foregroundStyle(Palette.danger) }
            if let note { Text(verbatim: note).foregroundStyle(Palette.ink2) }
        } header: { Text(L.cloud.approveDevice).textCase(nil) } footer: {
            Text(L.cloud.approvalFooter)
        }
        .listRowBackground(Palette.card)
    }

    private func show() async {
        working = true
        defer { working = false }
        errorText = nil
        noteText = nil
        do {
            asking = try await cloud.showApproval(code)
        } catch is CancellationError {
        } catch {
            self.errorText = DeferredText(CloudClient.describeApproval(error))
        }
    }

    private func approve() async {
        guard let approval = asking else { return }
        let device = approval.asking
        working = true
        defer { working = false }
        errorText = nil
        do {
            try await cloud.approve(approval)
            noteText = DeferredText(L.cloud.approvedDevice(device.name))
            reset()
        } catch is CancellationError {
        } catch {
            self.errorText = DeferredText(CloudClient.describeApproval(error))
        }
    }

    private func reset() {
        asking = nil
        code = ""
    }
}
