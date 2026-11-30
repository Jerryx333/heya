import SwiftUI

/// The page's own keyboard (design C), opaque, and on it the round's three actions ( 五.1,
///; 上一题 added at its left). QWERTY, letters only, as case doesn't count;
/// "123" puts digits on the top row and adds an apostrophe to the unindented middle row. No space or 确认: a word goes on
/// by itself once typed, and a half-typed one is the toolbar's (显示答案, 下一题); a hardware keyboard keeps both.
/// Laid as WeChat's keyboard is, measured off its screenshot (「用大写…参考微信输入法，最好做成一比一，然后
/// 再优化」): capitals in the system font, light keys with a 1-point foot on a darker ground and the toolbar on the
/// same ground, 123 and delete darker and wider, in the theme's colors (`KeyColors`), keys about 33 points wide with 6.5 between, the middle row set in 20.
/// Ours on top of that: keys 52 tall (WeChat's 46), there being no fourth row here; the last row where WeChat's fourth
/// sits, about 80 points up.
/// Every key and tool answers the moment it's touched: a light tap, the key click, and its press shown a beat, so even
/// a quick tap on delete shows.
/// Held, a key answers as an input method's do: a letter or digit
/// rises into a head over the row above, its character large there; 123 and delete turn white, the tools take a ground.
struct EnglishKeyboard: View {
    let reading: Bool
    let hintShown: Bool
    /// Not on the round's first screen: 上一题 there has nowhere to go and shows so.
    var canGoBack = true
    let send: (EnglishKey) -> Void
    /// A key or tool touched down: the page clicks (the key sound, its haptic), told which key for the pack's sound of
    /// it — a–z, a digit, back; "" another.
    var press: (String) -> Void = { _ in }
    @State private var digits = false

    private static let letters = ["qwertyuiop", "asdfghjkl", "zxcvbnm"]
    /// A key's height, the gaps between rows and between keys, and 123's and delete's width (WeChat's shift and delete).
    static let keyHeight: CGFloat = 52, rowGap: CGFloat = 10, keyGap: CGFloat = 6.5, sideKey: CGFloat = 45
    /// Under the last row, the page being laid to the screen's foot (`EnglishPractice`): the last key stops about 80
    /// points up. Not read off the safe area: the keys reaching into it changed what it measured, and the page went
    /// round laying itself out.
    private static let foot: CGFloat = 75

    var body: some View {
        VStack(spacing: 0) {
            toolbar
            keys
        }
        .background(KeyColors.ground.ignoresSafeArea(edges: .bottom))
        .dynamicTypeSize(...DynamicTypeSize.xLarge)  // keys keep their size; the page above grows
    }

    private var toolbar: some View {
        HStack(spacing: 0) {
            // 上一题 at the left end and 下一题 at the right, as their arrows point.
            tool("arrow.left", ET.t.previousQuestion, key: .back).disabled(!canGoBack)
            tool(reading ? "speaker.wave.3.fill" : "speaker.wave.2", reading ? ET.t.reading : ET.t.read, key: .read)
            tool(hintShown ? "eye.slash" : "eye", hintShown ? ET.t.hideAnswer : ET.t.showAnswer, key: .hint)
            tool("arrow.right", ET.t.nextQuestion, key: .skip)
        }
        .frame(height: 48)
    }

