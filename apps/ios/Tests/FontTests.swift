import CoreText
import SwiftUI
import UIKit
import XCTest
@testable import Heya

final class FontTests: XCTestCase {
    func testTheBundledFacesAreRegistered() {
        for weight in [Typeface.Weight.regular, .medium, .semibold] {
            XCTAssertNotNil(UIFont(name: Typeface.faceName(weight, mono: false), size: 16), "Geist \(weight)")
        }
        for weight in [Typeface.Weight.regular, .medium] {
            XCTAssertNotNil(UIFont(name: Typeface.faceName(weight, mono: true), size: 12), "Geist Mono \(weight)")
        }
        XCTAssertEqual(Typeface.faceName(.semibold, mono: true), "GeistMono-Medium", "mono has no semibold; medium stands in")
    }

    func testLatinIsGeistAndChineseFallsBackToPingFang() {
        for (font, latin) in [(Typeface.uiFont(size: 16), "Geist-Regular"),
                              (Typeface.uiFont(size: 16, weight: .semibold), "Geist-SemiBold"),
                              (Typeface.uiFont(size: 11.5, mono: true), "GeistMono-Regular")] {
            XCTAssertEqual(Self.face(of: "a1", in: font), latin)
            XCTAssertTrue(Self.face(of: "中", in: font).hasPrefix("PingFangSC"), "got \(Self.face(of: "中", in: font))")
        }
        XCTAssertEqual(Self.face(of: "中", in: Typeface.uiFont(size: 16, weight: .medium)), "PingFangSC-Medium")
    }

    /// SwiftUI text uses the bare faces (no cascade list) so it can follow Dynamic Type; Chinese then comes from the
    /// system fallback. On a Chinese-language device (the test simulator is zh-Hans) that is PingFang SC in the
    /// matching weight.
    func testBareFacesFallBackToPingFangInTheSameWeight() throws {
        guard Locale.preferredLanguages.first?.hasPrefix("zh-Hans") == true else {
            throw XCTSkip("needs a zh-Hans device language, got \(Locale.preferredLanguages)")
        }
        for (weight, chinese) in [(Typeface.Weight.regular, "PingFangSC-Regular"), (.medium, "PingFangSC-Medium"),
                                  (.semibold, "PingFangSC-Semibold")] {
            let font = try XCTUnwrap(UIFont(name: Typeface.faceName(weight, mono: false), size: 16))
            XCTAssertEqual(Self.face(of: "中", in: font), chinese)
        }
    }

    func testSizesGrowAlongTheNearestTextStyle() {
        XCTAssertEqual(Typeface.textStyle(11), .caption2)
        XCTAssertEqual(Typeface.textStyle(11.5), .caption2)
        XCTAssertEqual(Typeface.textStyle(12), .caption)
        XCTAssertEqual(Typeface.textStyle(13), .footnote)
        XCTAssertEqual(Typeface.textStyle(14), .subheadline)
        XCTAssertEqual(Typeface.textStyle(16), .callout)
        XCTAssertEqual(Typeface.textStyle(17), .body)
        XCTAssertEqual(Typeface.textStyle(21), .title2)
        XCTAssertEqual(Typeface.textStyle(28), .title)
    }

    /// The face CoreText actually draws `text` with.
    private static func face(of text: String, in font: UIFont) -> String {
        let used = CTFontCreateForString(font as CTFont, text as CFString, CFRange(location: 0, length: (text as NSString).length))
        return CTFontCopyPostScriptName(used) as String
    }
}
