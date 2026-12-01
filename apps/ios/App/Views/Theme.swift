import SwiftUI
import UIKit

/// One look the owner picks in Settings, each in light and dark following the system: the Mac themes
/// (`apps/desktop/internal/ui/kit/theme.go`), so both apps read the same. Text on each ground is at least 4.5:1; Warm's light
/// secondary ink, status colors and accent text are darker than the Mac's to get there on a phone.
enum HeyaTheme: String, CaseIterable, Identifiable {
    case warm, indigo, mist, slate, mono, orchestra
    // Always dark, after Mayoi's themes: the Mac's dark-only five, same colors.
    case purplegold, pumpkin, potion, bloodmoon, abyss, christmas

    /// No light look: picking one keeps Heya dark whatever Appearance says.
    var darkOnly: Bool { [.purplegold, .pumpkin, .potion, .bloodmoon, .abyss, .christmas].contains(self) }

    /// The little pixel picture beside the theme in Settings, as on the Mac's cards: '.' empty, 'a' the accent,
    /// 'b' amber, 'i' the ink, 'g' the ground.
    var emblem: [String] {
        switch self {
        case .purplegold: return ["a.a.a.a", "aaaaaaa", "abaaaba", "aaaaaaa"]
        case .pumpkin: return ["...b...", ".aaaaa.", "agaaaga", "aaaaaaa", "aagggaa", ".aaaaa."]
        case .potion: return ["..a.b..", ".b...a.", "iiiiiii", ".aaaaa.", ".aaaaa.", "..aaa.."]
        case .bloodmoon: return ["..aaa..", ".aaaaa.", "aaaagaa", "aaaaaaa", ".aaaaa.", "..aaa.."]
        case .abyss: return [".......", "a..aaa.", "aaaaaga", "aaaaaaa", "a..aaa.", "......."]
        case .christmas: return [".b...b.", "..b.b..", "aaabaaa", "bbbbbbb", "aaabaaa", "aaabaaa"]
        default: return []
        }
    }

