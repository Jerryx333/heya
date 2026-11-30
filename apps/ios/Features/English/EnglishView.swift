import SwiftUI

/// The feature's entry in Heya (App/Features/FeatureRegistry.swift): a tab of its own after Home (「入口不够
/// 明显，在最下面」).
enum EnglishFeature {
    static let feature = HeyaFeature(name: "english", title: "English", icon: "character.book.closed",
                                     detail: ET.t.featureDetail, placement: .tab,
                                     overlay: { AnyView(EnglishHitOverlay(context: $0)) }) { AnyView(EnglishView(context: $0)) }
}

/// Practice English: the entry card, a round, the finished card. A round's screen, top to bottom
///: a bar with ✕, 「第 N/M 句」 and a thin line, the streak and the gear; the Chinese pinned
/// under it; the slots, one per English word, scrolled so the one being typed stays in sight; the toolbar and the
/// page's own keyboard, opaque. The shell puts its tab bar away for the round (FeatureEvent.started).
struct EnglishView: View {
    let context: FeatureContext
    @State private var model: EnglishModel
    @State private var sound = EnglishSound()
    @State private var focused = true
    @State private var settingsOpen = false
    @Environment(\.scenePhase) private var scenePhase

    init(context: FeatureContext) {
        self.context = context
        _model = State(initialValue: EnglishModel(context: context))
    }

    var body: some View {
        Group {
            switch model.phase {
            case .entry, .empty, .failed, .outdated:
                EnglishEntry(model: model, settingsOpen: $settingsOpen)
            case .loading:
                // A round request that never comes back used to trap the page
                // here with no way out: the button (and Esc) go home,
                // which also discards the in-flight round.
                VStack(spacing: 16) {
                    ProgressView()
                    Button(ET.t.backHome) { Task { await model.home() } }
                        .buttonStyle(OutlineButtonStyle())
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            case .typing:
                EnglishPractice(model: model, focused: $focused, settingsOpen: $settingsOpen, send: key)
            case .done:
                EnglishDone(model: model)
            }
        }
        .background(EnglishKeys(focused: $focused, send: { model.click(EnglishModel.sound(of: $0)); key($0) }).frame(width: 1, height: 1).accessibilityHidden(true))
        .background(Palette.ground.ignoresSafeArea())
        .onDisappear { model.circle.hidden(); model.build.hidden() }
        .toolbar(.hidden, for: .navigationBar)
        .sheet(isPresented: $settingsOpen, onDismiss: { focused = true }) { EnglishSettingsSheet(model: model) }
        .onChange(of: context.stage.shown) { _, shown in
            if shown { sound.start(); focused = true; Task { await model.shown() } } else { model.hidden(); sound.stop() }
        }
        .onChange(of: scenePhase) { _, phase in
            // Home, the lock button: the tab hasn't changed, but the page is away all the same.
            guard context.stage.shown else { return }
            if phase != .active { model.hidden(); sound.stop() }
            if phase == .active { sound.start(); Task { await model.shown() } }
        }
        .task {
            model.sound = sound
            sound.load(model.settings.keySound)  // the pack in memory before the first key
            if context.stage.shown { sound.start(); model.circle.shown(); model.build.shown() }
            if !model.entryLoaded { await model.loadEntry() }
            #if DEBUG
            await demo()
            #endif
        }
    }

    /// The keys, on screen or a hardware keyboard: on the slots while typing; space or return on the finished card
    /// starts another round.
    private func key(_ key: EnglishKey) {
        switch model.phase {
        case .typing:
            switch key {
            case let .character(character): model.type(character)
            case .space: model.space()
            case .enter: model.submit()
            case .delete: model.delete()
            case .read: model.read()
            case .hint: model.toggleHint()
            case .skip: model.skip()
            case .back: model.back()
            case .close: Task { await model.close() }
            }
        case .done:
            if key == .space || key == .enter { Task { await model.again() } }
            if key == .close { Task { await model.home() } }
        case .loading:
            if key == .close { Task { await model.home() } } // Esc out of a stuck 读取中…
        default: break
        }
    }

    #if DEBUG
    /// Screenshots (`-HeyaEnglishDemo "word|@|@2|x"`): a level starts a round, "@" types the
    /// screen right and waits for the next, "@N" the first N words, "x" a wrong word, "combo=N" sets the streak,
    /// "go=N" jumps to screen N, "done" ends the round, "settings" opens the settings, "cat" makes the typing cat
    /// tap along.
    private func demo() async {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: "-HeyaEnglishDemo"), args.indices.contains(i + 1) else { return }
        // The page says it's shown as it comes in, and a round still loading then goes home: let that land
        // before the demo starts one, or the round is dropped and the screenshot shows the entry card.
        for _ in 0..<20 where !context.stage.shown { try? await Task.sleep(for: .milliseconds(50)) }
        try? await Task.sleep(for: .milliseconds(300))
        model.settings.autoRead = false
        for piece in args[i + 1].split(separator: "|").map(String.init) {
            if let mode = EnglishMode(rawValue: piece) {
                await model.start(mode)
            } else if piece == "@" {
                let turn = model.turn
                model.demoType(words: nil)
                for _ in 0..<40 where model.turn == turn && model.phase == .typing { try? await Task.sleep(for: .milliseconds(100)) }
            } else if piece.hasPrefix("@"), let n = Int(piece.dropFirst()) {
                model.demoType(words: n)
            } else if piece == "x" {
                model.demoWrong()
            } else if piece.hasPrefix("combo="), let n = Int(piece.dropFirst(6)) {
                model.demoCombo(n)
            } else if piece.hasPrefix("go="), let n = Int(piece.dropFirst(3)) {
                model.demoGo(n)
            } else if piece == "done" {
                model.demoFinish()
            } else if piece == "cat" {
                model.demoCatTaps()  // the typing cat taps along, so a screenshot catches a paw
            } else if piece == "settings" {
                settingsOpen = true
            } else if piece == "explain" || piece == "explained" {
                UserDefaults.standard.set(piece == "explained", forKey: EnglishSplitHelp.key)
            } else if piece == "nohint" {
                model.toggleHint()
            }
            try? await Task.sleep(for: .milliseconds(150))
        }
    }
    #endif
}

