import Foundation
import Observation
import SwiftUI

/// 扔东西 (; heya docs/design/english-throw.md): each sentence typed right is one thing to throw, ten at
/// most, counted by heya; a companion gets it on whichever tab, hitting the whole screen. The Mac's throw.go, here.
enum EnglishThrowItem: String, CaseIterable {
    case egg, leaf, tomato, flower
    var main: Color {
        switch self {
        case .egg: .white
        case .leaf: Color(red: 0.44, green: 0.66, blue: 0.31)
        case .tomato: Color(red: 0.85, green: 0.27, blue: 0.17)
        case .flower: Color(red: 0.94, green: 0.56, blue: 0.69)
        }
    }
    var second: Color {
        switch self {
        case .egg: Color(red: 0.95, green: 0.69, blue: 0.18)
        case .leaf: Color(red: 0.29, green: 0.49, blue: 0.2)
        case .tomato: Color(red: 0.3, green: 0.55, blue: 0.23)
        case .flower: Color(red: 0.96, green: 0.79, blue: 0.29)
        }
    }
    static let eggEdge = Color(red: 0.78, green: 0.71, blue: 0.58)
    static var picked: EnglishThrowItem {
        get { UserDefaults.standard.string(forKey: "english.throwItem").flatMap(EnglishThrowItem.init) ?? .egg }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: "english.throwItem") }
    }
}

/// One thing thrown at me, as heya's circle-throw frame says.
struct EnglishHit: Equatable, Identifiable {
    let id, from, name: String
    let item: EnglishThrowItem
    let n: Int
    let came: Date
    var shown: Date?
    var late: Bool
}

/// What was thrown at me and not yet gone from the screen; throws one back.
@MainActor @Observable
final class EnglishHits {
    static let hitShown: TimeInterval = 3, awayShown: TimeInterval = 5
    private(set) var hits: [EnglishHit] = []
    var note: String?
    private let context: FeatureContext
    private let now: () -> Date
    @ObservationIgnored private var sound: EnglishSound?
    init(context: FeatureContext, now: @escaping () -> Date = Date.init) { self.context = context; self.now = now }

    func take(_ frame: FeatureFrames.Frame) {
        guard frame.name == "circle-throw" else { return }
        struct Wire: Decodable {
            struct Item: Decodable { struct From: Decodable { let key, name: String }; let id: String; let from: From; let item: String; let n: Int? }
            let app: String; let late: Bool?; let items: [Item]
        }
        guard let wire = try? JSONDecoder().decode(Wire.self, from: frame.data), wire.app == "english" else { return }
        for it in wire.items {
            guard let item = EnglishThrowItem(rawValue: it.item), !it.id.isEmpty, (0...10).contains(it.n ?? 1) else { continue }
            hits.append(EnglishHit(id: it.id, from: it.from.key, name: it.from.name, item: item, n: max(1, it.n ?? 1), came: now(), late: wire.late ?? false))
        }
        hits = Array(hits.suffix(30))
    }

    /// The screen is up: those not yet shown start now (late if they waited over 30 s); the gone are dropped.
    func show(at time: Date) {
        var fresh: EnglishThrowItem?
        hits = hits.compactMap { h in
            var h = h
            if h.shown == nil {
                h.shown = time; fresh = h.item
                // Not shown within 2 s of coming: the App was in the background, so it is a summary.
                if time.timeIntervalSince(h.came) > 2 { h.late = true }
            }
            return time.timeIntervalSince(h.shown!) < (h.late ? Self.awayShown : Self.hitShown) ? h : nil
        }
        if let fresh { play(fresh) }
    }

    var late: Bool { hits.contains(where: \.late) }
    var nextGone: TimeInterval {
        hits.compactMap { h in h.shown.map { ($0.timeIntervalSinceNow) + (h.late ? Self.awayShown : Self.hitShown) } }.min() ?? 0
    }

