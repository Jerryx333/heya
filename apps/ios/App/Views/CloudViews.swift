import AuthenticationServices
import SwiftUI

/// The Heya account path before the chat: sign in, then the Mac of the account that is on. Heya is used
/// signed in: the sign-in page has no way back to anything else. Which page shows is
/// `CloudModel.stage`.
struct CloudFlowView: View {
    let model: AppModel

    var body: some View {
        let cloud = model.cloud
        switch cloud.stage {
        case .login:
            CloudLoginView(cloud: cloud, onBack: nil)
        case .hosts:
            CloudHostsView(cloud: cloud)
        case let .ready(link):
            CloudPage {
                ProgressView().padding(.top, 60)
                Text(verbatim: L.cloud.connectingHost(link.hostName))
                    .font(.geist(15))
                    .foregroundStyle(Palette.ink2)
                    .padding(.top, 12)
            }
        }
    }
}

/// The small label over a field.
struct FieldLabel: View {
    let text: String

    var body: some View {
        Text(verbatim: text)
            .font(.geist(13, .medium))
            .foregroundStyle(Palette.ink2)
    }
}

/// The scrolling page every account screen sits on.
private struct CloudPage<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                content
                Spacer(minLength: 32)
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Palette.ground.ignoresSafeArea())
    }
}

private struct CloudTitle: View {
    let title: String
    let detail: String

    var body: some View {
        HeyaMark(size: 52).padding(.top, 40)
        Text(verbatim: title)
            .font(.geist(28, .semibold))
            .foregroundStyle(Palette.inkStrong)
            .padding(.top, 20)
        Text(verbatim: detail)
            .font(.geist(15))
            .foregroundStyle(Palette.ink2)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 8)
    }
}

private struct CloudMessage: View {
    let text: String
    var danger = false

    var body: some View {
        Text(verbatim: text)
            .font(.geist(14))
            .foregroundStyle(danger ? Palette.danger : Palette.ink)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
            .cardStyle()
            .padding(.top, 16)
    }
}

// MARK: Sign-in

struct CloudLoginView: View {
    @Bindable var cloud: CloudModel
    /// Back to the pairing page; nil when there is none to go back to.
    let onBack: (() -> Void)?
    @Environment(\.webAuthenticationSession) private var webAuth

    private var offered: [String] { cloud.methods?.offered ?? [] }

