import UIKit
import XCTest
@testable import Heya

/// Long-press selectable text: the words UIKit draws keep the Markdown marks and grow with the reading size.
final class SelectableTextTests: XCTestCase {
    private func style(_ text: String, markdown: Bool = true) -> TextStyle {
        TextStyle(text: text, markdown: markdown, size: 16, weight: .regular, mono: false, color: .label, lineSpacing: 3)
    }

    func testInlineMarkdownKeepsLinksCodeAndStrong() {
        let traits = UITraitCollection(preferredContentSizeCategory: .large)
        let text = style("看 [文档](https://example.com)，跑 `heya task start`，**别**删").attributed(traits)
        XCTAssertEqual(text.string, "看 文档，跑 heya task start，别删")
        let ns = text.string as NSString
        XCTAssertEqual(text.attribute(.link, at: ns.range(of: "文档").location, effectiveRange: nil) as? URL,
                       URL(string: "https://example.com"))
        let code = text.attribute(.font, at: ns.range(of: "heya task").location, effectiveRange: nil) as? UIFont
        XCTAssertTrue(code?.fontName.hasPrefix("GeistMono") == true, "got \(code?.fontName ?? "nil")")
        XCTAssertNotNil(text.attribute(.backgroundColor, at: ns.range(of: "heya task").location, effectiveRange: nil))
        let strong = text.attribute(.font, at: ns.range(of: "别").location, effectiveRange: nil) as? UIFont
        XCTAssertEqual(strong?.fontName, "Geist-SemiBold")
        let plain = text.attribute(.font, at: 0, effectiveRange: nil) as? UIFont
        XCTAssertEqual(plain?.fontName, "Geist-Regular")
        XCTAssertEqual((text.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)?.lineSpacing, 3)
    }

    func testVerbatimTextKeepsMarkdownCharacters() {
        let text = style("**原话** `不动`", markdown: false).attributed(UITraitCollection(preferredContentSizeCategory: .large))
        XCTAssertEqual(text.string, "**原话** `不动`")
    }

    func testFontsFollowTheReadingSize() {
        let small = style("字").attributed(UITraitCollection(preferredContentSizeCategory: .large))
        let large = style("字").attributed(UITraitCollection(preferredContentSizeCategory: .accessibilityMedium))
        let a = (small.attribute(.font, at: 0, effectiveRange: nil) as? UIFont)?.pointSize ?? 0
        let b = (large.attribute(.font, at: 0, effectiveRange: nil) as? UIFont)?.pointSize ?? 0
        XCTAssertEqual(a, 16, accuracy: 0.5)
        XCTAssertGreaterThan(b, a)
    }
    @MainActor func testWholeMessageMenuAndClosedTask() {
        let coordinator = TextViewBox.Coordinator()
        coordinator.messageActions = MessageActions(text: "第一段\n\n第二段", answer: {})
        let config = UIEditMenuConfiguration(identifier: nil, sourcePoint: .zero)
        let menu = coordinator.editMenuInteraction(coordinator.menu, menuFor: config, suggestedActions: [])
        XCTAssertEqual(menu?.children.compactMap { ($0 as? UIAction)?.title }, ["回复", "复制整条"])
        coordinator.messageActions = MessageActions(text: "已关闭任务")
        let closed = coordinator.editMenuInteraction(coordinator.menu, menuFor: config, suggestedActions: [])
        XCTAssertEqual(closed?.children.compactMap { ($0 as? UIAction)?.title }, ["复制整条"])
    }

    @MainActor func testTapLeavesLinksAndSelectionAlone() {
        let coordinator = TextViewBox.Coordinator()
        coordinator.messageActions = MessageActions(text: "文档")
        let view = UITextView(frame: CGRect(x: 0, y: 0, width: 300, height: 100))
        view.attributedText = NSAttributedString(string: "文档", attributes: [.link: URL(string: "https://example.com")!])
        let tap = UITapGestureRecognizer()
        view.addGestureRecognizer(tap)
        XCTAssertFalse(coordinator.gestureRecognizerShouldBegin(tap))
        view.attributedText = NSAttributedString(string: "普通文字")
        view.selectedRange = NSRange(location: 0, length: 2)
        XCTAssertFalse(coordinator.gestureRecognizerShouldBegin(tap))
        view.selectedRange = NSRange(location: 0, length: 0)
        XCTAssertTrue(coordinator.gestureRecognizerShouldBegin(tap))
        coordinator.messageActions = nil
        XCTAssertFalse(coordinator.gestureRecognizerShouldBegin(tap))
    }

}
