import AudioToolbox
import UIKit

/// Plays a task page's alert: a buzz and the system's message sound, each unless turned off in Settings. The
/// sound is a system one, so the phone's silent switch mutes it and it never stops another app's music.
@MainActor
enum TaskAlertPlayer {
    /// iOS's "received message" sound.
    private static let sound: SystemSoundID = 1003

    /// Kept and warmed, so the buzz is not lost to the engine starting up.
    private static let haptics: UINotificationFeedbackGenerator = {
        let generator = UINotificationFeedbackGenerator()
        generator.prepare()
        return generator
    }()

    static func play(_ alert: TaskAlert, defaults: UserDefaults = .standard) {
        let vibrate = defaults.object(forKey: TaskAlert.vibrateKey) as? Bool ?? true
        let sound = defaults.object(forKey: TaskAlert.soundKey) as? Bool ?? true
        RelayTrace.log("task-alert play \(alert) vibrate=\(vibrate) sound=\(sound) app=\(UIApplication.shared.applicationState.rawValue)")
        if vibrate {
            haptics.notificationOccurred(alert == .failed ? .error : .success)
            haptics.prepare()
        }
        if sound { AudioServicesPlaySystemSound(Self.sound) }
    }
}
