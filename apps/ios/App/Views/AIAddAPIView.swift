import SwiftUI

struct AIAddAPIView: View {
    let client: APIClient
    let changed: () async -> Void
    @State private var form = APIAccountForm()
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Form {
            Section {
                Picker(L.account.agent, selection: $form.agent) {
                    Text("Claude Code").tag("claude") // l10n:content 产品名不翻译
                    Text("Codex").tag("codex") // l10n:content 产品名不翻译
                }
                LabeledContent(L.account.address) {
                    TextField(L.account.addressPlaceholder, text: $form.baseUrl)
                        .keyboardType(.URL).accessibilityLabel(L.account.address)
                }
                LabeledContent(L.account.key) {
                    SecureField(L.account.apiKey, text: $form.key).accessibilityLabel(L.account.key)
                }
                LabeledContent(L.account.smallModel) {
                    TextField(L.account.requiredModel, text: $form.smallModel).accessibilityLabel(L.account.smallModel)
                }
                LabeledContent(L.account.label) {
                    TextField(L.account.labelPlaceholder, text: $form.label).accessibilityLabel(L.account.optionalLabel)
                }
            } footer: { SettingsFooter(text: L.account.keyFooter) }
            .disabled(form.sending)
            Section {
                Button(L.common.add) {
                    Task {
                        if await form.submit(client: client) { await changed(); dismiss() }
                    }
                }.disabled(!form.ready)
                if form.sending { ProgressView(L.account.adding) }
                if let message = form.message { Text(message).font(.geist(13)).foregroundStyle(Palette.danger) }
            }
        }
        .textInputAutocapitalization(.never).autocorrectionDisabled()
        .scrollDismissesKeyboard(.interactively)
        .teamSettingsStyle(title: L.account.addAPI)
        .onDisappear { form.key = "" }
    }
}
