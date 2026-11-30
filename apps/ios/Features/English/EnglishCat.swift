import SwiftUI

/// 打字小猫 (，这一版照「细节需要调细致一些」「这个猫看起来有点像老鼠」): an original vector
/// black cat of our own, drawn in code — no picture, no one else's cat — sitting behind a mini 60% keyboard it brings
/// along, its paws on the keycaps. Its head is a little wider than tall with the cheeks out, its ears solid black
/// triangles with a slightly rounded tip that run into the head, its body a pear rising from behind the board, and its
/// tail thick at the root, thinning to a curled tip.
/// Each key typed: the key it came from lights up in the theme's green for a beat (red when it's the wrong letter) with a
/// little star over it, a keycap with the letter pops out of that key and lands in a row to the right of the cat's body —
/// in front of the tail, over the board's right top, clear of the chest and the legs — where the last six sit in the
/// order they were typed (the newest rightmost, the oldest fading at the left); the paw on that half of the keyboard
/// reaches out to the very key (further for a key further away) and comes back, and the pupils turn towards it. For
/// `stillAfter` after the last key, wrong word or right screen it blinks now and then and swings its tail; then it sits
/// still (`moving` false), the pupils back to the front, and the frame clock stops until the next key wakes it. With the
/// system's Reduce Motion it sits still.
///
/// The round keeps a lane for it above the keyboard (`EnglishCatLane`), so it covers no word, key or tool, and it takes
/// no tap.

/// Which paw a key taps with. Left is the paw on the left of the screen, as the cat is seen from the front.
enum EnglishCatPaw: Equatable {
    case left, right
    var other: EnglishCatPaw { self == .left ? .right : .left }
}

/// Which paw each key taps with: the hand that types it, and for space, delete, enter and the punctuation the other
/// paw than the key before.
struct EnglishCatHands {
    /// The keys each hand types on QWERTY.
    static let leftKeys: Set<Character> = Set("12345qwertasdfgzxcvb")
    static let rightKeys: Set<Character> = Set("67890yuiophjklnm")

    private(set) var last = EnglishCatPaw.right

    /// The paw for a key, as the page sounds it: a letter or a digit, space, back, enter. `nil` for a tool's key
    /// (""), which types nothing, so nothing taps.
    mutating func paw(for key: String) -> EnglishCatPaw? {
        guard !key.isEmpty else { return nil }
        let paw: EnglishCatPaw
        if key.count == 1, let character = key.first, Self.leftKeys.contains(character) {
            paw = .left
        } else if key.count == 1, let character = key.first, Self.rightKeys.contains(character) {
            paw = .right
        } else {
            paw = last.other  // space, delete, enter, apostrophe and the rest: the other paw than last
        }
        last = paw
        return paw
    }
}

/// One key typed: the keycap that flew out of the mini keyboard, and whether it was the wrong letter. The model
/// keeps the last `EnglishCat.keycapsMax`, newest last.
struct EnglishCatKeycap: Equatable {
    let key: String
    let at: Date
    let wrong: Bool
}

/// How the cat looks at a moment, in the drawing's own units (192 by 136): how far the paw is out to the key (0 at rest
/// on the keyboard, 1 on the key), which paw, where that key is, how far the pupils turn, the ears (0 up, 1 laid back),
/// the eyes (1 open, 0 shut), the tail's swing (-1…1).
struct EnglishCatPose: Equatable {
    var reach = 0.0
    var arm = EnglishCatPaw.left
    var target = CGPoint.zero
    var lookX = 0.0
    var lookY = 0.0
    var ears = 0.0
    var shiver = 0.0
    var hop = 0.0
    var squint = 0.0
    var blink = 1.0
    var tail = 0.0
    /// Anything still moves: the view keeps its frame clock running only while it does.
    var moving = false
}

enum EnglishCat {
    /// The lane the cat and its keyboard keep above the keyboard: the practice area gives it up.
    static let lane: CGFloat = 118
    /// The cat's box in the lane: the scene's 192 by 136 units drawn about 150 points wide.
    static let width: CGFloat = 172

    /// How long a key's paw reaches out, its key stays lit with its star, and its keycap flies out; a startled cat's ears
    /// and a pleased one's hop. A keycap rests at the cat's side a while, then fades. The eyes shut for a moment every
    /// `blinkEvery`.
    static let tapTime = 0.26, flashTime = 0.30, flyTime = 0.24, wrongTime = 0.52, rightTime = 0.52
    static let keycapHold = 1.8, keycapFade = 0.5
    static let blinkEvery = 4.3, blinkFor = 0.13
    /// How long after the last key, wrong word or right screen the cat keeps moving; then it sits still and the frame
    /// clock stops, until the next key wakes it. Eight seconds, as on the Mac.
    static let stillAfter = 8.0
    /// How many keycaps the cat keeps at its side: older ones have faded away.
    static let keycapsMax = 6

