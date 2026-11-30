import SwiftUI

/// English's start: free practice at a
/// level — carry on where the last round stopped (here or on the Mac) or start a new one; today's count and streak.
struct EnglishEntry: View {
    let model: EnglishModel
    @Binding var settingsOpen: Bool
    @State private var buildOpen = false
    @State private var storeOpen = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                header
                switch model.phase {
                case .empty: note(ET.t.emptyPractice)
                case .outdated: note(ET.t.outdated)
                case let .failed(why):
                    note(why.message)
                    Button(ET.t.tryAgain) { Task { await model.loadEntry() } }.buttonStyle(OutlineButtonStyle())
                default: EmptyView()
                }
                practiceCard
                EnglishCircleCard(circle: model.circle) // last: a long list of companions doesn't push the practice down
            }
            .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 24)
        }
        .refreshable { await model.loadEntry() }
        .sheet(isPresented: $storeOpen) { EnglishStoreSheet(store: model.store) }
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 4) {
                Text("English").font(.geist(28, .semibold)).foregroundStyle(Palette.inkStrong)
                Text(statLine).font(.geist(13)).foregroundStyle(Palette.ink2).monospacedDigit()
            }
            Spacer()
            Button { settingsOpen = true } label: {
                Image(systemName: "gearshape").font(.system(size: 18)).foregroundStyle(Palette.ink).frame(width: 28, height: 28)
            }
            .hitArea(width: 28, height: 28)
            .accessibilityLabel(ET.t.practiceSettings)
        }
        .padding(.top, 8)
    }

    private var statLine: String {
        guard let today = model.today else { return ET.t.entryDescription }
        return ET.t.entryStats(today.typed, today.seconds / 60, today.streak)
    }

    private var practiceCard: some View {
        card {
            Label(ET.t.freePractice, systemImage: "keyboard").font(.geist(16, .semibold)).foregroundStyle(Palette.inkStrong)
            if model.entryLoaded && model.packs.isEmpty && model.courses.isEmpty {
                Text(ET.t.storeEmpty).font(.geist(14)).foregroundStyle(Palette.ink2)
                Button(ET.t.storeChoose) { storeOpen = true }.buttonStyle(PrimaryButtonStyle())
                if model.build.supported {
                    Button(ET.t.newCourse) { buildOpen = true }.buttonStyle(Wide(primary: false))
                        .sheet(isPresented: $buildOpen) { EnglishBuildSheet(build: model.build) }
                    EnglishBuildJobs(build: model.build)
                }
            } else {
                sourceRow
                EnglishLessonControls(model: model)
                if model.build.supported {
                    Button(ET.t.newCourse) { buildOpen = true }.buttonStyle(Wide(primary: false))
                        .sheet(isPresented: $buildOpen) { EnglishBuildSheet(build: model.build) }
                    EnglishBuildJobs(build: model.build)
                }
                HStack(spacing: 0) {
                    ForEach(EnglishMode.allCases) { mode in
                        let on = model.mode.value == mode
                        Button { model.mode.value = mode } label: {
                            Text(mode.title).font(.geist(14, on ? .semibold : .regular))
                                .foregroundStyle(on ? Palette.inkStrong : Palette.ink2)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .background(on ? Palette.card : .clear, in: RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous))
                                .overlay(RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous).strokeBorder(on ? Palette.line : .clear))
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(on ? .isSelected : [])
                    }
                }
                .padding(3)
                .background(Palette.card2, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
                Text(model.mode.value.line).font(.geist(12.5)).foregroundStyle(Palette.ink2)
                if model.mode.value == .custom { EnglishStageControls(model: model) }
                if let pack = model.selectedPack {
                    Button(ET.t.resume()) { Task { await model.resume() } }.buttonStyle(Wide(primary: true))
                        .disabled(model.lessonOptions.limit(count: pack.count) == nil)
                    Button(ET.t.restart) { Task { await model.restart() } }.buttonStyle(Wide(primary: false))
                        .disabled(model.lessonOptions.limit(count: pack.count) == nil)
                }
            }
        }
    }

    /// Course menu with lesson progress.
    private var sourceRow: some View {
        HStack {
            Text(ET.t.sentenceSource).font(.geist(14)).foregroundStyle(Palette.ink)
            Spacer()
            Menu {
                ForEach(model.courses) { course in
                    Menu(course.title) {
                        ForEach(course.lessons) { lesson in
                            Button(lesson.label) { model.source.value = lesson.pack }
                        }
                    }
                }
                if !model.packs.isEmpty {
                    Menu(ET.t.ownCourses) {
                        ForEach(model.packs) { pack in
                            Button(ET.t.packProgress(pack.title, pack.count > 0 ? pack.position * 100 / pack.count : 0, pack.studied)) { model.source.value = pack.id }
                        }
                    }
                }
                Divider()
                Button(ET.t.storeMore) { storeOpen = true }
            } label: {
                HStack(spacing: 4) {
                    Text(model.sourceTitle).font(.geist(14, .medium)).lineLimit(1)
                    Image(systemName: "chevron.up.chevron.down").font(.system(size: 11, weight: .medium)).accessibilityHidden(true)
                }
                .foregroundStyle(Palette.inkStrong)
                .padding(.horizontal, 10).frame(minHeight: 32)
                .background(Palette.card2, in: RoundedRectangle(cornerRadius: Metrics.controlRadius, style: .continuous))
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .accessibilityLabel(ET.t.sourceLabel(model.sourceTitle))
        }
    }

    private func card(@ViewBuilder _ content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 12, content: content)
            .padding(16).frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.geist(14)).foregroundStyle(Palette.ink2).fixedSize(horizontal: false, vertical: true)
    }
}

