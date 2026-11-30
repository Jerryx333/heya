import Foundation

/// One word's slot as english-learn's service hands it out: the word as written, its American IPA, and the
/// Chinese of that word when the sentence has it as a word step.
struct EnglishToken: Decodable, Equatable {
    let text: String
    var ipa: String? = nil
    var zh: String? = nil
    /// What follows the word in the sentence (",", "?"), shown after its slot and never typed.
    var punct: String? = nil
}

/// What english-learn's service hands out to type (`GET /api/practice`, its docs/heya-api.md): one of lesson sentences
/// in the standard wording, its Chinese, and its words and phrases from small to large; since
///  each with its slots' IPA, and a sentence over 12 words also in two halves typed one screen at a time
/// ().
struct EnglishItem: Decodable, Equatable, Identifiable {
    struct Step: Decodable, Equatable {
        let text: String
        let kind: String
        let zh: String
        var tokens: [EnglishToken] = []

        enum CodingKeys: String, CodingKey { case text, kind, zh, tokens }
        init(text: String, kind: String, zh: String, tokens: [EnglishToken] = []) {
            self.text = text; self.kind = kind; self.zh = zh; self.tokens = tokens
        }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            text = try c.decode(String.self, forKey: .text)
            kind = (try? c.decodeIfPresent(String.self, forKey: .kind)) ?? "phrase"
            zh = (try? c.decodeIfPresent(String.self, forKey: .zh)) ?? ""
            tokens = (try? c.decodeIfPresent([EnglishToken].self, forKey: .tokens)) ?? []
        }
    }

    let id: String
    let text: String
    let zh: String
    /// Original wording, when it differs from `text`.
    let original: String?
    let word: String
    let wordZh: String
    let steps: [Step]
    var tokens: [EnglishToken] = []
    /// A long sentence's two halves, each with its own Chinese; nil for one that fits a screen.
    var halves: [Step]? = nil

    enum CodingKeys: String, CodingKey { case id, text, zh, original, word, wordZh, steps, tokens, halves }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        text = try c.decode(String.self, forKey: .text)
        zh = try c.decode(String.self, forKey: .zh)
        original = try? c.decodeIfPresent(String.self, forKey: .original)
        word = (try? c.decodeIfPresent(String.self, forKey: .word)) ?? ""
        wordZh = (try? c.decodeIfPresent(String.self, forKey: .wordZh)) ?? ""
        steps = ((try? c.decodeIfPresent([Step].self, forKey: .steps)) ?? []).filter { !EnglishTyping.words($0.text).isEmpty }
        tokens = (try? c.decodeIfPresent([EnglishToken].self, forKey: .tokens)) ?? []
        let halves = ((try? c.decodeIfPresent([Step].self, forKey: .halves)) ?? []).filter { !EnglishTyping.words($0.text).isEmpty }
        self.halves = halves.count == 2 ? halves.map { Step(text: $0.text, kind: "sentence", zh: $0.zh, tokens: $0.tokens) } : nil
    }

    init(id: String, text: String, zh: String, original: String? = nil, word: String = "", wordZh: String = "", steps: [Step] = [],
         halves: [Step]? = nil) {
        self.id = id; self.text = text; self.zh = zh; self.original = original; self.word = word; self.wordZh = wordZh; self.steps = steps
        self.halves = halves
    }

    /// The whole sentence as one screen, or its two halves.
    var sentenceParts: [Step] { halves ?? [Step(text: text, kind: "sentence", zh: zh, tokens: tokens)] }

    /// Words, then phrases, then the whole sentence: what the owner types for this item, in order.
    var stages: [Step] { steps + sentenceParts }

    /// What a level of practice types of it (as example.invalid's 初级/中级/高级): every step, the phrases only, or the
    /// sentence alone; the sentence (or its halves) always last.
    func stages(_ mode: EnglishMode, custom: EnglishStages = EnglishStages()) -> [Step] {
        switch mode {
        case .word: return steps + sentenceParts
        case .mixed: return steps.filter { $0.kind != "word" } + sentenceParts
        case .sentence: return sentenceParts
        case .custom:
            let c = custom.valid
            return steps.filter { ($0.kind == "word" && c.word) || ($0.kind == "phrase" && c.phrase) } + (c.sentence ? sentenceParts : [])
        }
    }
}