    /// The cat at `date`, after the last tap (by paw, on the key `key`), wrong word and right screen. Eight seconds after
    /// the last of them it sits still, whatever they were, `moving` false. With Reduce Motion it sits still too:
    /// no paw, no blink, no tail, no ears.
    static func pose(at date: Date, tapped: Date?, paw: EnglishCatPaw, wrong: Date?, right: Date?,
                     key: String = "", reduceMotion: Bool, time: Double) -> EnglishCatPose {
        var pose = EnglishCatPose()
        // Eight seconds without a key, a wrong word or a right screen: it sits still, eyes open, tail resting.
        let idle = [tapped, wrong, right].compactMap { $0 }.map { date.timeIntervalSince($0) }.min() ?? .infinity
        guard !reduceMotion, idle < stillAfter else { return pose }
        pose.moving = true
        // The tail swings all the while it's awake, slowly.
        pose.tail = sin(time * 1.6)
        if let target = keyPoint(key) {
            // The pupils turn towards the key; the nearer the middle the key, the less they move.
            pose.lookX = Double(clamp((target.x - headX) / 46, -1, 1)) * 3.2
            pose.lookY = Double(clamp((target.y - headY) / 70, -1, 1)) * 2.2
            if let tapped, let tap = age(date, tapped), tap < tapTime {
                pose.reach = reach(tap / tapTime)
                pose.arm = paw
                pose.target = target
            }
        }
        if let wrong, let age = age(date, wrong), age < wrongTime {
            let u = age / wrongTime
            pose.ears = min(1, u / 0.18) * (1 - max(0, (u - 0.7) / 0.3))
            pose.shiver = sin(age * 70) * 2.2 * (1 - u)
        }
        if let right, let age = age(date, right), age < rightTime {
            let u = age / rightTime
            pose.hop = sin(min(1, u / 0.55) * .pi) * 9
            pose.squint = min(1, u / 0.15) * (1 - max(0, (u - 0.6) / 0.4))
        }
        let phase = date.timeIntervalSince1970.truncatingRemainder(dividingBy: blinkEvery)
        if phase >= 0, phase < blinkFor { pose.blink = 0 }
        return pose
    }

    /// How far the paw is out, `u` of the way through a tap: out quick, a moment on the key, back in a beat.
    static func reach(_ u: Double) -> Double {
        if u < 0.30 { return u / 0.30 }
        if u < 0.55 { return 1 }
        let v = (u - 0.55) / 0.45
        return 1 - v * v
    }

    /// Puts a key's keycap at the end, the oldest dropped past `keycapsMax`.
    static func keycaps(_ keys: [EnglishCatKeycap], adding key: String, wrong: Bool, at date: Date) -> [EnglishCatKeycap] {
        guard !key.isEmpty else { return keys }
        var out = keys
        out.append(EnglishCatKeycap(key: key, at: date, wrong: wrong))
        if out.count > keycapsMax { out.removeFirst(out.count - keycapsMax) }
        return out
    }

    /// Whether `key`, typed at the cursor, is not the letter to type there — the one the mini keyboard flashes red
    ///. Space, delete, enter and the punctuation aren't judged; a key on a full word types nothing.
    static func keyIsWrong(_ key: String, slots: EnglishSlots) -> Bool {
        guard key.count == 1, let typed = key.first, slots.answer.indices.contains(slots.active) else { return false }
        var answer = Array(slots.answer[slots.active])
        var input = Array(slots.inputs[slots.active])
        if !input.contains("'") { answer.removeAll { $0 == "'" } }
        if slots.wrong.contains(slots.active) { input = [] }  // a key on a wrong word empties it first
        guard input.count < answer.count else { return false }
        return answer[input.count] != typed
    }

    /// Seconds from `then` to `now`; nil when nothing happened.
    private static func age(_ now: Date, _ then: Date) -> Double? {
        let seconds = now.timeIntervalSince(then)
        return seconds < 0 ? nil : seconds
    }

    // MARK: The mini keyboard

    /// The scene's design units: 192 wide by 136 tall, the keyboard at the foot, the cat behind it, its upper body over
    /// the board.
    static let sceneW: CGFloat = 192, sceneH: CGFloat = 136
    /// The cat's head: the middle the pupils turn from — a little wider than tall, the cheeks out, so it reads as a cat
    /// rather than a mouse.
    static let headX: CGFloat = 65, headY: CGFloat = 46

    /// The board's case and its key grid: four rows, 16 letter keys wide, about 1.3 times the cat's body's width.
    /// `catCapGap` is the air around each cap (an even seam), `boardLip` the case's thicker lower edge.
    static let boardX: CGFloat = 8, boardY: CGFloat = 98, boardW: CGFloat = 124, boardH: CGFloat = 34
    static let boardPad: CGFloat = 3, rowGap: CGFloat = 0.7, boardUnits: CGFloat = 16
    static let capGap: CGFloat = 0.45, boardLip: CGFloat = 4
    static var rowH: CGFloat { (boardH - 2 * boardPad - 3 * rowGap) / 4 }

    /// One key of the mini keyboard: its id as the page sounds it, its width in letter keys, and whether it's one of the
    /// orange keys that punctuate the board. The caps carry no text: the flying keycaps say the letters.
    struct KeyDef {
        let id: String
        let w: CGFloat
        var orange = false
    }

    private static func letter(_ id: String) -> KeyDef {
        KeyDef(id: id, w: 1)
    }

    /// A key the page hasn't got: it fills the board's rows out to its width without a letter of its own.
    private static func blank(_ w: CGFloat) -> KeyDef {
        KeyDef(id: "", w: w)
    }

    /// The board row by row, top to bottom: QWERTY, the home row, the bottom row, and the space bar's with a key or two
    /// beside it. The blank keys at the rows' ends are the board's edges, the two outer orange ones its accents.
    static let rows: [[KeyDef]] = [
        [KeyDef(id: "", w: 1, orange: true),
         letter("q"), letter("w"), letter("e"), letter("r"), letter("t"),
         letter("y"), letter("u"), letter("i"), letter("o"), letter("p"),
         blank(1), blank(1), blank(1), blank(1), blank(1)],
        [blank(1.25),
         letter("a"), letter("s"), letter("d"), letter("f"), letter("g"),
         letter("h"), letter("j"), letter("k"), letter("l"), KeyDef(id: "'", w: 0.75),
         blank(1), blank(1), blank(1), blank(1), blank(1)],
        [blank(1.75),
         letter("z"), letter("x"), letter("c"), letter("v"), letter("b"),
         letter("n"), letter("m"), KeyDef(id: ",", w: 0.75), KeyDef(id: ".", w: 0.75), KeyDef(id: "/", w: 0.75),
         blank(1), blank(1), blank(1), blank(1), blank(1)],
        [blank(1.25), blank(1), KeyDef(id: "space", w: 6.5), blank(1),
         blank(1), blank(1), blank(1), blank(1), blank(1),
         KeyDef(id: "", w: 1.25, orange: true)],
    ]

