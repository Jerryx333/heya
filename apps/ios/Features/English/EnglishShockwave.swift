import Foundation

struct EnglishSparkEmission {
    var key: Int
    var milestone: Bool
    var line: CGRect
}

func englishHeatColor(_ heat: Double) -> UInt32 {
    let stops: [(Double, UInt32)] = [(0, 0xffcc70), (0.42, 0xff923a), (0.74, 0xff4c26), (1, 0xff2018)]
    let heat = min(1, max(0, heat))
    for n in 1..<stops.count where heat <= stops[n].0 {
        let (at, low) = stops[n-1], (end, high) = stops[n], mix = (heat-at)/(end-at)
        var rgb: UInt32 = 0
        for shift in [16, 8, 0] {
            let a = Double((low >> shift) & 255), b = Double((high >> shift) & 255)
            rgb |= UInt32((a+(b-a)*mix).rounded()) << shift
        }
        return rgb
    }
    return 0xff2018
}

// 与 Mac key_shockwave.go 相同；不增加自己的连击、声音或文字颜色状态。
func englishShockParticles(intensity: Double, combo: Int, glyph: String,
                           emission: EnglishSparkEmission?, random: () -> Double) -> [EnglishSparkParticle] {
    let combo = max(0, combo), density = 1 + 0.5 * (min(5, max(1, intensity))-1)
    let power = min(1.5, 0.7+Double(combo)*0.012)
    var heat = sqrt(min(1, Double(combo)/20))
    let accent: UInt32 = combo >= 20 ? 0xf25a5a : combo >= 8 ? 0xf7ad31 : 0x4d93f8
    let fire = englishHeatColor(heat)
    let e = emission ?? EnglishSparkEmission(key: combo, milestone: combo > 0 && combo % 25 == 0,
                                              line: CGRect(x: -90, y: -18, width: 100, height: 30))
    func range(_ a: Double, _ b: Double) -> Double { a+(b-a)*random() }
    var out: [EnglishSparkParticle] = []
    func spawn(_ count: Double, _ power: Double, _ spread: Double, _ colors: [UInt32]) {
        for _ in 0..<Int((count*density).rounded()) {
            let a = range(-Double.pi*0.94, -Double.pi*0.06), v = range(70, 285)*power
            let kind: EnglishSparkParticle.Kind = random() < 0.3 ? .streak : .square
            var p = EnglishSparkParticle(kind: kind, x: range(-5, 5), y: range(-4, 3),
                vx: (cos(a)*v+range(-70, 70)*spread)/60, vy: sin(a)*v*range(0.72, 1.08)/60,
                radius: range(1.8, 5.4)*(0.7+power*0.35)/2, gravity: range(700, 980)/3600,
                drag: range(0.984, 0.995), duration: range(0.34, 0.8), angle: range(0, 2 * .pi), spin: range(-9, 9))
            p.color = random() < 0.16 ? 0xffffff : colors[Int(random()*Double(colors.count))]
            out.append(p)
        }
    }
    func embers(_ x: Double, _ y: Double, _ count: Double, _ strength: Double, _ spread: Double) {
        for _ in 0..<Int((count*density).rounded()) {
            var p = EnglishSparkParticle(kind: .ember, x: x+range(-spread, spread), y: y+range(-2, 6),
                vx: range(-26, 26)/60, vy: range(-92, -34)/60, radius: range(1, 2.6)*(0.8+strength*0.6),
                gravity: range(-105, -38)/3600, drag: range(0.986, 0.996), duration: range(0.34, 0.82))
            p.color = random() < 0.22 ? 0xfff2c9 : englishHeatColor(strength)
            out.append(p)
        }
    }
    if e.key > 0 && e.key % 3 == 0 {
        out.append(EnglishSparkParticle(kind: .wave, radius: 18+power*12, duration: 0.28, lineWidth: 1+power*0.5, color: accent))
    }
    spawn(4+min(4, Double(combo)*0.04), power, 0.85, [accent, fire, 0xf7ad31, 0xf25a5a])
    embers(e.line.minX+range(e.line.width*0.1, e.line.width*0.9), e.line.maxY-4, 2+min(6, Double(combo)*0.1), heat, 22)
    out.append(EnglishSparkParticle(kind: .strike, y: -e.line.height*0.32, duration: 0.2, power: power, color: accent))
    if !glyph.isEmpty {
        out.append(EnglishSparkParticle(kind: .ghost, radius: 26, duration: 0.24, angle: range(-0.08, 0.08), power: power, color: accent, glyph: glyph))
    }
    if e.milestone {
        out.append(EnglishSparkParticle(kind: .wave, radius: 92, duration: 0.55, lineWidth: 2.6, color: 0xf7ad31))
        out.append(EnglishSparkParticle(kind: .strike, y: -e.line.height*0.32, duration: 0.2, power: 2.8, color: 0xf7ad31))
        spawn(26, 1.8, 1.3, [0xf7ad31, 0xf25a5a, fire, 0xfff2c9]); embers(0, -8, 20, 1, 36); heat = 1
    }
    if heat > 0 {
        out.append(EnglishSparkParticle(kind: .heat, duration: 2.4, tilt: e.milestone ? 1 : 0, power: 1.05, heat: heat, line: e.line, color: fire))
    }
    // drawHeat 的补余烬按固定 60Hz 预排，不随设备刷新率改变密度。
    if heat > 0 {
        for frame in 1..<144 {
            let age = Double(frame)/60, strength = heat*min(1,(1-age/2.4)*3)
            guard strength > 0.08 && random() < 0.18+strength*0.22 else { continue }
            let begin = out.count
            embers(e.line.minX+range(e.line.width*0.08,e.line.width*0.92),e.line.maxY-range(2,8),1,strength,4)
            for n in begin..<out.count { out[n].delay = age }
        }
    }
    return out
}
