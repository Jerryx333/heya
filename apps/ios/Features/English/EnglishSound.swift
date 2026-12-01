import AVFoundation

/// The page's sounds (example.invalid's useSoundEffects and ComboCounter): a click on every key and a soft bonk on a
/// wrong word, both made here as in its Web Audio (no lag: the buffers are ready before the first key); the six
/// rising streak notes and the success chime are example.invalid's own files (kept in Sounds/, its CDN may go away).
/// Everything plays through one engine, mixed with other audio, and the silent switch doesn't mute it.
///
/// The key sound is picked: example.invalid's 18 mechanical
/// packs, cut to a short clip a key (index in apps/desktop/internal/features/english/sounds/keys, made by scripts/english-key-sounds.py; the phone reads lossless ALAC copies in Features/English/Sounds, as AVAudioFile cannot read the Mac's Ogg) — a letter plays its own key,
/// delete, return and space theirs, any other a letter at random — or four made here, or none. The picked pack is
/// read into memory before the first key. The wrong sound is example.invalid's bonk or its buzzer, or none.
@MainActor
final class EnglishSound {
    /// The key sounds to pick from, example.invalid's names (its packNameMap); `click` is the one made here before.
    nonisolated static var keyPacks: [(id: String, name: String)] { [
        ("off", ET.t.off), ("click", ET.t.click), ("typewriter", ET.t.typewriter), ("bubble", ET.t.bubble),
        ("tick", ET.t.tick),
        ("cherrymx-blue-abs", ET.t.blueABS), ("cherrymx-blue-pbt", ET.t.bluePBT),
        ("cherrymx-black-abs", ET.t.blackABS), ("cherrymx-black-pbt", ET.t.blackPBT),
        ("cherrymx-brown-abs", ET.t.brownABS), ("cherrymx-brown-pbt", ET.t.brownPBT),
        ("cherrymx-red-abs", ET.t.redABS), ("cherrymx-red-pbt", ET.t.redPBT),
        ("mxblue-travel", ET.t.blueFull), ("mxblack-travel", ET.t.blackFull),
        ("mxbrown-travel", ET.t.brownFull), ("cream-travel", ET.t.creamFull), ("nk-cream", ET.t.nkCream),
        ("holy-pandas", ET.t.holyPandas), ("topre-purple-hybrid-pbt", ET.t.toprePurple),
        ("eg-crystal-purple", ET.t.crystalPurple), ("eg-oreo", ET.t.oreo), ("turquoise", ET.t.turquoise)
    ] }
    nonisolated static let synths: Set<String> = ["click", "typewriter", "bubble", "tick"]
    nonisolated static var wrongSounds: [(id: String, name: String)] { [("duang", ET.t.duang), ("buzzer", ET.t.buzzer), ("off", ET.t.off)] }

    /// A pack read in: its clips, and which clip each key plays (a–z, back, enter, space, some punctuation).
    struct Pack {
        let clips: [AVAudioPCMBuffer]
        let keys: [String: Int]

        /// The clip a key plays: its own, or a letter's at random (example.invalid, a key the pack hasn't).
        func clip(_ key: String) -> AVAudioPCMBuffer? {
            if let i = keys[key], clips.indices.contains(i) { return clips[i] }
            let letters = keys.filter { $0.key.count == 1 && $0.key.first!.isLetter }.map(\.value)
            guard let i = letters.randomElement(), clips.indices.contains(i) else { return clips.first }
            return clips[i]
        }
    }