/// How much of each sentence a round types (example.invalid's 难度): 初级、中级、高级、自定义.
enum EnglishMode: String, Codable, CaseIterable, Identifiable {
    case word, mixed, sentence, custom
    var id: String { rawValue }
    var title: String {
        switch self {
        case .word: return ET.t.wordMode
        case .mixed: return ET.t.mixedMode
        case .sentence: return ET.t.sentenceMode
        case .custom: return ET.t.customMode
        }
    }
    var line: String {
        switch self {
        case .word: return ET.t.wordDescription
        case .mixed: return ET.t.mixedDescription
        case .sentence: return ET.t.sentenceDescription
        case .custom: return ET.t.customDescription
        }
    }
}

/// One screen to type: a step of a sentence, where it sits in its sentence and in the round.
struct EnglishQuestion: Equatable {
    let item: EnglishItem
    /// Which sentence of the round, from 0.
    let sentence: Int
    let step: EnglishItem.Step
    /// Which screen of this sentence, from 1, and how many it has.
    let position: Int
    let count: Int
    /// The last screen of its sentence: done, the sentence is noted on the Mac.
    var last: Bool { position == count }
    /// Which half of a long sentence, from 1; nil when the sentence is one screen.
    let half: Int?

    var sentenceStep: Bool { step.kind == "sentence" }

    /// The little tag in the header: 单词 2/5, 短语 3/5, 整句, 整句 前半.
    var tag: String {
        if sentenceStep { return half.map { $0 == 1 ? ET.t.firstHalf : ET.t.secondHalf } ?? ET.t.stageSentence }
        return ET.t.stepTag(step.kind == "word", position, count)
    }

    /// The words as written, one per slot: the service's tokens when they match the slots, else from the text.
    var shown: [String] {
        let words = EnglishTyping.words(step.text)
        if step.tokens.count == words.count { return step.tokens.map(\.text) }
        return EnglishTyping.shown(step.text)
    }

    /// Some slot has its IPA: the row for it is kept over every slot, so the words line up.
    var hasIpa: Bool { shown.indices.contains { token($0)?.ipa?.isEmpty == false } }

    func token(_ i: Int) -> EnglishToken? {
        step.tokens.count == EnglishTyping.words(step.text).count && step.tokens.indices.contains(i) ? step.tokens[i] : nil
    }

    /// The round's screens: each sentence's stages for the mode, in order.
    static func round(_ items: [EnglishItem], mode: EnglishMode, custom: EnglishStages = EnglishStages()) -> [EnglishQuestion] {
        items.enumerated().flatMap { n, item in
            let stages = item.stages(mode, custom: custom)
            let halves = item.halves != nil
            var half = 0
            return stages.enumerated().map { i, step in
                let h: Int? = halves && step.kind == "sentence" ? { half += 1; return half }() : nil
                return EnglishQuestion(item: item, sentence: n, step: step, position: i + 1, count: stages.count, half: h)
            }
        }
    }
}

/// One screen of the sentence being typed: what it
/// types, and whether it is behind, now or ahead. Read out with the step; no longer drawn.
struct EnglishStepBox: Equatable {
    enum Kind: Equatable { case word, phrase, sentence, firstHalf, secondHalf }
    enum State: Equatable { case done, current, ahead }
    let kind: Kind
    let state: State
    var name: String {
        switch kind {
        case .word: ET.t.boxWord
        case .phrase: ET.t.boxPhrase
        case .sentence: ET.t.boxSentence
        case .firstHalf: ET.t.boxFirstHalf
        case .secondHalf: ET.t.boxSecondHalf
        }
    }
}

extension EnglishQuestion {
    var boxKind: EnglishStepBox.Kind {
        if sentenceStep { return half == 1 ? .firstHalf : half == 2 ? .secondHalf : .sentence }
        return step.kind == "word" ? .word : .phrase
    }

    /// The boxes of the sentence the screen at `index` belongs to; once that screen is typed right (`settled`) it is done.
    static func boxes(_ questions: [EnglishQuestion], at index: Int, settled: Bool) -> [EnglishStepBox] {
        guard questions.indices.contains(index) else { return [] }
        let sentence = questions[index].sentence
        return questions.indices.filter { questions[$0].sentence == sentence }.map { i in
            let state: EnglishStepBox.State = i < index || (i == index && settled) ? .done : i == index ? .current : .ahead
            return EnglishStepBox(kind: questions[i].boxKind, state: state)
        }
    }

