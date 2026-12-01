import AVFoundation
import XCTest
@testable import Heya

/// Practice English, the first feature module: one slot per word checked with the whole screen, the round from words to the
/// whole sentence, rounds with example.invalid's feel, and its calls going to sample-language-plugin's service through heya.
final class EnglishTests: XCTestCase {
    private static let catalog = #"{"version":2,"courses":[],"packs":[{"id":"test","title":"Test","count":3,"position":0,"studied":0}],"current":"test"}"#

    @MainActor func testCompletionIDSurvivesTransportRetry() async throws {
        let batch = batch
        let attempts = Locked<Int>(0)
        let server = StubServer { request in
            if request.target.hasSuffix("/api/packs") { return .json(Self.catalog) }
            if request.target.contains("/api/practice") { return .json(batch) }
            if request.target.hasSuffix("/api/typing") {
                attempts.mutate { $0 += 1 }
                if attempts.value == 1 { return .offline() }
                return .json(#"{"today":{"typed":1,"seconds":1,"streak":1}}"#)
            }
            return .json("{}")
        }
        let model = EnglishModel(context: FeatureContext(name: "english", client: server.client()))
        model.settings = EnglishSettings()
        model.settings.autoRead = false
        model.settings.rewardSound = false
        model.pace = (.milliseconds(1), .milliseconds(1))
        await model.start(.sentence)
        type(model, "please check it first")
        await model.settledSaves()
        let first = server.requests(to: "/api/plugins/english/api/typing")
        XCTAssertEqual(first.count, 2)
        XCTAssertEqual(first.first?.body, first.last?.body)
        XCTAssertNotNil(UUID(uuidString: first.first?.json?["completionID"] as? String ?? ""))
        try await waitFor { model.index == 1 }
        type(model, "ok bro")
        await model.settledSaves()
        let all = server.requests(to: "/api/plugins/english/api/typing")
        XCTAssertEqual(all.count, 3)
        XCTAssertNotEqual(all.first?.json?["completionID"] as? String, all.last?.json?["completionID"] as? String)
        model.hidden()
    }

    private let batch = #"""
    {"version":1,"lang":"en","left":2,"today":{"date":"2026-11-04","typed":1,"seconds":90},"items":[
      {"id":"a","text":"Please check it first.","zh":"先看一下。","original":"pls check first","word":"check","wordZh":"检查",
       "tokens":[{"text":"Please","ipa":"pliz"},{"text":"check","ipa":"tʃɛk","zh":"检查"},{"text":"it"},{"text":"first"}],
       "steps":[{"text":"check","kind":"word","zh":"检查"},{"text":"check it","kind":"phrase","zh":"看一下"},{"text":"...","kind":"word","zh":"空"}],
       "future":true},
      {"id":"b","text":"OK bro","zh":"好的 bro","word":"bro","wordZh":"兄弟","steps":[]},
      {"id":"c","text":"When you get there, call me first.","zh":"到了先给我打电话。","steps":[],
       "halves":[{"text":"When you get there,","zh":"前半句"},{"text":"call me first.","zh":"后半句"}]}]}
    """#

    /// One slot per word, checked only as a whole screen; apostrophes count but may be omitted.
    func testSlots() {
        XCTAssertEqual(EnglishTyping.words("Don't re-cut it, OK?"), ["don't", "recut", "it", "ok"])
        XCTAssertEqual(EnglishTyping.shown("Don't re-cut it, OK?"), ["Don't", "re-cut", "it", "OK"])
        // Checked as example.invalid does: a full word just moves on, the whole screen is checked at the end.
        var slots = EnglishSlots("Don't re-cut it, OK?")
        for c in "DON'T" { slots.type(c) }
        XCTAssertEqual(slots.inputs[0], "don't")
        XCTAssertEqual(slots.active, 1)
        for c in "recat" { slots.type(c) }
        XCTAssertTrue(slots.wrong.isEmpty)  // not checked yet
        XCTAssertEqual(slots.active, 2)
        slots.space()  // the space after a word that went on by itself is that word's end, not a skip
        XCTAssertEqual(slots.active, 2)
        slots.space()  // another skips a word, unchecked
        XCTAssertEqual(slots.active, 3)
        for c in "ok" { slots.type(c) }
        XCTAssertEqual(slots.active, 2)  // the word skipped is still to type
        slots.type("i"); slots.type("s")
        XCTAssertEqual(slots.wrong, [1, 2])  // nothing left to type: checked, both wrong marked
        XCTAssertEqual(slots.fails, 1)
        XCTAssertEqual(slots.active, 1)  // the cursor on the first wrong
        XCTAssertFalse(slots.showsAnswer)
        slots.type("r")  // a key on a wrong word empties it, then goes in
        XCTAssertEqual(slots.inputs[1], "r")
        XCTAssertEqual(slots.wrong, [2])
        for c in "ecut" { slots.type(c) }
        XCTAssertEqual(slots.active, 2)  // on to the word still marked wrong
        slots.delete()  // delete takes a letter and the mark
        XCTAssertEqual(slots.inputs[2], "i")
        XCTAssertTrue(slots.wrong.isEmpty)
        slots.delete(); slots.delete()  // on an empty slot, back a word
        XCTAssertEqual(slots.active, 1)
        slots.select(2)
        slots.type("x"); slots.submit()  // return checks as it stands
        XCTAssertEqual(slots.wrong, [2])
        XCTAssertEqual(slots.fails, 2)
        slots.submit()
        XCTAssertTrue(slots.showsAnswer)  // the third failed check shows the spelling
        slots.type("i"); slots.type("t")
        XCTAssertTrue(slots.done)  // every word right: done at once
        slots.type("z")
        XCTAssertEqual(slots.inputs, ["don't", "recut", "it", "ok"])

        var last = EnglishSlots("go now")
        for c in "go" { last.type(c) }
        last.type("n"); last.space()  // space on the last word checks
        XCTAssertEqual(last.wrong, [1])
    }

    func testApostropheNormalizationAndInput() {
        XCTAssertEqual(EnglishSlots("It's").answer, ["it's"])
        XCTAssertEqual(EnglishSlots("It's").answer[0].count, 4)
        for quote in "'’‘‛′＇ʼ" {
            XCTAssertEqual(EnglishTyping.normalize("It\(quote)s"), "it's")
            XCTAssertEqual(EnglishTyping.normalize("boys\(quote)"), "boys")
            XCTAssertEqual(EnglishTyping.normalize("\(quote)cause"), "cause")
            XCTAssertEqual(EnglishTyping.normalize("1\(quote)2"), "1'2")
            var slots = EnglishSlots("It's fine")
            for c in "it\(quote)s" { slots.type(c) }
            XCTAssertEqual(slots.inputs[0], "it's")
            XCTAssertEqual(slots.active, 1)
        }
        XCTAssertEqual(EnglishTyping.words("o'clock re-cut a''b a'-b OK!"), ["o'clock", "recut", "ab", "ab", "ok"])
    }

    func testOmittedApostrophes() {
        for typed in ["its", "it's"] {
            var slots = EnglishSlots("It's fine")
            for c in typed { slots.type(c) }
            XCTAssertEqual(slots.active, 1)
            XCTAssertEqual(slots.inputs[0], typed) // No completion/reveal before the whole screen is right.
            XCTAssertFalse(slots.done)
            XCTAssertTrue(slots.wrong.isEmpty)
            for c in "fine" { slots.type(c) }
            XCTAssertTrue(slots.done)
            XCTAssertEqual(slots.inputs, slots.answer)
            XCTAssertEqual(slots.fails, 0)
        }
        for sentence in ["It's", "go don't", "go o'clock"] {
            var slots = EnglishSlots(sentence)
            for word in slots.answer {
                for c in EnglishTyping.comparisonAnswer("", word) { slots.type(c) }
            }
            XCTAssertTrue(slots.done, sentence)
            XCTAssertEqual(slots.inputs, slots.answer)
        }
        var slots = EnglishSlots("It's good now")
        for c in "its" { slots.type(c) }
        slots.space(); slots.space()
        for c in "now" { slots.type(c) }
        XCTAssertEqual(slots.active, 1) // nextToType skips the full word with its quote omitted.
        for c in "good" { slots.type(c) }
        XCTAssertTrue(slots.done)
    }

    func testMisplacedApostrophesAndFeedback() {
        for typed in ["its'", "i'ts"] { XCTAssertFalse(EnglishTyping.right(typed, "it's")) }
        // Typed out of place, the word is wrong.
        var misplaced = EnglishSlots("It's fine")
        for c in "i'tsfine" { misplaced.type(c) }
        misplaced.submit(); misplaced.submit()
        XCTAssertFalse(misplaced.done)
        XCTAssertEqual(misplaced.wrong, [0])
        XCTAssertTrue(misplaced.showsAnswer)
        var slots = EnglishSlots("It's fine")
        for c in "itsxxxx" { slots.type(c) }
        slots.submit(); slots.submit()
        XCTAssertEqual(slots.wrong, [1])
        XCTAssertEqual(slots.inputs[0], "its")
        XCTAssertTrue(slots.showsAnswer)
        XCTAssertEqual(EnglishTyping.comparisonAnswer("dons", "don't"), "dont")
        XCTAssertEqual(EnglishTyping.comparisonAnswer("do'nt", "don't"), "don't")
        for c in "fine" { slots.type(c) }
        XCTAssertTrue(slots.done)
        XCTAssertEqual(slots.inputs[0], "it's")
        XCTAssertFalse(EnglishTyping.right("it's", "its")) // Tolerance is one-way.
    }

    /// A word typed without its apostrophe is full: going back to it, a key (the apostrophe too) doesn't go in, so a
    /// right word can't be spoiled.
    func testOmittedApostropheWordTakesNoMore() {
        var slots = EnglishSlots("It's good now")
        for c in "its" { slots.type(c) }
        slots.select(0); slots.type("'"); slots.type("x")
        XCTAssertEqual(slots.inputs[0], "its")
        slots.select(1)
        for c in "goodnow" { slots.type(c) }
        XCTAssertTrue(slots.done)
        XCTAssertEqual(slots.fails, 0)
        XCTAssertEqual(slots.inputs, slots.answer)
    }

    /// Some of a word's apostrophes left out: it's wrong, but full, so the cursor goes on and the screen gets checked.
    func testSomeApostrophesLeftOut() {
        var slots = EnglishSlots("rock'n'roll now")
        for c in "rock'nroll" { slots.type(c) }
        XCTAssertEqual(slots.active, 1)
        for c in "now" { slots.type(c) }
        XCTAssertFalse(slots.done)
        XCTAssertEqual(slots.wrong, [0])
        XCTAssertEqual(slots.fails, 1)
        XCTAssertEqual(slots.active, 0)
        for c in "rocknroll" { slots.type(c) }
        XCTAssertTrue(slots.done)
        XCTAssertEqual(slots.inputs[0], "rock'n'roll")
        var extra = EnglishSlots("It's ok")
        for c in "it''" { extra.type(c) }
        XCTAssertEqual(extra.active, 1)
    }

    @MainActor func testHardwareApostrophes() {
        let view = EnglishKeys.KeyView()
        var slots = EnglishSlots("It's fine")
        view.send = { if case .character(let c) = $0 { slots.type(c) } }
        view.insertText("it’s")
        XCTAssertEqual(slots.inputs[0], "it's")
        XCTAssertEqual(slots.active, 1)
        XCTAssertTrue(view.keyCommands?.contains { $0.input == "'" && $0.modifierFlags == .command } == true)
    }

    @MainActor func testMissedApostropheWordKeepsOldKey() async throws {
        XCTAssertEqual(EnglishTyping.wordKeys("It's it’s itʼs"), ["its", "its", "itʼs"])
        let server = StubServer { request in
            if request.target.hasSuffix("/api/packs") { return .json(Self.catalog) }
            if request.target.contains("/api/practice") {
                return .json(#"{"version":1,"items":[{"id":"quote","text":"It's","zh":"它是"}]}"#)
            }
            return .json("{}")
        }
        let model = EnglishModel(context: FeatureContext(name: "english", client: server.client()))
        model.settings = EnglishSettings()
        model.settings.autoRead = false
        model.settings.rewardSound = false
        await model.start(.sentence)
        type(model, "xxx")
        type(model, "its")
        await model.settledSaves()
        XCTAssertNil(server.requests(to: "/api/plugins/english/api/typing").first?.json?["missed"])
        XCTAssertEqual(model.slots.inputs, ["it's"])
        model.hidden()
    }

    /// Where the round is, as the step boxes and the bar one part per sentence show it.
    func testStepBoxesAndFills() throws {
        let items = try JSONDecoder().decode(EnglishBatch.self, from: Data(batch.utf8)).items
        let round = EnglishQuestion.round(items, mode: .word)  // sentences: word phrase sentence | sentence | half half
        let first = EnglishQuestion.boxes(round, at: 1, settled: false)
        XCTAssertEqual(first.map(\.kind), [.word, .phrase, .sentence])
        XCTAssertEqual(first.map(\.state), [.done, .current, .ahead])
        XCTAssertEqual(first.map(\.name), ["单词", "短语", "整句"])
        XCTAssertEqual(EnglishQuestion.boxes(round, at: 1, settled: true).map(\.state), [.done, .done, .ahead])
        XCTAssertEqual(EnglishQuestion.boxes(round, at: 3, settled: false), [EnglishStepBox(kind: .sentence, state: .current)])
        let halves = EnglishQuestion.boxes(round, at: 5, settled: false)
        XCTAssertEqual(halves.map(\.name), ["前半句", "后半句"])
        XCTAssertEqual(halves.map(\.state), [.done, .current])
        XCTAssertEqual(EnglishQuestion.boxes(round, at: 99, settled: false), [])

        XCTAssertEqual(EnglishQuestion.fills(round, at: 0, settled: false), [0, 0, 0])
        XCTAssertEqual(EnglishQuestion.fills(round, at: 1, settled: false), [1.0 / 3, 0, 0])
        XCTAssertEqual(EnglishQuestion.fills(round, at: 4, settled: true), [1, 1, 0.5])
        XCTAssertEqual(EnglishQuestion.fills([], at: 0, settled: false), [])

        // Sentence only: one box a sentence, the halves two.
        let only = EnglishQuestion.round(items, mode: .sentence)
        XCTAssertEqual(EnglishQuestion.boxes(only, at: 0, settled: false).map(\.kind), [.sentence])
        XCTAssertEqual(EnglishQuestion.boxes(only, at: 2, settled: false).map(\.kind), [.firstHalf, .secondHalf])
        XCTAssertEqual(EnglishQuestion.fills(only, at: 1, settled: false), [1, 0, 0])
    }

    /// Each slot's IPA and Chinese, a long sentence's two halves, and what each level types.
    func testItems() throws {
        let items = try JSONDecoder().decode(EnglishBatch.self, from: Data(batch.utf8)).items
        let a = items[0]
        XCTAssertEqual(a.steps.map(\.kind), ["word", "phrase"])  // the step with no word in it is dropped
        XCTAssertEqual(a.tokens.first, EnglishToken(text: "Please", ipa: "pliz"))
        XCTAssertNil(a.halves)
        let long = items[2]
        XCTAssertEqual(long.halves?.map(\.zh), ["前半句", "后半句"])
        XCTAssertEqual(long.stages(.sentence).map(\.text), ["When you get there,", "call me first."])
        XCTAssertEqual(a.stages(.mixed).map(\.kind), ["phrase", "sentence"])
        XCTAssertEqual(a.stages(.sentence).map(\.kind), ["sentence"])

        let round = EnglishQuestion.round(items, mode: .word)
        XCTAssertEqual(round.map(\.tag), ["单词 1/3", "短语 2/3", "整句", "整句", "整句 前半", "整句 后半"])
        XCTAssertEqual(round.map(\.sentence), [0, 0, 0, 1, 2, 2])
        XCTAssertEqual(round.map(\.last), [false, false, true, true, false, true])
        XCTAssertEqual(round[2].shown, ["Please", "check", "it", "first"])
        XCTAssertEqual(round[2].token(0)?.ipa, "pliz")
        XCTAssertNil(round[3].token(0))  // no tokens: none made up
    }

    /// A round: a right screen turns green, plays its note and the next comes by itself; a wrong word breaks the
    /// streak; the sentence is noted on the Mac when its last screen is right; the finished card has the numbers.
    @MainActor func testRound() async throws {
        let batch = batch
        let server = StubServer { request in
            if request.target.hasSuffix("/api/packs") { return .json(Self.catalog) }
            switch (request.method, request.target) {
            case ("GET", "/api/plugins/english/api/practice?pack=test&from=0&limit=5"): return .json(batch)
            case ("POST", "/api/plugins/english/api/typing"): return .json(#"{"today":{"date":"2026-11-04","typed":2,"seconds":102,"streak":4}}"#)
            case ("POST", "/api/plugins/english/api/session"): return .json(#"{"ok":true,"today":{"date":"2026-11-04","typed":4,"seconds":160,"streak":5}}"#)
            default: return .json(#"{"ok":true}"#)
            }
        }
        var clock = Date(timeIntervalSince1970: 1_000)
        let events = Locked<[FeatureEvent]>([])
        let context = FeatureContext(name: "english", client: server.client(), tell: { e in events.mutate { $0.append(e) } })
        let model = EnglishModel(context: context, now: { clock })
        model.settings = EnglishSettings()
        model.settings.autoRead = false
        model.pace = (.milliseconds(1), .milliseconds(1))
        await model.start(.word)
        XCTAssertEqual(model.phase, .typing)
        XCTAssertEqual(events.value, [.started])
        XCTAssertEqual(model.question?.step.zh, "检查")
        XCTAssertTrue(model.hintShown)  // hints on by default
        type(model, "chekk")
        XCTAssertEqual(model.slots.wrong, [0])
        XCTAssertEqual(model.wrongs, 1)
        type(model, "check")
        XCTAssertTrue(model.settled)
        XCTAssertEqual(model.combo, 1)
        try await waitFor { model.index == 1 }
        XCTAssertFalse(model.settled)
        type(model, "check it")
        try await waitFor { model.index == 2 }
        XCTAssertEqual(model.combo, 2)
        XCTAssertEqual(model.sentenceNumber, 1)
        clock += 12
        type(model, "please check it first")
        try await waitFor { model.index == 3 }
        XCTAssertEqual(model.sentenceNumber, 2)
        await model.settledSaves()
        let posted = server.requests(to: "/api/plugins/english/api/typing")
        XCTAssertEqual(posted.count, 1)
        var typedBody = try XCTUnwrap(JSONSerialization.jsonObject(with: posted[0].body ?? Data()) as? [String: AnyHashable])
        XCTAssertNotNil(UUID(uuidString: typedBody.removeValue(forKey: "completionID") as? String ?? ""))
        XCTAssertEqual(typedBody, ["id": "a", "seconds": 12])  // the word it had wrong
        XCTAssertEqual(model.today?.streak, 4)
        model.skip()  // not typed: the streak goes, nothing noted
        XCTAssertEqual(model.combo, 0)
        XCTAssertEqual(model.index, 4)
        type(model, "when you get there")
        try await waitFor { model.index == 5 }
        type(model, "call me first")
        try await waitFor { model.phase == .done }
        await model.settledSaves()
        let result = try XCTUnwrap(model.result)
        XCTAssertEqual(result.screens, 6)
        XCTAssertEqual(result.firstTry, 4)  // the wrong first word and the skipped sentence
        XCTAssertEqual(result.accuracy, 67)
        XCTAssertEqual(result.sentences, 3)
        XCTAssertEqual(result.streak, 5)
        XCTAssertEqual(result.quote?.zh, "到了先给我打电话。")
        XCTAssertEqual(events.value.last, .finished(units: 3, seconds: 12))
        let done = server.requests(to: "/api/plugins/english/api/session").last
        XCTAssertEqual(try JSONSerialization.jsonObject(with: done?.body ?? Data()) as? [String: AnyHashable], ["done": true])
        XCTAssertNil(model.session)
    }

    /// Course packs imported on the Mac: listed on the entry card, 自由练 drawn from the chosen one, a pack gone
    /// from the Mac back to the current lesson; the wrong words sent are English words only.
    @MainActor func testPackSource() async throws {
        let batch = batch
        let packs = Locked(#"{"version":1,"packs":[{"id":"demo-pack","title":"样例","topic":"t","count":6,"typed":0}]}"#)
        let server = StubServer { request in
            switch (request.method, request.target) {
            case ("GET", "/api/plugins/english/api/packs"): return .json(packs.value)
            case ("GET", "/api/plugins/english/api/session"): return .json(#"{"version":1,"session":null}"#)
            case ("GET", "/api/plugins/english/api/practice?pack=demo-pack&from=0&limit=5"): return .json(batch)
            default: return .json(#"{"ok":true}"#)
            }
        }
        let model = EnglishModel(context: FeatureContext(name: "english", client: server.client(), tell: { _ in }))
        model.settings = EnglishSettings()
        model.settings.autoRead = false
        model.source.value = ""
        await model.loadEntry()
        XCTAssertEqual(model.packs, [EnglishPack(id: "demo-pack", title: "样例", count: 6)])
        XCTAssertEqual(model.sourceTitle, "样例")
        model.source.value = "demo-pack"
        XCTAssertEqual(model.sourceTitle, "样例")
        await model.start(.word)
        XCTAssertEqual(model.phase, .typing)
        XCTAssertEqual(model.items.first?.id, "a")
        packs.mutate { $0 = #"{"version":1,"packs":[],"current":null}"# }
        await model.close()
        XCTAssertEqual(model.source.value, "")
        XCTAssertEqual(model.sourceTitle, "课程")  // No lessons: no empty-source practice option
        XCTAssertEqual(EnglishModel.sendable(["Went", "it's", "两个", "went"]), ["it's", "went"])
    }

    /// Where a round stands is kept on the Mac; the entry card carries on from it with the same sentences.
    @MainActor func testResume() async throws {
        let batch = batch
        let server = StubServer { request in
            if request.target.hasSuffix("/api/packs") { return .json(Self.catalog) }
            switch (request.method, request.target) {
            case ("GET", "/api/plugins/english/api/session"):
                return .json(#"{"version":1,"session":{"mode":"sentence","ids":["c","a"],"index":1},"today":{"typed":3,"seconds":60,"streak":2}}"#)
            case ("GET", "/api/plugins/english/api/practice?pack=test&from=0&limit=5"): return .json(batch)
            default: return .json(#"{"ok":true}"#)
            }
        }
        let events = Locked<[FeatureEvent]>([])
        let model = EnglishModel(context: FeatureContext(name: "english", client: server.client(), tell: { e in events.mutate { $0.append(e) } }))
        model.settings = EnglishSettings()
        model.settings.autoRead = false
        await model.loadEntry()
        XCTAssertEqual(model.session, EnglishSession(mode: .sentence, ids: ["c", "a"], index: 1))
        XCTAssertEqual(model.today?.streak, 2)
        model.mode.value = .sentence
        await model.resume()
        XCTAssertEqual(model.phase, .typing)
        XCTAssertEqual(model.index, 0)
        XCTAssertEqual(model.question?.step.kind, "sentence")
        // ✕: where it is goes to the Mac at once with idle (不在练了), never done, which would clear it.
        await model.close()
        XCTAssertEqual(model.phase, .entry)
        XCTAssertEqual(events.value, [.started, .home])
        let sessionPosts = server.requests(to: "/api/plugins/english/api/session").filter { $0.method == "POST" }
        XCTAssertFalse(sessionPosts.contains { $0.json?["done"] != nil })
        let saved = try XCTUnwrap(sessionPosts.last)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: saved.body ?? Data()) as? [String: Any])
        XCTAssertEqual(body["mode"] as? String, "sentence")
        XCTAssertEqual(body["index"] as? Int, 0)
        XCTAssertEqual(body["idle"] as? Bool, true)
    }

    /// 下一题 while the green is still up: the screen stays right, the streak stays, the round ends once; typed again
    /// after ⌘←, a sentence is noted once.
    @MainActor func testNextWhileGreen() async throws {
        let three = #"{"version":1,"items":[{"id":"t","text":"Call me.","zh":"给我打电话。","steps":[{"text":"call","kind":"word","zh":"打电话"}]}]}"#
        let events = Locked<[FeatureEvent]>([])
        let server = StubServer { request in
            if request.target.hasSuffix("/api/packs") { return .json(Self.catalog) }
            return request.target.hasSuffix("/api/practice?pack=test&from=0&limit=5") && request.method == "GET" ? .json(three) : .json(#"{"version":1,"session":null}"#)
        }
        let model = EnglishModel(context: FeatureContext(name: "english", client: server.client(), tell: { e in events.mutate { $0.append(e) } }))
        model.settings = EnglishSettings()
        model.settings.autoRead = false
        model.pace = (.seconds(5), .seconds(5))  // the green waits: 下一题 comes first
        await model.loadEntry()
        await model.start(.word)
        type(model, "call")
        XCTAssertTrue(model.settled)
        model.skip()
        XCTAssertEqual(model.index, 1)
        XCTAssertEqual(model.combo, 1)
        model.back()
        type(model, "call")
        model.skip()
        type(model, "call me")
        model.skip()
        XCTAssertEqual(model.phase, .done)
        XCTAssertEqual(model.result?.accuracy, 100)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(events.value.filter { if case .finished = $0 { true } else { false } }.count, 1)
    }

    /// Carried on from the middle: the done card counts only what was typed this time; the old round's end goes to
    /// the Mac before the next round's place, never after it.
    @MainActor func testResumeCountsAndOrder() async throws {
        let batch = batch
        let server = StubServer { request in
            if request.target.hasSuffix("/api/packs") { return .json(Self.catalog) }
            switch (request.method, request.target) {
            case ("GET", "/api/plugins/english/api/session"):
                return .json(#"{"version":1,"session":{"mode":"sentence","ids":["c","a"],"index":1},"today":{"typed":3,"seconds":60,"streak":2}}"#)
            case ("GET", "/api/plugins/english/api/practice?pack=test&from=0&limit=5"):
                return .json(batch)
            default: return .json(#"{"ok":true,"today":{"typed":4,"seconds":70,"streak":3}}"#)
            }
        }
        let model = EnglishModel(context: FeatureContext(name: "english", client: server.client()))
        model.settings = EnglishSettings()
        model.settings.autoRead = false
        model.pace = (.milliseconds(1), .milliseconds(1))
        model.mode.value = .sentence
        await model.resume()
        XCTAssertEqual(model.index, 0)
        let total = model.questions.count
        while model.phase == .typing {
            let at = model.index
            type(model, EnglishTyping.words(try XCTUnwrap(model.question).step.text).joined(separator: " "))
            try await waitFor { model.index != at || model.phase == .done }
        }
        XCTAssertEqual(model.result?.screens, total)
        XCTAssertEqual(model.result?.accuracy, 100)
        await model.again()
        await model.settledSaves()
        try await Task.sleep(for: .milliseconds(1300))
        let posts = server.requests(to: "/api/plugins/english/api/session").filter { $0.method == "POST" }
            .compactMap { try? JSONSerialization.jsonObject(with: $0.body ?? Data()) as? [String: Any] }
        let done = try XCTUnwrap(posts.lastIndex { $0["done"] as? Bool == true })
        XCTAssertEqual(posts.last?["index"] as? Int, 0)  // the new round's place is the last word
        XCTAssertLessThan(done, posts.count - 1)
        XCTAssertEqual(model.session?.index, 0)
    }

    /// Hiding the answer, and 「打字后藏起」: the ghost goes at the first key; showing it again breaks the streak.
    @MainActor func testHint() async throws {
        let batch = batch
        let server = StubServer { $0.target.hasSuffix("/api/packs") ? .json(Self.catalog) : .json(batch) }
        let model = EnglishModel(context: FeatureContext(name: "english", client: server.client()))
        model.settings = EnglishSettings()
        model.settings.autoRead = false
        await model.start(.sentence)
        model.toggleHint()
        XCTAssertFalse(model.hintShown)
        model.toggleHint()
        model.settings.hint = .untilTyping
        model.demoCombo(3)
        type(model, "p")
        XCTAssertFalse(model.hintShown)
        model.toggleHint()
        XCTAssertEqual(model.combo, 0)
    }

    /// The page's settings keep what they know when a field is new or gone; the streak's levels go up slowly.
    func testSettingsAndCombo() throws {
        XCTAssertEqual(try JSONDecoder().decode(EnglishSettings.self, from: Data("{}".utf8)).keySound, "tick")
        XCTAssertEqual(try JSONDecoder().decode(EnglishSettings.self, from: Data(#"{"keySound":""}"#.utf8)).keySound, "tick")
        let blue = try JSONDecoder().decode(EnglishSettings.self, from: Data(#"{"keySound":"cherrymx-blue-abs"}"#.utf8))
        XCTAssertEqual(blue.keySound, "cherrymx-blue-abs")
        let saved = try JSONDecoder().decode(EnglishSettings.self, from: Data(#"{"keySound":false,"rate":"2","readTimes":9,"later":1}"#.utf8))
        XCTAssertEqual(saved.keySound, "off")  // the switch before #541: off stays off
        XCTAssertEqual(saved.errorSound, "duang")
        let on = try JSONDecoder().decode(EnglishSettings.self, from: Data(#"{"keySound":true,"errorSound":false}"#.utf8))
        XCTAssertEqual(on.keySound, "tick")
        XCTAssertEqual(on.errorSound, "off")
        let picked = try JSONDecoder().decode(EnglishSettings.self, from: Data(#"{"keySound":"eg-oreo","errorSound":"buzzer"}"#.utf8))
        XCTAssertEqual([picked.keySound, picked.errorSound], ["tick", "buzzer"])
        XCTAssertEqual(try JSONDecoder().decode(EnglishSettings.self, from: Data(#"{"keySound":"gone"}"#.utf8)).keySound, "tick")
        XCTAssertEqual(saved.rate, "1")
        XCTAssertEqual(saved.readTimes, 3)
        XCTAssertTrue(saved.autoRead)
        XCTAssertEqual(EnglishSettings().hint, .always)
        XCTAssertEqual([1, 4, 5, 9, 10, 19, 20, 34, 35].map { EnglishCombo.level($0).label },
                       ["GREAT", "GREAT", "AMAZING", "AMAZING", "UNSTOPPABLE", "UNSTOPPABLE", "PERFECT", "PERFECT", "LEGENDARY"])
        XCTAssertEqual([1, 6, 7].map(EnglishCombo.note), [1, 6, 1])
        XCTAssertEqual(EnglishVoice.path("Don't go, OK?", rate: "0.75"), "/api/audio?text=Don%27t%20go%2C%20OK%3F&rate=0.75")
        XCTAssertFalse(EnglishVoice.readable("你好"))
    }

    /// A reading stopped before its audio came is not the Mac being unavailable: the page keeps its line quiet, and
    /// a real failure of the reading that is actually being read still says so.
    @MainActor func testVoiceStoppedReadingIsNotUnavailable() async throws {
        let stopped = EnglishVoice(get: { _ in
            try await Task.sleep(for: .milliseconds(100))
            throw URLError(.timedOut)
        }, post: { _, _ in Data() })
        let reading = Task { await stopped.say("Hi there", rate: "1") }
        try await waitFor { stopped.reading }
        stopped.stop()
        await reading.value
        XCTAssertFalse(stopped.unavailable)

        let failing = EnglishVoice(get: { _ in throw URLError(.timedOut) }, post: { _, _ in Data() })
        await failing.say("Hi there", rate: "1")
        XCTAssertTrue(failing.unavailable)
    }

    /// The six combo notes and the completion chime are in the app and decode to non-empty audio.
    @MainActor func testBundledRewardSoundsDecode() {
        let sound = EnglishSound()
        for level in 1...6 {
            XCTAssertGreaterThan(sound.notes[level]?.frameLength ?? 0, 0, "Combo note \(level)")
        }
        XCTAssertGreaterThan(sound.chime?.frameLength ?? 0, 0, "Milestone chime")
    }

    /// Every mechanical pack is in the App and reads in: a short clip for each letter and for delete, return and space,
    /// a letter its own.
    @MainActor func testKeyPacks() throws {
        let ids = EnglishSound.keyPacks.map(\.id)
        let bubble = try XCTUnwrap(ids.firstIndex(of: "bubble"))
        XCTAssertEqual(ids[bubble + 1], "tick")
        XCTAssertTrue(EnglishSound.synths.contains("tick"))
        XCTAssertEqual(EnglishSound.keyPacks[bubble + 1].name, "轻点")
        L.with(.en) { XCTAssertEqual(EnglishSound.keyPacks[bubble + 1].name, "Tick") }
        XCTAssertEqual(EnglishSettings().keySound, "tick")
        let tick = try JSONDecoder().decode(EnglishSettings.self, from: Data(#"{"keySound":"tick"}"#.utf8))
        XCTAssertEqual(tick.keySound, "tick")
        XCTAssertEqual(try JSONDecoder().decode(EnglishSettings.self, from: JSONEncoder().encode(tick)).keySound, "tick")
        let packs = EnglishSound.keyPacks.map(\.id).filter { $0 != "off" && !EnglishSound.synths.contains($0) }
        XCTAssertEqual(packs.count, 8)
        XCTAssertEqual(Set(EnglishSound.keyPacks.map(\.id)).count, EnglishSound.keyPacks.count)
        for id in packs {
            let pack = try XCTUnwrap(EnglishSound.readPack(id), id)
            for key in "abcdefghijklmnopqrstuvwxyz".map(String.init) + ["back", "enter", "space"] {
                let i = try XCTUnwrap(pack.keys[key], "\(id) \(key)")
                let clip = pack.clips[i]
                XCTAssertGreaterThan(clip.frameLength, 441, "\(id) \(key)")  // over 10 ms
                XCTAssertLessThanOrEqual(clip.frameLength, 13_230, "\(id) \(key)")  // 0.3 s at most
                XCTAssertGreaterThan((0..<Int(clip.frameLength)).map { abs(clip.floatChannelData![0][$0]) }.max()!, 0.01, "\(id) \(key)")
            }
            XCTAssertNotNil(pack.clip("1"))  // a key the pack hasn't: a letter's
        }
        // A pack of one sound a key plays that key's: a and b differ in Cherry's.
        let blue = try XCTUnwrap(EnglishSound.readPack("cherrymx-blue-abs"))
        XCTAssertNotEqual(blue.keys["a"], blue.keys["b"])
        XCTAssertTrue(blue.clip("a") === blue.clips[blue.keys["a"]!])
        XCTAssertNil(EnglishSound.readPack("gone"))
        let sound = EnglishSound()
        XCTAssertNil(sound.load("click"))
        XCTAssertNil(sound.load("tick"))
        XCTAssertNil(sound.load("eg-oreo"))
    }

    /// A service that is down, a newer answer format, and a batch with nothing to type say so on the page.
    @MainActor func testFailures() async {
        let down = StubServer { _ in .json(#"{"error":"plugin-down"}"#, status: 502) }
        let model = EnglishModel(context: FeatureContext(name: "english", client: down.client()))
        await model.start(.word)
        XCTAssertEqual(model.phase, .failed(.serviceDown))
        let newer = StubServer { $0.target.hasSuffix("/api/packs") ? .json(Self.catalog) : .json(#"{"version":2,"items":[]}"#) }
        let outdated = EnglishModel(context: FeatureContext(name: "english", client: newer.client()))
        await outdated.start(.word)
        XCTAssertEqual(outdated.phase, .outdated)
        let none = StubServer { $0.target.hasSuffix("/api/packs") ? .json(Self.catalog) : .json(#"{"version":1,"items":[{"id":"x","text":"...","zh":"省略"}]}"#) }
        let empty = EnglishModel(context: FeatureContext(name: "english", client: none.client()))
        await empty.start(.word)
        XCTAssertEqual(empty.phase, .empty)
    }

    /// The home page lists the built-in features heya serves; an old heya (404) shows none.
    @MainActor func testAppsList() async {
        let server = StubServer { request in
            if request.target.hasSuffix("/api/packs") { return .json(Self.catalog) }
            if request.target == "/api/plugins" {
                return StubResponse.json(#"{"plugins":[{"name":"notes"},{"name":"english"}]}"#)
            }
            return StubResponse.json(#"{"error":"not-found"}"#, status: 404)
        }
        let apps = AppsModel(client: server.client())
        await apps.load()
        XCTAssertEqual(FeatureRegistry.shown(apps.names).map(\.name), ["english"])
        let old = AppsModel(client: StubServer { _ in .json(#"{"error":"not-found"}"#, status: 404) }.client())
        await old.load()
        XCTAssertTrue(FeatureRegistry.shown(old.names).isEmpty)
    }

    /// A held key's head: a row up and 24 points wider than the key, over
    /// it and no lower; at either end of the top row it leans in, so its outer side stays where the key's is.
    func testKeyPop() {
        let key = CGRect(x: 6, y: 100, width: 33, height: 52)
        func bounds(_ lean: KeyPop.Lean) -> CGRect {
            let side = KeyPop(character: "q", lean: lean).reaches
            return KeyPopShape(left: side.left, right: side.right, rise: KeyPop.rise, head: KeyPop.head).path(in: key).boundingRect
        }
        let center = bounds(.center)
        XCTAssertEqual(center.minX, key.minX - 12, accuracy: 0.01)
        XCTAssertEqual(center.maxX, key.maxX + 12, accuracy: 0.01)
        XCTAssertEqual(center.minY, key.minY - 62, accuracy: 0.01)  // a row up: 52-point keys, 10 between
        XCTAssertEqual(center.maxY, key.maxY, accuracy: 0.01)
        XCTAssertEqual(bounds(.right).minX, key.minX, accuracy: 0.01)
        XCTAssertEqual(bounds(.right).maxX, key.maxX + 24, accuracy: 0.01)
        XCTAssertEqual(bounds(.left).minX, key.minX - 24, accuracy: 0.01)
        XCTAssertEqual(bounds(.left).maxX, key.maxX, accuracy: 0.01)
    }

    /// A round whose request never came back used to trap the page on loading with no way out, and its late answer
    /// pulled a page already home back into practice. Going Home discards that round's epoch.
    @MainActor func testHomeIgnoresLateRound() async throws {
        let batch = batch
        let server = StubServer { request in
            if request.target.hasSuffix("/api/packs") { return .json(Self.catalog) }
            if request.target.contains("/api/practice") { return .json(batch).delayed(0.2) }
            return .json("{}")
        }
        let model = EnglishModel(context: FeatureContext(name: "english", client: server.client()))
        model.settings.autoRead = false
        let start = Task { await model.start(.word) }
        for _ in 0..<200 where server.requests(to: "/api/plugins/english/api/practice").isEmpty {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertFalse(server.requests(to: "/api/plugins/english/api/practice").isEmpty)
        if case .loading = model.phase {} else { XCTFail("expected loading, got \(model.phase)") }
        await model.home()
        await start.value
        if case .entry = model.phase {} else { XCTFail("late round pulled phase to \(model.phase)") }
    }

    /// Coming back to the page while stuck loading goes home and re-reads the entry.
    @MainActor func testShownWhileLoadingGoesHome() async throws {
        let batch = batch
        let server = StubServer { request in
            if request.target.hasSuffix("/api/packs") { return .json(Self.catalog) }
            if request.target.contains("/api/practice") { return .json(batch).delayed(0.2) }
            return .json("{}")
        }
        let model = EnglishModel(context: FeatureContext(name: "english", client: server.client()))
        model.settings.autoRead = false
        let start = Task { await model.start(.word) }
        for _ in 0..<200 where server.requests(to: "/api/plugins/english/api/practice").isEmpty {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertFalse(server.requests(to: "/api/plugins/english/api/practice").isEmpty)
        await model.shown()
        await start.value
        if case .entry = model.phase {} else { XCTFail("Shown left phase \(model.phase)") }
    }
}

@MainActor private func waitFor(_ done: @MainActor () -> Bool) async throws {
    for _ in 0..<300 where !done() { try await Task.sleep(nanoseconds: 10_000_000) }
    XCTAssertTrue(done())
}

/// What the keyboard sends: letters, and a space between words.
@MainActor private func type(_ model: EnglishModel, _ text: String) {
    for c in text { c == " " ? model.space() : model.type(c) }
}

private final class Locked<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Value
    init(_ value: Value) { stored = value }
    var value: Value { lock.withLock { stored } }
    func mutate(_ change: (inout Value) -> Void) { lock.withLock { change(&stored) } }
}