/// A round's screen.
struct EnglishPractice: View {
    let model: EnglishModel
    @Binding var focused: Bool
    @Binding var settingsOpen: Bool
    let send: (EnglishKey) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The card saying how a sentence is cut into steps, once ever.
    @AppStorage(EnglishSplitHelp.key) private var explained = false

    var body: some View {
        VStack(spacing: 0) {
            VStack(spacing: 0) {
                top
                if let question = model.question {
                    prompt(question)
                    ScrollViewReader { proxy in
                        ScrollView {
                            EnglishSlotsView(model: model, question: question) { model.select($0); focused = true }
                                .padding(.horizontal, 18).padding(.top, 30).padding(.bottom, 24)
                        }
                        .scrollIndicators(.hidden)
                        .onChange(of: model.slots.active, initial: true) { _, active in
                            withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(active, anchor: UnitPoint(x: 0.5, y: 0.6)) }
                        }
                    }
                    .overlay { if model.settings.particles, !reduceMotion { EnglishSparks(trigger: model.rights, big: question.last) } }
                    .overlay(alignment: .bottom) { notes }
                }
            }
            .overlayPreferenceValue(EnglishSparkOrigins.self) { anchors in
                GeometryReader { geometry in
                    if model.settings.keyEffect != .off, !reduceMotion, model.onScreen {
                        EnglishKeySpark(trigger: model.sparkKeys, intensity: model.sparkIntensity,
                                        origin: anchors[model.sparkSlot].map { geometry[$0] },
                                        effect: model.settings.keyEffect, combo: model.sparkCombo, glyph: model.sparkGlyph,
                                        line: englishSparkLine(anchors.filter { model.slots.inputs.indices.contains($0.key) && !model.slots.inputs[$0.key].isEmpty }.mapValues { geometry[$0] }, slot: model.sparkSlot))
                            .id(model.turn)
                    }
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
            .clipped() // 工具栏和键盘都在此区域之外。
            // 打字小猫  keeps a lane of its own above the keyboard: the slots give it up, so it covers no word,
            // no key and no tool, and it takes no tap.
            if model.settings.typingCat { EnglishCatLane(model: model) }
            EnglishKeyboard(reading: model.voice.reading, hintShown: model.hintShown, canGoBack: model.index > 0, send: send, press: model.click)
        }
        .modifier(EnglishPowerShake(trigger: model.sparkKeys, enabled: model.settings.keyEffect == .power && !reduceMotion && model.onScreen))
        .ignoresSafeArea(.container, edges: .bottom)  // the keyboard to the screen's foot, its own room left there
        .sensoryFeedback(.impact(weight: .light, intensity: 0.45), trigger: model.keys)
        .sensoryFeedback(.error, trigger: model.wrongs)
        .sensoryFeedback(.success, trigger: model.rights)
    }

    /// ✕, 「第 N/M 句」 and a thin line, no percent (标注 5); the streak beside the gear (标注 3).
    private var top: some View {
        HStack(spacing: 12) {
            Button { Task { await model.close() } } label: {
                Image(systemName: "xmark").font(.system(size: 16, weight: .semibold)).foregroundStyle(Palette.ink)
                    .frame(width: 28, height: 28)
            }
            .hitArea(width: 28, height: 28)
            .accessibilityLabel(ET.t.leaveRound)
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    Text(ET.t.sentenceProgress(model.sentenceNumber, model.sentenceCount)).font(.geist(14, .medium))
                        .foregroundStyle(Palette.inkStrong)
                    if let q = model.question {  // 1/1 too
                        Text("· " + ET.t.stepProgress(q.position, q.count)).font(.geist(13)).foregroundStyle(Palette.ink2)
                    }
                }
                .monospacedDigit().lineLimit(1).minimumScaleFactor(0.8)
                // One part per sentence, so the bar says the same as 第 N/M 句; the part being typed fills by its steps.
                HStack(spacing: 3) {
                    ForEach(Array(model.fills.enumerated()), id: \.offset) { _, fill in
                        GeometryReader { geo in
                            ZStack(alignment: .leading) {
                                Capsule().fill(Palette.line)
                                Capsule().fill(Palette.accent).frame(width: geo.size.width * fill)
                            }
                        }
                    }
                }
                .frame(height: 3)
                .animation(.easeOut(duration: 0.3), value: model.fills)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(topLabel)
            Spacer(minLength: 8)
            if model.settings.combo, model.combo >= 2 {
                EnglishComboBadge(count: model.combo, still: reduceMotion).transition(.scale.combined(with: .opacity))
            }
            Button { settingsOpen = true } label: {
                Image(systemName: "gearshape").font(.system(size: 17)).foregroundStyle(Palette.ink)
                    .frame(width: 28, height: 28)
            }
            .hitArea(width: 28, height: 28)
            .accessibilityLabel(ET.t.practiceSettings)
        }
        .animation(.easeOut(duration: 0.2), value: model.combo >= 2)
        .padding(.horizontal, 8).frame(height: 52)
        .overlay(alignment: .top) { EnglishGainNote(circle: model.circle).padding(.top, 6) }
    }

