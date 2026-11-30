import Foundation

// 原生移植 dsh-power-type / activate-power-mode (MIT)、canvas-confetti (ISC)。
// 参数与 Mac key_effect_particles.go 一致；许可见 docs/key-effects-licenses.md。
enum EnglishKeyEffect: String, Codable, CaseIterable {
    case shockwave, power, confetti, fireworks, off
    static func migrated(_ value: String?) -> Self { value.flatMap(Self.init(rawValue:)) ?? .confetti }
}
let englishConfettiColors: [UInt32] = [0x26ccff, 0xa25afd, 0xff5e7e, 0x88ff5a, 0xfcff42, 0xffa62d, 0xff36ff]

func englishSparkHSL(_ hue: Double, _ lightness: Double) -> UInt32 {
    let h = (hue + 360).truncatingRemainder(dividingBy: 360) / 60
    let c = 1 - abs(2 * lightness - 1), x = (1 - abs(2 * lightness - 1)) * (1 - abs(h.truncatingRemainder(dividingBy: 2) - 1))
    let m = lightness - c / 2
    let rgb: (Double, Double, Double)
    switch Int(h) {
    case 0: rgb = (c, x, 0)
    case 1: rgb = (x, c, 0)
    case 2: rgb = (0, c, x)
    case 3: rgb = (0, x, c)
    case 4: rgb = (x, 0, c)
    default: rgb = (c, 0, x)
    }
    return UInt32(((rgb.0 + m) * 255).rounded()) << 16 | UInt32(((rgb.1 + m) * 255).rounded()) << 8 | UInt32(((rgb.2 + m) * 255).rounded())
}

struct EnglishSparkParticle {
    enum Kind { case square, streak, ember, wave, ghost, power, paper, firework, strike, heat }
    var kind: Kind = .square
    var x = 0.0, y = 0.0, vx = 0.0, vy = 0.0, radius = 1.0, gravity = 0.0, drag = 0.99, duration = 0.8
    var angle = 0.0, spin = 0.0, wobble = 0.0, wobbleSpeed = 0.0, tilt = 0.0
    var power = 0.0, lineWidth = 1.4, heat = 0.0, delay = 0.0
    var line = CGRect.zero
    var color: UInt32 = 0xffffff
    var glyph = ""
    struct State { var x, y, radius, life, angle: Double }

    // 60fps 等比/等差和：按出生后的实际时间求值，不依赖刷新次数。
    func at(seconds: Double) -> State {
        let expired = seconds >= delay+duration
        let seconds = seconds-delay
        let f = max(0, seconds * 60), progress = min(1, max(0, seconds / duration))
        var s = State(x: x, y: y, radius: radius, life: 1 - progress, angle: angle + spin * seconds)
        switch kind {
        case .wave:
            let ease = 1 - pow(1 - progress, 3)
            s.radius = 3 + (radius - 3) * ease; s.life = (1 - ease) * 0.85
        case .ghost:
            s.y -= 7 + progress * 13; s.radius *= 1.6 + min(0.2, power * 0.08) - 0.4 * (1 - pow(1 - progress, 3))
            s.angle = angle * pow(1 - progress, 3)
        case .strike: s.radius = (7 + 16 * power) * (1 - progress * 0.25)
        case .heat: s.life = min(1, (1 - progress) * 3)
        case .power:
            s.x += vx * f; s.y += vy * f + 0.075 * f * (f + 1) / 2; s.life = pow(0.96, f)
            if s.life < 0.1 { s.life = 0 }
        case .paper:
            let distance = (1 - pow(drag, f)) / (1 - drag)
            s.x += vx * distance; s.y += vy * distance + 2.7 * f
        default:
            let distance = drag * (1 - pow(drag, f)) / (1 - drag)
            let terminal = gravity * drag / (1 - drag)
            s.x += vx * distance; s.y += terminal * f + (vy - terminal) * distance
            s.life = pow(1 - progress, 1.35)
            if kind == .firework, progress > 0.55 { s.life *= 0.45 + 0.55 * pow(sin(f * 1.7 + angle), 2) }
        }
        if seconds < 0 || expired { s.life = 0 }
        return s
    }
    func paperCorners(seconds: Double) -> [CGPoint] {
        let s = at(seconds: seconds), f = max(0, seconds * 60)
        let w = wobble + wobbleSpeed * f, t = tilt + 0.1 * f
        let wx = s.x + 5.5 * cos(w), wy = s.y + 5.5 * sin(w)
        let j = 2.5 + 0.5 * sin(angle + f * 2.17), tx = j * cos(t), ty = j * sin(t)
        return [CGPoint(x: s.x, y: s.y), CGPoint(x: wx, y: s.y + ty), CGPoint(x: wx + tx, y: wy + ty), CGPoint(x: s.x + tx, y: wy)]
    }
}