    /// The bar, one part per sentence: 1 for a sentence done, the share of its screens done for the one being typed, 0 ahead.
    static func fills(_ questions: [EnglishQuestion], at index: Int, settled: Bool) -> [Double] {
        let sentences = (questions.map(\.sentence).max() ?? -1) + 1
        return (0..<sentences).map { s in
            let mine = questions.indices.filter { questions[$0].sentence == s }
            guard !mine.isEmpty else { return 0 }
            let done = mine.filter { $0 < index || ($0 == index && settled) }.count
            return Double(done) / Double(mine.count)
        }
    }
}

struct EnglishToday: Decodable, Equatable {
    let typed: Int
    let seconds: Int
    var streak: Int = 0

    enum CodingKeys: String, CodingKey { case typed, seconds, streak }
    init(typed: Int, seconds: Int, streak: Int = 0) { self.typed = typed; self.seconds = seconds; self.streak = streak }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        typed = (try? c.decode(Int.self, forKey: .typed)) ?? 0
        seconds = (try? c.decode(Int.self, forKey: .seconds)) ?? 0
        streak = (try? c.decodeIfPresent(Int.self, forKey: .streak)) ?? 0
    }
}

struct EnglishBatch: Decodable {
    /// The service's answer format; newer than this, Heya asks to be updated.
    static let known = 1
    let version: Int
    let items: [EnglishItem]
    let today: EnglishToday?
    var left: Int? = nil
}

/// Where a round stopped (`GET /api/session`), to carry on from it, on the iPhone or the Mac alike.
struct EnglishSession: Codable, Equatable {
    let mode: EnglishMode
    let ids: [String]
    let index: Int
}

/// Typing as example.invalid does (judged as example.invalid since, 「打完整局句再判要跟
/// example.invalid一样」,  replacing 's word-at-a-time check): one underlined slot per word, typed in place. A slot
/// full to its word's length (excluding apostrophes when omitted) isn't checked; the cursor just goes on. Every word right is
/// done; once nothing is left to type (or on return, or space on the last word) the whole screen is checked, the wrong
/// words marked and the cursor on the first of them. A key on a wrong word empties it first. From the third failed
/// check of a screen the view shows the right spelling (`showsAnswer`). Case and other punctuation don't count; apostrophes may be omitted, never misplaced.
struct EnglishSlots: Equatable {
    let answer: [String]
    private(set) var inputs: [String]
    private(set) var active = 0
    private(set) var wrong: Set<Int> = []
    /// How many times this screen was checked and wasn't right.
    private(set) var fails = 0
    /// The cursor just went on by itself: a space typed after the word, as one does on a hardware keyboard, is that
    /// word's end, not a skip (example.invalid skips a second slot there; ours doesn't).
    private var wentOn = false
    /// Every word typed and right.
    var done: Bool { answer.indices.allSatisfy { EnglishTyping.right(inputs[$0], answer[$0]) } }
    /// example.invalid's 错 3 次给提示: the wrong words' letters compared and the right spelling beside them.
    var showsAnswer: Bool { fails >= 3 }

    init(_ text: String) {
        answer = EnglishTyping.words(text)
        inputs = Array(repeating: "", count: answer.count)
    }

    /// A letter, digit or apostrophe from the keyboard; quote forms become straight.
    mutating func type(_ character: Character) {
        guard !done, answer.indices.contains(active) else { return }
        let key = EnglishTyping.isApostrophe(character) ? "'" : EnglishTyping.normalize(String(character))
        guard !key.isEmpty else { return }
        wentOn = false
        if wrong.remove(active) != nil { inputs[active] = "" }
        // A word typed without its apostrophe is full too: a key there would only spoil it.
        guard !EnglishTyping.full(inputs[active], answer[active]) else { return }
        inputs[active] += key
        if done { inputs = answer; return } // Reveal the full spelling only after the whole screen is right.
        guard EnglishTyping.full(inputs[active], answer[active]) else { return }
        if let next = nextToType() { active = next; wentOn = true } else { check() }
    }

    /// Space: on to the next word, unchecked; on the last word, the screen is checked as it stands.
    mutating func space() {
        guard !done, answer.indices.contains(active) else { return }
        if wentOn { wentOn = false; return }
        if active + 1 < answer.count { active += 1 } else { check() }
    }