    var body: some View {
        CloudPage {
            CloudTitle(title: L.cloud.signInTitle,
                       detail: L.cloud.signInDetail)
            if let notice = cloud.notice { CloudMessage(text: notice) }

            if cloud.deviceCode != nil || cloud.busy == .approval {
                approvalWait
            } else if let flow = cloud.flow {
                FieldLabel(text: L.cloud.verificationCode).padding(.top, 24)
                TextField("", text: $cloud.code, prompt: Text(L.cloud.sixDigits).foregroundStyle(Palette.ink2))
                    .font(.geistMono(Metrics.bodySize))
                    .keyboardType(.numberPad)
                    .textContentType(.oneTimeCode)
                    .padding(12)
                    .cardStyle()
                    .padding(.top, 8)
                Text(verbatim: L.cloud.codeSent(flow.to))
                    .font(.geist(13))
                    .foregroundStyle(Palette.ink2)
                    .padding(.top, 6)
                Button { Task { await cloud.finishCode() } } label: {
                    if cloud.busy == .finishing { ProgressView().tint(Palette.onAccent) } else { Text(L.cloud.signIn) }
                }
                .buttonStyle(PrimaryButtonStyle(enabled: !cloud.code.isEmpty))
                .disabled(cloud.code.isEmpty || cloud.busy != nil)
                .padding(.top, 16)
                Button(L.cloud.changeEmail) { cloud.changeEmail() }
                    .buttonStyle(OutlineButtonStyle())
                    .padding(.top, 12)
            } else {
                FieldLabel(text: L.cloud.email).padding(.top, 24)
                TextField("", text: $cloud.email, prompt: Text(verbatim: "you@example.com").foregroundStyle(Palette.ink2))
                    .font(.geist(Metrics.bodySize))
                    .keyboardType(.emailAddress)
                    .textContentType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding(12)
                    .cardStyle()
                    .padding(.top, 8)
                Button { Task { await cloud.sendCode() } } label: {
                    if cloud.busy == .sending { ProgressView().tint(Palette.onAccent) } else { Text(L.cloud.sendCode) }
                }
                .buttonStyle(PrimaryButtonStyle(enabled: !cloud.email.isEmpty))
                .disabled(cloud.email.isEmpty || cloud.busy != nil)
                .padding(.top, 16)

                if offered.contains("github") || offered.contains("google") {
                    RuleLabel(text: L.cloud.or).padding(.top, 28)
                }
                ForEach(["github", "google"].filter(offered.contains), id: \.self) { kind in
                    Button { Task { await cloud.oauth(kind, open: open) } } label: {
                        if cloud.busy == .oauth(kind) { ProgressView() } else { Text(verbatim: kind == "github" ? L.cloud.githubLogin : L.cloud.googleLogin) }
                    }
                    .buttonStyle(OutlineButtonStyle())
                    .disabled(cloud.busy != nil)
                    .padding(.top, 12)
                }
                Button(L.cloud.approvalLogin) { cloud.signInByApproval() }
                    .buttonStyle(OutlineButtonStyle(tint: Palette.ink2))
                    .disabled(cloud.busy != nil)
                    .padding(.top, 12)
            }
            if let error = cloud.error { CloudMessage(text: error, danger: true) }
            if let onBack {
                Button(L.common.back) { onBack() }
                    .buttonStyle(OutlineButtonStyle(tint: Palette.ink2))
                    .padding(.top, 28)
            }
        }
        .task { if cloud.methods == nil { await cloud.loadMethods() } }
    }

    /// A code for a Mac signed in to Heya to approve.
    @ViewBuilder private var approvalWait: some View {
        if let code = cloud.deviceCode {
            Text(L.cloud.approvalInstructions)
                .font(.geist(15))
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 24)
            Text(verbatim: code.userCode)
                .font(.geistMono(34, .semibold))
                .foregroundStyle(Palette.inkStrong)
                .textSelection(.enabled)
                .padding(.top, 12)
                .accessibilityLabel(Text(verbatim: code.userCode.map(String.init).joined(separator: " ")))
            HStack(spacing: 8) {
                Spinner()
                Text(L.cloud.waitingApproval).font(.geist(13)).foregroundStyle(Palette.ink2)
            }
            .padding(.top, 12)
        } else {
            HStack(spacing: 8) {
                Spinner()
                Text(L.cloud.requestingCode).font(.geist(14)).foregroundStyle(Palette.ink2)
            }
            .padding(.top, 24)
        }
        Button(L.common.cancel) { cloud.cancelApproval() }
            .buttonStyle(OutlineButtonStyle(tint: Palette.ink2))
            .padding(.top, 20)
    }

    /// The system's sign-in sheet; closing it reads as cancelled.
    private func open(_ url: URL) async throws -> URL {
        do {
            return try await webAuth.authenticate(using: url, callbackURLScheme: "heya", preferredBrowserSession: .ephemeral)
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            throw CancellationError()
        }
    }
}

// MARK: Macs

/// Signed in, not connected yet: finding the Mac (there is no list to choose from; the phone uses whichever Mac
/// of the account is on), or why none is connected.
struct CloudHostsView: View {
    let cloud: CloudModel

    var body: some View {
        CloudPage {
            CloudTitle(title: L.cloud.connectTitle, detail: L.cloud.connectDetail)
            if cloud.busy == .hosts {
                HStack(spacing: 8) {
                    Spinner()
                    Text(L.cloud.findingMac).font(.geist(14)).foregroundStyle(Palette.ink2)
                }
                .padding(.top, 8)
            } else if let error = cloud.hostsError {
                CloudMessage(text: error, danger: true)
            } else if cloud.hosts.isEmpty {
                CloudMessage(text: L.cloud.noMac)
            }
            Button(L.cloud.reconnect) { Task { await cloud.reconnect() } }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(cloud.busy != nil)
                .padding(.top, 20)
            NavigationLink(L.cloud.accountTitle) { CloudAccountView(cloud: cloud).pushedPage() }
                .buttonStyle(OutlineButtonStyle(tint: Palette.ink2))
                .padding(.top, 12)
        }
        .wrappedInNavigation()
    }
}