    /// 你不在时 example-user 扔了你 2 个鸡蛋、1 朵花；el 扔了你 1 片菜叶: every sender, in the order they came.
    var summary: String {
        var senders: [(key: String, name: String)] = [], items: [String: [EnglishThrowItem]] = [:]
        var count: [String: Int] = [:]
        for h in hits {
            if items[h.from] == nil { senders.append((h.from, h.name)); items[h.from] = [] }
            if count[h.from + "/" + h.item.rawValue] == nil { items[h.from]!.append(h.item) }
            count[h.from + "/" + h.item.rawValue, default: 0] += h.n
        }
        let w = EnglishThrowWords.t
        return senders.enumerated().map { i, s in
            let what = items[s.key]!.map { w.many($0.rawValue, count[s.key + "/" + $0.rawValue]!) }.joined(separator: w.and)
            return i == 0 ? w.away(s.name, what) : w.also(s.name, what)
        }.joined(separator: w.sep)
    }

    func clear() { hits = [] }

    func throwBack(_ hit: EnglishHit) async {
        note = await EnglishCircle.send(context, to: hit.from, name: hit.name, item: hit.item).note
    }

    private func play(_ item: EnglishThrowItem) {
        if sound == nil { sound = EnglishSound() }
        sound?.start()
        if item == .flower { sound?.success() } else { sound?.wrong("duang") }
    }
}

/// Over the whole App: the things hitting the screen, and a card on top with who threw it, 扔回去 and a tap to English.
/// In the background nothing is drawn, so they wait and come as one summary.
struct EnglishHitOverlay: View {
    let context: FeatureContext
    @State private var hits: EnglishHits
    @Environment(\.scenePhase) private var scenePhase
    init(context: FeatureContext) { self.context = context; _hits = State(initialValue: EnglishHits(context: context)) }

    var body: some View {
        ZStack(alignment: .top) {
            if !hits.hits.isEmpty {
                TimelineView(.animation) { timeline in
                    Canvas { canvas, size in
                        for h in hits.hits { EnglishSplat.draw(h, in: &canvas, size: size, at: timeline.date) }
                    }
                }
                .allowsHitTesting(false).ignoresSafeArea().accessibilityHidden(true)
                card.padding(.top, 8).padding(.horizontal, 16)
            }
        }
        .onChange(of: FeatureFrames.shared.last) { _, frame in
            if let frame { hits.take(frame); showIfUp() }
        }
        .onChange(of: scenePhase) { showIfUp() }
        .task(id: hits.hits.map(\.id)) {
            // Each comes and goes on its own time; look again when the next one is due to go.
            while !hits.hits.isEmpty {
                let wait = max(0.05, hits.nextGone)
                try? await Task.sleep(for: .seconds(wait))
                if Task.isCancelled { return }
                showIfUp()
            }
        }
    }

    private func showIfUp() { if scenePhase == .active { hits.show(at: Date()) } }