    var id: String { rawValue }
    var name: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }

    /// The saved choice; Warm until one is picked.
    static var saved: HeyaTheme {
        HeyaTheme(rawValue: UserDefaults.standard.string(forKey: storageKey) ?? "") ?? .warm
    }
    static let storageKey = "heya.theme"

    func colors(dark: Bool) -> ThemeColors {
        switch self {
        case .warm:
            return dark
                ? ThemeColors(ground: 0x1A1512, nav: 0x16120F, card: 0x231D19, card2: 0x2C2520, ink: 0xECE3D9, inkStrong: 0xF5EDE4,
                              ink2: 0xB3A497, ink3: 0xA09184, line: 0xFFEBD7, accent: 0xDF7A55, accentInk: 0xDF7A55,
                              onAccent: 0x1A1512, sand: 0x2E2621, online: 0x8FB79A, amber: 0xE0A85A, danger: 0xD9826E, dark: true)
                : ThemeColors(ground: 0xFAF6F0, nav: 0xF3EDE5, card: 0xFFFDF9, card2: 0xF3ECE3, ink: 0x2B2420, inkStrong: 0x1F1A17,
                              ink2: 0x6B5E53, ink3: 0x6F6256, line: 0x6E5032, accent: 0xBA4A2A, accentInk: 0xA8432A,
                              onAccent: 0xFFFAF4, sand: 0xF1E7DC, online: 0x4A7356, amber: 0x8A5A1A, danger: 0xA33F2B, dark: false)
        case .indigo:
            return dark
                ? .neutral(dark: true, 0x14161A, 0x111316, 0x181B20, 0x22262D, 0xC9CED6, 0xDDE1E7, 0xA7AEB8, 0x868D97, 0xBECDE1, 0x93A3DC, 0x14161A, 0x93A3DC, 0xD4B27A, 0xD98E9C)
                : .neutral(dark: false, 0xF5F6F8, 0xEDEFF2, 0xFFFFFF, 0xECEEF2, 0x1E2228, 0x15181D, 0x4F5764, 0x636B78, 0x1E2838, 0x4A5AA8, 0xFFFFFF, 0x4A5AA8, 0x8C6418, 0xA93D4C)
        case .mist:
            return dark
                ? .neutral(dark: true, 0x1C1D20, 0x18191B, 0x232428, 0x2B2D31, 0xD4D6DA, 0xE6E7EA, 0xACAFB5, 0x93969D, 0xFFFFFF, 0x6A9BCC, 0x16171A, 0x6A9BCC, 0xD2AE6E, 0xD98A8A)
                : .neutral(dark: false, 0xF6F6F7, 0xEEEEF0, 0xFFFFFF, 0xEDEDEF, 0x1E1F22, 0x141517, 0x52555B, 0x66696F, 0x000000, 0x376896, 0xFFFFFF, 0x376896, 0x8A6416, 0xA8433F)
        case .slate:
            return dark
                ? .neutral(dark: true, 0x191E25, 0x161A20, 0x1F252D, 0x272E38, 0xCDD4DE, 0xE0E5EC, 0xA3ADBA, 0x8D98A6, 0xBED2EB, 0x7DB4C4, 0x191E25, 0x7DB4C4, 0xD2AE6E, 0xD98E9C)
                : .neutral(dark: false, 0xF3F5F8, 0xEBEEF2, 0xFFFFFF, 0xE8ECF1, 0x1B222B, 0x12171D, 0x4C5766, 0x606B7A, 0x1E2A3A, 0x2A6A7B, 0xFFFFFF, 0x2A6A7B, 0x8A6416, 0xA93D4C)
        case .orchestra:
            return dark
                ? .neutral(dark: true, 0x151521, 0x12121D, 0x201E32, 0x2C2942, 0xDED8F2, 0xDED8F2, 0xBEB5D8, 0xAEA5C9, 0xD1C2FF, 0xC5B4FF, 0x1D1732, 0x9DCDB7, 0xDCB778, 0xF19DB4)
                : .neutral(dark: false, 0xF7F5FC, 0xEFEBF7, 0xFFFFFF, 0xEBE6F5, 0x29233A, 0x1D1732, 0x504763, 0x605671, 0x3F3A57, 0x6142A3, 0xFFFFFF, 0x356450, 0x79551D, 0xA33150)
        case .purplegold:
            return .neutral(dark: true, 0x1B1626, 0x171320, 0x221C2F, 0x2A2339, 0xC2B9D0, 0xC2B9D0, 0xA99FBB, 0x9488A8, 0xE8DCFF, 0xD6B25E, 0x1B1626, 0x8FB0D8, 0xE0A85A, 0xE08A96)
        case .pumpkin:
            return .neutral(dark: true, 0x1C1611, 0x18130E, 0x241D16, 0x2D241C, 0xC8BBA9, 0xC8BBA9, 0xAE9F8C, 0x998A77, 0xFFE6C8, 0xE58A3A, 0x1C1611, 0x9DB4D0, 0xD9B25A, 0xE0806E)
        case .potion:
            return .neutral(dark: true, 0x15142A, 0x121124, 0x1C1A33, 0x24213F, 0xBDB9D6, 0xBDB9D6, 0xA6A0C8, 0x918AB6, 0xDCD6FF, 0xB394F0, 0x15142A, 0x8FC0D8, 0xD9B06A, 0xE58FA8)
        case .bloodmoon:
            return .neutral(dark: true, 0x1A1215, 0x160F12, 0x22181C, 0x2B1F24, 0xC8BABD, 0xC8BABD, 0xB09DA2, 0x9C878D, 0xFFD8DE, 0xE0606C, 0x1A1215, 0x9DB4D0, 0xD9AE6A, 0xF08A70)
        case .abyss:
            return .neutral(dark: true, 0x0F1724, 0x0C131E, 0x15202F, 0x1C293A, 0xB3C0CF, 0xB3C0CF, 0x9DAEC2, 0x8899AF, 0xCFE3FF, 0x5EB8D8, 0x0F1724, 0x8FB5E0, 0xD6B06A, 0xE58F95)
        case .christmas:
            return .neutral(dark: true, 0x121A16, 0x0F1612, 0x18221D, 0x1F2A24, 0xBEC2B6, 0xBEC2B6, 0xA3AA9E, 0x8F978A, 0xE8F5EC, 0xEC706C, 0x121A16, 0x9DB4D0, 0xDDB45E, 0xF0906E)
        case .mono:
            return dark
                ? .neutral(dark: true, 0x1E1E20, 0x1A1A1C, 0x252527, 0x2D2D30, 0xD6D6D8, 0xE8E8EA, 0xADADB1, 0x95959A, 0xFFFFFF, 0xD9DBDF, 0x1E1E20, 0x8FA8C8, 0xD2AE6E, 0xD98A8A)
                : .neutral(dark: false, 0xF6F6F6, 0xEEEEEE, 0xFFFFFF, 0xEDEDED, 0x1F1F21, 0x141415, 0x535357, 0x67676C, 0x000000, 0x2A2A2D, 0xFFFFFF, 0x4F6A8C, 0x8A6416, 0xA8433F)
        }
    }

    /// The swatch in Settings: the light accent.
    var swatch: Color { Color(uiColor: Palette.ui(colors(dark: false).accent)) }
}

