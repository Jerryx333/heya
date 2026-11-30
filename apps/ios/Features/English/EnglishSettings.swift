import Foundation

/// The page's own settings (example.invalid's 偏好 and 体验 tabs, its defaults), kept on this phone only.
struct EnglishSettings: Codable, Equatable {
    /// How the words over the slots show (example.invalid 提示逻辑): always, as tracing (its default), or until the first key.
    enum Hint: String, Codable, CaseIterable { case always, untilTyping }

    /// The key sound: a pack's id in `EnglishSound.keyPacks` or off. Defaults to tick.
    var keyEffect = EnglishKeyEffect.confetti
    var keySound = "tick"
    var rewardSound = true
    /// The wrong sound: duang (example.invalid's bonk), buzzer or off.
    var errorSound = "duang"
    var particles = true
    var shake = true
    var combo = true
    var autoRead = true
    /// 1, 0.75 or 0.5: the Mac makes the voice at that pace, so the pitch stays.
    var rate = "1"
    /// How many times each is read, 1–3, 0.8 s apart.
    var readTimes = 1
    var hint = Hint.always
    var showIpa = true
    var showMeaning = true
    /// 打字小猫: the cat typing along at the side of the round, on unless turned off.
    var typingCat = true

    static let rates = ["1", "0.75", "0.5"]
    private static let key = "english.settings.v1"

    static func load(_ defaults: UserDefaults = .standard) -> EnglishSettings {
        guard let data = defaults.data(forKey: key), let saved = try? JSONDecoder().decode(EnglishSettings.self, from: data) else {
            return EnglishSettings()
        }
        return saved
    }

    func save(_ defaults: UserDefaults = .standard) {
        if let data = try? JSONEncoder().encode(self) { defaults.set(data, forKey: Self.key) }
    }

    init() {}

    // A field this version doesn't know, or one missing, keeps its default rather than losing them all.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let base = EnglishSettings()
        // Before  the two sounds were on or off: off stays off, on takes the default.
        let keySound = (try? c.decode(String.self, forKey: .keySound))
            ?? ((try? c.decode(Bool.self, forKey: .keySound)) == false ? "off" : base.keySound)
        self.keySound = EnglishSound.keyPacks.contains { $0.id == keySound } ? keySound : base.keySound
        rewardSound = (try? c.decode(Bool.self, forKey: .rewardSound)) ?? base.rewardSound
        let errorSound = (try? c.decode(String.self, forKey: .errorSound))
            ?? ((try? c.decode(Bool.self, forKey: .errorSound)) == false ? "off" : base.errorSound)
        self.errorSound = EnglishSound.wrongSounds.contains { $0.id == errorSound } ? errorSound : base.errorSound
        keyEffect = .migrated(try? c.decode(String.self, forKey: .keyEffect))
        particles = (try? c.decode(Bool.self, forKey: .particles)) ?? base.particles
        shake = (try? c.decode(Bool.self, forKey: .shake)) ?? base.shake
        combo = (try? c.decode(Bool.self, forKey: .combo)) ?? base.combo
        autoRead = (try? c.decode(Bool.self, forKey: .autoRead)) ?? base.autoRead
        let rate = (try? c.decode(String.self, forKey: .rate)) ?? base.rate
        self.rate = Self.rates.contains(rate) ? rate : base.rate
        readTimes = min(3, max(1, (try? c.decode(Int.self, forKey: .readTimes)) ?? base.readTimes))
        hint = (try? c.decode(Hint.self, forKey: .hint)) ?? base.hint
        showIpa = (try? c.decode(Bool.self, forKey: .showIpa)) ?? base.showIpa
        showMeaning = (try? c.decode(Bool.self, forKey: .showMeaning)) ?? base.showMeaning
        typingCat = (try? c.decode(Bool.self, forKey: .typingCat)) ?? base.typingCat
    }
}

/// The streak's levels (example.invalid's ComboCounter): slower than example.invalid's, which tops out at 5 (「档位别升
/// 太快」).
enum EnglishCombo {
    enum Tone: Equatable { case online, accent, amber }

    static func level(_ count: Int) -> (label: String, tone: Tone, glow: Bool) {
        switch count {
        case ..<5: return ("GREAT", .online, false)
        case ..<10: return ("AMAZING", .online, false)
        case ..<20: return ("UNSTOPPABLE", .accent, false)
        case ..<35: return ("PERFECT", .accent, true)
        default: return ("LEGENDARY", .amber, true)
        }
    }

    /// Which of the six rising notes a streak of `count` plays: up one each, round again after the sixth.
    static func note(_ count: Int) -> Int { (max(1, count) - 1) % 6 + 1 }
}