    private var topLabel: String {
        guard let q = model.question else { return ET.t.sentenceAccessibility(model.sentenceNumber, model.sentenceCount) }
        let now = model.boxes.first { $0.state == .current }?.name ?? EnglishStepBox(kind: q.boxKind, state: .done).name
        return ET.t.stepAccessibility(model.sentenceNumber, model.sentenceCount, q.position, q.count, now)
    }

    /// The Chinese, pinned: never scrolled away, smaller when long (标注 9). A word or phrase large in the middle; the
    /// whole sentence a size down, from the left, its lines balanced (标注 4).
    private func prompt(_ question: EnglishQuestion) -> some View {
        let sentence = question.sentenceStep
        let long = question.step.zh.count > 34
        let size: CGFloat = sentence ? (long ? 17 : 19) : (question.step.zh.count > 14 ? 21 : 25)
        return VStack(alignment: sentence ? .leading : .center, spacing: 6) {
            BalancedWidth(centered: !sentence) {
                Text(question.step.zh) // l10n:content 课程内容
                    .font(.geist(size, sentence ? .medium : .semibold)).foregroundStyle(Palette.inkStrong)
                    .multilineTextAlignment(sentence ? .leading : .center)
                    .lineSpacing(3)
                    .lineLimit(5)
                    .minimumScaleFactor(0.7)  // longer than five lines at this size: smaller, never cut
                    .frame(maxWidth: .infinity, alignment: sentence ? .leading : .center)
            }
            if !explained, model.boxes.contains(where: { $0.kind == .word || $0.kind == .phrase }) {
                EnglishSplitHelp { explained = true }.padding(.top, 6)
            }
        }
        .frame(maxWidth: .infinity, alignment: sentence ? .leading : .center)
        .padding(.horizontal, 20).padding(.top, 6).padding(.bottom, 10)
        .background(Palette.ground)
        .overlay(alignment: .bottom) { Rectangle().fill(Palette.line).frame(height: 1 / UIScreen.main.scale) }
    }

