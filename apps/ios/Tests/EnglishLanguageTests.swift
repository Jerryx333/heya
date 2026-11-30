import XCTest
@testable import Heya

@MainActor
final class EnglishLanguageTests: XCTestCase {
    func testPracticeAndCompletionRenderInEnglishWithoutChangingCourseContent() {
        let item = EnglishItem(id: "a", text: "Hello there.", zh: "你好。", steps: [
            .init(text: "Hello", kind: "word", zh: "你好")
        ])
        let questions = EnglishQuestion.round([item], mode: .word)
        let feature = EnglishFeature.feature
        let model = EnglishModel(context: FeatureContext(name: "english", client: StubServer { _ in .offline() }.client()))
        L.with(.en) {
            XCTAssertEqual(questions.map(\.tag), ["Word 1/2", "Full sentence"])
            XCTAssertEqual(questions.first?.step.zh, "你好")
            XCTAssertEqual(EnglishMode.mixed.line, "Practice a mix of phrases and full sentences")
            XCTAssertEqual(ET.t.entryStats(1, 1, 1), "1 sentence today · 1 min · 1-day streak")
            XCTAssertEqual(ET.t.entryStats(2, 2, 0), "2 sentences today · 2 min")
            XCTAssertEqual(ET.t.packCount("Course", 1), "Course · 1 sentence")
            XCTAssertEqual(ET.t.packCount("Course", 2), "Course · 2 sentences")
            XCTAssertEqual(EnglishDone.time(5), "5 sec")
            XCTAssertEqual(EnglishDone.time(65), "1:05")
            XCTAssertEqual(ET.t.resultStats(1, 1, 1), "1 sentence · 1 of 1 step right on the first try")
            XCTAssertEqual(ET.t.resultStats(2, 3, 2), "2 sentences · 2 of 3 steps right on the first try")
            XCTAssertEqual(feature.detail, "Come play")
            XCTAssertEqual(model.sourceTitle, "Course")
            XCTAssertEqual(EnglishSound.keyPacks.first?.name, "Off")
            XCTAssertEqual(EnglishSound.keyPacks.first { $0.id == "cherrymx-blue-abs" }?.name, "Cherry Blue (ABS)")
            XCTAssertEqual(EnglishKeys.KeyView().keyCommands?.first?.title, "Read aloud")
            XCTAssertEqual(ET.t.comboLevel(5), "AMAZING")
        }
        XCTAssertEqual(questions.map(\.tag), ["单词 1/2", "整句"])
        XCTAssertEqual(feature.detail, "来玩啊")
        XCTAssertEqual(model.sourceTitle, "课程")
        XCTAssertEqual(EnglishSound.keyPacks.first?.name, "关")
    }

    func testAnswerAccessibility() {
        L.with(.en) {
            XCTAssertEqual(ET.t.answerWords(1), "Your answer, 1 word")
            XCTAssertEqual(ET.t.answerWords(2), "Your answer, 2 words")
            XCTAssertEqual(ET.t.wordWrong(1, "helo", "hello"), "word 1, helo, wrong, it's hello")
            XCTAssertEqual(ET.t.wordWrong(1, "helo", nil), "word 1, helo, wrong")
            XCTAssertEqual(ET.t.wordLetters(1, 1), "word 1, 1 letter")
            XCTAssertEqual(ET.t.wordLetters(1, 5), "word 1, 5 letters")
        }
    }

    func testPracticeFailureKeepsItsCodeAcrossLanguageChanges() async {
        let server = StubServer { _ in .error(502, "plugin-down") }
        let model = EnglishModel(context: FeatureContext(name: "english", client: server.client()))
        await model.start(.word)
        guard case let .failed(failure) = model.phase else { return XCTFail("expected a failure") }
        XCTAssertEqual(failure.message, "Mac 上的服务没在运行。")
        L.with(.en) { XCTAssertEqual(failure.message, "Its service on the Mac isn’t running.") }
        XCTAssertEqual(failure.message, "Mac 上的服务没在运行。")
    }
}