func englishSparkParticles(effect: EnglishKeyEffect = .shockwave, intensity: Double, combo: Int = 0,
                           glyph: String = "", emission: EnglishSparkEmission? = nil, random: () -> Double) -> [EnglishSparkParticle] {
    guard effect != .off else { return [] }
    if effect == .shockwave { return englishShockParticles(intensity: intensity, combo: combo, glyph: glyph, emission: emission, random: random) }
    let i = min(5, max(1, intensity)), combo = min(20, max(0, combo)), scale = 1 + 0.12 * (min(5, max(1, intensity)) - 1)
    func range(_ a: Double, _ b: Double) -> Double { a + (b - a) * random() }
    func color(_ colors: [UInt32]) -> UInt32 { colors[Int(random() * Double(colors.count))] }
    var out: [EnglishSparkParticle] = []
    switch effect {
    case .off: break
    case .power:
        let n = Int(((5 + (random() * 10).rounded()) * (1 + 0.15 * (i - 1))).rounded())
        let rgb = englishSparkHSL(random() * 360 + range(-10, 10), range(0.5, 0.8))
        for _ in 0..<n {
            out.append(EnglishSparkParticle(kind: .power, vx: range(-1, 1) * scale, vy: range(-3.5, -1.5) * scale,
                radius: 1.5, duration: log(0.1) / log(0.96) / 60, color: rgb))
        }
    case .confetti:
        let n = Int((Double(6 + min(combo, 14)) * (1 + 0.05 * (i - 1))).rounded())
        for _ in 0..<n {
            let a = -Double.pi / 2 + range(-35, 35) * .pi / 180, v = (14 + Double(combo) * 0.4) * range(0.5, 1.5) * scale
            out.append(EnglishSparkParticle(kind: .paper, vx: cos(a) * v, vy: sin(a) * v, radius: 2.75, drag: 0.9,
                duration: 70.0 / 60, angle: random() * 2 * .pi, wobble: random() * 10,
                wobbleSpeed: min(0.11, range(0.05, 0.15)), tilt: range(0.25, 0.75) * .pi, color: color(englishConfettiColors)))
        }
    case .fireworks:
        let flowers = 1 + Int((i - 1) / 2), rays = 20 + Int((i - 1) * 5)
        for flower in 0..<flowers {
            let x = Double(flower - (flowers - 1) / 2) * 28, y = -28.0 - Double(flower % 2) * 18
            let rgb = englishSparkHSL(random() * 360, 0.65), duration = range(0.8, 1.2)
            for ray in 0..<rays {
                let a = 2 * Double.pi * (Double(ray) + random() * 0.4) / Double(rays), v = range(1.8, 3.6) * scale
                out.append(EnglishSparkParticle(kind: .firework, x: x, y: y, vx: cos(a) * v, vy: sin(a) * v,
                    radius: range(0.65, 1.2), gravity: 0.025, drag: 0.975, duration: duration, angle: a, color: rgb))
            }
        }
    case .shockwave: break
    }
    return out
}

struct EnglishSparkField {
    struct Entry { let particle: EnglishSparkParticle; let born: Date; let origin: CGPoint }
    private(set) var entries: [Entry] = []
    private var lastCombo = 0
    mutating func emit(at date: Date, origin: CGPoint, effect: EnglishKeyEffect = .shockwave,
                       intensity: Double, combo: Int = 0, glyph: String = "", key: Int = 0, line: CGRect? = nil, random: () -> Double) {
        prune(at: date)
        entries.removeAll { $0.particle.kind == .ghost || $0.particle.kind == .heat || date.timeIntervalSince($0.born) < $0.particle.delay }
        if effect == .off { entries.removeAll(); return }
        let emission = EnglishSparkEmission(key: key, milestone: combo > 0 && combo % 25 == 0 && combo != lastCombo, line: line ?? CGRect(x: -90, y: -18, width: 100, height: 30))
        lastCombo = combo
        entries += englishSparkParticles(effect: effect, intensity: intensity, combo: combo, glyph: glyph, emission: emission, random: random)
            .map { Entry(particle: $0, born: date, origin: origin) }
        if entries.count > 500 { entries.removeFirst(entries.count - 500) }
    }
    mutating func prune(at date: Date) { entries.removeAll { date.timeIntervalSince($0.born) >= $0.particle.delay && $0.particle.at(seconds: date.timeIntervalSince($0.born)).life <= 0 } }
}