    /// Where a key sits on the mini keyboard, in design units: the key as the page sounds it — a letter, space, "'",
    /// "," or "." — mapped to its keycap. Nil for a key the board hasn't got.
    static func keyPoint(_ key: String) -> CGPoint? {
        guard !key.isEmpty else { return nil }
        let u = (boardW - 2 * boardPad) / boardUnits
        for (row, defs) in rows.enumerated() {
            var x = boardX + boardPad
            for def in defs {
                if def.id == key {
                    return CGPoint(x: x + def.w * u / 2,
                                   y: boardY + boardPad + CGFloat(row) * (rowH + rowGap) + rowH / 2)
                }
                x += def.w * u
            }
        }
        return nil
    }

    /// A key's cap on the board, for the lit cap and its star drawn over the paw down on it.
    static func keyCap(_ key: String) -> CGRect? {
        guard !key.isEmpty else { return nil }
        let u = (boardW - 2 * boardPad) / boardUnits
        for (row, defs) in rows.enumerated() {
            var x = boardX + boardPad
            for def in defs {
                if def.id == key { return keyRect(row: row, x: x, w: def.w) }
                x += def.w * u
            }
        }
        return nil
    }

    /// A key's cap in design units, with the little gap around it.
    static func keyRect(row: Int, x: CGFloat, w: CGFloat) -> CGRect {
        let u = (boardW - 2 * boardPad) / boardUnits
        return CGRect(x: x + capGap, y: boardY + boardPad + CGFloat(row) * (rowH + rowGap) + capGap,
                      width: w * u - 2 * capGap, height: rowH - 2 * capGap)
    }

    /// The flying keycaps: a small white cap, a little wider than tall, that rests in a row to the right of the cat's
    /// body — in front of the tail, over the keyboard's right top, clear of the chest and the front legs.
    static let capW: CGFloat = 13.5, capH: CGFloat = 12.5
    static let capRight: CGFloat = 182, capTop: CGFloat = 90
    static let capPitch: CGFloat = 14.8, capStep: CGFloat = 16
    /// How many caps sit in one line before the next go up a step.
    static let capTier = 5

    /// Where the rank'th keycap rests: 0 is the newest, at the row's right end, the older ones to its left in typing
    /// order (so the row reads left to right as the letters were typed, the newest rightmost); past five in a line the
    /// older ones go up a step, clear of the cat's body and legs.
    static func keycapSlot(_ rank: Int) -> CGPoint {
        CGPoint(x: capRight - CGFloat(rank) * capPitch, y: capTop - CGFloat(rank / capTier) * capStep)
    }

    /// Where the i'th keycap of n rests: the newest is rank 0 at the row's right end, so the caps read left to right in
    /// the order they were typed (the oldest leftmost, the newest rightmost, the oldest fading at the far left).
    static func keycapRest(_ n: Int, _ i: Int) -> CGPoint {
        keycapSlot(n - 1 - i)
    }

    /// The rank'th keycap's cap in design units, with where it rests.
    static func keycapRect(_ key: String, _ rank: Int) -> CGRect {
        let slot = keycapSlot(rank)
        let (w, h) = key == "space" ? (CGFloat(26), CGFloat(11)) : (capW, capH)
        return CGRect(x: slot.x - w / 2, y: slot.y - h / 2, width: w, height: h)
    }

    /// What a flying keycap says: the letter, ⌫ for delete, ⏎ for enter, nothing on the long space bar.
    static func keycapLabel(_ key: String) -> String {
        switch key {
        case "back": return "⌫"
        case "enter": return "⏎"
        case "space": return ""
        case "'", "-", "=", "[", "]", "\\", ";", ",", ".", "/": return key
        default: return key.count == 1 ? key.uppercased() : ""
        }
    }

    private static func clamp(_ v: CGFloat, _ lo: CGFloat, _ hi: CGFloat) -> CGFloat { min(hi, max(lo, v)) }
}

/// The cat's lane above the keyboard: a picture of the round, not a control — it takes no tap and the screen reader
/// skips it.
struct EnglishCatLane: View {
    let model: EnglishModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 0) {
            Spacer(minLength: 0)
            EnglishCatView(model: model, reduceMotion: reduceMotion)
                .frame(width: EnglishCat.width, height: EnglishCat.lane)
                .padding(.trailing, 16)
        }
        .frame(height: EnglishCat.lane)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// The cat, drawn in a Canvas frame by frame while anything moves. Eight seconds after its last key, wrong word
/// or right screen — or with Reduce Motion, or the page away — it sits still and the frame clock pauses, until the next
/// key wakes it.
struct EnglishCatView: View {
    let model: EnglishModel
    var reduceMotion = false
    @State private var start = Date()
    /// Within `EnglishCat.stillAfter` of the cat's last key, wrong word or right screen: only then does the frame clock
    /// run (and the page shows, and motion is allowed).
    @State private var awake = false