    @ViewBuilder private var notes: some View {
        if let error = model.saveError {
            Text(error).font(.geist(12)).foregroundStyle(Palette.danger).padding(8)
        } else if model.voice.unavailable {
            Text(ET.t.voiceUnavailable).font(.geist(12)).foregroundStyle(Palette.ink2).padding(8)
        }
    }
}

/// How a sentence is cut, said once on the first round that cuts one; 知道了 puts it away for good.
struct EnglishSplitHelp: View {
    static let key = "english.splitExplained"
    let done: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Text(ET.t.splitHelp).font(.geist(13)).foregroundStyle(Palette.ink).lineSpacing(2)
                .frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
            Button(ET.t.splitHelpOK, action: done).font(.geist(13, .semibold)).foregroundStyle(Palette.accentInk)
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .background(Palette.card2, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}

/// The slots of one screen: English in plain Geist, about six or seven words a line (标注 8), a sentence's lines far
/// enough apart that the IPA over a word on the next line keeps off the line above (「行与行离得太近了，导致
/// 后面行的音标贴到前一行了」), and no further: 22 points, the IPA brought down to its own word (34 was 「会不会拉的
/// 太开了」). Each word's answer over its slot (example.invalid's hint, on by default;  moved it out of the slot), the IPA
/// over the slot being typed, the word's Chinese small under it only on word and phrase steps (`EnglishSlot`).
struct EnglishSlotsView: View {
    let model: EnglishModel
    let question: EnglishQuestion
    let select: (Int) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let sentence = question.sentenceStep
        WordFlow(spacing: sentence ? 10 : 16, lineSpacing: sentence ? 22 : 34, centered: !sentence) {
            ForEach(Array(model.slots.answer.indices), id: \.self) { i in
                EnglishSlot(model: model, question: question, index: i)
                    .id(i)
                    .onTapGesture { select(i) }
            }
        }
        .id(model.turn)  // a new screen's slots are new views: none keeps the last screen's index
        .modifier(EnglishShake(model.settings.shake && !reduceMotion ? model.wrongs : 0))
        .animation(.linear(duration: 0.35), value: model.wrongs)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(ET.t.answerWords(model.slots.answer.count))
    }
}