/// One appearance of a theme, as hex values; hairlines are the line color at a low alpha.
struct ThemeColors {
    let ground, nav, card, card2, ink, inkStrong, ink2, ink3, line, accent, accentInk, onAccent, sand, online, amber, danger: UInt32
    let dark: Bool

    static func neutral(dark: Bool, _ ground: UInt32, _ nav: UInt32, _ card: UInt32, _ card2: UInt32, _ ink: UInt32,
                        _ inkStrong: UInt32, _ ink2: UInt32, _ ink3: UInt32, _ line: UInt32, _ accent: UInt32,
                        _ onAccent: UInt32, _ online: UInt32, _ amber: UInt32, _ danger: UInt32) -> ThemeColors {
        ThemeColors(ground: ground, nav: nav, card: card, card2: card2, ink: ink, inkStrong: inkStrong, ink2: ink2, ink3: ink3,
                    line: line, accent: accent, accentInk: accent, onAccent: onAccent, sand: card2, online: online,
                    amber: amber, danger: danger, dark: dark)
    }
}

/// The palette in use: each color follows the picked theme, light or dark, and Increase Contrast, which lifts the
/// hairlines and the faintest ink. A new theme takes effect when the views draw again (`RootView` redraws them all).
enum Palette {
    nonisolated(unsafe) static var theme = HeyaTheme.saved

    static let groundUI = dynamic { ui($0.ground) }
    static let ground = Color(uiColor: groundUI)
    static let navUI = dynamic { ui($0.nav) }
    static let nav = Color(uiColor: navUI)
    static let card = color { ui($0.card) }
    static let card2 = color { ui($0.card2) }
    static let inkUI = dynamic { ui($0.ink) }
    static let ink = Color(uiColor: inkUI)
    static let inkStrong = color { ui($0.inkStrong) }
    static let ink2UI = dynamic { ui($0.ink2) }
    static let ink2 = Color(uiColor: ink2UI)
    static let ink3 = Color(uiColor: UIColor { traits in
        let c = colors(traits)
        return ui(traits.accessibilityContrast == .high ? c.ink2 : c.ink3)
    })
    static let line = Color(uiColor: UIColor { traits in
        let c = colors(traits)
        return ui(c.line, alpha: traits.accessibilityContrast == .high ? 0.26 : c.dark ? 0.09 : 0.13)
    })
    static let line2 = Color(uiColor: UIColor { traits in
        let c = colors(traits)
        return ui(c.line, alpha: traits.accessibilityContrast == .high ? 0.18 : c.dark ? 0.06 : 0.08)
    })
    static let buttonLine = Color(uiColor: UIColor { traits in
        let c = colors(traits)
        return ui(c.line, alpha: traits.accessibilityContrast == .high ? 0.34 : c.dark ? 0.18 : 0.20)
    })
    static let accentUI = dynamic { ui($0.accent) }
    static let accent = Color(uiColor: accentUI)
    /// Words in the accent color (a selected tab, "Working on this"), dark enough to read.
    static let accentInkUI = dynamic { ui($0.accentInk) }
    static let accentInk = Color(uiColor: accentInkUI)
    static let accentLine = color { ui($0.accent, alpha: 0.40) }
    static let accentSoft = color { ui($0.accent, alpha: $0.dark ? 0.12 : 0.08) }
    static let onAccentUI = dynamic { ui($0.onAccent) }
    static let onAccent = Color(uiColor: onAccentUI)
    static let sand = color { ui($0.sand) }
    static let online = color { ui($0.online) }
    static let amber = color { ui($0.amber) }
    static let danger = color { ui($0.danger) }

    static func colors(_ traits: UITraitCollection) -> ThemeColors {
        theme.colors(dark: traits.userInterfaceStyle == .dark)
    }
    private static func dynamic(_ pick: @escaping (ThemeColors) -> UIColor) -> UIColor {
        UIColor { pick(colors($0)) }
    }
    private static func color(_ pick: @escaping (ThemeColors) -> UIColor) -> Color {
        Color(uiColor: dynamic(pick))
    }
    static func ui(_ hex: UInt32, alpha: CGFloat = 1) -> UIColor {
        UIColor(red: CGFloat((hex >> 16) & 255) / 255, green: CGFloat((hex >> 8) & 255) / 255,
                blue: CGFloat(hex & 255) / 255, alpha: alpha)
    }
}

