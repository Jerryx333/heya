import SwiftUI

/// The daily review's to-dos, as the Mac's To-do page: grouped by where they were noted, open first; a row opens
/// its detail, and Done closes it with a note. Nothing is added, edited or deleted here.
struct TodoView: View {
    let model: ReviewModel
    @State private var expanded: Set<Int> = []
    @State private var closing: TodoItem?
    @State private var note: String?

    static var defaultNote: String { L.review.defaultNote }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if let message = model.message {
                    Text(verbatim: message).font(.geist(14)).foregroundStyle(Palette.danger).padding(.bottom, 8)
                }
                if model.todos.isEmpty {
                    Text(model.ready ? L.review.nothingOpen : L.common.loading).font(.geist(15)).foregroundStyle(Palette.ink2)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 8)
                }
                ForEach(TodoGroups.make(model.todos), id: \.name) { group in
                    Text(verbatim: group.name).font(.geist(13, .semibold)).foregroundStyle(Palette.ink2)
                        .padding(.leading, 4).padding(.top, 16).padding(.bottom, 6)
                        .accessibilityAddTraits(.isHeader)
                    NavGroup {
                        ForEach(group.items) { item in row(item) }
                    }
                }
            }
            .padding(.horizontal, 16).padding(.bottom, 24)
        }
        .background(Palette.ground.ignoresSafeArea())
        .navigationTitle(L.home.todo).navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .refreshable { await model.loadTodos() }
        .task { await model.loadTodos() }
        .sheet(item: $closing) { item in
            TodoDoneSheet(item: item, note: Binding(get: { note ?? Self.defaultNote }, set: { note = $0 }), busy: model.closing.contains(item.id)) {
                Task {
                    let text = (note ?? Self.defaultNote).trimmingCharacters(in: .whitespacesAndNewlines)
                    if await model.close(item, note: text.isEmpty ? Self.defaultNote : text) { closing = nil }
                }
            } cancel: { closing = nil }
        }
    }

    private func row(_ item: TodoItem) -> some View {
        let open = expanded.contains(item.id)
        let firstLine = item.detail.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        return VStack(alignment: .leading, spacing: 8) {
            Button {
                if open { expanded.remove(item.id) } else { expanded.insert(item.id) }
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Image(systemName: item.isOpen ? "circle" : "checkmark.circle.fill")
                        .font(.geist(15)).foregroundStyle(item.isOpen ? Palette.ink2 : Palette.ink3)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(verbatim: item.title).font(.geist(15.5, item.isOpen ? .medium : .regular))
                            .foregroundStyle(item.isOpen ? Palette.ink : Palette.ink3)
                            .strikethrough(!item.isOpen, color: Palette.ink3)
                        if !open, !firstLine.isEmpty {
                            Text(verbatim: firstLine).font(.geist(13)).foregroundStyle(Palette.ink2).lineLimit(1)
                        }
                        if !item.isOpen, let closeNote = item.closeNote, !closeNote.isEmpty {
                            Text(verbatim: L.review.doneNote(closeNote)).font(.geist(12)).foregroundStyle(Palette.ink3).lineLimit(2)
                        }
                    }
                    Spacer(minLength: 4)
                    Image(systemName: open ? "chevron.up" : "chevron.down").font(.geist(11)).foregroundStyle(Palette.ink3)
                        .accessibilityHidden(true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(open ? L.review.hideDetail : L.review.showDetail)
            if open {
                VStack(alignment: .leading, spacing: 8) {
                    if !item.detail.isEmpty {
                        Text(verbatim: item.detail).font(.geist(14)).foregroundStyle(Palette.ink).textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let origin = item.origin, !origin.isEmpty {
                        Text(verbatim: origin).font(.geist(11.5)).foregroundStyle(Palette.ink3)
                    }
                    if item.isOpen {
                        Button(L.review.doneAction) { note = nil; closing = item }
                            .buttonStyle(CardButtonStyle(compact: true))
                            .disabled(model.closing.contains(item.id))
                    }
                }
                .padding(.leading, 27)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
    }
}

/// Done asks for a note, as the Mac's; the default says the owner marked it in the App.
private struct TodoDoneSheet: View {
    let item: TodoItem
    @Binding var note: String
    let busy: Bool
    let done: () -> Void
    let cancel: () -> Void
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(L.review.markDone).font(.geist(19, .semibold)).foregroundStyle(Palette.inkStrong)
            Text(verbatim: item.title).font(.geist(14)).foregroundStyle(Palette.ink2).lineLimit(2)
            VStack(alignment: .leading, spacing: 6) {
                Text(L.review.note).font(.geist(13, .semibold)).foregroundStyle(Palette.ink2)
                TextField(L.review.whyDone, text: $note, axis: .vertical)
                    .font(.geist(16)).foregroundStyle(Palette.ink).lineLimit(2...5)
                    .focused($focused)
                    .padding(12)
                    .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(focused ? Palette.accentLine : Palette.line, lineWidth: 1))
            }
            HStack(spacing: 10) {
                Button(action: cancel) {
                    Text(L.common.cancel).font(.geist(16, .medium)).foregroundStyle(Palette.ink)
                        .frame(maxWidth: .infinity, minHeight: 48)
                        .background(Palette.card2, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
                }.buttonStyle(PressStyle())
                Button(action: done) {
                    Group { if busy { ProgressView().tint(Palette.onAccent) } else { Text(L.common.done) } }
                        .font(.geist(16, .semibold)).foregroundStyle(Palette.onAccent)
                        .frame(maxWidth: .infinity, minHeight: 48)
                        .background(Palette.accent, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
                }.buttonStyle(PressStyle()).disabled(busy)
            }
        }
        .padding(.horizontal, 20).padding(.top, 24).padding(.bottom, 12)
        .presentationDetents([.height(330), .large])
        .presentationDragIndicator(.visible)
        .panelGround()
    }
}

/// research-use's reports, newest first, with a find field that narrows the list on the phone (every word against
/// title, question and slug); New research starts a task on one question, as on the Mac.
struct ResearchListView: View {
    let model: ReviewModel
    @Binding var path: [HomeRoute]
    @State private var find = ""
    @State private var asking = false
    @State private var question = ""

    var body: some View {
        let shown = Self.filter(model.reports, find)
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let message = model.researchMessage {
                    Text(verbatim: message).font(.geist(14)).foregroundStyle(Palette.danger)
                }
                ResearchNotes(model: model)
                if let task = model.researchTask {
                    Button { path.append(.task(task)) } label: {
                        HStack(spacing: 8) {
                            Text(verbatim: L.review.researching(task))
                                .font(.geist(13.5)).foregroundStyle(Palette.ink).multilineTextAlignment(.leading)
                            Spacer(minLength: 4)
                            Image(systemName: "chevron.right").font(.geist(12)).foregroundStyle(Palette.ink3).accessibilityHidden(true)
                        }
                        .padding(12)
                        .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.accentLine, lineWidth: 1))
                    }
                    .buttonStyle(PressStyle())
                    .accessibilityHint(L.newTask.opensTask)
                }
                if !model.reports.isEmpty {
                    let published = model.reports.filter(\.isPublished).count
                    Text(verbatim: L.review.reportCounts(model.reports.count, published))
                        .font(.geist(13)).foregroundStyle(Palette.ink2).padding(.leading, 4)
                }
                NavGroup {
                    if shown.isEmpty {
                        Text(model.reports.isEmpty ? (model.researchMessage == nil ? L.common.loading : L.review.noReports) : L.review.nothingMatches)
                            .font(.geist(15)).foregroundStyle(Palette.ink2)
                            .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading).padding(.horizontal, 14)
                    }
                    ForEach(shown) { report in
                        Button { path.append(.report(report)) } label: { ResearchRow(report: report) }
                            .buttonStyle(RowButtonStyle())
                    }
                }
            }
            .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 24)
        }
        .searchable(text: $find, placement: .navigationBarDrawer(displayMode: .always), prompt: L.review.find)
        .background(Palette.ground.ignoresSafeArea())
        .navigationTitle(L.home.research).navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { model.researchError = nil; asking = true } label: { Image(systemName: "plus") }
                    .foregroundStyle(Palette.ink)
                    .accessibilityLabel(L.review.newResearch)
            }
        }
        .refreshable { await model.loadReports() }
        .task { await model.loadReports() }
        .sheet(isPresented: $asking) {
            NewResearchSheet(question: $question, busy: model.researchBusy != nil, error: model.researchError) {
                Task {
                    if await model.startResearch(question.trimmingCharacters(in: .whitespacesAndNewlines)) {
                        question = ""
                        asking = false
                    }
                }
            } cancel: { asking = false }
        }
    }

    static func filter(_ reports: [ResearchReport], _ find: String) -> [ResearchReport] {
        let words = find.lowercased().split(whereSeparator: \.isWhitespace)
        guard !words.isEmpty else { return reports }
        return reports.filter { report in
            let text = (report.title + " " + report.question + " " + report.slug).lowercased()
            return words.allSatisfy { text.contains($0) }
        }
    }
}