    var body: some View {
        let moves = awake && model.onScreen && !reduceMotion
        TimelineView(.animation(minimumInterval: moves ? 1 / 20 : nil, paused: !moves)) { timeline in
            Canvas { context, size in
                let time = timeline.date.timeIntervalSince(start)
                // Quiet — asleep, Reduce Motion or the page away — it rests as drawn: a frozen blink or a tail caught
                // mid-swing would read as broken.
                let pose = EnglishCat.pose(at: timeline.date, tapped: model.catTappedAt, paw: model.catPaw,
                                           wrong: model.catWrongAt, right: model.catRightAt,
                                           key: model.catKeys.last?.key ?? "",
                                           reduceMotion: reduceMotion || !awake, time: time)
                drawCat(&context, size, pose, keys: model.catKeys, now: timeline.date,
                        green: Palette.online, red: Palette.danger)
            }
        }
        .task(id: wake) { await stayAwake(wake) }
    }

    /// What wakes the cat: the last key, wrong word or right screen, and whether it may move at all.
    private struct Wake: Equatable {
        var tapped: Date?
        var wrong: Date?
        var right: Date?
        var onScreen: Bool
        var reduceMotion: Bool
    }

    private var wake: Wake {
        Wake(tapped: model.catTappedAt, wrong: model.catWrongAt, right: model.catRightAt,
             onScreen: model.onScreen, reduceMotion: reduceMotion)
    }

    /// Wakes the cat and puts it back to rest `EnglishCat.stillAfter` after its last key, wrong word or right screen;
    /// each new one starts the wait again (the task is cancelled and begun afresh).
    private func stayAwake(_ wake: Wake) async {
        guard wake.onScreen, !wake.reduceMotion else {
            awake = false
            return
        }
        let idle = [wake.tapped, wake.wrong, wake.right].compactMap { $0 }
            .map { Date().timeIntervalSince($0) }.min() ?? .infinity
        guard idle < EnglishCat.stillAfter else {
            awake = false
            return
        }
        awake = true
        try? await Task.sleep(for: .seconds(EnglishCat.stillAfter - idle))
        guard !Task.isCancelled else { return }
        awake = false
    }
}

// MARK: Drawing

/// The cat's own colours: a warm near-black, a light rim so it reads on a dark page too, yellow-green eyes, a rose
/// nose and white paw tips, and its board: a dark case with warm white keycaps and a few orange ones.
private enum CatInk {
    static let fur = Color(red: 0x2B / 255, green: 0x25 / 255, blue: 0x23 / 255)
    static let rim = Color(red: 1, green: 0xF1 / 255, blue: 0xDE / 255).opacity(0.20)
    static let armFur = Color(red: 0x37 / 255, green: 0x30 / 255, blue: 0x2B / 255)  // the front legs, a step lighter
    static let earInner = Color(red: 0xC9 / 255, green: 0x8A / 255, blue: 0x8E / 255).opacity(0.45)
    static let eye = Color(red: 0xC9 / 255, green: 0xD8 / 255, blue: 0x4E / 255)
    static let pupil = Color(red: 0x12 / 255, green: 0x14 / 255, blue: 0x10 / 255)
    static let nose = Color(red: 0xD2 / 255, green: 0x8B / 255, blue: 0x8F / 255)
    static let pawTip = Color(red: 0xF4 / 255, green: 0xEE / 255, blue: 0xE4 / 255)
    static let shine = Color.white.opacity(0.85)
    static let whisker = Color(red: 1, green: 0xF3 / 255, blue: 0xE2 / 255).opacity(0.32)

    static let board = Color(red: 0x27 / 255, green: 0x23 / 255, blue: 0x21 / 255)
    static let boardLip = Color(red: 0x17 / 255, green: 0x14 / 255, blue: 0x13 / 255)  // its lower edge
    static let boardRim = Color(red: 1, green: 0xF1 / 255, blue: 0xDE / 255).opacity(0.16)
    static let cap = Color(red: 0xF7 / 255, green: 0xF2 / 255, blue: 0xE9 / 255)
    static let capEdge = Color(red: 0x2B / 255, green: 0x25 / 255, blue: 0x23 / 255).opacity(0.30)
    static let capInk = Color(red: 0x4A / 255, green: 0x41 / 255, blue: 0x3A / 255)
    static let capShade = Color(red: 0x2B / 255, green: 0x25 / 255, blue: 0x23 / 255).opacity(0.28)  // under a cap
    static let orange = Color(red: 0xE9 / 255, green: 0x8B / 255, blue: 0x3F / 255)
    static let onDark = Color(red: 1, green: 0xFD / 255, blue: 0xF8 / 255)
}

/// How solid a lit key is `u` of the way through its flash: full for most of it, then away in the last third.
private func catFlashAlpha(_ u: CGFloat) -> Double {
    u < 0.65 ? 1 : Double(max(0, (1 - u) / 0.35))
}

/// Draws the cat, its mini keyboard, its reaching leg, the keycaps that flew out and the lit keys: the scene's 192 by
/// 136 design units, its foot on the lane's foot.
private func drawCat(_ context: inout GraphicsContext, _ size: CGSize, _ pose: EnglishCatPose,
                     keys: [EnglishCatKeycap], now: Date, green: Color, red: Color) {
    let k = min((size.height - 2) / EnglishCat.sceneH, size.width / EnglishCat.sceneW)
    guard size.height >= 34, k > 0 else { return }
    let x0 = size.width - EnglishCat.sceneW * k - 6, y0 = size.height - EnglishCat.sceneH * k
    func P(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x0 + x * k, y: y0 + y * k) }
    func box(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat) -> CGRect {
        CGRect(x: x0 + x * k, y: y0 + y * k, width: w * k, height: h * k)
    }
    var cat = context
    cat.translateBy(x: pose.shiver, y: -pose.hop)
    drawCatBody(&cat, P, k, pose)

    drawCatBoard(&context, box, k, keys, now: now, green: green, red: red)

    drawCatKeycaps(&context, P, box, k, keys, now: now)

    // The legs and paws on the keyboard, over the keycaps that flew out, one reaching to the key that was typed.
    var arms = context
    arms.translateBy(x: pose.shiver, y: -pose.hop)
    drawCatArms(&arms, P, k, pose)

    drawCatLights(&context, P, k, keys, now: now, green: green, red: red)
}

