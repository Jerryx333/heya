import SwiftUI

struct EnglishLessonControls: View {
    let model: EnglishModel
    var body: some View {
        Picker(ET.t.roundSize, selection: Binding(get: { model.lessonOptions.size }, set: { model.lessonOptions.size = $0 })) {
            ForEach(["5", "10", "20"], id: \.self) { Text($0).tag($0) }
            Text(ET.t.wholeLesson).tag("all")
            Text(ET.t.customMode).tag("custom")
        }
        .tint(Palette.inkStrong)
        if model.lessonOptions.size == "custom" {
            TextField(ET.t.customSizeHelp, text: Binding(get: { model.lessonOptions.custom }, set: { model.lessonOptions.custom = $0 }))
                .keyboardType(.numberPad).textFieldStyle(.roundedBorder)
            if model.lessonOptions.limit(count: model.selectedPack?.count ?? 0) == nil {
                Text(ET.t.customSizeHelp).font(.geist(13)).foregroundStyle(Palette.danger)
            }
        }
    }
}

struct EnglishStageControls: View {
    let model: EnglishModel
    private func stage(_ path: WritableKeyPath<EnglishStages, Bool>) -> Binding<Bool> {
        Binding(get: { model.lessonOptions.stages[keyPath: path] }, set: { value in
            var stages = model.lessonOptions.stages
            stages[keyPath: path] = value
            if stages.word || stages.phrase || stages.sentence { model.lessonOptions.stages = stages }
        })
    }
    var body: some View {
        Toggle(ET.t.stageWord, isOn: stage(\.word))
        Toggle(ET.t.stagePhrase, isOn: stage(\.phrase))
        Toggle(ET.t.stageSentence, isOn: stage(\.sentence))
    }
}
