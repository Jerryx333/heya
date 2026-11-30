import SwiftUI
import UIKit

/// Geist for Latin letters and digits, Geist Mono for times and task numbers, PingFang SC for Chinese
/// (docs/design.md, 视觉). Geist ships in the app (SIL OFL 1.1, `App/Fonts/OFL.txt`). SwiftUI text follows the
/// reading size set in iOS (Dynamic Type) and leaves Chinese to the system's fallback, which on a Chinese-language
/// phone is PingFang SC in the matching weight (checked in the simulator). UIKit fonts (`uiFont`) stay fixed and
/// carry an explicit cascade list to PingFang SC.
enum Typeface {
    enum Weight: Int {
        case regular
        case medium
        case semibold
    }

    /// PostScript names of the bundled faces (Info.plist `UIAppFonts`). Mono comes in regular and medium.
    static func faceName(_ weight: Weight, mono: Bool) -> String {
        if mono { return weight == .regular ? "GeistMono-Regular" : "GeistMono-Medium" }
        switch weight {
        case .regular: return "Geist-Regular"
        case .medium: return "Geist-Medium"
        case .semibold: return "Geist-SemiBold"
        }
    }

    static func chineseFaceName(_ weight: Weight) -> String {
        switch weight {
        case .regular: return "PingFangSC-Regular"
        case .medium: return "PingFangSC-Medium"
        case .semibold: return "PingFangSC-Semibold"
        }
    }

    private struct Key: Hashable {
        let size: CGFloat
        let weight: Weight
        let mono: Bool
    }

    private static let lock = NSLock()
    private static var cache: [Key: UIFont] = [:]

    static func uiFont(size: CGFloat, weight: Weight = .regular, mono: Bool = false) -> UIFont {
        let key = Key(size: size, weight: weight, mono: mono)
        lock.lock()
        defer { lock.unlock() }
        if let font = cache[key] { return font }
        let font: UIFont
        if let base = UIFont(name: faceName(weight, mono: mono), size: size) {
            let chinese = UIFontDescriptor(fontAttributes: [.name: chineseFaceName(weight)])
            font = UIFont(descriptor: base.fontDescriptor.addingAttributes([.cascadeList: [chinese]]), size: size)
        } else {
            // The bundled files are missing (a broken build): the system face, never a crash.
            let system: UIFont.Weight = weight == .regular ? .regular : weight == .medium ? .medium : .semibold
            font = mono ? .monospacedSystemFont(ofSize: size, weight: system) : .systemFont(ofSize: size, weight: system)
        }
        cache[key] = font
        return font
    }
}

extension Font {
    static var tableHeading: Font { .geist(14, .semibold) }

    /// Body and labels: Geist, Chinese in PingFang SC; `size` is the size at the default reading size.
    static func geist(_ size: CGFloat, _ weight: Typeface.Weight = .regular) -> Font {
        .custom(Typeface.faceName(weight, mono: false), size: size, relativeTo: Typeface.textStyle(size))
    }

    /// Times, task numbers, fingerprints, code: Geist Mono, Chinese in PingFang SC.
    static func geistMono(_ size: CGFloat, _ weight: Typeface.Weight = .regular) -> Font {
        .custom(Typeface.faceName(weight, mono: true), size: size, relativeTo: Typeface.textStyle(size))
    }
}

extension Typeface {
    /// The system text style nearest a size, so it grows along that style's curve.
    static func textStyle(_ size: CGFloat) -> Font.TextStyle {
        switch size {
        case ..<11.75: return .caption2
        case ..<12.75: return .caption
        case ..<14: return .footnote
        case ..<15.5: return .subheadline
        case ..<16.5: return .callout
        case ..<18.5: return .body
        case ..<21: return .title3
        case ..<25: return .title2
        default: return .title
        }
    }
}
