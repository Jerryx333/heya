import Foundation

/// The languages Heya is written in (docs/design/i18n.md). The words themselves are in `Texts/`.
enum Language: String, CaseIterable, Codable, Sendable {
    case zhHans = "zh-Hans"
    case en

    /// The first of the phone's preferred languages Heya is written in: any Chinese reads 简体中文, any
    /// English reads English; with neither, English.
    static func system(_ preferred: [String] = Locale.preferredLanguages) -> Language {
        for tag in preferred {
            let code = tag.lowercased()
            if code == "zh" || code.hasPrefix("zh-") || code.hasPrefix("zh_") { return .zhHans }
            if code == "en" || code.hasPrefix("en-") || code.hasPrefix("en_") { return .en }
        }
        return .en
    }

    /// The language named in itself, as a list of languages shows it.
    var autonym: String {
        switch self {
        case .zhHans: return "简体中文" // l10n:content 语言自己的名字
        case .en: return "English"
        }
    }

    /// Dates and numbers in this language, in the formats of the phone's region.
    func locale(region: Locale.Region? = Locale.current.region) -> Locale {
        var parts = Locale.Components(languageCode: self == .zhHans ? .chinese : .english, script: self == .zhHans ? .hanSimplified : nil,
                                      languageRegion: region)
        parts.region = region
        return Locale(components: parts)
    }
}