/// The point `u` of the way along a cubic from `p0` to `p3`.
private func catCubic(_ p0: CGPoint, _ p1: CGPoint, _ p2: CGPoint, _ p3: CGPoint, _ u: CGFloat) -> CGPoint {
    let v = 1 - u
    let a = v * v * v, b = 3 * v * v * u, c = 3 * v * u * u, d = u * u * u
    return CGPoint(x: p0.x * a + p1.x * b + p2.x * c + p3.x * d,
                   y: p0.y * a + p1.y * b + p2.y * c + p3.y * d)
}

/// The tail's line, root first: two cubics, the second the little curl at its tip. Its stroke narrows from the root to the
/// tip, so the tail is thick where it leaves the body and thin where it curls.
private let catTailPieces: [[CGPoint]] = [
    [CGPoint(x: 100, y: 90), CGPoint(x: 138, y: 108), CGPoint(x: 161, y: 98), CGPoint(x: 162, y: 80)],
    [CGPoint(x: 162, y: 80), CGPoint(x: 162, y: 69), CGPoint(x: 154, y: 62), CGPoint(x: 146, y: 63)],
]

/// The tail, thick at its root and narrowing to a curled tip, in the dark fur without a rim. The root sits behind the
/// body, so where it leaves the body is a smooth join.
private func drawCatTail(_ context: inout GraphicsContext, _ P: (CGFloat, CGFloat) -> CGPoint, _ k: CGFloat) {
    let steps = 12, n = catTailPieces.count * steps
    let w0: CGFloat = 10, w1: CGFloat = 1.6
    for i in 0..<n {
        let piece = catTailPieces[i / steps]
        let u0 = CGFloat(i % steps) / CGFloat(steps), u1 = CGFloat(i % steps + 1) / CGFloat(steps)
        let a = catCubic(piece[0], piece[1], piece[2], piece[3], u0)
        let b = catCubic(piece[0], piece[1], piece[2], piece[3], u1)
        let t = CGFloat(i) / CGFloat(n - 1)
        var seg = Path()
        seg.move(to: P(a.x, a.y))
        seg.addLine(to: P(b.x, b.y))
        context.stroke(seg, with: .color(CatInk.fur),
                       style: StrokeStyle(lineWidth: (w0 + (w1 - w0) * t) * k, lineCap: .round))
    }
}