/// Light, dark, or as the system is; saved with the theme.
enum Appearance: String, CaseIterable, Identifiable {
    case system, light, dark
    var id: String { rawValue }
    var name: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }
    var scheme: ColorScheme? { self == .light ? .light : self == .dark ? .dark : nil }
    static let storageKey = "heya.appearance"
}

extension View {
    /// A tab's own big title over its page, as the home page's "Heya", in place of the navigation bar's (which
    /// iOS 26 left blank here); pages pushed from it keep their bar.
    func tabTitle(_ title: String) -> some View {
        toolbar(.hidden, for: .navigationBar)
            .safeAreaInset(edge: .top, spacing: 0) {
                Text(verbatim: title).font(.geist(30, .semibold)).foregroundStyle(Palette.inkStrong)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 20).padding(.top, 6).padding(.bottom, 8)
                    .background(Palette.ground)
                    .accessibilityAddTraits(.isHeader)
            }
    }
}

enum Metrics {
    static let bodySize: CGFloat = 16
    /// Corners, kept small, as the Mac's
    /// `radiusBox` and `radiusControl`: a card, box, field or full-width button; a control in one or on its own (a chip,
    /// tab, small button or icon square); the top of a panel from the bottom edge. Tags stay at 5, dots and round keys round.
    static let boxRadius: CGFloat = 8
    static let controlRadius: CGFloat = 6
    static let panelRadius: CGFloat = 12
}

extension View {
    /// Grows the tappable area of a control drawn smaller than 44×44 pt, without moving anything around it.
    func hitArea(width: CGFloat, height: CGFloat) -> some View {
        let dx = max(0, (44 - width) / 2)
        let dy = max(0, (44 - height) / 2)
        return padding(.horizontal, dx).padding(.vertical, dy)
            .contentShape(Rectangle())
            .padding(.horizontal, -dx).padding(.vertical, -dy)
    }

    /// A page pushed onto a stack: its back button is the arrow alone, as iOS 26 drew it. The look before iOS 26
    /// (`UIDesignRequiresCompatibility`) writes the last page's title or 返回 by the arrow, and made clear
    /// it still took the title's room. Only the page pushed decides: set on the page under it, nothing.
    func pushedPage() -> some View { toolbarRole(.editor) }

    /// The ground of a panel from the bottom edge: round at the top, square at the foot, which stands on the screen's
    /// bottom. The system
    /// gives a panel's four corners one radius, so the panel is asked for none and its ground drawn round at the top.
    /// For a panel that draws no ground of its own: one that does keeps the system's corners.
    func panelGround() -> some View {
        presentationCornerRadius(0)
            .presentationBackground {
                UnevenRoundedRectangle(topLeadingRadius: Metrics.panelRadius, topTrailingRadius: Metrics.panelRadius,
                                       style: .continuous).fill(Palette.ground)
            }
    }

    /// A fine-rule decision card, without a shadow.
    func cardStyle(radius: CGFloat = Metrics.boxRadius) -> some View {
        background(RoundedRectangle(cornerRadius: radius, style: .continuous).fill(Palette.card))
            .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
    }
}

/// Shared press feedback, disabled by Reduce Motion.
struct PressStyle: ButtonStyle {

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .modifier(PressFeedback(isPressed: configuration.isPressed))
    }
}

/// Primary action: muted indigo with a fine border.
struct PrimaryButtonStyle: ButtonStyle {
    var enabled = true

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.geist(16, .semibold))
            .foregroundStyle(enabled ? Palette.onAccent : Palette.ink3)
            .frame(maxWidth: .infinity, minHeight: 36)
            .background(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).fill(enabled ? Palette.accent : Palette.card2))
            .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius).strokeBorder(Palette.accentLine, lineWidth: 1))
            .hitArea(width: 44, height: 36)
            .modifier(PressFeedback(isPressed: configuration.isPressed))
    }
}

/// Secondary action: sunken surface and a fine outline.
struct OutlineButtonStyle: ButtonStyle {
    var tint: Color = Palette.ink

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.geist(16, .medium))
            .foregroundStyle(tint)
            .frame(maxWidth: .infinity, minHeight: 36)
            .background(Palette.card2, in: RoundedRectangle(cornerRadius: Metrics.boxRadius))
            .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.buttonLine, lineWidth: 1))
            .hitArea(width: 44, height: 36)
            .contentShape(Rectangle())
            .modifier(PressFeedback(isPressed: configuration.isPressed))
    }
}

/// Compact actions on decision cards and progress rows; the tap target remains 44 points.
struct CardButtonStyle: ButtonStyle {
    enum Kind {
        case primary
        case secondary
    }