private extension View {
    /// The account page is pushed from the list, which is not under the tabs' navigation.
    func wrappedInNavigation() -> some View { NavigationStack { self } }
}

// MARK: Account

/// The account page: who is signed in, every device of the account (rename, remove), another Mac, sign out.
struct CloudAccountView: View {
    let cloud: CloudModel
    /// The design demo's 「批准新设备」 with a device already shown.
    var approving: DeviceApproval? = nil
    @State private var loadErrorText: DeferredText?
    private var loadError: String? { loadErrorText?.value }
    @State private var renaming: CloudDevice?
    @State private var newName = ""
    @State private var removing: CloudDevice?
    @State private var confirmSignOut = false
    @State private var working = false
    // Adding a way to sign in.
    @State private var askingEmail = false
    @State private var linkEmail = ""
    @State private var linkCode = ""
    @State private var linkNoteText: DeferredText?
    @Environment(\.webAuthenticationSession) private var webAuth

    var body: some View {
        List {
            Section {
                LabeledContent(L.cloud.signInMethod) { Text(verbatim: cloud.session?.signInLabel ?? "").foregroundStyle(Palette.ink2) }
                LabeledContent(L.cloud.thisPhone) { Text(verbatim: cloud.session?.name ?? "").foregroundStyle(Palette.ink2) }
            }
            .listRowBackground(Palette.card)

            loginsSection

            Section {
                if let loadError {
                    Text(verbatim: loadError).foregroundStyle(Palette.danger)
                } else if cloud.devices.isEmpty {
                    ProgressView()
                }
                ForEach(cloud.devices) { device in
                    HStack(spacing: 12) {
                        Image(systemName: SettingsPresentation.deviceIcon(kind: device.kind, name: device.name))
                            .foregroundStyle(Palette.ink2)
                            .frame(width: 30)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: device.isSelf ? L.cloud.thisDevice(device.name) : device.name)
                                .foregroundStyle(Palette.ink)
                            Text(device.kindDescription)
                                .font(.geist(13))
                                .foregroundStyle(Palette.ink2)
                        }
                        Spacer(minLength: 8)
                        Menu {
                            Button(L.cloud.rename) { newName = device.name; renaming = device }
                            Button(device.isSelf ? L.cloud.signOut : L.common.remove, role: .destructive) {
                                if device.isSelf { confirmSignOut = true } else { removing = device }
                            }
                        } label: {
                            Image(systemName: "ellipsis").foregroundStyle(Palette.ink2).hitArea(width: 44, height: 44)
                        }
                        .accessibilityLabel(L.cloud.manageDevice(device.name))
                    }
                }
            } header: { Text(L.cloud.devices).textCase(nil) } footer: {
                Text(L.cloud.removeFooter)
            }
            .listRowBackground(Palette.card)

            CloudApproveSection(cloud: cloud, asking: approving)