private struct ResearchRow: View {
    let report: ResearchReport

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(verbatim: report.title).font(.geist(15.5, .medium)).foregroundStyle(Palette.ink)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 4)
                Image(systemName: "chevron.right").font(.geist(12)).foregroundStyle(Palette.ink3).accessibilityHidden(true)
            }
            HStack(spacing: 8) {
                Pill(text: report.isPublished ? L.review.published : L.review.draft, accent: !report.isPublished)
                Text(verbatim: report.isPublished ? report.published : report.created).font(.geist(12)).foregroundStyle(Palette.ink2)
            }
            if let line = report.question.split(whereSeparator: \.isNewline).first, !line.isEmpty {
                Text(verbatim: String(line)).font(.geist(13)).foregroundStyle(Palette.ink2).lineLimit(2)
                    .multilineTextAlignment(.leading)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One report: what the list had, then its body as Markdown; Open on site for a published one. Edit, Publish or
/// Unpublish and Delete as on the Mac, each asking first where the Mac does.
struct ResearchReportView: View {
    let model: ReviewModel
    let report: ResearchReport
    @State private var full: ResearchReport?
    @State private var failed: DeferredText?
    @State private var editing = false
    @State private var confirm: ResearchAction?
    @Environment(\.openURL) private var openURL
    @Environment(\.dismiss) private var dismiss

    /// The list as read last has its state, dates and address; the body comes from reading it alone.
    private var shown: ResearchReport { model.reports.first { $0.slug == report.slug } ?? full ?? report }

    var body: some View {
        let shown = shown
        let busy = model.researchBusy != nil
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(verbatim: shown.title).font(.geist(22, .semibold)).foregroundStyle(Palette.inkStrong)
                HStack(spacing: 8) {
                    Pill(text: shown.isPublished ? L.review.published : L.review.draft, accent: !shown.isPublished)
                    Text(verbatim: shown.isPublished ? shown.published : shown.created).font(.geist(12.5)).foregroundStyle(Palette.ink2)
                }
                HStack(spacing: 8) {
                    Button(L.common.edit) { model.researchNote = nil; model.researchError = nil; editing = true }
                        .disabled(busy || full?.body == nil)
                    Button(shown.isPublished ? L.review.unpublish : L.review.publish) { confirm = shown.isPublished ? .unpublish : .publish }
                        .disabled(busy || full == nil)
                    Spacer(minLength: 0)
                    Button(L.common.delete) { confirm = .delete }.disabled(busy)
                }
                .buttonStyle(CardButtonStyle(compact: true))
                ResearchNotes(model: model)
                if !shown.question.isEmpty {
                    Text(verbatim: shown.question).font(.geist(14)).foregroundStyle(Palette.ink2)
                        .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                        .background(Palette.card2, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
                }
                if let body = full?.body {
                    MarkdownText(source: body)
                } else if let failed {
                    Text(verbatim: failed.value).font(.geist(14)).foregroundStyle(Palette.danger)
                } else {
                    Spinner().frame(maxWidth: .infinity).padding(.vertical, 30)
                }
            }
            .padding(.horizontal, 18).padding(.vertical, 14)
        }
        .background(Palette.ground.ignoresSafeArea())
        .navigationTitle("").navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
            if shown.isPublished, let url = URL(string: shown.url), !shown.url.isEmpty {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(L.review.openSite) { openURL(url) }.foregroundStyle(Palette.ink)
                }
            }
        }
        .task {
            model.researchNote = nil
            model.researchError = nil
            await read()
        }
        .confirmationDialog(confirm?.title ?? "", isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }),
                            titleVisibility: .visible, presenting: confirm) { action in
            Button(action.yes, role: action == .delete ? .destructive : nil) { run(action, shown) }
            Button(L.common.cancel, role: .cancel) {}
        } message: { action in
            Text(verbatim: action.message(shown))
        }
        .sheet(isPresented: $editing) {
            if let full {
                ResearchEditSheet(model: model, report: full) { saved in
                    self.full = saved
                    editing = false
                }
            }
        }
    }

    private func read() async {
        do { full = try await model.report(report.slug); failed = nil }
        catch { failed = DeferredText(L.review.readFailed) }
    }

    private func run(_ action: ResearchAction, _ shown: ResearchReport) {
        Task {
            switch action {
            case .publish: _ = await model.publishResearch(shown)
            case .unpublish: _ = await model.unpublishResearch(shown)
            case .delete:
                if await model.deleteResearch(shown) { dismiss() }
            }
        }
    }
}

