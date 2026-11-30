import Foundation
import Observation

/// Practice English (brought example.invalid's feel): an entry card (free practice at a level, carrying on where the last round stopped, on the iPhone or
/// the Mac), rounds of five of lesson sentences typed from their Chinese one slot per word, and a card when a round is
/// done. A slot is checked as soon as it fills; a screen typed right turns green, plays the streak's note, is
/// read once more and the next comes by itself half a second later — no button. No limit, no review.
@MainActor @Observable
final class EnglishModel {
    enum Phase: Equatable { case entry, loading, typing, done, empty, failed(EnglishFailure), outdated }

    /// What a finished round shows (example.invalid's PracticeCompletionModal).
    struct Result: Equatable {
        let accuracy: Int
        let firstTry: Int
        let screens: Int
        let seconds: Int
        let sentences: Int
        let streak: Int
        let quote: (en: String, zh: String)?
        static func == (a: Result, b: Result) -> Bool {
            a.accuracy == b.accuracy && a.seconds == b.seconds && a.sentences == b.sentences && a.quote?.en == b.quote?.en
        }
    }

    static let roundSize = 5

    private let context: FeatureContext
    private let now: () -> Date
    /// How long the green stays before it's read again, and after reading before the next screen (example.invalid 300 / 500 ms).
    var pace: (settle: Duration, after: Duration) = (.milliseconds(300), .milliseconds(500))
    let voice: EnglishVoice
    @ObservationIgnored var sound: EnglishSound?
    let circle: EnglishCircle
    let build: EnglishBuild
    let store: EnglishStore
    var settings = EnglishSettings.load() { didSet { settings.save() } }

    private(set) var phase: Phase = .entry
    // The entry card
    private(set) var today: EnglishToday?
    private(set) var session: EnglishSession?
    private(set) var entryLoaded = false
    var mode: EnumStore = EnumStore()
    private(set) var packs: [EnglishPack] = []
    private(set) var courses: [EnglishCourse] = []
    private(set) var current: String?
    var lessonOptions = EnglishLessonOptions() { didSet { lessonOptions.save() } }
    private var roundPack = ""
    private var roundFrom = 0
    private var roundCount = 0
    private(set) var lessonDone = false
    var source = SourceStore()

    // A round
    private(set) var roundMode: EnglishMode = .word
    private(set) var items: [EnglishItem] = []
    private(set) var questions: [EnglishQuestion] = []
    private(set) var index = 0
    private(set) var slots = EnglishSlots("")
    private(set) var combo = 0
    /// The current screen is typed right: green, waiting for the next to come.
    private(set) var settled = false
    /// The words over the slots: on by default (example.invalid 常驻), or until the first key.
    private(set) var hintShown = true
    /// Counters the page watches for its sounds, sparks and shakes: a key landed, a word went wrong, a screen right.
    private(set) var sparkKeys = 0
    private(set) var sparkSlot = -1
    private(set) var sparkGlyph = ""
    private(set) var sparkCombo = 0
    private(set) var sparkIntensity = 1.0
    @ObservationIgnored private var lastSparkKey: Date?
    private(set) var keys = 0
    private(set) var wrongs = 0
    private(set) var rights = 0
    /// 打字小猫: the paw the last key tapped with, when, the moments it was startled and pleased, and the
    /// keycaps of the last keys typed that are still at its side (newest last, at most `EnglishCat.keycapsMax`).
    private(set) var catPaw = EnglishCatPaw.left
    private(set) var catTappedAt: Date?
    private(set) var catWrongAt: Date?
    private(set) var catRightAt: Date?
    private(set) var catKeys: [EnglishCatKeycap] = []
    @ObservationIgnored private var catHands = EnglishCatHands()
    private(set) var result: Result?
    private var saveFailure: EnglishFailure?
    var saveError: String? { saveFailure.map { ET.t.notSaved($0.message) } }
    /// Goes up with every new screen, even when its words are the same as the last.
    private(set) var turn = 0
    @ObservationIgnored private var missed: Set<Int> = []
    @ObservationIgnored private var roundStarted = Date()
    @ObservationIgnored private var sentenceStarted = Date()
    @ObservationIgnored private var pinged: Date?  // last 正在练 ping (see ping)
    @ObservationIgnored private var saving: Task<Void, Never>?
    @ObservationIgnored private var advancing: Task<Void, Never>?
    @ObservationIgnored private var sessionSave: Task<Void, Never>?
    /// Bumped by every position sent: a save waiting its second gives way to a later one, and they go one after another.
    @ObservationIgnored private var sessionGen = 0
    /// Bumped by Home/Close and each new round: a late answer from a round sent home is ignored.
    @ObservationIgnored private var roundEpoch = 0
    /// On screen: nothing reads aloud while the page is away (another tab, the app in the background).
    @ObservationIgnored private var visible = true
    /// The same, watched: the caret stops blinking while the page is away.
    private(set) var onScreen = true
    /// The screen this round was started or carried on from: only what's typed from here is counted on the done card.
    @ObservationIgnored private var firstScreen = 0
    /// The sentences already noted this round: typed again after going back, they aren't counted twice.
    @ObservationIgnored private var recorded: Set<String> = []
    /// Screens that earned one to throw this round: not again after ⌘←.
    @ObservationIgnored private var earnedScreens: Set<Int> = []
    /// The words each sentence of the round had marked wrong, sent with it so `english-use weak` knows them.
    @ObservationIgnored private var missedWords: [String: Set<String>] = [:]

