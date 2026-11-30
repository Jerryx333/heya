import Foundation
import Observation
import SwiftUI

struct EnglishCircleView: Decodable {
    struct Profile: Decodable {
        let key, name: String; let named, hidden: Bool
        /// Takes things thrown; nil from a cloud before it.
        var takes: Bool?
        enum CodingKeys: String, CodingKey { case key, name, named, hidden, takes = "throws" }
    }
    struct Peer: Decodable, Identifiable {
        let key, name: String
        let online, active: Bool
        let today, streak: Int
        /// When their page was last open with input, unix ms; nil from a cloud before it or with no time kept.
        var seen: Int64?
        /// Page open but idle/locked (here=2); an older cloud omits it, so default false.
        let isAway: Bool
        var id: String { key }
        enum CodingKeys: String, CodingKey {
            case key, name, online, active, today, streak, seen
            case isAway = "away"
        }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            key = try c.decode(String.self, forKey: .key)
            name = try c.decode(String.self, forKey: .name)
            online = try c.decode(Bool.self, forKey: .online)
            active = try c.decode(Bool.self, forKey: .active)
            today = try c.decode(Int.self, forKey: .today)
            streak = try c.decode(Int.self, forKey: .streak)
            seen = try c.decodeIfPresent(Int64.self, forKey: .seen)
            isAway = try c.decodeIfPresent(Bool.self, forKey: .isAway) ?? false
        }
        /// What an away row says; 离线 when there is no time.
        func away(now: Date = Date()) -> String {
            guard let seen, seen > 0 else { return ET.t.offline }
            let seconds = now.timeIntervalSince(Date(timeIntervalSince1970: Double(seen) / 1000))
            return ET.t.seenAgo(minutes: max(0, Int(seconds / 60)))
        }
    }
    struct Prefs: Decodable { let notifyStarts: Bool }
    let me: Profile?
    let peers: [Peer]
    let prefs: Prefs
    /// What I can throw; nil from a heya before it, which shows no throwing.
    var ammo: Int?
    /// The throw buttons show: heya counts, I am named and seen.
    var canThrow: Bool { ammo != nil && me?.named == true && me?.hidden == false }
    var summary: String {
        let names = peers.filter { $0.online && !$0.isAway }.map(\.name) // away is not online
        return ET.t.onlineSummary(names)
    }
    /// Online, then away, then offline. The cloud already sends them in
    /// this order and sorts names within a group; sorting here also covers an
    /// older cloud or an offline demo list.
    var sortedPeers: [Peer] {
        func rank(_ p: Peer) -> Int { p.online && !p.isAway ? 0 : p.isAway ? 1 : 2 }
        return peers.sorted { a, b in
            let ra = rank(a), rb = rank(b)
            if ra != rb { return ra < rb }
            if a.name != b.name { return a.name < b.name }
            return a.key < b.key
        }
    }
}