    /// Return: the screen checked as it stands.
    mutating func submit() {
        guard !done else { return }
        wentOn = false
        check()
    }

    /// Takes back a letter (a wrong word stops being marked); on an empty slot, goes back a word.
    mutating func delete() {
        guard !done, answer.indices.contains(active) else { return }
        wentOn = false
        if !inputs[active].isEmpty {
            inputs[active].removeLast()
            wrong.remove(active)
        } else if active > 0 {
            active -= 1
        }
    }

    /// Tapping a slot puts the cursor there.
    mutating func select(_ index: Int) {
        guard !done, answer.indices.contains(index) else { return }
        active = index
        wentOn = false
    }

    /// The next slot still to type after this one — not full, or marked wrong — else the first such before it. example.invalid
    /// goes to i+1 whatever it holds, which with no return key here could leave the cursor on a full word with the
    /// screen never checked; this goes where there's still something to type, and checks once there's none.
    private func nextToType() -> Int? {
        let order = Array(answer.indices.dropFirst(active + 1)) + Array(answer.indices.prefix(active))
        return order.first { !EnglishTyping.full(inputs[$0], answer[$0]) || wrong.contains($0) }
    }

    /// The whole screen checked: right is done; otherwise the wrong words marked, the cursor on the first.
    private mutating func check() {
        if done { inputs = answer }
        wrong = Set(answer.indices.filter { !EnglishTyping.right(inputs[$0], answer[$0]) })
        guard let first = wrong.min() else { return }
        fails += 1
        active = first
    }
}

enum EnglishTyping {
    /// Answer spelling: lower case with apostrophes directly between letters/digits,
    /// unified to a straight quote. Other punctuation, including hyphens, is ignored.
    static func normalize(_ word: some StringProtocol) -> String {
        let chars = Array(word.lowercased().unicodeScalars)
        func kept(_ c: Unicode.Scalar) -> Bool {
            !isApostrophe(Character(c)) && CharacterSet.alphanumerics.contains(c)
        }
        return String(chars.indices.compactMap { i -> Character? in
            let c = chars[i]
            if isApostrophe(Character(c)) {
                return i > 0 && i + 1 < chars.count && kept(chars[i - 1]) && kept(chars[i + 1]) ? "'" : nil
            }
            return kept(c) ? Character(c) : nil
        })
    }

    static func isApostrophe(_ c: Character) -> Bool { "'’‘‛′＇ʼ".contains(c) }
    private static func wordChar(_ c: Character) -> Bool { !isApostrophe(c) && (c.isLetter || c.isNumber) }

    /// The old letters-and-digits spelling for persisted missed words, not answer checking.
    static func wordKey(_ word: String) -> String {
        String(word.lowercased().unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) }.map(Character.init))
    }

    /// Original word spellings normalized as before, for existing progress keys.
    static func wordKeys(_ text: String) -> [String] {
        text.split(whereSeparator: \.isWhitespace).filter { !normalize($0).isEmpty }.map { wordKey(String($0)) }
    }

    /// Used for correctness, fullness and the third-failure letter comparison.
    static func comparisonAnswer(_ input: String, _ answer: String) -> String {
        input.contains("'") ? answer : answer.replacingOccurrences(of: "'", with: "")
    }
    static func right(_ input: String, _ answer: String) -> Bool { input == comparisonAnswer(input, answer) }
    /// Nothing left to type in the slot: every letter and digit of the word is in (apostrophes may be left out, any
    /// of them), or it holds as many characters as the word has. A full slot takes no more keys.
    static func full(_ input: String, _ answer: String) -> Bool {
        input.filter { $0 != "'" }.count >= answer.filter { $0 != "'" }.count || input.count >= answer.count
    }

    static func words(_ text: String) -> [String] {
        text.split(whereSeparator: \.isWhitespace).map(normalize).filter { !$0.isEmpty }
    }

    /// The words as written in the sentence, for the hint above each slot ("Don't", "OK").
    static func shown(_ text: String) -> [String] {
        text.split(whereSeparator: \.isWhitespace).map { piece in
            String(piece.drop(while: { !wordChar($0) }).reversed().drop(while: { !wordChar($0) }).reversed())
        }.filter { !normalize($0).isEmpty }
    }
}