/// The cat itself: tail, body, head with its ears, face.
private func drawCatBody(_ cat: inout GraphicsContext, _ P: (CGFloat, CGFloat) -> CGPoint, _ k: CGFloat,
                         _ pose: EnglishCatPose) {
    func rotated(_ path: Path, _ degrees: Double, around c: CGPoint) -> Path {
        let a = degrees * .pi / 180
        return path.applying(CGAffineTransform(translationX: c.x, y: c.y).rotated(by: a).translatedBy(x: -c.x, y: -c.y))
    }
    func line(_ x0: CGFloat, _ y0: CGFloat, _ x1: CGFloat, _ y1: CGFloat) -> Path {
        var p = Path()
        p.move(to: P(x0, y0))
        p.addLine(to: P(x1, y1))
        return p
    }

    // The tail, behind everything, swinging from where it leaves the body at its lower right, over the keyboard's top.
    var tailCtx = cat
    let pivot = P(102, 90)
    tailCtx.translateBy(x: pivot.x, y: pivot.y)
    tailCtx.rotate(by: .degrees(Double(pose.tail * 6)))
    tailCtx.translateBy(x: -pivot.x, y: -pivot.y)
    drawCatTail(&tailCtx, P, k)

    // The body: a pear rising from behind the keyboard, its shoulders round and its neck narrowing into the head, so the
    // head sits on the body instead of a flat dome over it. It is the head's fur, so the two read as one cat.
    var body = Path()
    body.move(to: P(18, 133))
    body.addCurve(to: P(35, 76), control1: P(10, 110), control2: P(18, 88))
    body.addCurve(to: P(50, 63), control1: P(41, 72), control2: P(46, 67))
    body.addCurve(to: P(80, 63), control1: P(56, 59), control2: P(74, 59))
    body.addCurve(to: P(95, 76), control1: P(84, 67), control2: P(89, 72))
    body.addCurve(to: P(112, 133), control1: P(112, 88), control2: P(120, 110))
    body.closeSubpath()
    cat.fill(body, with: .color(CatInk.fur))
    cat.stroke(body, with: .color(CatInk.rim), style: StrokeStyle(lineWidth: 1.1 * k, lineJoin: .round))

    // The head, wider than tall with the cheeks out (: it must read as a cat, not a mouse). Only the top of its
    // outline takes the rim, so no light line runs across the neck where it meets the body.
    var head = Path()
    head.move(to: P(35.5, 52.5))
    head.addCurve(to: P(56, 22.5), control1: P(35.5, 36), control2: P(44, 25.5))
    head.addCurve(to: P(74, 22.5), control1: P(60.5, 21.5), control2: P(69.5, 21.5))
    head.addCurve(to: P(94.5, 52.5), control1: P(86, 25.5), control2: P(94.5, 36))
    head.addCurve(to: P(76.5, 71), control1: P(94.5, 62.5), control2: P(87.5, 69.5))
    head.addCurve(to: P(53.5, 71), control1: P(70, 72.5), control2: P(60, 72.5))
    head.addCurve(to: P(35.5, 52.5), control1: P(42.5, 69.5), control2: P(35.5, 62.5))
    head.closeSubpath()
    cat.fill(head, with: .color(CatInk.fur))
    var headRim = Path()
    headRim.move(to: P(35.5, 55))
    headRim.addCurve(to: P(56, 22.5), control1: P(35.5, 36), control2: P(44, 25.5))
    headRim.addCurve(to: P(74, 22.5), control1: P(60.5, 21.5), control2: P(69.5, 21.5))
    headRim.addCurve(to: P(94.5, 55), control1: P(86, 25.5), control2: P(94.5, 36))
    cat.stroke(headRim, with: .color(CatInk.rim), style: StrokeStyle(lineWidth: 1.1 * k, lineJoin: .round))

    // The ears, solid black, wide at the base and a little rounded at the tip (: no light tip that reads as a horn).
    // They are filled over the head's rim, so the two join with no line across; their bases reach in under the head and
    // only a small pale inner ear shows. They lean back when it's startled.
    for sign in [CGFloat(-1), 1] {
        func ex(_ x: CGFloat) -> CGFloat { P(EnglishCat.headX + sign * x, 0).x }
        func ey(_ y: CGFloat) -> CGFloat { P(0, y).y }
        var ear = Path()
        ear.move(to: CGPoint(x: ex(26), y: ey(37)))
        ear.addLine(to: CGPoint(x: ex(24.5), y: ey(18)))
        ear.addQuadCurve(to: CGPoint(x: ex(17), y: ey(8)), control: CGPoint(x: ex(23.5), y: ey(8)))
        ear.addQuadCurve(to: CGPoint(x: ex(10), y: ey(19)), control: CGPoint(x: ex(10.5), y: ey(8)))
        ear.addLine(to: CGPoint(x: ex(4.5), y: ey(35)))
        ear.closeSubpath()
        var inner = Path()
        inner.move(to: CGPoint(x: ex(17.8), y: ey(18)))
        inner.addLine(to: CGPoint(x: ex(19), y: ey(24)))
        inner.addQuadCurve(to: CGPoint(x: ex(15.4), y: ey(22.5)), control: CGPoint(x: ex(16.6), y: ey(24.8)))
        inner.closeSubpath()
        let pivot = P(EnglishCat.headX + sign * 18, 31)
        cat.fill(rotated(ear, sign * pose.ears * 24, around: pivot), with: .color(CatInk.fur))
        cat.fill(rotated(inner, sign * pose.ears * 24, around: pivot), with: .color(CatInk.earInner))
    }

    // The face: two big yellow-green eyes with the slit pupils turned towards the last key and one white dot each, upper
    // right; a rose nose, whiskers.
    for side in [CGFloat(-1), 1] {
        let cx = EnglishCat.headX + side * 9.6
        let open = (1 - pose.squint) * pose.blink
        if open <= 0.08 {
            var lid = Path()
            lid.move(to: P(cx - 6, 48))
            lid.addQuadCurve(to: P(cx + 6, 48), control: P(cx, pose.squint > 0.5 ? 41.5 : 51))
            cat.stroke(lid, with: .color(CatInk.pawTip), style: StrokeStyle(lineWidth: 2.4 * k, lineCap: .round))
            continue
        }
        fillEllipse(&cat, P(cx, 48), rx: 8.8 * k, ry: 11 * open * k, color: CatInk.eye)
        fillEllipse(&cat, P(cx + pose.lookX, 48 + pose.lookY), rx: 2.2 * k, ry: 9 * open * k, color: CatInk.pupil)
        fillEllipse(&cat, P(cx + 4.4 + pose.lookX * 0.5, 43.5 + pose.lookY * 0.5), rx: 1.7 * k, ry: 1.7 * k,
                    color: CatInk.shine)
    }
    var nose = Path()
    nose.move(to: P(EnglishCat.headX, 63))
    nose.addLine(to: P(EnglishCat.headX - 3.4, 59.5))
    nose.addQuadCurve(to: P(EnglishCat.headX + 3.4, 59.5), control: P(EnglishCat.headX, 57.5))
    nose.closeSubpath()
    cat.fill(nose, with: .color(CatInk.nose))
    for side in [CGFloat(-1), 1] {
        var mouth = Path()
        mouth.move(to: P(EnglishCat.headX, 63))
        mouth.addQuadCurve(to: P(EnglishCat.headX + side * 6, 64), control: P(EnglishCat.headX + side * 3.2, 66.5))
        cat.stroke(mouth, with: .color(CatInk.whisker), style: StrokeStyle(lineWidth: 1 * k, lineCap: .round))
        for (i, dy) in [CGFloat(-1), 3].enumerated() {
            cat.stroke(line(EnglishCat.headX + side * 9.5, 60 + dy,
                            EnglishCat.headX + side * (25 + CGFloat(i) * 1.5), 57.5 + dy * 2),
                       with: .color(CatInk.whisker), style: StrokeStyle(lineWidth: 0.9 * k, lineCap: .round))
        }
    }
}