    var kind: Kind = .secondary
    /// Take the full width (buttons in a row then share it equally).
    var fill = false
    var compact = false
    /// A light tap on release, only for decision buttons (按建议做、交给 Heya、决定卡主按钮).
    var haptic = false
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous)
        return configuration.label
            .font(.geist(compact ? 13.5 : 15, .medium))
            .foregroundStyle(kind == .primary ? Palette.onAccent : Palette.ink)
            .lineLimit(1)
            .padding(.horizontal, 12)
            .frame(maxWidth: fill ? .infinity : nil, minHeight: compact ? 28 : 36)
            .background(shape.fill(kind == .primary ? Palette.accent : Palette.card2))
            .overlay(shape.strokeBorder(kind == .primary ? Palette.accentLine : Palette.buttonLine, lineWidth: 1))
            .hitArea(width: 44, height: compact ? 28 : 36)
            .opacity(isEnabled ? 1 : 0.45)
            .modifier(PressFeedback(isPressed: configuration.isPressed))
            .sensoryFeedback(.impact(weight: .light), trigger: configuration.isPressed) { wasPressed, isPressed in
                haptic && isEnabled && wasPressed && !isPressed
            }
    }
}

/// The waiting indicator: a small pale spinner (no blinking dots).
struct Spinner: View {
    var body: some View {
        ProgressView()
            .controlSize(.mini)
            .tint(Palette.ink3)
    }
}

/// Heya's mark: the app icon (a cream「や」on vermilion), cut like the icon on the home screen. It is the icon's
/// own picture (`HeyaMark` in the asset catalog, scaled from `AppIcon`), so the two cannot drift apart; when the
/// icon changes, scale the new one into `HeyaMark` too.
struct HeyaMark: View {
    var size: CGFloat = 34

    var body: some View {
        Image("HeyaMark")
            .resizable()
            .interpolation(.high)
            .frame(width: size, height: size)
            .clipShape(RoundedRectangle(cornerRadius: size * 0.2237, style: .continuous))
            .accessibilityHidden(true)
    }
}

/// A small muted label, e.g. "Discord 私聊".
struct Tag: View {
    let text: String

    var body: some View {
        Text(verbatim: text)
            .font(.geist(11, .medium))
            .foregroundStyle(Palette.ink2)
            .padding(.horizontal, 6)
            .padding(.vertical, 1.5)
            .background(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous).fill(Palette.card2))
    }
}

/// A thin rule with a few words in the middle; `busy` adds a spinner while something is under way.
struct RuleLabel: View {
    let text: String
    var busy = false

    var body: some View {
        HStack(spacing: 10) {
            Rectangle().fill(Palette.line).frame(height: 1).frame(minWidth: 16)
            HStack(spacing: 6) {
                if busy { Spinner() }
                Text(verbatim: text)
                    .font(.geist(12))
                    .foregroundStyle(Palette.ink2)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .layoutPriority(1)
            Rectangle().fill(Palette.line).frame(height: 1).frame(minWidth: 16)
        }
    }
}

/// A section title with an optional count and a way into the whole list.
struct SectionHeader<Trailing: View>: View {
    let title: String
    var count: Int?
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            // The title and its count read as one heading; the trailing control stays a control of its own.
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(verbatim: title)
                    .font(.tableHeading)
                    .foregroundStyle(Palette.inkStrong)
                if let count {
                    Text(verbatim: "\(count)").font(.geistMono(12, .medium)).foregroundStyle(Palette.ink2)
                        .padding(.horizontal, 5).padding(.vertical, 1)
                        .background(Palette.card, in: RoundedRectangle(cornerRadius: 5))
                        .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(Palette.line, lineWidth: 1))
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            trailing
        }
    }
}

extension SectionHeader where Trailing == EmptyView {
    init(title: String, count: Int? = nil) {
        self.init(title: title, count: count) { EmptyView() }
    }
}

/// Status shapes are paired with words; color never carries the state alone.
struct StatusDot: View {
    let state: SeatStatus.State

    var body: some View {
        switch state {
        case .working: Image(systemName: "circle.lefthalf.filled").font(.geist(10)).foregroundStyle(Palette.online).accessibilityHidden(true)
        // A distinct error shape also works without color.
        case .error:
            Image(systemName: "triangle.fill").font(.geist(11, .medium)).foregroundStyle(Palette.danger).accessibilityHidden(true)
        case .paused:
            Image(systemName: "pause.fill").font(.geist(11, .medium)).foregroundStyle(Palette.ink2).accessibilityHidden(true)
        case .idle:
            Circle().strokeBorder(Palette.ink2, lineWidth: 1).frame(width: 7, height: 7).accessibilityHidden(true)
        }
    }
}