/// A full-width button: accent for the thing to do, outlined for the other.
struct Wide: ButtonStyle {
    let primary: Bool
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.geist(15, .semibold))
            .foregroundStyle(primary ? Palette.onAccent : Palette.inkStrong)
            .frame(maxWidth: .infinity, minHeight: 46)
            .background(primary ? Palette.accent : Palette.card, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(primary ? .clear : Palette.buttonLine))
            .opacity(configuration.isPressed ? 0.75 : 1)
    }
}

/// A round done (example.invalid's PracticeCompletionModal): first-try rate, time, streak, the last sentence as the
/// round's line, 再来一组 or 回到开始; scrolls on a small screen.
struct EnglishDone: View {
    let model: EnglishModel

    var body: some View {
        ScrollView {
            if let result = model.result {
                VStack(spacing: 18) {
                    Image(systemName: "checkmark.circle").font(.system(size: 40)).foregroundStyle(Palette.online)
                        .symbolEffect(.bounce, value: result.sentences)
                        .padding(.top, 36)
                    Text(model.lessonDone ? ET.t.lessonDone : ET.t.roundComplete).font(.geist(24, .semibold)).foregroundStyle(Palette.inkStrong)
                    HStack(spacing: 0) {
                        stat("\(result.accuracy)%", ET.t.firstTry)
                        stat(Self.time(result.seconds), ET.t.timeTaken)
                        stat(ET.t.days(result.streak), ET.t.streak)
                    }
                    .padding(.vertical, 14)
                    .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.line))
                    if let quote = result.quote {
                        VStack(alignment: .leading, spacing: 8) {
                            Text(quote.en).font(.geist(17, .medium)).foregroundStyle(Palette.inkStrong) // l10n:content 课程内容
                            Text(quote.zh).font(.geist(14)).foregroundStyle(Palette.ink2) // l10n:content 课程内容
                        }
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(16).frame(maxWidth: .infinity, alignment: .leading)
                        .background(Palette.card2, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
                    }
                    Text(ET.t.resultStats(result.sentences, result.screens, result.firstTry)).font(.geist(13))
                        .foregroundStyle(Palette.ink2).monospacedDigit()
                    if let error = model.saveError {
                        Text(error).font(.geist(13)).foregroundStyle(Palette.danger)
                    }
                    VStack(spacing: 10) {
                        Button(ET.t.anotherRound) { Task { await model.again() } }.buttonStyle(Wide(primary: true))
                        Button(ET.t.backToStart) { Task { await model.home() } }.buttonStyle(Wide(primary: false))
                    }
                    .padding(.top, 6)
                }
                .padding(.horizontal, 20).padding(.bottom, 28)
            }
        }
    }

    private func stat(_ value: String, _ label: String) -> some View {
        VStack(spacing: 4) {
            Text(value).font(.geist(22, .semibold)).foregroundStyle(Palette.inkStrong).monospacedDigit()
            Text(label).font(.geist(12)).foregroundStyle(Palette.ink2)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    static func time(_ seconds: Int) -> String {
        seconds < 60 ? ET.t.seconds(seconds) : "\(seconds / 60):" + String(format: "%02d", seconds % 60)
    }
}

/// The page's settings (example.invalid's 偏好 and 体验), on this phone only.
struct EnglishSettingsSheet: View {
    @Bindable var model: EnglishModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var effectPreview = 0

    var body: some View {
        NavigationStack {
            Form {
                EnglishCircleSettings(circle: model.circle)
                Section(ET.t.read) {
                    Toggle(ET.t.autoRead, isOn: $model.settings.autoRead)
                    Picker(ET.t.speechRate, selection: $model.settings.rate) {
                        Text("1×").tag("1"); Text("0.75×").tag("0.75"); Text("0.5×").tag("0.5")
                    }
                    .pickerStyle(.segmented)
                    Stepper(ET.t.readTimes(model.settings.readTimes), value: $model.settings.readTimes, in: 1...3)
                }
                Section(ET.t.hints) {
                    Picker(ET.t.answerHint, selection: $model.settings.hint) {
                        Text(ET.t.alwaysShow).tag(EnglishSettings.Hint.always)
                        Text(ET.t.hideAfterTyping).tag(EnglishSettings.Hint.untilTyping)
                    }
                    Toggle(ET.t.showIpa, isOn: $model.settings.showIpa)
                    Toggle(ET.t.showMeaning, isOn: $model.settings.showMeaning)
                }
                Section(ET.t.feel) {
                    Picker(ET.t.keyEffect, selection: $model.settings.keyEffect) {
                        ForEach(Array(EnglishKeyEffect.allCases.enumerated()), id: \.element) { index, effect in
                            Text(ET.t.keyEffectNames[index]).tag(effect)
                        }
                    }
                    .onChange(of: model.settings.keyEffect) { effectPreview += 1 }
                    .overlay {
                        GeometryReader { geometry in
                            if !reduceMotion, model.settings.keyEffect != .off {
                                EnglishKeySpark(trigger: effectPreview, intensity: 5,
                                    origin: CGRect(x: geometry.size.width/2, y: geometry.size.height/2, width: 0, height: 0),
                                    effect: model.settings.keyEffect, combo: 20, glyph: "a", preview: true)
                            }
                        }
                        .allowsHitTesting(false)
                    }
                    .modifier(EnglishPowerShake(trigger: effectPreview, enabled: model.settings.keyEffect == .power && !reduceMotion))
                    // Picked, each heard at once (example.invalid's selectSoundPack).
                    Picker(ET.t.keySound, selection: $model.settings.keySound) {
                        ForEach(EnglishSound.keyPacks, id: \.id) { Text($0.name).tag($0.id) }
                    }
                    .onChange(of: model.settings.keySound) { _, pick in
                        model.sound?.load(pick)
                        model.sound?.key("a", sound: pick)
                    }
                    Toggle(ET.t.correctSound, isOn: $model.settings.rewardSound)
                    Picker(ET.t.wrongSound, selection: $model.settings.errorSound) {
                        ForEach(EnglishSound.wrongSounds, id: \.id) { Text($0.name).tag($0.id) }
                    }
                    .onChange(of: model.settings.errorSound) { _, pick in model.sound?.wrong(pick) }
                    Toggle(ET.t.combo, isOn: $model.settings.combo)
                    Toggle(ET.t.confetti, isOn: $model.settings.particles)
                    Toggle(ET.t.shake, isOn: $model.settings.shake)
                    Toggle(ET.t.typingCat, isOn: $model.settings.typingCat)
                }
                Section(ET.t.hardwareKeyboard) {
                    shortcut("⌘ '", ET.t.read); shortcut("⌘ ;", ET.t.toggleAnswer)
                    shortcut("⌘ →", ET.t.nextQuestion); shortcut("⌘ ←", ET.t.previousQuestion); shortcut("esc", ET.t.leaveRound)
                }
            }
            .tint(Palette.accent)
            .font(.geist(15))
            .scrollContentBackground(.hidden)
            .background(Palette.ground)
            .navigationTitle(ET.t.practiceSettings)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(ET.t.ok) { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }

    private func shortcut(_ keys: String, _ what: String) -> some View {
        HStack { Text(what); Spacer(); Text(keys).font(.geistMono(13)).foregroundStyle(Palette.ink2) }
    }
}