/// The mini keyboard: its dark case with a thicker lower edge, four rows of small rounded-square keycaps with even seams
/// between them and the two orange accents, and the keys a typed key lit green.
private func drawCatBoard(_ context: inout GraphicsContext,
                          _ box: (CGFloat, CGFloat, CGFloat, CGFloat) -> CGRect, _ k: CGFloat,
                          _ keys: [EnglishCatKeycap], now: Date, green: Color, red: Color) {
    let caseRect = box(EnglishCat.boardX, EnglishCat.boardY, EnglishCat.boardW, EnglishCat.boardH)
    context.fill(Path(roundedRect: caseRect, cornerRadius: 3.4 * k), with: .color(CatInk.board))
    // The case's lower edge, a little darker and thicker, so the board has depth under the keys.
    let lip = box(EnglishCat.boardX + 0.8, EnglishCat.boardY + EnglishCat.boardH - EnglishCat.boardLip,
                  EnglishCat.boardW - 1.6, EnglishCat.boardLip - 0.8)
    context.fill(Path(roundedRect: lip, cornerRadius: 2 * k), with: .color(CatInk.boardLip))
    context.stroke(Path(roundedRect: caseRect, cornerRadius: 3.4 * k), with: .color(CatInk.boardRim),
                   style: StrokeStyle(lineWidth: 0.9 * k))

    // Which keys a key just typed lights, and in which color.
    var lits: [String: Color] = [:]
    for keycap in keys {
        let age = now.timeIntervalSince(keycap.at)
        guard age >= 0, age < EnglishCat.flashTime, EnglishCat.keyPoint(keycap.key) != nil else { continue }
        lits[keycap.key] = keycap.wrong ? red : green
    }

    let u = (EnglishCat.boardW - 2 * EnglishCat.boardPad) / EnglishCat.boardUnits
    for (row, defs) in EnglishCat.rows.enumerated() {
        var x = EnglishCat.boardX + EnglishCat.boardPad
        for def in defs {
            let cap = EnglishCat.keyRect(row: row, x: x, w: def.w)
            let rect = box(cap.minX, cap.minY, cap.width, cap.height)
            var fill = CatInk.cap
            if def.orange { fill = CatInk.orange }
            if let lit = lits[def.id] { fill = lit }  // the whole cap in the theme's green, or red for the wrong letter
            // Its foot first: a shade under the cap, so the keys read as raised.
            context.fill(Path(roundedRect: rect.offsetBy(dx: 0, dy: 1 * k), cornerRadius: 1.3 * k),
                         with: .color(CatInk.capShade))
            context.fill(Path(roundedRect: rect, cornerRadius: 1.3 * k), with: .color(fill))
            x += def.w * u
        }
    }
}

/// A little four-pointed star of radius `r` at `c`.
private func catStar(_ context: inout GraphicsContext, _ c: CGPoint, r: CGFloat, color: Color) {
    guard r > 0.2 else { return }
    var star = Path()
    star.move(to: CGPoint(x: c.x, y: c.y - r))
    star.addQuadCurve(to: CGPoint(x: c.x + r, y: c.y), control: CGPoint(x: c.x + r * 0.24, y: c.y - r * 0.24))
    star.addQuadCurve(to: CGPoint(x: c.x, y: c.y + r), control: CGPoint(x: c.x + r * 0.24, y: c.y + r * 0.24))
    star.addQuadCurve(to: CGPoint(x: c.x - r, y: c.y), control: CGPoint(x: c.x - r * 0.24, y: c.y + r * 0.24))
    star.addQuadCurve(to: CGPoint(x: c.x, y: c.y - r), control: CGPoint(x: c.x - r * 0.24, y: c.y - r * 0.24))
    star.closeSubpath()
    context.fill(star, with: .color(color))
}

/// The two front legs, thick black with a small white paw: they leave the body from its sides, one rests on each
/// end of the keyboard's top edge, and the one on the typed key's half reaches out to that key.
private func drawCatArms(_ context: inout GraphicsContext, _ P: (CGFloat, CGFloat) -> CGPoint, _ k: CGFloat,
                         _ pose: EnglishCatPose) {
    // A leg about a fifth of the head's width across.
    let armW: CGFloat = 11
    let arms: [(paw: EnglishCatPaw, shoulder: CGPoint, rest: CGPoint, bow: CGFloat)] = [
        (.left, CGPoint(x: 28, y: 84), CGPoint(x: 40, y: 98.5), -2),
        (.right, CGPoint(x: 102, y: 84), CGPoint(x: 88, y: 98.5), 2),
    ]
    for arm in arms {
        var target = arm.rest
        if pose.arm == arm.paw, pose.reach > 0 {
            let p = CGFloat(pose.reach)
            target = CGPoint(x: arm.rest.x + (pose.target.x - arm.rest.x) * p,
                             y: arm.rest.y + (pose.target.y - arm.rest.y) * p - 3 * CGFloat(sin(.pi * pose.reach)))
        }
        let mid = CGPoint(x: (arm.shoulder.x + target.x) / 2, y: (arm.shoulder.y + target.y) / 2)
        var path = Path()
        path.move(to: P(arm.shoulder.x, arm.shoulder.y))
        path.addQuadCurve(to: P(target.x, target.y), control: P(mid.x + arm.bow, mid.y))
        // A step lighter than the body, so the leg reads as a leg in front of it.
        context.stroke(path, with: .color(CatInk.armFur),
                       style: StrokeStyle(lineWidth: armW * k, lineCap: .round))

        // The paw: a small white round paw with the seams of its toes.
        fillEllipse(&context, P(target.x, target.y), rx: 5.8 * k, ry: 5 * k, color: CatInk.fur)
        fillEllipse(&context, P(target.x, target.y + 0.8), rx: 4.9 * k, ry: 4.4 * k, color: CatInk.pawTip)
        for toe in [CGFloat(-1.9), 0, 1.9] {
            var seam = Path()
            seam.move(to: P(target.x + toe * 0.7, target.y + 0.9))
            seam.addLine(to: P(target.x + toe, target.y + 3.6))
            context.stroke(seam, with: .color(CatInk.fur), style: StrokeStyle(lineWidth: 0.7 * k, lineCap: .round))
        }
    }
}