/// Publish, Unpublish and Delete ask first, in the Mac's words.
enum ResearchAction: Identifiable {
    case publish, unpublish, delete

    var id: Self { self }

    var title: String {
        switch self {
        case .publish: L.review.publishTitle
        case .unpublish: L.review.unpublishTitle
        case .delete: L.review.deleteTitle
        }
    }

    var yes: String {
        switch self {
        case .publish: L.review.publish
        case .unpublish: L.review.unpublish
        case .delete: L.common.delete
        }
    }

    func message(_ report: ResearchReport) -> String {
        switch self {
        case .publish:
            return L.review.confirmPublish(report.title)
        case .unpublish:
            return L.review.confirmUnpublish(report.title)
        case .delete:
            return L.review.confirmDelete(report.title, published: report.isPublished)
        }
    }
}

/// The busy line, then how the last write went.
private struct ResearchNotes: View {
    let model: ReviewModel

    var body: some View {
        if let busy = model.researchBusy {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(verbatim: busy).font(.geist(13.5)).foregroundStyle(Palette.ink2)
            }
        }
        if let error = model.researchError {
            Text(verbatim: error).font(.geist(13.5)).foregroundStyle(Palette.danger).fixedSize(horizontal: false, vertical: true)
        }
        if let note = model.researchNote {
            Text(verbatim: note).font(.geist(13.5)).foregroundStyle(Palette.ink2).fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// New research: one question, and heya does the rest.
private struct NewResearchSheet: View {
    @Binding var question: String
    let busy: Bool
    let error: String?
    let start: () -> Void
    let cancel: () -> Void
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(L.review.newResearch).font(.geist(19, .semibold)).foregroundStyle(Palette.inkStrong)
            Text(L.review.researchQuestion).font(.geist(13, .semibold)).foregroundStyle(Palette.ink2)
            TextField(L.review.questionPrompt, text: $question, axis: .vertical)
                .font(.geist(16)).foregroundStyle(Palette.ink).lineLimit(3...8)
                .focused($focused)
                .padding(12)
                .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(focused ? Palette.accentLine : Palette.line, lineWidth: 1))
            Text(L.review.researchNote)
                .font(.geist(12.5)).foregroundStyle(Palette.ink3).fixedSize(horizontal: false, vertical: true)
            if let error {
                Text(verbatim: error).font(.geist(13.5)).foregroundStyle(Palette.danger)
            }
            SheetButtons(yes: L.review.start, busy: busy, disabled: question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                         yesAction: start, cancel: cancel)
        }
        .padding(.horizontal, 20).padding(.top, 24).padding(.bottom, 12)
        .presentationDetents([.height(420), .large])
        .presentationDragIndicator(.visible)
        .panelGround()
        .onAppear { focused = true }
    }
}

