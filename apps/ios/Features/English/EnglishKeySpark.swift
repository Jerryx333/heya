import SwiftUI

struct EnglishSparkOrigins: PreferenceKey {
    static var defaultValue: [Int: Anchor<CGRect>] { [:] }
    static func reduce(value: inout [Int: Anchor<CGRect>], nextValue: () -> [Int: Anchor<CGRect>]) {
        value.merge(nextValue(), uniquingKeysWith: { _, new in new })
    }
}

/// 整个练习区共用一层；出生位置固定在当次输入格的光标处。
struct EnglishKeySpark: View {
    let trigger: Int
    let intensity: Double
    let origin: CGRect?
    var effect: EnglishKeyEffect = .confetti
    var combo = 0
    var glyph = ""
    var preview = false
    var line: CGRect?
    @State private var previousEffect: EnglishKeyEffect?
    @State private var field = EnglishSparkField()

    var body: some View {
        TimelineView(.animation(paused: field.entries.isEmpty)) { timeline in
            Canvas { context, _ in
                for entry in field.entries {
                    draw(entry, age: timeline.date.timeIntervalSince(entry.born), context: context)
                }
            }
            .onChange(of: timeline.date) { _, date in field.prune(at: date) }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onChange(of: "\(trigger):\(effect.rawValue)") { emit() }
        .onAppear { if preview { emit() } }
        .onDisappear { field = EnglishSparkField() }
    }

    private func emit() {
        if previousEffect != effect { field = EnglishSparkField(); previousEffect = effect }
        guard let origin else { return }
        field.emit(at: Date(), origin: CGPoint(x: origin.maxX, y: origin.midY), effect: effect,
                   intensity: intensity, combo: combo, glyph: glyph, key: trigger,
                   line: line.map { $0.offsetBy(dx: -origin.maxX, dy: -origin.midY) }, random: { Double.random(in: 0..<1) })
    }

    private func draw(_ entry: EnglishSparkField.Entry, age: Double, context: GraphicsContext) {
        let p = entry.particle, s = entry.particle.at(seconds: age)
        guard s.life > 0 else { return }
        let age = age-p.delay
        var bit = context
        bit.opacity = s.life
        let rgb = p.color
        let color = Color(red: Double((rgb >> 16) & 255) / 255, green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255)
        let x = entry.origin.x + s.x, y = entry.origin.y + s.y, r = s.radius
        func rect(_ radius: Double) -> CGRect { CGRect(x: x-radius, y: y-radius, width: radius*2, height: radius*2) }
        switch p.kind {
        case .wave:
            bit.stroke(Path(ellipseIn: CGRect(x: x-r, y: y-r*0.72, width: r*2, height: r*1.44)), with: .color(color), lineWidth: p.lineWidth * (0.45+s.life/0.85*0.55))
        case .ghost:
            englishDrawGhost(p, state: s, x: x, y: y, context: context)
        case .heat:
            englishDrawHeat(p, origin: entry.origin, age: age, time: entry.born.timeIntervalSince1970+age, context: context)
        case .strike:
            var horizontal = Path(); horizontal.move(to: CGPoint(x: x-r,y: y)); horizontal.addLine(to: CGPoint(x:x+r,y:y))
            var vertical = Path(); vertical.move(to: CGPoint(x:x,y:y-r*0.7)); vertical.addLine(to: CGPoint(x:x,y:y+r*0.22))
            bit.opacity = s.life*0.9; bit.stroke(horizontal, with: .color(color), style: StrokeStyle(lineWidth: 1.4, lineCap: .round))
            bit.opacity = s.life*0.55; bit.stroke(vertical, with: .color(color), style: StrokeStyle(lineWidth: 1.4, lineCap: .round))
        case .streak:
            let d = pow(p.drag, age*60), terminal = p.gravity*p.drag/(1-p.drag)
            let vx = p.vx*d, vy = terminal+(p.vy-terminal)*d
            var path = Path(); path.move(to: CGPoint(x:x,y:y)); path.addLine(to: CGPoint(x:x-vx*60*0.018,y:y-vy*60*0.018))
            bit.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: max(1,r*1.5), lineCap: .round))
        case .firework:
            for n in (1...3).reversed() {
                let previous = p.at(seconds: max(0, age-Double(n)*0.018))
                var tail = bit; tail.opacity = s.life/Double(n)
                var path = Path(); path.move(to: CGPoint(x: entry.origin.x+previous.x, y: entry.origin.y+previous.y))
                path.addLine(to: CGPoint(x: x, y: y))
                tail.stroke(path, with: .color(color), lineWidth: max(1, r))
            }
            bit.fill(Path(ellipseIn: rect(r/2)), with: .color(.white))
        case .paper:
            var path = Path()
            for (i, point) in p.paperCorners(seconds: age).enumerated() {
                let point = CGPoint(x: entry.origin.x+point.x, y: entry.origin.y+point.y)
                if i == 0 { path.move(to: point) } else { path.addLine(to: point) }
            }
            path.closeSubpath(); bit.fill(path, with: .color(color))
        case .ember:
            bit.opacity = pow(1-age/p.duration,1.2)*0.95
            bit.addFilter(.shadow(color: color, radius: 8+r*2))
            bit.fill(Path(ellipseIn: rect(r)), with: .color(color))
        case .power: bit.fill(Path(rect(1.5)), with: .color(color))
        default:
            let size = r*(1-age/p.duration*0.45)
            bit.translateBy(x:x,y:y); bit.rotate(by:.radians(s.angle))
            var outer = bit; outer.opacity = s.life*0.2
            outer.fill(Path(CGRect(x:-size*2,y:-size*2,width:size*4,height:size*4)),with:.color(color))
            bit.fill(Path(CGRect(x:-size,y:-size,width:size*2,height:size*2)),with:.color(color))
        }
    }
}

/// 只在 POWER MODE 下轻抖 75ms；更换样式、离页和减少动态效果立即取消。
struct EnglishPowerShake: ViewModifier {
    let trigger: Int
    let enabled: Bool
    @State private var offset = 0.0
    @State private var task: Task<Void, Never>?
    func body(content: Content) -> some View {
        content.offset(x: enabled ? offset : 0, y: enabled ? -offset : 0)
            .onChange(of: trigger) {
                task?.cancel()
                guard enabled else { offset = 0; return }
                offset = Double(1 + trigger % 3)
                task = Task { @MainActor in
                    do { try await Task.sleep(for: .milliseconds(75)) } catch { return }
                    offset = 0
                }
            }
            .onChange(of: enabled) { task?.cancel(); offset = 0 }
            .onDisappear { task?.cancel(); task = nil; offset = 0 }
    }
}