private func fillEllipse(_ context: inout GraphicsContext, _ c: CGPoint, rx: CGFloat, ry: CGFloat, color: Color) {
    let rect = CGRect(x: c.x - rx, y: c.y - ry, width: rx * 2, height: ry * 2)
    context.fill(Path(ellipseIn: rect), with: .color(color))
}

/// The keycaps that flew out of the keyboard, in a row to the right of the cat's body (in front of the tail, over the
/// keyboard's right top): the newest pops out of its key and lands at the row's right end, the older ones slide left in
/// the order they were typed, and the ones past the last six fade away at the row's left.
private func drawCatKeycaps(_ context: inout GraphicsContext, _ P: (CGFloat, CGFloat) -> CGPoint,
                            _ box: (CGFloat, CGFloat, CGFloat, CGFloat) -> CGRect, _ k: CGFloat,
                            _ keys: [EnglishCatKeycap], now: Date) {
    let n = keys.count
    // Oldest first, so the newest cap is drawn over the ones it slid past.
    for i in 0..<n {
        let keycap = keys[i]
        let age = now.timeIntervalSince(keycap.at)
        guard age >= 0, age <= EnglishCat.keycapHold + EnglishCat.keycapFade else { continue }
        let alpha = age > EnglishCat.keycapHold
            ? max(0, (EnglishCat.keycapHold + EnglishCat.keycapFade - age) / EnglishCat.keycapFade) : 1
        let rank = n - 1 - i
        var slot = EnglishCat.keycapRest(n, i)
        // Slipped along the row as the keycap after it arrived.
        if rank > 0, i + 1 < n {
            let newer = now.timeIntervalSince(keys[i + 1].at)
            let slide = CGFloat(min(1, max(0, newer / 0.12)))
            let previous = EnglishCat.keycapSlot(rank - 1)
            slot.x = previous.x + (slot.x - previous.x) * slide
            slot.y = previous.y + (slot.y - previous.y) * slide
        }
        var pos = slot
        // The newest pops out of its key on the board, in an arc over the keys, to the row's right end.
        if rank == 0, let from = EnglishCat.keyPoint(keycap.key) {
            let t = CGFloat(min(1, age / EnglishCat.flyTime))
            let e = 1 - pow(1 - t, 3)
            pos.x = from.x + (slot.x - from.x) * e
            pos.y = from.y + (slot.y - from.y) * e - 15 * CGFloat(sin(.pi * t))
        }
        let shape = EnglishCat.keycapRect(keycap.key, rank)
        let capRect = box(pos.x - shape.width / 2, pos.y - shape.height / 2, shape.width, shape.height)
        // A shade under the cap: the keycap reads as a white cap lifted off the page.
        context.fill(Path(roundedRect: capRect.offsetBy(dx: 0, dy: 1.4 * k), cornerRadius: 2.6 * k),
                     with: .color(CatInk.capShade.opacity(alpha)))
        let path = Path(roundedRect: capRect, cornerRadius: 2.6 * k)
        context.fill(path, with: .color(CatInk.cap.opacity(alpha)))
        context.stroke(path, with: .color(CatInk.capEdge.opacity(alpha)), style: StrokeStyle(lineWidth: 0.5 * k))
        let label = EnglishCat.keycapLabel(keycap.key)
        if !label.isEmpty {
            catText(&context, label, CGPoint(x: capRect.midX, y: capRect.midY - 0.3 * k),
                    size: 10 * k, color: CatInk.capInk.opacity(alpha))
        }
    }
}

/// The key just typed again, over the leg down on it: its cap filled in the theme's green (red for the wrong letter) with
/// a glow around it and a star about the cap's width, so the highlight reads even with the thick front leg over the key
///.
private func drawCatLights(_ context: inout GraphicsContext, _ P: (CGFloat, CGFloat) -> CGPoint, _ k: CGFloat,
                           _ keys: [EnglishCatKeycap], now: Date, green: Color, red: Color) {
    for keycap in keys {
        let age = now.timeIntervalSince(keycap.at)
        guard age >= 0, age < EnglishCat.flashTime, let cap = EnglishCat.keyCap(keycap.key) else { continue }
        let u = CGFloat(age / EnglishCat.flashTime)
        let lit = keycap.wrong ? red : green
        let capRect = CGRect(origin: P(cap.minX, cap.minY),
                             size: CGSize(width: cap.width * k, height: cap.height * k))
        let glow = capRect.insetBy(dx: -1.6 * k, dy: -1.6 * k)
        context.fill(Path(roundedRect: glow, cornerRadius: 3 * k),
                     with: .color(lit.opacity(0.30 * Double(max(0, 1 - u / 0.7)))))
        context.fill(Path(roundedRect: capRect, cornerRadius: 1.4 * k),
                     with: .color(lit.opacity(catFlashAlpha(u))))
        if keycap.wrong { continue }
        // A dark edge first, so the white star reads on the green cap or on the fur around it.
        let c = CGPoint(x: capRect.midX, y: capRect.midY - 0.8 * k)
        let r = cap.width * 0.55 * k
        catStar(&context, c, r: r * 1.3, color: CatInk.fur.opacity(0.45 * catFlashAlpha(u)))
        catStar(&context, c, r: r, color: CatInk.onDark.opacity(catFlashAlpha(u)))
    }
}

/// A label of a keycap, its middle at `at`.
private func catText(_ context: inout GraphicsContext, _ text: String, _ at: CGPoint, size: CGFloat, color: Color) {
    guard !text.isEmpty, size > 0.4 else { return }
    context.draw(Text(text).font(.system(size: size, weight: .bold)).foregroundStyle(color), at: at, anchor: .center)
}