    init(context: FeatureContext, now: @escaping () -> Date = Date.init) {
        self.context = context
        circle = EnglishCircle(context: context)
        build = EnglishBuild(context: context)
        store = EnglishStore(context: context)
        self.now = now
        voice = EnglishVoice(get: context.get, post: context.post)
        build.updatePacks = { [weak self] catalog in self?.applyCatalog(catalog, selectCurrent: false) }
        store.updatePacks = { [weak self] catalog in
            guard let self else { return }
            let selected = self.source.value
            self.applyCatalog(catalog, selectCurrent: false)
            if self.source.value != selected, let first = self.courses.first?.lessons.first {
                self.source.value = first.pack
            }
        }
    }

    var question: EnglishQuestion? { questions.indices.contains(index) ? questions[index] : nil }
    /// 第 N/M 句: the round counted by sentence, its words and phrases with it (example.invalid).
    var sentenceNumber: Int { (question?.sentence ?? 0) + 1 }
    var sentenceCount: Int { items.count }
    var progress: Double { questions.isEmpty ? 0 : Double(index + (settled ? 1 : 0)) / Double(questions.count) }
    /// This sentence's steps, as boxes over the Chinese, and the bar one part per sentence.
    var boxes: [EnglishStepBox] { EnglishQuestion.boxes(questions, at: index, settled: settled) }
    var fills: [Double] { EnglishQuestion.fills(questions, at: index, settled: settled) }

    // MARK: The entry card

    func loadEntry() async {
        async let s = try? context.get("/api/session")
        async let p = context.get("/api/packs")
        if let data = await s, let got = try? JSONDecoder().decode(SessionAnswer.self, from: data) {
            if let version = got.version, version > EnglishBatch.known { phase = .outdated; return }
            session = got.session
            today = got.today ?? today
        }
        do {
            let got = try JSONDecoder().decode(EnglishCatalog.self, from: await p)
            applyCatalog(got, selectCurrent: true)
            if case .failed = phase { phase = .entry }
        } catch {
            entryLoaded = false
            fail(error)
        }
    }

    var selectedPack: EnglishPack? {
        for course in courses { for lesson in course.lessons where lesson.pack == source.value { return lesson.asPack } }
        return packs.first { $0.id == source.value }
    }