    private func tool(_ icon: String, _ title: String, key: EnglishKey) -> some View {
        Button { send(key) } label: {
            HStack(spacing: 5) {
                Image(systemName: icon).font(.system(size: 15, weight: .medium)).accessibilityHidden(true)
                Text(title).font(.geist(14, .medium))
            }
            .foregroundStyle(key == .read && reading ? Palette.accent : KeyColors.ink)
            .opacity(key == .back && !canGoBack ? 0.35 : 1)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(ToolPress(press: { press("") }))
    }

    private var keys: some View {
        VStack(spacing: 0) {
            row(digits ? "1234567890" : Self.letters[0], top: true)
            if digits {
                row("asdfghjkl'", top: true)
            } else {
                row(Self.letters[1]).padding(.horizontal, 20)
            }
            HStack(spacing: 0) {
                key(width: Self.sideKey, side: true, sound: "", action: { digits.toggle() }) {
                    Text(digits ? "ABC" : "123").font(.system(size: 17))
                }
                .accessibilityLabel(digits ? ET.t.letters : ET.t.digits)
                row(Self.letters[2]).padding(.horizontal, 8.5)
                key(width: Self.sideKey, side: true, sound: "back", action: { send(.delete) }) {
                    Image(systemName: "delete.left").font(.system(size: 19))
                }
                .accessibilityLabel(ET.t.deleteKey)
            }
        }
        .padding(.horizontal, 2).padding(.top, 2).padding(.bottom, Self.foot)
    }

    private func row(_ keys: String, top: Bool = false) -> some View {
        HStack(spacing: 0) {
            ForEach(Array(keys), id: \.self) { character in
                // The top row's two ends lean their heads in, so they stay on the screen.
                let lean: KeyPop.Lean = !top ? .center : character == keys.first ? .right : character == keys.last ? .left : .center
                key(pop: KeyPop(character: character, lean: lean), sound: character == "'" ? "" : String(character),
                    action: { send(.character(character)) }) {
                    Text(String(character).uppercased()).font(.system(size: 23))
                        .accessibilityLabel(character == "'" ? ET.t.apostrophe : String(character).uppercased())
                }
            }
        }
    }

    /// One key: the gaps around it count as part of it, so a tap between two keys still lands (about 40 by 62 points
    /// for a letter on a 402-point screen).
    private func key(width: CGFloat? = nil, side: Bool = false, pop: KeyPop? = nil, sound: String, action: @escaping () -> Void,
                     @ViewBuilder label: () -> some View) -> some View {
        Button(action: action, label: label)
            .buttonStyle(KeyStyle(width: width, side: side, pop: pop, press: { press(sound) }))
            .accessibilityAddTraits(.isKeyboardKey)
    }
}

/// The keyboard's colors: WeChat's layout of them (sampled: keys a step lighter than the ground, a darker foot,
/// 123 and delete darker still) in the picked theme's own colors, each a
/// mix of the theme's grounds and its line color, so every theme, light or dark, gets its own.
enum KeyColors {
    static let ground = mix(light: { ($0.card2, 0.12) }, dark: { ($0.ground, 0.04) })
    static let key = mix(light: { ($0.card, 0) }, dark: { ($0.card2, 0.14) })
    static let side = mix(light: { ($0.card2, 0.28) }, dark: { ($0.card2, 0.04) })
    static let foot = mix(light: { ($0.card2, 0.40) }, dark: { ($0.ground, -0.5) })
    static let toolHeld = mix(light: { ($0.card2, 0.22) }, dark: { ($0.card2, 0.08) })
    static let ink = Palette.inkStrong

    /// A theme ground with `amount` of its line color over it; a negative amount darkens it toward black instead.
    private static func mix(light: @escaping (ThemeColors) -> (UInt32, CGFloat),
                            dark: @escaping (ThemeColors) -> (UInt32, CGFloat)) -> Color {
        Color(uiColor: UIColor { traits in
            let c = Palette.colors(traits)
            let (base, amount) = c.dark ? dark(c) : light(c)
            let over = amount < 0 ? 0 : c.line, t = abs(amount)
            func channel(_ hex: UInt32, _ shift: UInt32) -> CGFloat { CGFloat(hex >> shift & 0xFF) / 255 }
            func blend(_ shift: UInt32) -> CGFloat { channel(base, shift) * (1 - t) + channel(over, shift) * t }
            return UIColor(red: blend(16), green: blend(8), blue: blend(0), alpha: 1)
        })
    }
}

/// A key's look, and how it shows it's held: a letter or digit by its head (`KeyPop`), which covers the key as
/// the system's does; 123 and delete, grey, turn white as WeChat's do.
private struct KeyStyle: ButtonStyle {
    var width: CGFloat?
    var side = false
    var pop: KeyPop?
    var press: () -> Void

    /// The keys' corners, WeChat's.
    static let radius: CGFloat = 8

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: Self.radius, style: .continuous)
        let held = configuration.isPressed
        return Pressed(pressed: held, press: press) { shown in
            configuration.label
                .frame(maxWidth: width ?? .infinity).frame(width: width, height: EnglishKeyboard.keyHeight)
                .foregroundStyle(KeyColors.ink)
                .background {
                    shape.fill(KeyColors.foot).offset(y: 1)
                    shape.fill(side ? KeyColors.side : KeyColors.key)
                    if side { shape.fill(KeyColors.key).opacity(shown ? 1 : 0) }
                    if !side, pop == nil { shape.fill(KeyColors.side).opacity(shown ? 1 : 0) }
                }
                .overlay { if held, let pop { pop.allowsHitTesting(false).accessibilityHidden(true) } }
                .padding(.horizontal, EnglishKeyboard.keyGap / 2).padding(.vertical, EnglishKeyboard.rowGap / 2)
                .contentShape(Rectangle())
        }
    }
}

