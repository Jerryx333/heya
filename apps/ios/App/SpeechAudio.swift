import AVFoundation

/// The audio session the English page's voice speaks in. The newest to
/// speak owns it and stops the one before; only the owner may give it back, so one voice finishing never cuts off
/// the other, nor turns the session back while it speaks (codex-sol 评审).
@MainActor
enum SpeechAudio {
    private static weak var owner: AnyObject?
    private static var stopOwner: (() -> Void)?

    /// Other audio is turned down while `who` speaks.
    static func claim(_ who: AnyObject, stop: @escaping () -> Void) {
        if let previous = owner, previous !== who { stopOwner?() }
        owner = who
        stopOwner = stop
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio, options: .duckOthers)
        try? session.setActive(true)
    }

    /// Heya's resting audio: mixed with others, so waking it never stops another app's music.
    static func idle() {
        try? AVAudioSession.sharedInstance().setCategory(.ambient, mode: .default, options: .mixWithOthers)
    }

    /// Back to the resting audio, other apps coming back up.
    static func release(_ who: AnyObject) {
        guard owner === who else { return }
        owner = nil
        stopOwner = nil
        let session = AVAudioSession.sharedInstance()
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        idle()
    }
}