    private func applyCatalog(_ catalog: EnglishCatalog, selectCurrent: Bool) {
        entryLoaded = true
        current = catalog.current
        courses = catalog.courses.map { course in
            var course = course
            course.lessons.sort { a, b in
                if a.pack == catalog.current { return b.pack != catalog.current }
                if b.pack == catalog.current { return false }
                return a.lesson < b.lesson
            }
            return course
        }
        packs = catalog.packs
        if selectCurrent || selectedPack == nil { source.value = catalog.current ?? "" }
        if selectedPack == nil { source.value = courses.first?.lessons.first?.pack ?? packs.first?.id ?? "" }
    }

    func start(_ mode: EnglishMode) async { await startLesson(mode, restart: false) }
    func resume() async { await start(mode.value) }
    func restart() async { await startLesson(mode.value, restart: true) }

    private func startLesson(_ mode: EnglishMode, restart: Bool) async {
        roundEpoch += 1
        let epoch = roundEpoch
        self.mode.value = mode
        phase = .loading
        await saving?.value
        guard epoch == roundEpoch else { return }
        do {
            let catalog = try JSONDecoder().decode(EnglishCatalog.self, from: try await context.get("/api/packs"))
            guard epoch == roundEpoch else { return }
            applyCatalog(catalog, selectCurrent: false)
            guard let pack = selectedPack, pack.count > 0 else { phase = .empty; return }
            guard let limit = lessonOptions.limit(count: pack.count) else { phase = .entry; return }
            if restart {
                _ = try await context.post("/api/lesson", JSONSerialization.data(withJSONObject: ["pack": pack.id, "restart": true]))
                guard epoch == roundEpoch else { return }
            }
            roundPack = pack.id
            roundFrom = restart ? 0 : pack.position
            roundCount = pack.count
            lessonDone = false
            let id = pack.id.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_.~"))) ?? ""  // 包名是小写字母、数字和 -，和 Mac 的 QueryEscape 一样不转 -
            let batch = try JSONDecoder().decode(EnglishBatch.self, from: try await context.get("/api/practice?pack=\(id)&from=\(roundFrom)&limit=\(limit)"))
            guard epoch == roundEpoch else { return } // went home while the round was loading
            guard batch.version <= EnglishBatch.known else { phase = .outdated; return }
            today = batch.today ?? today
            begin(batch.items, mode: mode, at: 0)
        } catch {
            if epoch == roundEpoch { fail(error) }
        }
    }

    private func fail(_ error: Error) {
        phase = .failed(EnglishFailure(error))
    }

    private func begin(_ items: [EnglishItem], mode: EnglishMode, at start: Int) {
        pinged = nil  // a new round's first key says 正在练 at once (the last round's end said it stopped)
        let items = items.filter { !EnglishTyping.words($0.text).isEmpty }
        let questions = EnglishQuestion.round(items, mode: mode, custom: lessonOptions.stages)
        guard !questions.isEmpty else { phase = .empty; return }
        self.items = items
        self.questions = questions
        roundMode = mode
        combo = 0
        missed = []
        recorded = []
        earnedScreens = []
        missedWords = [:]
        result = nil
        saveFailure = nil
        roundStarted = now()
        sentenceStarted = now()  // carried on from the middle of a sentence: its time starts here
        firstScreen = min(max(0, start), questions.count - 1)
        phase = .typing
        voice.prepare(questions.map(\.step.text), rate: settings.rate)
        context.tell(.started)
        show(min(max(0, start), questions.count - 1))
    }

    private func show(_ i: Int, read: Bool = true) {
        advancing?.cancel()
        voice.stop()
        index = i
        turn += 1
        settled = false
        hintShown = true
        slots = EnglishSlots(question?.step.text ?? "")
        sparkSlot = -1
        lastSparkKey = nil
        catKeys = []  // the keycaps of the screen before don't follow the new one
        if question?.position == 1 { sentenceStarted = now() }
        if let next = questions.indices.contains(i + 1) ? questions[i + 1] : nil { voice.preload(next.step.text, rate: settings.rate) }
        saveSession()
        if read, settings.autoRead { self.read() }
    }

    // MARK: Keys

