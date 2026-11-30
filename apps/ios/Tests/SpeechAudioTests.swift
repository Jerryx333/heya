import AVFoundation
import XCTest
@testable import Heya

/// Opening Heya must not stop the owner's music: resting audio mixes with others, and a voice hands back to it.
@MainActor
final class SpeechAudioTests: XCTestCase {
    func testRestingAudioMixesWithOthers() {
        SpeechAudio.idle()
        let session = AVAudioSession.sharedInstance()
        XCTAssertEqual(session.category, .ambient)
        XCTAssertTrue(session.categoryOptions.contains(.mixWithOthers))
    }

    func testReleaseGoesBackToResting() {
        let who = NSObject()
        SpeechAudio.claim(who) {}
        XCTAssertEqual(AVAudioSession.sharedInstance().category, .playback)
        SpeechAudio.release(who)
        XCTAssertEqual(AVAudioSession.sharedInstance().category, .ambient)
        XCTAssertTrue(AVAudioSession.sharedInstance().categoryOptions.contains(.mixWithOthers))
    }
}