    private let engine = AVAudioEngine()
    private var players: [AVAudioPlayerNode] = []
    private var next = 0
    private let format = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 1)!
    private var click: AVAudioPCMBuffer?
    private var typewriter: AVAudioPCMBuffer?
    private var bubble: AVAudioPCMBuffer?
    private var tick: AVAudioPCMBuffer?
    private var bonk: AVAudioPCMBuffer?
    private var buzzer: AVAudioPCMBuffer?
    private var pack: (id: String, pack: Pack?)?
    private var notes: [Int: AVAudioPCMBuffer] = [:]
    private var chime: AVAudioPCMBuffer?
    private var started = false

    init() {
        for _ in 0..<6 {
            let player = AVAudioPlayerNode()
            engine.attach(player)
            engine.connect(player, to: engine.mainMixerNode, format: format)
            players.append(player)
        }
        // example.invalid's click: sine 800 → 600 Hz over 50 ms, gain 0.15 → 0.01 over 80 ms.
        click = tone(seconds: 0.08) { t in
            let f = 800 - 200 * min(1, t / 0.05)
            return (sin(2 * .pi * f * t), 0.15 * pow(0.01 / 0.15, min(1, t / 0.08)))
        }
        // Its typewriter: white noise through a 1 kHz low-pass, gain 0.15 → 0.01 over 50 ms, 0.1 s of it.
        var low = LowPass(cutoff: 1000, rate: format.sampleRate)
        typewriter = tone(seconds: 0.1) { t in
            (low.next(.random(in: -1...1)), 0.15 * pow(0.01 / 0.15, min(1, t / 0.05)))
        }
        // Its bubble: sine 400 → 1200 Hz (exponential) over 0.1 s, gain 0.1 → 0.01.
        bubble = tone(seconds: 0.1) { t in
            let cycles = 400 * 0.1 / log(3) * (pow(3, t / 0.1) - 1)
            return (sin(2 * .pi * cycles), 0.1 * pow(0.1, t / 0.1))
        }
        // Tick: after the key sound in a video the owner liked, a dull ~150 Hz knock (98% of its energy under 300 Hz over 21 keys, 93% for the first alone) with a faint 1.5 kHz ring.
        // 30 ms 缓冲：150 Hz 闷咚（衰减 5 ms）+ 0.25 倍 1500 Hz 泛音（3 ms）+ 0.15 倍噪声（0.4 ms）。
        // 起音 0.8 ms、末尾 3 ms 淡出、总增益 0.5；与 Mac 同样从种子 1 逐样本推进 UInt32 LCG。
        // LCG: x = x * 1664525 + 1013904223（模 2^32），n = x / 2^32 * 2 - 1。
        var tickNoise: UInt32 = 1
        tick = tone(seconds: 0.03) { t in
            tickNoise = tickNoise &* 1664525 &+ 1013904223
            let noise = Double(tickNoise) / 4294967296 * 2 - 1
            let attack = min(1, t / 0.0008)
            let release = min(1, max(0, (0.03 - t) / 0.003))
            let body = sin(2 * .pi * 150 * t) * exp(-t / 0.005)
            let ring = 0.25 * sin(2 * .pi * 1500 * t) * exp(-t / 0.003)
            let click = 0.15 * noise * exp(-t / 0.0004)
            return (body + ring + click, 0.5 * attack * release)
        }
        // Its buzzer: sawtooth 100 → 50 Hz over 0.3 s, gain 0.2 → 0.01.
        buzzer = tone(seconds: 0.3) { t in
            let cycles = 100 * t - 50 / 0.6 * t * t
            return (2 * cycles.truncatingRemainder(dividingBy: 1) - 1, 0.2 * pow(0.05, t / 0.3))
        }
        // Its bonk: a triangle falling 150 → 100 Hz with a sine at 215 Hz, both at full,
        // (exponential) over 0.2 s, gain 0.2 → 0.01 over 0.25 s, 0.3 s of it (: the one before fell too far).
        bonk = tone(seconds: 0.3) { t in
            var cycles = 150 * 0.2 / log(1.5) * (1 - pow(2.0 / 3, min(t, 0.2) / 0.2))
            if t > 0.2 { cycles += 100 * (t - 0.2) }
            let triangle = 4 * abs(cycles.truncatingRemainder(dividingBy: 1) - 0.5) - 1
            return (triangle + sin(2 * .pi * 215 * t), 0.2 * pow(0.05, min(t, 0.25) / 0.25))
        }
        for n in 1...6 { notes[n] = file("sfx_combo_\(n)") }
        chime = file("sfx_milestone_1")
    }

    /// Plays through the silent switch, alongside other audio; called as the page shows.
    func start() {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .default, options: .mixWithOthers)
        try? session.setActive(true)
        if !engine.isRunning { try? engine.start() }
        started = engine.isRunning
        for player in players where !player.isPlaying { player.play() }
    }

    func stop() {
        engine.pause()
        started = false
    }

    /// A key in the picked sound: `key` is a–z, a digit or punctuation, back, enter or space; another plays a letter's.
    func key(_ key: String, sound: String) {
        switch sound {
        case "off": return
        case "click": play(click, volume: 1)
        case "typewriter": play(typewriter, volume: 1)
        case "bubble": play(bubble, volume: 1)
        case "tick": play(tick, volume: 1)
        default: play(load(sound)?.clip(key), volume: 1)
        }
    }

    func wrong(_ sound: String) {
        switch sound {
        case "off": return
        case "buzzer": play(buzzer, volume: 1)
        default: play(bonk, volume: 1)
        }
    }

    /// Reads a pack in, before its first key (the page calls this as it shows and as the pick changes); nil for a
    /// made sound or a pack not in the App.
    @discardableResult
    func load(_ id: String) -> Pack? {
        if let pack, pack.id == id { return pack.pack }
        let read = Self.synths.contains(id) || id == "off" ? nil : Self.readPack(id)
        pack = (id, read)
        return read
    }

    /// english-keys.json's line for the pack and its WAV, cut into its clips in the engine's format.
    static func readPack(_ id: String, bundle: Bundle = .main) -> Pack? {
        guard let indexURL = bundle.url(forResource: "english-keys", withExtension: "json"), let data = try? Data(contentsOf: indexURL),
              let index = try? JSONDecoder().decode([String: PackIndex].self, from: data), let entry = index[id],
              let url = bundle.url(forResource: "keys-\(id)", withExtension: "caf"), let file = try? AVAudioFile(forReading: url),
              file.processingFormat.channelCount == 1, file.processingFormat.sampleRate == 44_100,
              let whole = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
              (try? file.read(into: whole)) != nil, let source = whole.floatChannelData?[0]
        else { return nil }
        let format = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 1)!
        var clips: [AVAudioPCMBuffer] = []
        for span in entry.clips {
            guard span.count == 2, span[0] >= 0, span[1] > 0, span[0] + span[1] <= Int(whole.frameLength),
                  let clip = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(span[1])),
                  let out = clip.floatChannelData?[0] else { return nil }
            clip.frameLength = AVAudioFrameCount(span[1])
            out.update(from: source + span[0], count: span[1])
            clips.append(clip)
        }
        return Pack(clips: clips, keys: entry.keys)
    }

    private struct PackIndex: Decodable {
        let clips: [[Int]]
        let keys: [String: Int]
    }
    /// The streak's note, up one with each sentence or block typed right (volume 0.5, as example.invalid has it).
    func combo(_ count: Int) { play(notes[EnglishCombo.note(count)], volume: 0.5) }
    /// The whole sentence done (example.invalid's success chime, quiet at 0.18).
    func success() { play(chime, volume: 0.18) }

    private func play(_ buffer: AVAudioPCMBuffer?, volume: Float) {
        guard let buffer else { return }
        // 念 finishing while this page shows puts the session back to resting (silent switch obeyed).
        if !started || AVAudioSession.sharedInstance().category != .playback { start() }
        guard started else { return }
        let player = players[next]
        next = (next + 1) % players.count
        player.volume = volume
        player.scheduleBuffer(buffer, at: nil, options: .interrupts)
        if !player.isPlaying { player.play() }
    }

    private func tone(seconds: Double, _ sample: (Double) -> (Double, Double)) -> AVAudioPCMBuffer? {
        let frames = AVAudioFrameCount(seconds * format.sampleRate)
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames), let data = buffer.floatChannelData?[0] else { return nil }
        buffer.frameLength = frames
        for i in 0..<Int(frames) {
            let (wave, gain) = sample(Double(i) / format.sampleRate)
            data[i] = Float(wave * gain)
        }
        return buffer
    }

    private func file(_ name: String) -> AVAudioPCMBuffer? {
        guard let url = Bundle.main.url(forResource: name, withExtension: "mp3"), let file = try? AVAudioFile(forReading: url),
              let read = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
              (try? file.read(into: read)) != nil else { return nil }
        // To the engine's mono format, so every buffer goes to any player.
        guard let converter = AVAudioConverter(from: file.processingFormat, to: format),
              let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(Double(read.frameLength) * format.sampleRate / file.processingFormat.sampleRate) + 1024)
        else { return nil }
        var fed = false
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if fed { status.pointee = .endOfStream; return nil }
            fed = true
            status.pointee = .haveData
            return read
        }
        return error == nil ? out : nil
    }
}

/// Web Audio's default low-pass (a biquad, Q 1 dB), for the typewriter's noise.
private struct LowPass {
    private let b0, b1, b2, a1, a2: Double
    private var x1 = 0.0, x2 = 0.0, y1 = 0.0, y2 = 0.0

    init(cutoff: Double, rate: Double) {
        let w = 2 * .pi * cutoff / rate, q = pow(10, 1.0 / 20), alpha = sin(w) / (2 * q), a0 = 1 + alpha
        b0 = (1 - cos(w)) / 2 / a0; b1 = (1 - cos(w)) / a0; b2 = b0
        a1 = -2 * cos(w) / a0; a2 = (1 - alpha) / a0
    }

    mutating func next(_ x: Double) -> Double {
        let y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        x2 = x1; x1 = x; y2 = y1; y1 = y
        return y
    }
}