/// Edit: the title, the question and the Markdown body; Save replaces all three, and a published report goes back up
/// on the site.
private struct ResearchEditSheet: View {
    let model: ReviewModel
    let report: ResearchReport
    let saved: (ResearchReport) -> Void
    @State private var title: String
    @State private var question: String
    @State private var text: String
    @Environment(\.dismiss) private var dismiss

    init(model: ReviewModel, report: ResearchReport, saved: @escaping (ResearchReport) -> Void) {
        self.model = model
        self.report = report
        self.saved = saved
        _title = State(initialValue: report.title)
        _question = State(initialValue: report.question)
        _text = State(initialValue: report.body ?? "")
    }

    var body: some View {
        let busy = model.researchBusy != nil
        let ready = !title.trimmingCharacters(in: .whitespaces).isEmpty && !question.trimmingCharacters(in: .whitespaces).isEmpty
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Button(L.common.cancel) { dismiss() }.disabled(busy).foregroundStyle(Palette.ink)
                Spacer()
                Text(L.review.editReport).font(.geist(16, .semibold)).foregroundStyle(Palette.inkStrong)
                Spacer()
                Button(report.isPublished ? L.review.saveUpdate : L.common.save) { save() }
                    .font(.geist(16, .semibold)).foregroundStyle(Palette.accent)
                    .disabled(busy || !ready)
            }
            field(L.review.title) {
                TextField(L.review.title, text: $title).font(.geist(16)).foregroundStyle(Palette.ink)
            }
            field(L.review.question) {
                TextField(L.review.questionAnswered, text: $question, axis: .vertical).font(.geist(15)).foregroundStyle(Palette.ink)
                    .lineLimit(1...4)
            }
            if report.isPublished {
                Text(L.review.publishedNote)
                    .font(.geist(12.5)).foregroundStyle(Palette.ink2)
            }
            ResearchNotes(model: model)
            Text(L.review.markdownReport).font(.geist(13, .semibold)).foregroundStyle(Palette.ink2)
            TextEditor(text: $text)
                .font(.geistMono(13.5)).foregroundStyle(Palette.ink)
                .scrollContentBackground(.hidden)
                .padding(8)
                .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
        }
        .padding(.horizontal, 16).padding(.top, 18).padding(.bottom, 8)
        .background(Palette.ground.ignoresSafeArea())
        .interactiveDismissDisabled(busy || text != (report.body ?? "") || title != report.title || question != report.question)
    }

    private func field(_ label: String, @ViewBuilder _ content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: label).font(.geist(13, .semibold)).foregroundStyle(Palette.ink2)
            content()
                .padding(12)
                .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
        }
    }

    private func save() {
        // The server keeps each field a line: a pasted newline in the title or question would be refused.
        let oneLine = { (s: String) in s.split(whereSeparator: \.isNewline).joined(separator: " ").trimmingCharacters(in: .whitespaces) }
        Task {
            if let report = await model.saveResearch(report, title: oneLine(title), question: oneLine(question), body: text) {
                saved(report)
            }
        }
    }
}

/// Cancel and the main action side by side, as the to-do's Done sheet has them.
private struct SheetButtons: View {
    let yes: String
    let busy: Bool
    let disabled: Bool
    let yesAction: () -> Void
    let cancel: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Button(action: cancel) {
                Text(L.common.cancel).font(.geist(16, .medium)).foregroundStyle(Palette.ink)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .background(Palette.card2, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
            }.buttonStyle(PressStyle()).disabled(busy)
            Button(action: yesAction) {
                Group { if busy { ProgressView().tint(Palette.onAccent) } else { Text(verbatim: yes) } }
                    .font(.geist(16, .semibold)).foregroundStyle(Palette.onAccent)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .background(Palette.accent, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
            }.buttonStyle(PressStyle()).disabled(busy || disabled)
        }
    }
}
