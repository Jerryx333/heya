import XCTest
@testable import Heya

final class EnglishSparkTests: XCTestCase {
    func testParticleGeneration() {
        for effect in EnglishKeyEffect.allCases {
            for intensity in [1.0, 5.0] {
                for roll in [0.0, 0.3, 0.7, 0.9999] {
                    let ps = englishSparkParticles(effect: effect, intensity: intensity, combo: 20, glyph: "a", random: { roll })
                    let bounds: ClosedRange<Int>
                    switch effect {
                    case .shockwave: bounds = intensity == 1 ? 12...12 : 29...29
                    case .power: bounds = intensity == 1 ? 5...15 : 8...24
                    case .confetti: bounds = intensity == 1 ? 20...20 : 24...24
                    case .fireworks: bounds = intensity == 1 ? 20...20 : 120...120
                    case .off: bounds = 0...0
                    }
                    XCTAssertTrue(bounds.contains(ps.filter { $0.delay == 0 }.count), "\(effect): \(ps.count)")
                    let scale = 1 + 0.12 * (intensity - 1)
                    for p in ps {
                        XCTAssertTrue((0.0...(p.kind == .heat ? 2.4 : 1.2)).contains(p.duration)); XCTAssertGreaterThan(p.radius, 0)
                        XCTAssertEqual(p.at(seconds: p.delay+p.duration).life, 0)
                        switch p.kind {
                        case .power:
                            XCTAssertLessThanOrEqual(abs(p.vx), scale)
                            XCTAssertTrue((-3.5*scale ... -1.5*scale).contains(p.vy)); XCTAssertEqual(p.radius, 1.5)
                        case .paper:
                            XCTAssertTrue(englishConfettiColors.contains(p.color))
                            XCTAssertTrue((11*scale-1e-9 ... 33*scale+1e-9).contains(hypot(p.vx,p.vy)))
                            XCTAssertEqual(p.duration, 70.0/60); XCTAssertEqual(p.drag, 0.9)
                        case .firework:
                            XCTAssertTrue((0.8...1.2).contains(p.duration)); XCTAssertLessThanOrEqual(p.y, -28)
                            XCTAssertTrue((1.8*scale-1e-9 ... 3.6*scale+1e-9).contains(hypot(p.vx,p.vy)))
                        case .square, .streak:
                            XCTAssertTrue((700.0/3600 ... 980.0/3600).contains(p.gravity)); XCTAssertLessThan(p.vy, 0)
                        default: break
                        }
                    }
                }
            }
        }
        for combo in [0, 9, 10, 20] {
            let ps = englishSparkParticles(intensity: 5, combo: combo, glyph: "a", random: { 0.5 })
            XCTAssertTrue(ps.contains { $0.kind == .ember })
            XCTAssertEqual(ps.filter { $0.kind == .wave }.count, combo > 0 && combo % 3 == 0 ? 1 : 0)
            XCTAssertEqual(ps.filter { $0.kind == .ghost }.count, 1)
        }
    }

    func testShockwaveReferenceAndMilestone() {
        for (heat, color) in [(0.0, UInt32(0xffcc70)), (0.42, 0xff923a), (0.74, 0xff4c26), (1, 0xff2018)] {
            XCTAssertEqual(englishHeatColor(heat), color)
        }
        for key in 1...26 {
            let e = EnglishSparkEmission(key: key, milestone: key == 25, line: CGRect(x: -250, y: -20, width: 260, height: 30))
            let ps = englishSparkParticles(intensity: 1, combo: key, glyph: "a", emission: e, random: { 0.5 })
            XCTAssertEqual(ps.filter { $0.kind == .wave }.count, (key % 3 == 0 ? 1 : 0) + (key == 25 ? 1 : 0))
            XCTAssertEqual(ps.filter { $0.kind == .strike }.count, key == 25 ? 2 : 1)
            XCTAssertTrue(ps.contains { $0.kind == .ember })
            XCTAssertEqual(ps.first { $0.kind == .heat }?.line.width, 260)
            XCTAssertEqual(ps.first { $0.kind == .ghost }?.color, key >= 20 ? 0xf25a5a : key >= 8 ? 0xf7ad31 : 0x4d93f8)
            if key == 25 { XCTAssertGreaterThanOrEqual(ps.filter { $0.kind == .square }.count, 30) }
        }
        let ghost = EnglishSparkParticle(kind: .ghost, radius: 26, duration: 0.24, angle: 0.08, power: 1)
        XCTAssertLessThan(ghost.at(seconds: 0.2).radius, ghost.at(seconds: 0).radius)
        XCTAssertLessThan(abs(ghost.at(seconds: 0.2).angle), abs(ghost.at(seconds: 0).angle))
        var field = EnglishSparkField()
        let date = Date(timeIntervalSince1970: 1000)
        field.emit(at: date, origin: .zero, intensity: 1, combo: 25, key: 25, random: { 0.5 })
        let first = field.entries.count
        field.emit(at: date, origin: .zero, intensity: 1, combo: 25, key: 26, random: { 0.5 })
        XCTAssertLessThan(field.entries.count - first, first, "同一答对连击档只爆发一次")
    }

