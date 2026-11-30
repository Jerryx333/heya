import AVFoundation
import Observation

/// The words read out in Ava (Premium), the voice the board speaks with: english-learn makes it on the Mac with
/// `say` at the chosen pace and keeps it (`GET /api/audio`); the phone fetches it through heya and keeps what it got for
/// the page's life. A round asks the Mac to make its sentences first (`POST /api/audio/prepare`). Reading stops the
/// moment the words change (a new screen, a new sentence, leaving the page) — example.invalid's playSessionId.
@MainActor @Observable
final class EnglishVoice: NSObject, AVAudioPlayerDelegate {
    private let get: (String) async throws -> Data
    private let post: (String, Data) async throws -> Data
    @ObservationIgnored private var cache: [String: Data] = [:]
    @ObservationIgnored private var player: AVAudioPlayer?
    /// Goes up whenever what's read is stopped, so a late answer of the Mac doesn't start reading after it.
    @ObservationIgnored private var session = 0
    /// Something is being read (the toolbar's 朗读 turns to 在读; example.invalid had it wired to the wrong player).
    private(set) var reading = false
    private(set) var unavailable = false

    init(get: @escaping (String) async throws -> Data, post: @escaping (String, Data) async throws -> Data) {
        self.get = get; self.post = post
    }

    nonisolated static func path(_ text: String, rate: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        let q = text.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
        return "/api/audio?text=\(q)&rate=\(rate)"
    }

    /// What the Mac can read: English letters, digits and common punctuation, up to 200 characters.
    nonisolated static func readable(_ text: String) -> Bool {
        !text.trimmingCharacters(in: .whitespaces).isEmpty && text.count <= 200
            && text.unicodeScalars.allSatisfy { $0.isASCII && (CharacterSet.alphanumerics.contains($0) || " .,!?'\"-:;()/&%$+#@".unicodeScalars.contains($0)) }
    }

    /// Asks the Mac to make these first; never waits for it.
    func prepare(_ texts: [String], rate: String) {
        let texts = Array(Set(texts.filter(Self.readable))).sorted()
        guard !texts.isEmpty, let body = try? JSONSerialization.data(withJSONObject: ["texts": texts, "rate": rate]) else { return }
        Task { _ = try? await post("/api/audio/prepare", body) }
    }

    /// Fetches it ahead, so reading starts at once when its screen comes.
    func preload(_ text: String, rate: String) {
        guard Self.readable(text), cache[Self.path(text, rate: rate)] == nil else { return }
        Task { _ = try? await data(text, rate: rate) }
    }

    /// Reads it `times` times, 0.8 s apart; returns once done or stopped.
    func say(_ text: String, rate: String, times: Int = 1) async {
        stop()
        guard Self.readable(text) else { return }
        let mine = session
        reading = true
        defer { if session == mine { reading = false } }
        guard let data = try? await data(text, rate: rate) else {
            // A reading stopped before its audio came is not the Mac being unavailable, and a late answer of an
            // older one says nothing about the reading that took its place.
            if session == mine { unavailable = true }
            return
        }
        guard session == mine else { return }
        unavailable = false
        for n in 0..<max(1, times) {
            guard session == mine else { return }
            if n > 0 { try? await Task.sleep(for: .milliseconds(800)) }
            guard session == mine, let player = try? AVAudioPlayer(data: data) else { return }
            self.player = player
            player.delegate = self
            // Through the silent switch, mixed in, even if 念 just handed the session back to resting.
            if AVAudioSession.sharedInstance().category != .playback {
                try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: .mixWithOthers)
                try? AVAudioSession.sharedInstance().setActive(true)
            }
            player.play()
            while session == mine, player.isPlaying { try? await Task.sleep(for: .milliseconds(50)) }
        }
    }

    func stop() {
        session += 1
        player?.stop()
        player = nil
        reading = false
    }

    private func data(_ text: String, rate: String) async throws -> Data {
        let path = Self.path(text, rate: rate)
        if let hit = cache[path] { return hit }
        let got = try await get(path)
        if cache.count >= 60 { cache.removeAll() }  // a round's screens and the next round's; not the whole day
        cache[path] = got
        return got
    }
}