            Section {
                Button(L.cloud.signOut, role: .destructive) { confirmSignOut = true }
                    .disabled(working)
            } footer: { Text(L.cloud.signOutFooter) }
            .listRowBackground(Palette.card)
        }
        .scrollContentBackground(.hidden)
        .background(Palette.ground.ignoresSafeArea())
        .navigationTitle(L.cloud.accountTitle)
        .task { await load() }
        .refreshable { await load() }
        .alert(L.cloud.addEmail, isPresented: $askingEmail) {
            TextField(L.cloud.email, text: $linkEmail)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button(L.common.cancel, role: .cancel) {}
            Button(L.cloud.sendCode) { Task { await run { try await cloud.linkEmail(linkEmail) } } }
        }
        .alert(L.cloud.verificationCode, isPresented: Binding(get: { cloud.linkFlow != nil }, set: { if !$0 { cloud.cancelLink() } })) {
            TextField(L.cloud.sixDigits, text: $linkCode).keyboardType(.numberPad).textContentType(.oneTimeCode)
            Button(L.common.cancel, role: .cancel) { cloud.cancelLink() }
            Button(L.cloud.linkAdd) {
                let code = linkCode
                linkCode = ""
                Task { await run { if try await cloud.finishLinkEmail(code: code) { linkNoteText = DeferredText(L.cloud.linkAdded) } } }
            }
        } message: {
            Text(verbatim: L.cloud.codeSent(cloud.linkFlow?.to ?? ""))
        }
        .alert(L.cloud.rename, isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField(L.cloud.name, text: $newName)
            Button(L.common.cancel, role: .cancel) {}
            Button(L.common.save) {
                guard let device = renaming else { return }
                Task { await run { try await cloud.rename(device.id, to: newName) } }
            }
        }
        .confirmationDialog(L.cloud.removePrompt(removing?.name ?? ""), isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                            titleVisibility: .visible) {
            Button(L.common.remove, role: .destructive) {
                guard let device = removing else { return }
                Task { await run { try await cloud.remove(device.id) } }
            }
        } message: {
            Text(L.cloud.removeMessage)
        }
        .confirmationDialog(L.cloud.signOutPrompt, isPresented: $confirmSignOut, titleVisibility: .visible) {
            Button(L.cloud.signOut, role: .destructive) { Task { working = true; await cloud.signOut(); working = false } }
        } message: {
            Text(L.cloud.signOutMessage)
        }
    }

    /// The account's ways to sign in, and adding one: one GitHub and one Google, any number of addresses.
    @ViewBuilder private var loginsSection: some View {
        let methods = cloud.account?.methods ?? []
        Section {
            ForEach(Array(methods.enumerated()), id: \.offset) { _, m in
                LabeledContent(Self.kindName(m.kind)) { Text(verbatim: m.display).foregroundStyle(Palette.ink2) }
            }
            if !methods.contains(where: { $0.kind == "github" }) {
                Button(L.cloud.addGitHub) { Task { await addOAuth("github") } }.disabled(working)
            }
            if !methods.contains(where: { $0.kind == "google" }) {
                Button(L.cloud.addGoogle) { Task { await addOAuth("google") } }.disabled(working)
            }
            Button(L.cloud.addEmail) { linkEmail = ""; askingEmail = true }.disabled(working)
            if let suggested = cloud.suggestEmail {
                // GitHub's address is never added by itself: only offered, then its email code.
                VStack(alignment: .leading, spacing: 8) {
                    Text(verbatim: L.cloud.suggestEmail(suggested)).font(.geist(13)).foregroundStyle(Palette.ink)
                    HStack(spacing: 16) {
                        Button(L.cloud.suggestEmailAdd) { Task { await run { try await cloud.addSuggestedEmail() } } }
                            .buttonStyle(.borderless).disabled(working)
                        Button(L.cloud.suggestEmailLater) { cloud.suggestEmail = nil }
                            .buttonStyle(.borderless).foregroundStyle(Palette.ink2)
                    }
                }
            }
            if let note = linkNoteText?.value {
                Text(verbatim: note).font(.geist(13)).foregroundStyle(Palette.ink2)
            }
        } header: { Text(L.cloud.loginsHeader).textCase(nil) } footer: {
            Text(L.cloud.loginsFooter)
        }
        .listRowBackground(Palette.card)
    }

    static func kindName(_ kind: String) -> String {
        switch kind {
        case "github": "GitHub" // l10n:content 品牌名
        case "google": "Google" // l10n:content 品牌名
        case "phone": L.cloud.phone
        default: L.cloud.email
        }
    }

    private func addOAuth(_ kind: String) async {
        linkNoteText = nil
        await run {
            if try await cloud.linkOAuth(kind, open: open) { linkNoteText = DeferredText(L.cloud.linkAdded) }
        }
    }

    /// The system's sign-in sheet; closing it reads as cancelled.
    private func open(_ url: URL) async throws -> URL {
        do {
            return try await webAuth.authenticate(using: url, callbackURLScheme: "heya", preferredBrowserSession: .ephemeral)
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            throw CancellationError()
        }
    }

    private func load() async {
        try? await cloud.loadAccount()
        do {
            try await cloud.loadDevices()
            loadErrorText = nil
        } catch {
            loadErrorText = DeferredText(CloudError.describe(error))
        }
    }

    private func run(_ work: () async throws -> Void) async {
        working = true
        defer { working = false }
        do {
            try await work()
            loadErrorText = nil
        } catch {
            loadErrorText = DeferredText(CloudError.describe(error))
        }
    }
}