@MainActor @Observable
final class EnglishCircle {
    var view: EnglishCircleView?
    var failed = false
    var saving = false
    private enum Failure { case invalidName, save }
    private var failure: Failure?
    var error: String? { failure.map { $0 == .invalidName ? ET.t.invalidName : ET.t.nameSaveFailed } }
    var name = ""
    var item = EnglishThrowItem.picked
    var throwing = false
    var throwNote: String?
    private let context: FeatureContext
    private var epoch = 0
    @ObservationIgnored private var polling: Task<Void, Never>?
    init(context: FeatureContext) { self.context = context }
    func refresh() async {
        epoch += 1
        let current = epoch
        do {
            let got = try JSONDecoder().decode(EnglishCircleView.self, from: try await context.get("/api/circle?app=english"))
            guard current == epoch, !Task.isCancelled else { return }
            view = got; failed = false
        } catch {
            guard current == epoch, !Task.isCancelled else { return }
            view = nil; failed = true
        }
    }
    func shown() {
        polling?.cancel()
        polling = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refresh()
                do { try await Task.sleep(for: .seconds(30)) } catch { return }
            }
        }
    }
    func hidden() { epoch += 1; polling?.cancel(); polling = nil }

    /// When the last +1 came: the practice page shows it lightly at the top for a moment.
    var gained: Date?
    /// One more for a screen typed right: heya counts it and says how many there are now.
    func earn() async {
        guard view?.ammo != nil else { return }
        guard let answer = try? await context.post("/api/circle/earn", Data(#"{"app":"english"}"#.utf8)),
              let n = (try? JSONSerialization.jsonObject(with: answer) as? [String: Any])?["ammo"] as? Int,
              let before = view?.ammo else { return }
        if n > before { gained = Date() }
        view?.ammo = n
    }

    /// Throws the picked thing at a companion; one request at a time.
    func throwAt(_ peer: EnglishCircleView.Peer) async {
        guard let ammo = view?.ammo, !throwing else { return }
        guard ammo > 0 else { note(EnglishThrowWords.t.noAmmo); return }
        throwing = true
        defer { throwing = false }
        let result = await Self.send(context, to: peer.key, name: peer.name, item: item)
        if let left = result.ammo { view?.ammo = left }
        note(result.note)
    }

    private func note(_ text: String) {
        throwNote = text
        Task { [weak self] in try? await Task.sleep(for: .seconds(3)); if self?.throwNote == text { self?.throwNote = nil } }
    }

    struct Sent { let sent: Bool; let ammo: Int?; let note: String }
    /// POST /api/circle/throw, and what it means; the overlay's 扔回去 uses it too.
    static func send(_ context: FeatureContext, to key: String, name: String, item: EnglishThrowItem) async -> Sent {
        let w = EnglishThrowWords.t
        do {
            let body = try JSONSerialization.data(withJSONObject: ["app": "english", "to": key, "item": item.rawValue])
            let answer = try await context.post("/api/circle/throw", body)
            let left = (try? JSONSerialization.jsonObject(with: answer) as? [String: Any])?["ammo"] as? Int
            return Sent(sent: true, ammo: left, note: w.sent(name))
        } catch {
            switch FeatureContext.status(error) {
            case 409: return Sent(sent: false, ammo: 0, note: w.noAmmo)
            case 403, 404: return Sent(sent: false, ammo: nil, note: w.closed)
            default: return Sent(sent: false, ammo: nil, note: w.failed)
            }
        }
    }
    func save(_ path: String, _ fields: [String: Any]) async {
        guard !saving else { return }
        if let name = fields["name"] as? String,
           name.isEmpty || name.count > 20 || name.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) {
            failure = .invalidName; return
        }
        saving = true; failure = nil
        defer { saving = false }
        do {
            _ = try await context.post(path, JSONSerialization.data(withJSONObject: fields))
            await refresh()
        } catch { self.failure = .save }
    }
    func saveName(first: Bool) async {
        var fields: [String: Any] = ["name": name.trimmingCharacters(in: .whitespacesAndNewlines)]
        if first { fields["hidden"] = false }
        await save("/api/circle/profile", fields)
    }
}