/// One word's slot, laid as example.invalid's: the answer small and
/// bold over the slot when hints are on — not ghosted in it, so what's typed is never mixed up with the hint (
///) — the IPA over that on the slot being typed, the slot holding only what's typed, bold,
/// with a blinking caret after it; a little spray of sparks at each key; once the screen is right, every word green
/// with a bounce. Checked as example.invalid does, the whole screen at once: a wrong word red; from the third
/// failed check its letters compared, the wrong ones struck through, and the right spelling under it in green.
struct EnglishSlot: View {
    let model: EnglishModel
    let question: EnglishQuestion
    let index: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if model.slots.answer.indices.contains(index) { slot } // a slot of the screen just left, for its last frame
    }

    private var slot: some View {
        let slots = model.slots, i = index
        let shown = question.shown.indices.contains(i) ? question.shown[i] : slots.answer[i]
        let answer = slots.answer[i], typed = slots.inputs[i]
        // Right or not shows only once the screen is checked: until then a full word looks like any other.
        let wrong = slots.wrong.contains(i), right = model.settled
        let active = i == slots.active && !model.settled
        let sentence = question.sentenceStep
        let size: CGFloat = sentence ? 22 : 28
        let token = question.token(i)
        let line = wrong ? Palette.danger : right ? Palette.online : active ? Palette.accent : Palette.ink3  // ink3: a shape, seen at 3:1 (标注 6's 线色 was all but gone)
        let ipa = model.settings.showIpa ? token?.ipa.flatMap { $0.isEmpty ? nil : $0 } : nil
        return VStack(spacing: 2) {
            // example.invalid's hint layer, over every slot while hints are on: the IPA, then the word.
            VStack(spacing: 1) {
                if model.settings.showIpa, question.hasIpa {
                    Text(verbatim: ipa.map { "/\($0)/" } ?? " ").font(.geist(10.5)).foregroundStyle(Palette.ink3).fixedSize() // l10n:content 课程内容
                }
                Text(shown).font(.geist(sentence ? 12.5 : 14, .semibold)).foregroundStyle(Palette.ink2).fixedSize() // l10n:content 课程内容
            }
            .opacity(model.hintShown ? 1 : 0)
            .animation(.easeOut(duration: 0.3), value: model.hintShown)
            ZStack(alignment: .bottomLeading) {
                Text(shown).font(.geist(size, .semibold)).hidden()
                HStack(alignment: .lastTextBaseline, spacing: 1) {
                    word(shown: shown, typed: typed, wrong: wrong, right: right, size: size)
                    if active { EnglishCaret(height: size * 0.95, blinks: model.onScreen && !reduceMotion) }
                }
                .anchorPreference(key: EnglishSparkOrigins.self, value: .bounds) { [i: $0] }
            }
            .overlay(alignment: .bottomTrailing) {
                // The sentence's punctuation right after the word, past its line; not typed.
                if let punct = token?.punct, !punct.isEmpty {
                    Text(verbatim: punct).font(.geist(size, .semibold)).foregroundStyle(Palette.ink2).fixedSize()
                        .alignmentGuide(.trailing) { $0[.leading] }
                }
            }
            .padding(.bottom, 4)
            .overlay(alignment: .bottom) {
                Rectangle().fill(line).frame(height: active ? 2.5 : 1.5)
            }
            .overlay(alignment: .bottom) {
                if wrong, slots.showsAnswer {  // example.invalid: the right spelling only from the third failed check
                    Text(shown).font(.geist(13, .semibold)).foregroundStyle(Palette.online)
                        .padding(.horizontal, 3).background(Palette.online.opacity(0.12), in: .rect(cornerRadius: 3))
                        .fixedSize().offset(y: 21)
                } else if active, !sentence, model.settings.showMeaning, let zh = token?.zh, !zh.isEmpty {
                    Text(zh).font(.geist(12.5)).foregroundStyle(Palette.ink2).fixedSize().offset(y: 19)
                }
            }

            .keyframeAnimator(initialValue: 1.0, trigger: model.rights) { content, scale in
                content.scaleEffect(reduceMotion ? 1 : scale, anchor: .bottom)
            } keyframes: { _ in
                CubicKeyframe(1.3, duration: 0.18)
                SpringKeyframe(1, duration: 0.3, spring: .bouncy)
            }
        }
        .fixedSize()
        .padding(.trailing, max(0, CGFloat(token?.punct?.count ?? 0) * size * 0.55 - 6))  // room for a wide one; a comma fits the gap
        .hitArea(width: 44, height: 28)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(wrong ? ET.t.wordWrong(i + 1, typed, slots.showsAnswer ? shown : nil)
                            : right ? ET.t.wordRight(i + 1, shown) : ET.t.wordLetters(i + 1, answer.count))
        .accessibilityAddTraits(active ? .isSelected : [])
    }

    /// What's in the slot: only what's typed, bold; once the screen is right, the word as written in green (example.invalid
    /// 全对变绿); a wrong word red, compared letter by letter from the third failed check.
    private func word(shown: String, typed: String, wrong: Bool, right: Bool, size: CGFloat) -> Text {
        let font = Font.geist(size, .semibold)
        if right { return Text(shown).font(font).foregroundColor(Palette.online) }
        if wrong {
            guard model.slots.showsAnswer else { return Text(typed).font(font).foregroundColor(Palette.danger) }
            // From the third failed check, letter by letter: those in the right place grey, the rest struck in red.
            let answer = Array(EnglishTyping.comparisonAnswer(typed, model.slots.answer[index]))
            return typed.enumerated().reduce(Text("")) { line, pair in
                let ok = answer.indices.contains(pair.offset) && answer[pair.offset] == pair.element
                let letter = Text(String(pair.element)).font(font)
                return Text("\(line)\(ok ? letter.foregroundColor(Palette.ink2) : letter.strikethrough().foregroundColor(Palette.danger))") // l10n:content 课程内容
            }
        }
        return Text(typed).font(font).foregroundColor(Palette.inkStrong)
    }
}

