import XCTest
@testable import Heya

/// 打字小猫: the paw each key taps with, the setting (on, and on for a settings file from before the cat),
/// that Reduce Motion leaves it sitting still, and that it stops moving eight seconds after the last key.
final class EnglishCatTests: XCTestCase {
    /// A key the left hand types taps with the left paw, one the right hand with the right; space, delete, enter and
    /// the punctuation the other paw than the key before; a tool taps nothing.
    func testPawsFollowKeyboardHalves() {
        var hands = EnglishCatHands()
        for (key, want) in [("q", EnglishCatPaw.left), ("w", .left), ("t", .left), ("a", .left), ("g", .left),
                            ("z", .left), ("b", .left), ("1", .left), ("5", .left),
                            ("y", .right), ("p", .right), ("h", .right), ("j", .right), ("n", .right), ("m", .right),
                            ("6", .right), ("0", .right)] {
            XCTAssertEqual(hands.paw(for: key), want, key)
        }
        XCTAssertNil(hands.paw(for: ""))
        // A fresh cat counts the last paw as the right one: space takes the left, then they alternate.
        var alternating = EnglishCatHands()
        XCTAssertEqual(["space", "back", "enter", "'", "."].map { alternating.paw(for: $0) },
                       [.left, .right, .left, .right, .left] as [EnglishCatPaw?])
        // A letter of its hand even when the other paw went last.
        var afterRight = EnglishCatHands()
        XCTAssertEqual(afterRight.paw(for: "p"), .right)
        XCTAssertEqual(afterRight.paw(for: "s"), .left)
        XCTAssertEqual(afterRight.paw(for: "space"), .right)
        var afterLeft = EnglishCatHands()
        XCTAssertEqual(afterLeft.paw(for: "a"), .left)
        XCTAssertEqual(afterLeft.paw(for: "k"), .right)
        XCTAssertEqual(afterLeft.paw(for: "space"), .left)
    }