/// A press seen through to its end: `press` the moment it touches down, and `shown` held a beat past the lift,
/// so a tap too quick for `isPressed` to draw still darkens the key.
private struct Pressed<Content: View>: View {
    let pressed: Bool
    let press: () -> Void
    @ViewBuilder let content: (Bool) -> Content
    @State private var shown = false

    var body: some View {
        content(shown).onChange(of: pressed) { _, now in
            if now {
                press()
                shown = true
            } else {
                withAnimation(.easeOut(duration: 0.12).delay(0.08)) { shown = false }
            }
        }
    }
}

/// A tool held: a rounded ground under it, as a pressed control's.
private struct ToolPress: ButtonStyle {
    var press: () -> Void

    func makeBody(configuration: Configuration) -> some View {
        Pressed(pressed: configuration.isPressed, press: press) { shown in
            configuration.label.background {
                RoundedRectangle(cornerRadius: KeyStyle.radius, style: .continuous).fill(KeyColors.toolHeld)
                    .padding(.horizontal, 8).padding(.vertical, 6).opacity(shown ? 1 : 0)
            }
        }
    }
}

/// The head over a held letter or digit: the key's own foot, then a head a little wider over the row above with the
/// character large in it, drawn flat with the keys' fine rule (no shadow). Laid over the key, it reaches out of it.
struct KeyPop: View {
    /// Which way the head sits over the key: centered, or all of its extra width to one side, inward from either end
    /// of a row.
    enum Lean { case center, right, left }

    let character: Character
    var lean = Lean.center

    /// Past the key on each side; the head's top over the key's (a row up), and its height, so it covers the key above.
    static let reach: CGFloat = 12, rise = EnglishKeyboard.keyHeight + EnglishKeyboard.rowGap, head = EnglishKeyboard.keyHeight

    var reaches: (left: CGFloat, right: CGFloat) {
        switch lean {
        case .center: (Self.reach, Self.reach)
        case .right: (0, Self.reach * 2)
        case .left: (Self.reach * 2, 0)
        }
    }

    var body: some View {
        GeometryReader { geo in
            let side = reaches
            let outline = KeyPopShape(left: side.left, right: side.right, rise: Self.rise, head: Self.head)
            outline.fill(KeyColors.key)
                .overlay(outline.stroke(KeyColors.foot, lineWidth: 1))
                .overlay(alignment: .topLeading) {
                    Text(String(character).uppercased()).font(.system(size: 36)).foregroundStyle(KeyColors.ink)
                        .frame(width: geo.size.width + side.left + side.right, height: Self.head)
                        .offset(x: -side.left, y: -Self.rise)
                }
        }
    }
}

/// The outline of `KeyPop` around the key's rect: up the key's sides, out along a curve to the head's, round the head,
/// every corner the keys' radius.
struct KeyPopShape: Shape {
    var left: CGFloat, right: CGFloat, rise: CGFloat, head: CGFloat

    func path(in key: CGRect) -> Path {
        let r = KeyStyle.radius
        let top = key.minY - rise, waist = top + head, neck: CGFloat = 12
        let foot = waist + neck  // where the curve from the head meets the key's straight side
        let x0 = key.minX - left, x1 = key.maxX + right
        var p = Path()
        p.move(to: CGPoint(x: x0 + r, y: top))
        p.addArc(tangent1End: CGPoint(x: x1, y: top), tangent2End: CGPoint(x: x1, y: waist), radius: r)
        p.addLine(to: CGPoint(x: x1, y: waist))
        p.addCurve(to: CGPoint(x: key.maxX, y: foot), control1: CGPoint(x: x1, y: waist + neck / 2),
                   control2: CGPoint(x: key.maxX, y: foot - neck / 2))
        p.addArc(tangent1End: CGPoint(x: key.maxX, y: key.maxY), tangent2End: CGPoint(x: key.minX, y: key.maxY), radius: r)
        p.addArc(tangent1End: CGPoint(x: key.minX, y: key.maxY), tangent2End: CGPoint(x: key.minX, y: foot), radius: r)
        p.addLine(to: CGPoint(x: key.minX, y: foot))
        p.addCurve(to: CGPoint(x: x0, y: waist), control1: CGPoint(x: key.minX, y: foot - neck / 2),
                   control2: CGPoint(x: x0, y: waist + neck / 2))
        p.addArc(tangent1End: CGPoint(x: x0, y: top), tangent2End: CGPoint(x: x1, y: top), radius: r)
        p.closeSubpath()
        return p
    }
}