    func testHeatKeepsEmittingAndCancelsOldPendingEmbers() {
        var field = EnglishSparkField()
        let date = Date(timeIntervalSince1970: 1000)
        field.emit(at: date, origin: .zero, intensity: 1, combo: 20, key: 1, random: { 0.3 })
        let pending = field.entries.filter { $0.particle.delay > 0 }
        XCTAssertFalse(pending.isEmpty)
        for entry in pending {
            XCTAssertEqual(entry.particle.at(seconds: 0).life, 0)
            XCTAssertGreaterThan(entry.particle.at(seconds: entry.particle.delay).life, 0)
        }
        field.emit(at: date.addingTimeInterval(0.1), origin: .zero, intensity: 1, combo: 20, key: 2, random: { 0.3 })
        XCTAssertFalse(field.entries.contains { $0.born == date && $0.particle.delay > 0.1 })
        field.prune(at: date.addingTimeInterval(4))
        XCTAssertTrue(field.entries.isEmpty)
    }

    func testFramePhysics() {
        for kind: EnglishSparkParticle.Kind in [.power, .paper, .square, .ember, .firework] {
            let p = EnglishSparkParticle(kind: kind, vx: 4, vy: -3, radius: 2, gravity: 0.2, drag: 0.95, duration: 1.2)
            var x = 0.0, y = 0.0, vx = p.vx, vy = p.vy, alpha = 1.0
            for frame in 1...30 {
                switch kind {
                case .power: vy += 0.075; x += vx; y += vy; alpha *= 0.96
                case .paper: x += vx; y += vy + 2.7; vx *= p.drag; vy *= p.drag
                default: vy += p.gravity; vx *= p.drag; vy *= p.drag; x += vx; y += vy
                }
                let state = p.at(seconds: Double(frame)/60)
                XCTAssertEqual(state.x, x, accuracy: 1e-9); XCTAssertEqual(state.y, y, accuracy: 1e-9)
                if kind == .power { XCTAssertEqual(state.life, alpha, accuracy: 1e-9) }
            }
        }
    }

    func testSettingsMigrationAndOff() throws {
        XCTAssertEqual(EnglishSettings().keyEffect, .confetti)
        for value in ["", "party", "explosion", "unknown"] + EnglishKeyEffect.allCases.map(\.rawValue) {
            let data = Data("{\"particles\":false,\"keyEffect\":\"\(value)\"}".utf8)
            let settings = try JSONDecoder().decode(EnglishSettings.self, from: data)
            let expected = EnglishKeyEffect(rawValue: value) ?? .confetti
            XCTAssertEqual(settings.keyEffect, expected)
            XCTAssertEqual(EnglishKeyEffect.migrated(value), expected)
            XCTAssertFalse(settings.particles)
            XCTAssertEqual(try JSONDecoder().decode(EnglishSettings.self, from: JSONEncoder().encode(settings)), settings)
        }
        let old = try JSONDecoder().decode(EnglishSettings.self, from: Data("{\"particles\":false}".utf8))
        XCTAssertEqual(old.keyEffect, .confetti); XCTAssertFalse(old.particles)
        var field = EnglishSparkField()
        for _ in 0..<5 { field.emit(at: Date(), origin: .zero, intensity: 5, combo: 20, glyph: "a", random: { 0.5 }) }
        XCTAssertEqual(field.entries.filter { $0.particle.kind == .ghost }.count, 1)
        field.emit(at: Date(), origin: .zero, effect: .off, intensity: 5, random: { 0.5 })
        XCTAssertTrue(field.entries.isEmpty)
    }

    func testIntensity() {
        XCTAssertEqual(englishSparkIntensity(deltaMilliseconds: 500, combo: 0), 1)
        XCTAssertEqual(englishSparkIntensity(deltaMilliseconds: 50, combo: 20), 5)
        XCTAssertEqual(englishSparkIntensity(deltaMilliseconds: 100, combo: 10), 34.0 / 9, accuracy: 0.0001)
        XCTAssertEqual(englishSparkIntensity(deltaMilliseconds: .greatestFiniteMagnitude, combo: 0), 1)
        XCTAssertEqual(englishSparkIntensity(deltaMilliseconds: .infinity, combo: 0), 1)
        XCTAssertEqual(englishSparkIntensity(deltaMilliseconds: .nan, combo: 0), 1)
        XCTAssertEqual(englishSparkIntensity(deltaMilliseconds: -100, combo: 999), 5)
    }

    func testParticleLimitExpiryAndFixedOrigin() {
        var field = EnglishSparkField()
        let date = Date(timeIntervalSince1970: 1000)
        for _ in 0..<100 {
            field.emit(at: date, origin: CGPoint(x: 123, y: 234), intensity: 5, random: { 0.9 })
        }
        XCTAssertEqual(field.entries.count, 500)
        field.emit(at: date, origin: CGPoint(x: 999, y: 999), intensity: 1, random: { 0 })
        XCTAssertEqual(field.entries.count, 500)
        XCTAssertEqual(field.entries.first?.origin, CGPoint(x: 123, y: 234))
        XCTAssertEqual(field.entries.last?.origin, CGPoint(x: 999, y: 999))
        field.prune(at: date.addingTimeInterval(2))
        XCTAssertTrue(field.entries.isEmpty)
    }