    /// A key or tool touched (on screen) or typed (a hardware keyboard): the key sound and, through `keys`, the page's
    /// haptic, whether or not the press changes anything. `key` is which key, for the
    /// pack's sound of it: a–z, a digit, back, enter, space; another plays a letter's.
    func click(_ key: String = "") {
        keys += 1
        sound?.key(key, sound: settings.keySound)
        if settings.typingCat, let paw = catHands.paw(for: key) {
            catPaw = paw
            let at = now()
            catTappedAt = at
            catKeys = EnglishCat.keycaps(catKeys, adding: key, wrong: EnglishCat.keyIsWrong(key, slots: slots), at: at)
        }
    }

    /// The key a sent key sounds as.
    static func sound(of key: EnglishKey) -> String {
        switch key {
        case .character(let c): String(c).lowercased()
        case .space: "space"
        case .delete: "back"
        case .enter: "enter"
        default: ""
        }
    }

    func type(_ character: Character) {
        edit(key: true) { $0.type(character) }
    }
    func space() { edit { $0.space() } }
    func submit() { edit { $0.submit() } }
    func delete() { edit { $0.delete() } }
    func select(_ i: Int) {
        guard phase == .typing, !settled else { return }
        slots.select(i)
    }

    /// `key`: a letter pressed, which hides the answer under 「打字前显示」 even when it only clears a wrong word. The
    /// click and buzz are the keyboard's own (`click`), on every key.
    private func edit(key: Bool = false, _ change: (inout EnglishSlots) -> Void) {
        guard phase == .typing, !settled else { return }
        let before = slots
        change(&slots)
        guard slots != before else { return }
        if key {
            let at = now()
            sparkIntensity = englishSparkIntensity(deltaMilliseconds: lastSparkKey.map { at.timeIntervalSince($0) * 1000 } ?? 500, combo: combo)
            lastSparkKey = at
            sparkCombo = combo
            sparkSlot = before.active
            sparkGlyph = slots.inputs.indices.contains(before.active) ? slots.inputs[before.active].last.map(String.init) ?? "" : ""
            sparkKeys += 1
        }
        ping()
        if key || slots.inputs.joined().count > before.inputs.joined().count {
            if settings.hint == .untilTyping { hintShown = false }
        }
        if slots.fails > before.fails {  // the screen checked and not right
            wrongs += 1
            catWrongAt = now()  // the cat's ears go back
            missed.insert(index)
            if let question {
                let keys = EnglishTyping.wordKeys(question.step.text)
                missedWords[question.item.id, default: []].formUnion(slots.wrong.compactMap { keys.indices.contains($0) ? keys[$0] : nil })
            }
            combo = 0  // a wrong word breaks the streak (example.invalid)
            sound?.wrong(settings.errorSound)
        }
        if slots.done { settle() }
    }

    /// Tells the service someone is typing, at most once a minute: a read of one sentence, which the service answers with
    /// 正在练 in its signal header for heya to pass on. The
    /// circle forgets 正在练 three minutes after the last word from here.
    private func ping() {
        let at = now()
        if let pinged, at.timeIntervalSince(pinged) < 60 { return }
        pinged = at
        // Behind the counts, which ✕ waits for: it cannot land after 不在练了 and switch it back on.
        let before = saving
        let pack = roundPack.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        guard !pack.isEmpty else { return }
        saving = Task { [context] in
            await before?.value
            _ = try? await context.get("/api/practice?pack=\(pack)&limit=1")
        }
    }

    /// The words over the slots on or off; showing them breaks the streak, as looking at the answer does in example.invalid.
    func toggleHint() {
        guard phase == .typing else { return }
        hintShown.toggle()
        if hintShown && settings.hint == .untilTyping { combo = 0 }
    }

    func read() {
        guard visible, let text = question?.step.text else { return }
        let (rate, times) = (settings.rate, settings.readTimes)
        Task { await voice.say(text, rate: rate, times: times) }
    }