/// The caret in the slot being typed: the accent, blinking as a text field's does; steady with Reduce Motion, and still
/// while the page is away, so nothing ticks behind another tab.
struct EnglishCaret: View {
    let height: CGFloat
    var blinks = true
    @State private var on = true

    var body: some View {
        RoundedRectangle(cornerRadius: 1).fill(Palette.accent).frame(width: 2, height: height)
            .opacity(on ? 1 : 0)
            .padding(.bottom, -2)
            .task(id: blinks) {
                on = true
                while blinks, !Task.isCancelled {
                    try? await Task.sleep(for: .milliseconds(530))
                    if !Task.isCancelled { on.toggle() }
                }
            }
            .accessibilityHidden(true)
    }
}

/// Words left to right, wrapping to the next line.
struct WordFlow: Layout {
    var spacing: CGFloat
    var lineSpacing: CGFloat? = nil
    /// Each row in the middle of the width.
    var centered = false

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(proposal.width ?? .infinity, subviews)
        return CGSize(width: proposal.width ?? rows.map(\.width).max() ?? 0, height: rows.last.map { $0.y + $0.height } ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for row in arrange(bounds.width, subviews) {
            let inset = centered ? max(0, (bounds.width - row.width) / 2) : 0
            for (index, x) in row.items {
                subviews[index].place(at: CGPoint(x: bounds.minX + inset + x, y: bounds.minY + row.y), proposal: .unspecified)
            }
        }
    }

    private struct Row { var items: [(Int, CGFloat)] = []; var width: CGFloat = 0; var height: CGFloat = 0; var y: CGFloat = 0 }

    private func arrange(_ width: CGFloat, _ subviews: Subviews) -> [Row] {
        var rows = [Row()]
        for (index, view) in subviews.enumerated() {
            let size = view.sizeThatFits(.unspecified)
            if !rows[rows.count - 1].items.isEmpty && rows[rows.count - 1].width + spacing + size.width > width {
                let last = rows[rows.count - 1]
                rows.append(Row(y: last.y + last.height + (lineSpacing ?? spacing)))
            }
            let x = rows[rows.count - 1].items.isEmpty ? 0 : rows[rows.count - 1].width + spacing
            rows[rows.count - 1].items.append((index, x))
            rows[rows.count - 1].width = x + size.width
            rows[rows.count - 1].height = max(rows[rows.count - 1].height, size.height)
        }
        return rows
    }
}
