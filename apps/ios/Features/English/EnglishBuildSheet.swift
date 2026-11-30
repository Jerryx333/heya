import SwiftUI

struct EnglishBuildSheet: View {
    @Bindable var build: EnglishBuild
    @Environment(\.dismiss) private var dismiss
    @FocusState private var inputFocused: Bool
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if build.supported {
                        VStack(alignment: .leading, spacing: 12) {
                            Text(ET.t.pasteEnglish).font(.geist(15, .medium))
                            TextEditor(text: $build.text)
                                .font(.geist(15)).frame(minHeight: 130).focused($inputFocused)
                                .scrollContentBackground(.hidden).padding(8)
                                .background(Palette.card2, in: .rect(cornerRadius: Metrics.controlRadius))
                                .accessibilityLabel(ET.t.pasteEnglish)
                            Text(ET.t.sceneHint).font(.geist(13)).foregroundStyle(Palette.ink2)
                            TextField(ET.t.sceneExample, text: $build.scene)
                                .font(.geist(15)).focused($inputFocused).padding(12)
                                .background(Palette.card2, in: .rect(cornerRadius: Metrics.controlRadius))
                                .accessibilityLabel(ET.t.writeScene)
                            if !build.usesText {
                                Stepper(ET.t.sentenceCount(build.count), value: $build.count, in: 8...12).font(.geist(15))
                            }
                            if build.bothFilled {
                                Text(ET.t.oneInput).font(.geist(13)).foregroundStyle(Palette.danger)
                            }
                            Button {
                                inputFocused = false
                                Task { await build.submit() }
                            } label: {
                                if build.saving { ProgressView().accessibilityLabel(ET.t.submitting) } else { Text(ET.t.generate) }
                            }
                            .buttonStyle(Wide(primary: true)).disabled(build.saving || build.bothFilled)
                        }
                        .padding(16).background(Palette.card, in: .rect(cornerRadius: Metrics.boxRadius))
                        EnglishBuildJobs(build: build)
                    } else {
                        Text(ET.t.buildUnsupported).font(.geist(15)).foregroundStyle(Palette.ink2)
                    }
                }
                .foregroundStyle(Palette.ink).padding(18)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Palette.ground).tint(Palette.accent)
            .navigationTitle(ET.t.newCourse).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(ET.t.close) { dismiss() }.font(.geist(15)) } }
        }
    }
}

struct EnglishBuildJobs: View {
    let build: EnglishBuild
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let error = build.error {
                Text(error).font(.geist(13)).foregroundStyle(Palette.danger)
                Button(ET.t.retry) { Task { await build.retryLast() } }.buttonStyle(Wide(primary: false)).disabled(build.saving)
            }
            if let error = build.pollError { Text(error).font(.geist(13)).foregroundStyle(Palette.ink2) }
            ForEach(build.jobs) { job in
                VStack(alignment: .leading, spacing: 6) {
                    if job.state != "done", !job.title.isEmpty {
                        Text(job.title).font(.geist(14, .medium)).foregroundStyle(Palette.inkStrong)
                    }
                    Text(job.progress).font(.geist(13)).foregroundStyle(Palette.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                    if job.state == "failed" {
                        Button(ET.t.retry) { Task { await build.retry(job.id) } }
                            .buttonStyle(Wide(primary: false)).disabled(build.saving)
                    }
                }
            }
        }
    }
}