    private var card: some View {
        let w = EnglishThrowWords.t
        let last = hits.hits.last
        let text = hits.late ? hits.summary : last.map { w.hit($0.name, w.many($0.item.rawValue, $0.n)) } ?? ""
        return HStack(spacing: 10) {
            if let last { EnglishItemIcon(item: last.item, size: 22) }
            Text(text).font(.geist(14, .medium)).foregroundStyle(Palette.inkStrong).lineLimit(2)
            Spacer(minLength: 6)
            if let last {
                Button(w.back) { Task { await hits.throwBack(last) } }
                    .font(.geist(13)).foregroundStyle(Palette.ink)
                    .padding(.horizontal, 10).padding(.vertical, 4)
                    .overlay(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
        .shadow(color: .black.opacity(0.12), radius: 14, y: 8)
        .contentShape(Rectangle())
        .onTapGesture { hits.clear(); context.open() }
    }
}

/// The thing drawn small, for buttons and cards.
struct EnglishItemIcon: View {
    let item: EnglishThrowItem
    var size: CGFloat = 18
    var body: some View {
        Canvas { canvas, s in EnglishSplat.item(item, in: &canvas, at: CGPoint(x: s.width / 2, y: s.height / 2), size: s.height * 0.9, alpha: 1) }
            .frame(width: size, height: size).accessibilityHidden(true)
    }
}

enum EnglishSplat {
    static func dot(_ c: inout GraphicsContext, _ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ color: Color) {
        c.fill(Path(ellipseIn: CGRect(x: x - w / 2, y: y - h / 2, width: w, height: h)), with: .color(color))
    }

    static func item(_ item: EnglishThrowItem, in c: inout GraphicsContext, at p: CGPoint, size s: CGFloat, alpha a: Double) {
        let main = item.main.opacity(a), second = item.second.opacity(a)
        switch item {
        case .egg:
            dot(&c, p.x, p.y, s * 0.74, s * 0.97, EnglishThrowItem.eggEdge.opacity(a)); dot(&c, p.x, p.y, s * 0.66, s * 0.89, main)
        case .leaf:
            dot(&c, p.x, p.y, s * 0.5, s * 0.95, main)
            c.fill(Path(roundedRect: CGRect(x: p.x - s * 0.03, y: p.y - s * 0.4, width: s * 0.06, height: s * 0.8), cornerRadius: s * 0.03), with: .color(second))
        case .tomato:
            dot(&c, p.x, p.y + s * 0.05, s * 0.9, s * 0.82, main); dot(&c, p.x, p.y - s * 0.36, s * 0.36, s * 0.12, second)
        case .flower:
            for i in 0..<5 {
                let ang = Double(i) * 2 * .pi / 5 - .pi / 2
                dot(&c, p.x + cos(ang) * s * 0.26, p.y + sin(ang) * s * 0.26, s * 0.4, s * 0.4, main)
            }
            dot(&c, p.x, p.y, s * 0.3, s * 0.3, second)
        }
    }

    /// One hit over the screen: flies in for 0.18 s, then breaks and runs down, sticks and slides, or falls apart;
    /// the last 0.6 s fade. Where it lands comes from its id.
    static func draw(_ h: EnglishHit, in c: inout GraphicsContext, size: CGSize, at date: Date) {
        guard let shown = h.shown else { return }
        let t = date.timeIntervalSince(shown)
        let life = h.late ? EnglishHits.awayShown : EnglishHits.hitShown
        var seed: UInt32 = 2166136261
        for b in h.id.utf8 { seed = (seed ^ UInt32(b)) &* 16777619 }
        let x = size.width * (0.22 + CGFloat(seed % 1000) / 1000 * 0.56)
        let y = size.height * (0.28 + CGFloat((seed / 1000) % 1000) / 1000 * 0.36)
        let s = min(size.width, size.height) * 0.22
        let a = t > life - 0.6 ? max(0, (life - t) / 0.6) : 1
        if t < 0.18 {
            let k = t / 0.18
            item(h.item, in: &c, at: CGPoint(x: x, y: y - (1 - k) * size.height * 0.5), size: s * (1.6 - 0.6 * k), alpha: 1)
            return
        }
        let main = h.item.main.opacity(a), second = h.item.second.opacity(a)
        let run = min(1, (t - 0.18) / 1.6)
        switch h.item {
        case .egg, .tomato:
            let layers: [(Color, CGFloat)] = h.item == .egg ? [(EnglishThrowItem.eggEdge.opacity(a), 3), (main, 0)] : [(main, 0)]
            for (color, rim) in layers {
                for i in 0..<7 {
                    let ang = Double(i) * 2 * .pi / 7 + Double(seed % 7)
                    let d = s * (0.35 + 0.15 * CGFloat(i % 3))
                    dot(&c, x + cos(ang) * d, y + sin(ang) * d * 0.8, s * (0.45 + 0.1 * CGFloat(i % 2)) + rim, s * 0.4 + rim, color)
                }
                dot(&c, x, y, s * 1.05 + rim, s * 0.9 + rim, color)
                for i in 0..<3 {
                    let dx = (CGFloat(i) - 1) * s * 0.35
                    let length = s * (0.6 + 0.4 * CGFloat(i % 2)) * run * 2 + rim / 2
                    c.fill(Path(roundedRect: CGRect(x: x + dx - s * 0.07 - rim / 2, y: y + s * 0.25, width: s * 0.14 + rim, height: length), cornerRadius: s * 0.07), with: .color(color))
                }
            }
            if h.item == .egg { dot(&c, x + s * 0.05, y - s * 0.02, s * 0.42, s * 0.4, second) }
            else { for i in 0..<4 { dot(&c, x + (CGFloat(i) - 1.5) * s * 0.18, y + CGFloat(i % 2) * s * 0.12, s * 0.07, s * 0.1, Color(red: 0.96, green: 0.84, blue: 0.48).opacity(a)) } }
        case .leaf:
            for i in 0..<3 { item(.leaf, in: &c, at: CGPoint(x: x + (CGFloat(i) - 1) * s * 0.55, y: y + CGFloat(i % 2) * s * 0.2 + run * s * 0.6), size: s * 0.85, alpha: a) }
        case .flower:
            for i in 0..<9 {
                let ang = Double(i) * 2 * .pi / 9
                let d = s * 0.3 * (1 + run * 1.8)
                let sway = sin(t * 3 + Double(i)) * s * 0.15
                dot(&c, x + cos(ang) * d + sway, y + sin(ang) * d + run * s * 1.2, s * 0.28, s * 0.2, main)
            }
            dot(&c, x, y + run * s * 0.4, s * 0.3, s * 0.3, second)
        }
    }
}

/// The 一起练 card's line of what to throw and how many are left.
struct EnglishThrowBar: View {
    @Bindable var circle: EnglishCircle
    @State private var picked = EnglishThrowItem.picked
    var body: some View {
        let w = EnglishThrowWords.t
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(w.pick).font(.geist(12.5)).foregroundStyle(Palette.ink2)
                ForEach(EnglishThrowItem.allCases, id: \.self) { item in
                    Button { picked = item; EnglishThrowItem.picked = item; circle.item = item } label: {
                        EnglishItemIcon(item: item, size: 20).frame(width: 30, height: 30)
                            .background(item == picked ? Palette.card2 : .clear, in: RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous).strokeBorder(item == picked ? Palette.accent : .clear, lineWidth: 1))
                    }
                    .buttonStyle(.plain).accessibilityLabel(w.items[item.rawValue] ?? item.rawValue)
                }
                Spacer(minLength: 4)
                Text((circle.view?.ammo ?? 0) > 0 ? w.ammo(circle.view?.ammo ?? 0) : w.noAmmo).font(.geist(12)).foregroundStyle(Palette.ink2)
            }
            if let note = circle.throwNote { Text(note).font(.geist(12)).foregroundStyle(Palette.accent) }
        }
    }
}