    /// The cat is on by default, stays off when turned off, and a settings file from before it keeps it on.
    func testCatSettingIsOnByDefaultAndForOldFiles() throws {
        XCTAssertTrue(EnglishSettings().typingCat)
        XCTAssertTrue(try JSONDecoder().decode(EnglishSettings.self, from: Data("{}".utf8)).typingCat)
        XCTAssertFalse(try JSONDecoder().decode(EnglishSettings.self, from: Data(#"{"typingCat":false}"#.utf8)).typingCat)
        let old = try JSONDecoder().decode(EnglishSettings.self,
                                          from: Data(#"{"keySound":"tick","particles":true,"shake":true,"rate":"1"}"#.utf8))
        XCTAssertTrue(old.typingCat)  // a file saved before #1247 has no such field
        var settings = EnglishSettings()
        settings.typingCat = false
        let name = "english.cat.tests"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defaults.removePersistentDomain(forName: name)
        settings.save(defaults)
        XCTAssertFalse(EnglishSettings.load(defaults).typingCat)
        XCTAssertTrue(EnglishSettings.load(try XCTUnwrap(UserDefaults(suiteName: name + ".none"))).typingCat)
        // The settings row's words, in both languages.
        XCTAssertEqual(ET.t.typingCat, "打字小猫")
        L.with(.en) { XCTAssertEqual(ET.t.typingCat, "Typing cat") }
    }

    /// Reduce Motion: the cat sits still — neither paw up, ears up, eyes open, tail resting. Moving, the paw under the
    /// last key is up a beat after it, the ears go back on a wrong word, and a right screen squints and hops.
    func testCatSitsStillWithReduceMotion() {
        let now = Date(timeIntervalSince1970: 12_000)
        let tap = now.addingTimeInterval(-0.06)
        let still = EnglishCat.pose(at: now, tapped: tap, paw: .left, wrong: tap, right: tap, reduceMotion: true, time: 9)
        XCTAssertEqual(still, EnglishCatPose())
        let moving = EnglishCat.pose(at: now, tapped: tap, paw: .left, wrong: nil, right: nil, key: "a",
                                     reduceMotion: false, time: 0.5)
        XCTAssertGreaterThan(moving.reach, 0)
        XCTAssertEqual(moving.arm, .left)
        XCTAssertGreaterThan(moving.tail, 0)  // the tail swings of itself
        XCTAssertEqual(EnglishCat.pose(at: now.addingTimeInterval(0.4), tapped: tap, paw: .left, wrong: nil, right: nil,
                                       key: "a", reduceMotion: false, time: 0).reach, 0)
        XCTAssertEqual(EnglishCat.pose(at: now, tapped: tap, paw: .right, wrong: nil, right: nil, key: "p",
                                       reduceMotion: false, time: 0).arm, .right)
        let wrong = EnglishCat.pose(at: now, tapped: nil, paw: .left, wrong: tap, right: nil, reduceMotion: false, time: 0)
        XCTAssertGreaterThan(wrong.ears, 0)
        XCTAssertNotEqual(wrong.shiver, 0)
        let right = EnglishCat.pose(at: now, tapped: nil, paw: .left, wrong: nil, right: tap, reduceMotion: false, time: 0)
        XCTAssertGreaterThan(right.squint, 0)
        XCTAssertGreaterThan(right.hop, 0)
        // A blink every few seconds: the eyes shut for a moment, open the rest of the time.
        let blinking = EnglishCat.pose(at: now, tapped: tap, paw: .left, wrong: nil, right: nil, reduceMotion: false, time: 0)
        let phase = now.timeIntervalSince1970.truncatingRemainder(dividingBy: EnglishCat.blinkEvery)
        XCTAssertEqual(blinking.blink, phase < EnglishCat.blinkFor ? 0 : 1)
        XCTAssertEqual(EnglishCat.reach(0), 0)
        XCTAssertEqual(EnglishCat.reach(0.3), 1)
        XCTAssertEqual(EnglishCat.reach(1), 0, accuracy: 1e-9)
    }

    /// Eight seconds after the last key, wrong word or right screen the cat sits still — eyes open, tail resting,
    /// `moving` false — and the frame clock stops; a key wakes it again.
    func testCatSitsStillWhenIdle() {
        let now = Date(timeIntervalSince1970: 12_000)
        let rest = EnglishCatPose()
        // Nothing tapped yet: it sits still.
        XCTAssertEqual(EnglishCat.pose(at: now, tapped: nil, paw: .left, wrong: nil, right: nil, reduceMotion: false,
                                       time: 3), rest)
        // Within eight seconds of the last key it moves, its tail swinging.
        for ago in [0.0, 0.1, EnglishCat.stillAfter - 0.001] {
            let pose = EnglishCat.pose(at: now, tapped: now.addingTimeInterval(-ago), paw: .left, wrong: nil, right: nil,
                                       reduceMotion: false, time: 3)
            XCTAssertTrue(pose.moving, "a key \(ago) s ago")
            XCTAssertNotEqual(pose.tail, 0, "a key \(ago) s ago")
        }
        // Eight seconds and longer: still again.
        for ago in [EnglishCat.stillAfter, EnglishCat.stillAfter + 1, 60.0] {
            let pose = EnglishCat.pose(at: now, tapped: now.addingTimeInterval(-ago), paw: .left, wrong: nil, right: nil,
                                       reduceMotion: false, time: 3)
            XCTAssertEqual(pose, rest, "a key \(ago) s ago")
        }
        // A wrong word or a right screen keeps it moving just the same, and the last of the three is what counts.
        for ago in [EnglishCat.stillAfter - 0.001, 0.001] {
            let at = now.addingTimeInterval(-ago)
            XCTAssertTrue(EnglishCat.pose(at: now, tapped: nil, paw: .left, wrong: at, right: nil, reduceMotion: false,
                                          time: 3).moving, "a wrong word \(ago) s ago")
            XCTAssertTrue(EnglishCat.pose(at: now, tapped: nil, paw: .left, wrong: nil, right: at, reduceMotion: false,
                                          time: 3).moving, "a right screen \(ago) s ago")
        }
        XCTAssertFalse(EnglishCat.pose(at: now, tapped: nil, paw: .left, wrong: now.addingTimeInterval(-EnglishCat.stillAfter),
                                       right: nil, reduceMotion: false, time: 3).moving)
        XCTAssertFalse(EnglishCat.pose(at: now, tapped: nil, paw: .left, wrong: nil,
                                       right: now.addingTimeInterval(-EnglishCat.stillAfter), reduceMotion: false,
                                       time: 3).moving)
        XCTAssertTrue(EnglishCat.pose(at: now, tapped: now.addingTimeInterval(-60), paw: .left, wrong: nil,
                                      right: now.addingTimeInterval(-1), reduceMotion: false, time: 3).moving)
        // Reduce Motion sits still whatever happened, and the eight seconds are eight, as on the Mac.
        XCTAssertEqual(EnglishCat.pose(at: now, tapped: now, paw: .left, wrong: now, right: now, reduceMotion: true,
                                       time: 3), rest)
        XCTAssertEqual(EnglishCat.stillAfter, 8)
    }

    /// The mini keyboard has the letters in their real QWERTY places: left-hand keys on the left, right-hand ones on the
    /// right, the rows in order, space on the bottom row's long key. Four rows of plain keys, no digits and no named keys
    ///.
    func testMiniKeyboardPlaces() {
        for row in ["qwertyuiop", "asdfghjkl", "zxcvbnm"] {
            var left: [CGPoint] = [], right: [CGPoint] = []
            for (i, character) in row.enumerated() {
                let point = EnglishCat.keyPoint(String(character))
                let p = try! XCTUnwrap(point)
                if i < 5 { left.append(p) } else { right.append(p) }
                for other in row {
                    XCTAssertEqual(try! XCTUnwrap(EnglishCat.keyPoint(String(other))).y, p.y, String(character))
                }
            }
            for l in left { for r in right { XCTAssertLessThan(l.x, r.x) } }
        }
        let q = try! XCTUnwrap(EnglishCat.keyPoint("q"))
        let a = try! XCTUnwrap(EnglishCat.keyPoint("a"))
        let z = try! XCTUnwrap(EnglishCat.keyPoint("z"))
        XCTAssertLessThan(q.y, a.y)
        XCTAssertLessThan(a.y, z.y)
        XCTAssertLessThan(q.x, a.x)
        XCTAssertLessThan(a.x, z.x)
        let space = try! XCTUnwrap(EnglishCat.keyPoint("space"))
        XCTAssertGreaterThan(space.y, z.y)
        XCTAssertGreaterThan(space.x, EnglishCat.boardX + EnglishCat.boardW * 0.3)
        XCTAssertLessThan(space.x, EnglishCat.boardX + EnglishCat.boardW * 0.7)
        for key in ["'", ".", ",", "/"] {
            let p = try! XCTUnwrap(EnglishCat.keyPoint(key))
            XCTAssertTrue(p.x > EnglishCat.boardX && p.x < EnglishCat.boardX + EnglishCat.boardW, key)
            XCTAssertTrue(p.y > EnglishCat.boardY && p.y < EnglishCat.boardY + EnglishCat.boardH, key)
        }
        // Four rows, each as wide as the board, with one orange key at the top left and one at the bottom right.
        XCTAssertEqual(EnglishCat.rows.count, 4)
        for (row, defs) in EnglishCat.rows.enumerated() {
            XCTAssertEqual(defs.reduce(0) { $0 + $1.w }, EnglishCat.boardUnits, "row \(row)")
            let orange = defs.filter { $0.orange }
            if row == 0 {
                XCTAssertEqual(orange.count, 1)
                XCTAssertTrue(defs.first?.orange == true)
            }
            if row == 3 {
                XCTAssertEqual(orange.count, 1)
                XCTAssertTrue(defs.last?.orange == true)
            }
        }
        for key in ["1", "0", "back", "enter", "tab", "esc", "caps", "-", "=", "[", "]", ";", "\\"] {
            XCTAssertNil(EnglishCat.keyPoint(key), key)
        }
        XCTAssertNil(EnglishCat.keyPoint(""))
        XCTAssertNil(EnglishCat.keyPoint("f13"))
        // Its caps are small rounded squares, not long capsules, with an even seam around each.
        for key in ["q", "a", "z", "w", "m"] {
            let cap = try! XCTUnwrap(EnglishCat.keyCap(key))
            XCTAssertGreaterThan(cap.width / cap.height, 0.9, key)
            XCTAssertLessThan(cap.width / cap.height, 1.6, key)
        }
    }

    /// The keycaps rest in the order they were typed: left to right across the row, the oldest at the far left and the
    /// newest at the right end, so "check" reads C H E C K and never in a shuffled order (: 「显示成 C K ? H E
    /// C，必须按打字顺序从左到右排、最新的在最右」). They rest clear of the cat's chest and front legs and of the keys.
    func testKeycapRowOrder() {
        let now = Date(timeIntervalSince1970: 12_000)
        var keys: [EnglishCatKeycap] = []
        for (i, key) in "check".map(String.init).enumerated() {
            keys = EnglishCat.keycaps(keys, adding: key, wrong: false, at: now.addingTimeInterval(Double(i) * 0.1))
        }
        let n = keys.count
        XCTAssertEqual(n, 5)
        // Each cap to the right of the one typed before it and never above it, all on the row's line, newest rightmost.
        for i in 1..<n {
            let old = EnglishCat.keycapRest(n, i - 1), next = EnglishCat.keycapRest(n, i)
            XCTAssertGreaterThan(next.x, old.x, "\(i)")
            XCTAssertEqual(next.y, old.y, "\(i)")
        }
        let newest = EnglishCat.keycapRest(n, n - 1)
        for i in 0..<n - 1 { XCTAssertLessThan(EnglishCat.keycapRest(n, i).x, newest.x, "\(i)") }
        XCTAssertEqual(newest.x, EnglishCat.capRight)
        // A full row of six keeps its order; the sixth goes up a step above the row, its left-to-right order unbroken.
        var six = keys
        for key in ["e", "r"] { six = EnglishCat.keycaps(six, adding: key, wrong: false, at: now.addingTimeInterval(1)) }
        XCTAssertEqual(six.count, EnglishCat.keycapsMax)
        for rank in 1..<six.count {
            XCTAssertLessThan(EnglishCat.keycapSlot(rank).x, EnglishCat.keycapSlot(rank - 1).x, "\(rank)")
        }
        for rank in 1..<EnglishCat.capTier {
            XCTAssertEqual(EnglishCat.keycapSlot(rank).y, EnglishCat.keycapSlot(0).y, "\(rank)")
        }
        XCTAssertLessThan(EnglishCat.keycapSlot(EnglishCat.capTier).y, EnglishCat.keycapSlot(0).y)
        // Every resting cap is clear of the cat and its board: right of the body (and so of its legs), above the keys.
        for rank in 0..<EnglishCat.keycapsMax {
            let r = EnglishCat.keycapRect("a", rank)
            if rank < EnglishCat.capTier {
                XCTAssertGreaterThanOrEqual(r.minX, 114, "\(rank)")
            } else {
                XCTAssertGreaterThanOrEqual(r.minX, 100, "\(rank)")
                XCTAssertLessThanOrEqual(r.maxY, 81, "\(rank)")
            }
            XCTAssertLessThanOrEqual(r.maxY, EnglishCat.boardY - 0.5, "\(rank)")
            XCTAssertGreaterThanOrEqual(r.minY, 0, "\(rank)")
            XCTAssertLessThanOrEqual(r.maxX, EnglishCat.sceneW, "\(rank)")
        }
    }

    /// The cat keeps at most six keycaps at its side, the newest last; the seventh pushes the oldest away.
    func testKeycapsKeepSix() {
        var keys: [EnglishCatKeycap] = []
        let letters = Array("asdfghjk")
        for (i, character) in letters.enumerated() {
            keys = EnglishCat.keycaps(keys, adding: String(character), wrong: false, at: Date(timeIntervalSince1970: Double(i)))
            XCTAssertEqual(keys.count, min(i + 1, EnglishCat.keycapsMax))
        }
        XCTAssertEqual(EnglishCat.keycapsMax, 6)
        XCTAssertEqual(keys.first?.key, "d")
        XCTAssertEqual(keys.last?.key, "k")
        XCTAssertTrue(EnglishCat.keycaps([], adding: "", wrong: false, at: Date()).isEmpty)
        let wrong = EnglishCat.keycaps([], adding: "x", wrong: true, at: Date(timeIntervalSince1970: 7))
        XCTAssertEqual(wrong.count, 1)
        XCTAssertTrue(wrong[0].wrong)
    }

    /// A key that isn't the letter to type is the one that flashes red on the mini keyboard; space, delete and
    /// the rest aren't judged, and a key on a full word types nothing.
    func testWrongKeyIsRed() {
        var slots = EnglishSlots("is")
        XCTAssertTrue(EnglishCat.keyIsWrong("x", slots: slots))
        XCTAssertFalse(EnglishCat.keyIsWrong("i", slots: slots))
        XCTAssertFalse(EnglishCat.keyIsWrong("space", slots: slots))
        XCTAssertFalse(EnglishCat.keyIsWrong("back", slots: slots))
        slots.type("i")
        XCTAssertFalse(EnglishCat.keyIsWrong("s", slots: slots))
        XCTAssertTrue(EnglishCat.keyIsWrong("a", slots: slots))
        var full = EnglishSlots("is")
        full.type("i")
        full.type("s")
        XCTAssertFalse(EnglishCat.keyIsWrong("x", slots: full))
        var marked = EnglishSlots("is")
        marked.type("x")
        marked.submit()
        XCTAssertTrue(marked.wrong.contains(0))
        XCTAssertTrue(EnglishCat.keyIsWrong("a", slots: marked))
        XCTAssertFalse(EnglishCat.keyIsWrong("i", slots: marked))
    }

    /// Through the model: keys tap the cat's paws, a miss and a right screen are its startle and its cheer, and with
    /// the setting off no key taps.
    @MainActor func testCatTapsThroughTheModel() async throws {
        let batch = #"""
        {"version":1,"lang":"en","left":2,"items":[
          {"id":"a","text":"Please check it first.","zh":"先看一下。","tokens":[{"text":"Please","ipa":"pliz"},{"text":"check","ipa":"tʃɛk"},{"text":"it"},{"text":"first"}],
           "steps":[{"text":"check","kind":"word","zh":"检查"}]},
          {"id":"b","text":"OK bro","zh":"好的 bro","steps":[]},
          {"id":"c","text":"OK mo","zh":"好的 mo","steps":[]}]}
        """#
        let server = StubServer { request in
            if request.target.hasSuffix("/api/packs") {
                return .json(#"{"version":2,"courses":[],"packs":[{"id":"test","title":"Test","count":3,"position":0,"studied":0}],"current":"test"}"#)
            }
            if request.target.contains("/api/practice") { return .json(batch) }
            return .json(#"{"ok":true,"today":{"typed":1,"seconds":1,"streak":1}}"#)
        }
        var clock = Date(timeIntervalSince1970: 1_000)
        let model = EnglishModel(context: FeatureContext(name: "english", client: server.client(), tell: { _ in }), now: { clock })
        model.settings = EnglishSettings()
        model.settings.autoRead = false
        model.pace = (.milliseconds(1), .milliseconds(1))
        await model.start(.word)
        XCTAssertEqual(model.phase, .typing)
        model.click("a")
        XCTAssertEqual(model.catPaw, .left)
        XCTAssertEqual(model.catTappedAt, clock)
        XCTAssertEqual(model.catKeys.last?.key, "a")
        XCTAssertEqual(model.catKeys.last?.wrong, true)  // a isn't the c of check
        model.click("p")
        XCTAssertEqual(model.catPaw, .right)
        model.click("space")
        XCTAssertEqual(model.catPaw, .left)
        let tapped = model.catTappedAt
        model.click("")
        XCTAssertEqual(model.catTappedAt, tapped)  // a tool taps nothing
        XCTAssertEqual(model.catKeys.last?.key, "space")
        XCTAssertEqual(model.catKeys.last?.wrong, false)  // space isn't judged

        // The keycaps stay at the cat's side up to six, the newest last.
        for character in "chekkqwert" { model.click(String(character)) }
        XCTAssertEqual(model.catKeys.count, EnglishCat.keycapsMax)
        XCTAssertEqual(model.catKeys.last?.key, "t")

        clock += 1
        for character in "chekk" { model.click(String(character)); model.type(character) }
        XCTAssertEqual(model.wrongs, 1)
        XCTAssertEqual(model.catWrongAt, clock)

        clock += 1
        for character in "check" { model.click(String(character)); model.type(character) }
        XCTAssertTrue(model.settled)
        XCTAssertEqual(model.catRightAt, clock)

        model.settings.typingCat = false
        let kept = model.catTappedAt
        clock += 1
        model.click("p")
        XCTAssertEqual(model.catTappedAt, kept)
        XCTAssertNotEqual(model.catPaw, .left)  // the last tap before it still stands
    }
}