    /// On without typing it: not counted right, and the streak is broken.
    func skip() {
        guard phase == .typing else { return }
        advancing?.cancel()  // the green already on its way: go now, once
        if !settled {  // typed right and only not waited for: still right, the streak stays
            missed.insert(index)
            combo = 0
        }
        advance()
    }

    /// Back to the screen before (example.invalid's ↑).
    func back() {
        guard phase == .typing, index > 0 else { return }
        show(index - 1)
    }

    private func settle() {
        guard let question else { return }
        settled = true
        rights += 1
        catRightAt = now()  // the cat squints and hops
        if earnedScreens.insert(index).inserted { Task { await circle.earn() } }  // every screen typed right is one to throw
        combo += 1
        if settings.combo, settings.rewardSound { sound?.combo(combo) }
        if question.last {
            if settings.rewardSound { DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [sound] in sound?.success() } }
            if recorded.insert(question.item.id).inserted { record(question.item.id) }  // once, even typed again after ⌘←
        }
        let read = settings.autoRead, text = question.step.text, rate = settings.rate
        advancing = Task { [pace, voice] in
            try? await Task.sleep(for: pace.settle)
            guard !Task.isCancelled else { return }
            if read, self.visible { await voice.say(text, rate: rate) }
            guard !Task.isCancelled else { return }
            try? await Task.sleep(for: read ? pace.after : pace.after + .milliseconds(300))
            guard !Task.isCancelled else { return }
            self.advance()
        }
    }

    private func advance(read: Bool = true) {
        if index + 1 < questions.count { show(index + 1, read: read) } else { finish() }
    }

    // MARK: Ending a round

    private func finish() {
        voice.stop()
        advancing?.cancel()
        let seconds = max(0, Int(now().timeIntervalSince(roundStarted).rounded()))
        let typed = questions[firstScreen...]
        let screens = typed.count
        let firstTry = screens - missed.filter { $0 >= firstScreen }.count
        let sentences = typed.filter(\.last).count
        let quote = items.last.map { (en: $0.text, zh: $0.zh) }
        result = Result(accuracy: screens == 0 ? 0 : Int((Double(firstTry) / Double(screens) * 100).rounded()),
                        firstTry: firstTry, screens: screens, seconds: seconds, sentences: sentences,
                        streak: max(today?.streak ?? 0, 1), quote: quote)
        phase = .done
        context.tell(.finished(units: sentences, seconds: seconds))
        let turn = self.turn
        let streak: (EnglishToday) -> Void = { [weak self] got in
            guard let self, self.turn == turn, let r = self.result else { return }  // another round has begun since
            self.result = Result(accuracy: r.accuracy, firstTry: r.firstTry, screens: r.screens, seconds: r.seconds,
                                 sentences: r.sentences, streak: max(1, got.streak), quote: r.quote)
        }
        session = nil
        let before = saving  // after the last sentence's record, so its count is in the answer
        postSession(["done": true], wait: false, after: before) { [weak self] answer in
            guard let self, let got = try? JSONDecoder().decode(Recorded.self, from: answer) else { return }
            if self.turn == turn { self.today = got.today }
            streak(got.today)
        }
    }

    /// The ✕: back to the entry card, where 接着练 carries on from here.
    func close() async {
        roundEpoch += 1 // a round leaving discards any answer still in flight
        advancing?.cancel()
        voice.stop()
        // ✕ says 不在练了 with the place kept. It once said done, which also cleared the place, and the next visit began
        // again on what was typed.
        await saving?.value  // the last sentence's count first: it says 正在练, which must not land after 不在练了
        if phase == .typing { keepPlace() }
        else if let session { postSession(Self.place(session, idle: true), wait: false) }
        else { postSession(["done": true], wait: false) }
        await sessionSave?.value
        phase = .entry
        context.tell(.home)
        await loadEntry()
    }

    /// 再来一组: a new round at the same level.
    func again() async {
        let mode = roundMode
        await start(mode)
    }

    /// 回到首页 / 回到开始: also the way out of a stuck loading screen.
    func home() async {
        roundEpoch += 1 // a late answer to the round we just left must not pull us back
        phase = .entry
        result = nil
        context.tell(.home)
        await loadEntry()
    }

    /// The page left (another tab, the app in the background): reading stops, where it is is kept.
    func hidden() {
        lastSparkKey = nil
        sparkSlot = -1
        visible = false
        circle.hidden()
        build.hidden()
        onScreen = false
        advancing?.cancel()
        voice.stop()
        if phase == .typing {
            if settled { advance(read: false) }
            if phase == .typing { saveSession(now: true) }
        }
    }

    /// Back on screen: the entry card is drawn again from the Mac, which may have carried on meanwhile.
    func shown() async {
        visible = true
        circle.shown()
        build.shown()
        onScreen = true
        if case .loading = phase {
            // A round request that never came back left the page stuck: coming
            // back to the page goes home and re-reads.
            await home()
            return
        }
        if entryLoaded, [.entry, .empty, .outdated].contains(phase) || { if case .failed = phase { true } else { false } }() {
            await loadEntry()
        }
    }

    /// Leaving mid-round with ✕: a screen already typed right counts as done, so 接着练 starts at the next one; the last
    /// one typed right ends the round's place (its sentence is already recorded). Either way the Mac hears 不在练了.
    private func keepPlace() {
        guard settled else { saveSession(now: true, idle: true); return }
        if index + 1 < questions.count {
            index += 1
            settled = false
            saveSession(now: true, idle: true)
        } else {
            postSession(["done": true], wait: false)
            session = nil
        }
    }

    private func record(_ id: String) {
        let seconds = max(0, min(3600, Int(now().timeIntervalSince(sentenceStarted).rounded())))
        let send: [String: Any] = ["id": id, "seconds": seconds, "completionID": UUID().uuidString]
        // Taken now, not after the save before: a new round may have begun by then.
        let pack = roundPack, position = roundFrom + (question?.sentence ?? 0) + 1
        let done = position >= roundCount
        let lesson: [String: Any] = done ? ["pack": pack, "done": true] : ["pack": pack, "position": position]
        let before = saving
        saving = Task { [send] in
            await before?.value
            do {
                let body = try JSONSerialization.data(withJSONObject: send)
                let answer: Data
                do { answer = try await context.post("/api/typing", body) }
                catch {
                    guard FeatureContext.status(error) == nil else { throw error }
                    answer = try await context.post("/api/typing", body)
                }
                if let recorded = try? JSONDecoder().decode(Recorded.self, from: answer) { today = recorded.today }
                saveFailure = nil
            } catch { saveFailure = EnglishFailure(error) }
            // Lesson progress is independent of the daily typing statistics.
            if !pack.isEmpty {
                do {
                    _ = try await context.post("/api/lesson", JSONSerialization.data(withJSONObject: lesson))
                    if roundPack == pack && done { lessonDone = true }
                } catch { saveFailure = EnglishFailure(error) }
            }
        }
    }

    /// Where this round is, for 接着练 (a second after the last move, or at once on leaving); idle is ✕, 正在练 goes off.
    private func saveSession(now: Bool = false, idle: Bool = false) {
        guard phase == .typing else { return }
        let place = EnglishSession(mode: roundMode, ids: items.map(\.id), index: index)
        postSession(Self.place(place, idle: idle), wait: !now)
        session = place
    }

    /// POST /api/session's body for a place. An older service refuses idle; the place went as the screen came up.
    private static func place(_ s: EnglishSession, idle: Bool) -> [String: Any] {
        var body: [String: Any] = ["mode": s.mode.rawValue, "ids": s.ids, "index": s.index]
        if idle { body["idle"] = true }
        return body
    }

    /// One after another, so an old round's 「done」 can never land after a new round's place; one waiting its second
    /// is dropped when a later one comes.
    private func postSession(_ body: [String: Any], wait: Bool, after other: Task<Void, Never>? = nil,
                             then: (@MainActor (Data) -> Void)? = nil) {
        sessionGen += 1
        let gen = sessionGen, before = sessionSave, post = context.post
        sessionSave = Task {
            if wait { try? await Task.sleep(for: .seconds(1)) }
            await before?.value
            await other?.value
            guard gen == self.sessionGen || !wait, let data = try? JSONSerialization.data(withJSONObject: body) else { return }
            if let answer = try? await post("/api/session", data) { then?(answer) }
        }
    }

    /// Waits for what's on its way to the Mac (tests).
    func settledSaves() async {
        await saving?.value
        await sessionSave?.value
    }

    #if DEBUG
    /// Screenshots only (EnglishView.demo).
    func demoType(words: Int?) {
        let answer = slots.answer
        for (i, word) in answer.enumerated() where words.map({ i < $0 }) ?? true {
            slots.select(i)
            for c in word { type(c) }
        }
        if let words, answer.indices.contains(words) { slots.select(words) }
    }
    func demoWrong() {
        let i = slots.active
        guard slots.answer.indices.contains(i) else { return }
        for c in slots.answer[i] where !EnglishTyping.isApostrophe(c) { type("z") }
        submit()
    }
    func demoCombo(_ n: Int) { combo = n }
    /// Screenshots: the typing cat taps out the letters of the screen's words again and again, so a frame
    /// catches its keycaps flown out, a lit key and a paw on that key. It types nothing, so the question stays put.
    func demoCatTaps() {
        Task { [weak self] in
            var i = 0
            while i < 200 {
                guard let self else { return }
                let letters = Array(EnglishTyping.words(self.question?.step.text ?? "").joined())
                guard !letters.isEmpty else { return }
                let key = String(letters[i % letters.count])
                i += 1
                keys += 1
                if let paw = catHands.paw(for: key) {
                    catPaw = paw
                    let at = now()
                    catTappedAt = at
                    catKeys = EnglishCat.keycaps(catKeys, adding: key, wrong: false, at: at)
                }
                try? await Task.sleep(for: .milliseconds(300))
            }
        }
    }
    func demoGo(_ n: Int) { show(min(max(0, n), questions.count - 1)) }
    func demoFinish() { finish() }
    #endif

    /// The words as the Mac takes them: English words only, at most 30.
    static func sendable(_ words: Set<String>) -> [String] {
        Array(Set(words.map { $0.lowercased() }).filter { $0.range(of: #"^[a-z0-9][a-z0-9'\-]{0,39}$"#, options: .regularExpression) != nil }
            .sorted().prefix(30))
    }

    /// The source 自由练 is on, for the entry card.
    var sourceTitle: String { packs.first { $0.id == source.value }?.title ?? selectedPack?.title ?? ET.t.sentenceSource }

    private struct SessionAnswer: Decodable {
        let version: Int?; let session: EnglishSession?; let today: EnglishToday?
        enum CodingKeys: String, CodingKey { case version, session, today }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            version = try c.decodeIfPresent(Int.self, forKey: .version)
            // A place kept by an older Heya in a mode this one no longer has (今天的 3 句) reads as none.
            session = try? c.decodeIfPresent(EnglishSession.self, forKey: .session)
            today = try c.decodeIfPresent(EnglishToday.self, forKey: .today)
        }
    }
    private struct Recorded: Decodable { let today: EnglishToday }
}

struct SourceStore: Equatable {
    private static let key = "english.source.v1"
    var value: String {
        didSet { UserDefaults.standard.set(value, forKey: Self.key) }
    }
    init() { value = UserDefaults.standard.string(forKey: Self.key) ?? "" }
}

/// The level last chosen on the entry card, kept on this phone.
struct EnumStore: Equatable {
    private static let key = "english.mode.v1"
    var value: EnglishMode {
        didSet { UserDefaults.standard.set(value.rawValue, forKey: Self.key) }
    }
    init() { value = UserDefaults.standard.string(forKey: Self.key).flatMap(EnglishMode.init(rawValue:)) ?? .word }
}