/// A companion row's 扔, with the picked thing on it.
struct EnglishThrowButton: View {
    @Bindable var circle: EnglishCircle
    let peer: EnglishCircleView.Peer
    var body: some View {
        Button { Task { await circle.throwAt(peer) } } label: {
            EnglishItemIcon(item: circle.item, size: 18).frame(width: 34, height: 30)
                .overlay(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
        }
        .buttonStyle(.plain).disabled(circle.throwing)
        .accessibilityLabel(EnglishThrowWords.t.throwAt(EnglishThrowWords.t.items[circle.item.rawValue] ?? "", peer.name))
    }
}

/// The light +1 · 还能扔 N 个 at the top of the practice page for 1.5 s after a screen earned one.
struct EnglishGainNote: View {
    let circle: EnglishCircle
    @State private var shown: Date?
    var body: some View {
        ZStack {
            if let at = shown, let n = circle.view?.ammo {
                HStack(spacing: 6) {
                    EnglishItemIcon(item: circle.item, size: 14)
                    Text(verbatim: "+1 · " + EnglishThrowWords.t.ammo(n)).font(.geist(12)).foregroundStyle(Palette.ink2)
                }
                .padding(.horizontal, 12).padding(.vertical, 4)
                .background(Capsule().fill(Palette.card)).overlay(Capsule().stroke(Palette.line, lineWidth: 1))
                .transition(.opacity)
                .id(at)
                .accessibilityElement(children: .combine)
            }
        }
        .allowsHitTesting(false)
        .animation(.easeOut(duration: 0.3), value: shown)
        .onChange(of: circle.gained) { _, at in
            shown = at
            Task { try? await Task.sleep(for: .milliseconds(1500)); if shown == at { shown = nil } }
        }
    }
}