    @MainActor func testTypingCapturesOriginalSlotAndResetsAfterLeaving() async {
        var clock = Date(timeIntervalSince1970: 1000)
        let server = StubServer { request in
            if request.target.hasSuffix("/api/packs") {  // 课程目录：start 先读目录再按课出题
                return .json(#"{"version":2,"courses":[],"packs":[{"id":"spark","title":"Spark","count":1,"position":0,"studied":0}],"current":"spark"}"#)
            }
            if request.target.contains("/api/practice") {
                return .json(#"{"version":1,"items":[{"id":"spark","text":"go home","zh":"回家","steps":[]}]}"#)
            }
            return .json("{}")
        }
        let model = EnglishModel(context: FeatureContext(name: "english", client: server.client()), now: { clock })
        model.settings.autoRead = false
        await model.start(.sentence)
        model.type("g")
        XCTAssertEqual(model.sparkIntensity, 1)
        clock.addTimeInterval(0.1)
        model.type("o")
        XCTAssertEqual(model.slots.active, 1)
        XCTAssertEqual(model.sparkSlot, 0)
        XCTAssertEqual(model.sparkKeys, 2)
        XCTAssertGreaterThan(model.sparkIntensity, 2.7)
        model.click("read")
        model.delete()
        XCTAssertEqual(model.sparkKeys, 2, "工具和删除不产生打字火花")
        XCTAssertEqual(model.slots.active, 0)
        XCTAssertEqual(model.slots.inputs, ["go", ""], "空格上的删除只回到上一格，不删字母")
        model.type("o")
        XCTAssertEqual(model.sparkKeys, 2, "已满格忽略输入，不产生新火花")
        model.delete()
        XCTAssertEqual(model.slots.inputs, ["g", ""], "再删一次才给返回后的首键留出空间")
        model.hidden()
        await model.shown()
        clock.addTimeInterval(0.1)
        model.type("o")
        XCTAssertEqual(model.slots.inputs, ["go", ""])
        XCTAssertEqual(model.sparkKeys, 3, "返回后的字母确实产生了新火花")
        XCTAssertEqual(model.sparkIntensity, 1, "离开后不延续快速输入")
        model.hidden()
    }

    @MainActor func testLeavingKeepsComboContributionAndNewRoundResetsSpeed() async {
        var clock = Date(timeIntervalSince1970: 1000)
        let server = StubServer { request in
            if request.target.hasSuffix("/api/packs") {  // 课程目录：start 先读目录再按课出题
                return .json(#"{"version":2,"courses":[],"packs":[{"id":"spark","title":"Spark","count":1,"position":0,"studied":0}],"current":"spark"}"#)
            }
            if request.target.contains("/api/practice") {
                return .json(#"{"version":1,"items":[{"id":"first","text":"go","zh":"走","steps":[]},{"id":"second","text":"go home","zh":"回家","steps":[]}]}"#)
            }
            return .json("{}")
        }
        let model = EnglishModel(context: FeatureContext(name: "english", client: server.client()), now: { clock })
        model.settings.autoRead = false
        model.settings.rewardSound = false
        // 手动前进，避免测试依赖答对后的真实计时器。
        model.pace = (.seconds(60), .seconds(60))
        await model.start(.sentence)
        model.type("g")
        clock.addTimeInterval(0.1)
        model.type("o")
        XCTAssertTrue(model.settled)
        XCTAssertEqual(model.combo, 1)
        model.skip()
        XCTAssertEqual(model.index, 1)
        clock.addTimeInterval(0.1)
        model.type("g")
        XCTAssertEqual(model.sparkKeys, 3)
        XCTAssertEqual(model.sparkIntensity, 1.1, accuracy: 0.0001, "换题首键只保留连击贡献")
        clock.addTimeInterval(0.1)
        model.type("o")
        XCTAssertGreaterThan(model.sparkIntensity, 2.8)

        model.hidden()
        await model.shown()
        clock.addTimeInterval(0.1)
        model.type("h")
        XCTAssertEqual(model.slots.inputs, ["go", "h"])
        XCTAssertEqual(model.sparkKeys, 5)
        XCTAssertEqual(model.combo, 1)
        XCTAssertEqual(model.sparkIntensity, 1.1, accuracy: 0.0001, "离开只清速度，不改连击")

        clock.addTimeInterval(0.1)
        model.type("o")
        XCTAssertGreaterThan(model.sparkIntensity, 2.8)
        await model.again()
        clock.addTimeInterval(0.1)
        model.type("g")
        XCTAssertEqual(model.slots.inputs, ["g"])
        XCTAssertEqual(model.sparkKeys, 7)
        XCTAssertEqual(model.combo, 0)
        XCTAssertEqual(model.sparkIntensity, 1, "换组后不延续快速输入")
        model.hidden()
    }
}