// MARK: Merge

/// The question before two accounts become one: after a sign-in whose GitHub or Google vouches for an address
/// another account signs in with, or after adding a way to sign in that is another account's. Only 合并 merges. When
/// only GitHub's address tied the two (`codeTo`), 合并 mails a code there and a second alert asks for it.
struct CloudMergeAlert: ViewModifier {
    let cloud: CloudModel
    @State private var errorText: DeferredText?
    @State private var mergedText: DeferredText?
    @State private var code = ""

    func body(content: Content) -> some View {
        // Shown one at a time: the question, or its code, or what came of it. Alerts only close by their buttons.
        let quiet = cloud.mergeOffer != nil && !cloud.mergeBusy && errorText == nil && mergedText == nil
        content
            .alert(L.cloud.mergeTitle, isPresented: Binding(get: { quiet && cloud.mergeSentTo == nil }, set: { _ in })) {
                Button(L.cloud.mergeNo, role: .cancel) { Task { try? await cloud.answerMerge(false) } }
                Button(L.cloud.mergeYes) { answer() }
            } message: {
                Text(verbatim: cloud.mergeOffer.map(Self.message) ?? "")
            }
            .alert(L.cloud.verificationCode, isPresented: Binding(get: { quiet && cloud.mergeSentTo != nil }, set: { _ in })) {
                TextField(L.cloud.sixDigits, text: $code).keyboardType(.numberPad).textContentType(.oneTimeCode)
                Button(L.cloud.mergeNo, role: .cancel) {
                    code = ""
                    Task { try? await cloud.answerMerge(false) }
                }
                Button(L.cloud.resendCode) {
                    code = ""
                    Task { await report { try await cloud.resendMergeCode() } }
                }
                Button(L.cloud.mergeConfirm) {
                    let typed = code.trimmingCharacters(in: .whitespacesAndNewlines)
                    code = ""
                    guard typed.count == 6 else {
                        errorText = DeferredText(L.cloud.invalidCode)
                        return
                    }
                    answer(code: typed)
                }
            } message: {
                Text(verbatim: L.cloud.mergeCodeSent(cloud.mergeSentTo ?? ""))
            }
            .alert(mergedText?.value ?? errorText?.value ?? "", isPresented: Binding(get: { mergedText != nil || errorText != nil },
                                                                                    set: { if !$0 { mergedText = nil; errorText = nil } })) {
                Button(L.common.ok) {}
            }
    }

    private func answer(code: String? = nil) {
        Task {
            await report {
                if try await cloud.answerMerge(true, code: code) { mergedText = DeferredText(L.cloud.merged) }
            }
        }
    }

    private func report(_ work: () async throws -> Void) async {
        do {
            try await work()
        } catch is CancellationError {
        } catch {
            errorText = DeferredText(CloudError.describe(error))
        }
    }

    static func message(_ offer: MergeOffer) -> String {
        var parts = [L.cloud.mergeMessage(offer.identities.joined(separator: L.cloud.listSeparator))]
        if !offer.devices.isEmpty { parts.append(L.cloud.mergeDevices(offer.devices.map(\.name).joined(separator: L.cloud.listSeparator))) }
        parts.append(L.cloud.mergeDetail)
        if let to = offer.codeTo { parts.append(L.cloud.mergeCodeNeeded(to)) }
        return parts.joined(separator: "\n\n")
    }
}