struct EnglishCircleCard: View {
    @Bindable var circle: EnglishCircle
    var body: some View {
        if circle.failed {
            Text(ET.t.circleUnavailable).font(.geist(14)).foregroundStyle(Palette.ink2)
        } else if let view = circle.view, let me = view.me {
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(ET.t.companions).font(.geist(15, .semibold)).foregroundStyle(Palette.inkStrong)
                    Text(view.summary).font(.geist(12.5)).foregroundStyle(Palette.ink2)
                }
                if view.canThrow { EnglishThrowBar(circle: circle) }
                if me.named, me.hidden {
                    Text(ET.t.hiddenStatus).font(.geist(11.5)).foregroundStyle(Palette.ink2)
                        .padding(.horizontal, 8).padding(.vertical, 2)
                        .background(Palette.card2, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                }
                if !me.named { EnglishCircleName(circle: circle, first: true) }
                if view.peers.isEmpty { Text(ET.t.noPeers).font(.geist(13)).foregroundStyle(Palette.ink2) }
                if !view.peers.isEmpty {
                    Rectangle().fill(Palette.line).frame(height: 1)
                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(view.sortedPeers) { peer in
                            HStack(spacing: 8) {
                                EnglishCirclePeer(peer: peer)
                                if view.canThrow { EnglishThrowButton(circle: circle, peer: peer) }
                            }
                        }
                    }
                }
            }
            .padding(16).frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
        }
    }
}
/// One companion: the name's first letter in a round badge with the state's dot on its
/// corner, the name over today's count, the state on the right — 正在练 in a tinted tag. Someone away is listed dimmer;
/// the word on the right says so, not only the dot.
struct EnglishCirclePeer: View {
    let peer: EnglishCircleView.Peer
    //: away uses a grey-yellow dot, not the online or offline colour.
    private var tone: Color { peer.isAway ? Palette.amber : peer.active ? Palette.accent : peer.online ? Palette.online : Palette.ink3 }
    private var status: String {
        if peer.isAway { return ET.t.awaySeen(peer.away()) }
        return peer.active ? ET.t.practicing : peer.online ? ET.t.online : peer.away()
    }
    var body: some View {
        HStack(spacing: 10) {
            Text(String(peer.name.trimmingCharacters(in: .whitespaces).first.map { String($0).uppercased() } ?? "?"))
                .font(.geist(14, .semibold)).foregroundStyle(peer.online ? tone : Palette.ink2)
                .frame(width: 34, height: 34)
                .background(peer.online ? tone.opacity(0.14) : Palette.card2, in: Circle())
                .overlay(alignment: .bottomTrailing) {
                    Circle().fill(tone).frame(width: 11, height: 11)
                        .overlay(Circle().strokeBorder(Palette.card, lineWidth: 2)).offset(x: 1, y: 1)
                }
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(peer.name).font(.geist(14, .medium)).foregroundStyle(peer.online ? Palette.inkStrong : Palette.ink2).lineLimit(1)
                Text(ET.t.peerStats(peer.today, peer.streak)).font(.geist(12)).foregroundStyle(Palette.ink2)
            }
            Spacer(minLength: 8)
            Text(status).font(.geist(12, peer.active ? .medium : .regular)).foregroundStyle(tone)
                .padding(.horizontal, peer.active ? 8 : 0).padding(.vertical, peer.active ? 2 : 0)
                .background(peer.active ? tone.opacity(0.12) : .clear, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
        }
        .opacity(peer.online || peer.isAway ? 1 : 0.72)
        .accessibilityElement(children: .combine)
    }
}
struct EnglishCircleName: View {
    @Bindable var circle: EnglishCircle
    let first: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(first ? ET.t.chooseName : ET.t.myName).font(.geist(14)).foregroundStyle(Palette.ink)
            TextField(ET.t.myName, text: $circle.name).font(.geist(14)).textFieldStyle(.roundedBorder)
                .submitLabel(.done).onSubmit { Task { await circle.saveName(first: first) } }
            Button(ET.t.confirm) { Task { await circle.saveName(first: first) } }
                .buttonStyle(PrimaryButtonStyle()).disabled(circle.saving)
            if circle.saving { ProgressView() }
            if let error = circle.error { Text(error).font(.geist(13)).foregroundStyle(Palette.danger) }
            if first {
                Text(ET.t.circlePrivacy)
                    .font(.geist(12)).foregroundStyle(Palette.ink2)
            }
        }
    }
}
struct EnglishCircleSettings: View {
    @Bindable var circle: EnglishCircle
    var body: some View {
        if let view = circle.view, let me = view.me {
            Section(ET.t.companions) {
                EnglishCircleName(circle: circle, first: !me.named)
                Toggle(ET.t.hideMe, isOn: Binding(get: { me.hidden }, set: { hidden in
                    Task { await circle.save("/api/circle/profile", ["hidden": hidden]) }
                }))
                Toggle(ET.t.notifyPractice, isOn: Binding(get: { view.prefs.notifyStarts }, set: { notify in
                    Task { await circle.save("/api/circle/prefs", ["notifyStarts": notify]) }
                }))
                if let takes = me.takes {
                    Toggle(EnglishThrowWords.t.settings, isOn: Binding(get: { takes }, set: { on in
                        Task { await circle.save("/api/circle/profile", ["throws": on]) }
                    }))
                }
            }.disabled(circle.saving)
            .onAppear { circle.name = me.name }
        }
    }
}
