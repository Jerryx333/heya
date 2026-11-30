import SwiftUI

/// Search as a sheet, as the Mac's ⌘K box: from Home it searches All; from the main chat or
/// a task it starts on This conversation, with All beside it. A result closes the sheet and opens where it is.
struct FindSheet: View {
    let chat: ChatModel
    /// The conversation it was opened from; nil from Home.
    let place: Find.Place?
    /// The task's timeline, when opened from a task.
    var timeline: [TaskTimelineEntry]? = nil
    let open: (Find.Target) -> Void

    @State private var query = ""
    @State private var scope: Find.Scope = .here
    @State private var searching = false
    /// heya's answer  and the words it answers; `asked` is the words on their way.
    @State private var remote: SearchResult?
    @State private var answered = ""
    @State private var asked = ""
    @Environment(\.dismiss) private var dismiss

    private var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        let current = answered == trimmed ? remote?.hits ?? [] : []
        let results = Find.results(query: query, scope: place == nil ? .all : scope, place: place, tasks: chat.taskSnapshot,
                                   chat: chat.rows, timeline: timeline, remote: current)
        let terms = Find.terms(query)
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if terms.isEmpty {
                        hint(place == nil || scope == .all ? L.find.allHint
                             : L.find.wordsIn(place?.label ?? L.find.conversation))
                    } else if results.hits.isEmpty {
                        hint(asked == trimmed && answered != trimmed ? L.find.searching : L.find.nothingFound)
                    } else {
                        if results.wider {
                            Text(L.find.fallback)
                                .font(.geist(13)).foregroundStyle(Palette.ink2)
                                .padding(.leading, 2).padding(.bottom, 8)
                        }
                        NavGroup {
                            ForEach(results.hits) { hit in
                                Button { pick(hit.target) } label: { FindRow(hit: hit, terms: terms) }
                                    .buttonStyle(RowButtonStyle())
                            }
                        }
                        if results.hits.count == Find.shown {
                            hint(L.find.newest(Find.shown))
                        }
                    }
                    if !terms.isEmpty, answered != trimmed || remote == nil, place == .chat || scope == .all || place == nil, chat.timeline.hasOlder {
                        hint(L.find.olderHint)
                    }
                }
                .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 24)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Palette.ground.ignoresSafeArea())
            .searchable(text: $query, isPresented: $searching, placement: .navigationBarDrawer(displayMode: .always),
                        prompt: place == nil || scope == .all ? L.find.searchAll : L.find.searchConversation)
            .modifier(FindScopes(on: place != nil, scope: $scope))
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .navigationTitle(L.common.search).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { Button(L.common.done) { dismiss() } }
            }
        }
        .accessibilityAction(.escape) { dismiss() }
        // heya is asked once the typing stops a moment; an older heya without the route leaves what is loaded.
        .task(id: trimmed) {
            let words = trimmed
            guard !words.isEmpty, words.count <= 200 else { return }
            do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
            asked = words
            let result = try? await chat.client.search(words)
            guard !Task.isCancelled else { return }
            remote = result
            answered = words
        }
        // The field takes the keyboard once the sheet is up: set at once, it was dropped about half the time.
        .task {
            try? await Task.sleep(for: .milliseconds(400))
            searching = true
        }
    }

    private func hint(_ text: String) -> some View {
        Text(verbatim: text).font(.geist(13)).foregroundStyle(Palette.ink2)
            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 2).padding(.vertical, 10)
    }

    /// Closes the sheet, then opens the result once it has gone: a page pushed while the sheet slid away came up
    /// after the jump to its message had been asked for, and stayed at the bottom.
    private func pick(_ target: Find.Target) {
        dismiss()
        let open = open
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(450))
            open(target)
        }
    }
}

/// This conversation and All under the field, when there is a conversation.
private struct FindScopes: ViewModifier {
    let on: Bool
    @Binding var scope: Find.Scope

    func body(content: Content) -> some View {
        if on {
            content.searchScopes($scope) {
                Text(L.find.thisConversation).tag(Find.Scope.here)
                Text(L.find.all).tag(Find.Scope.all)
            }
        } else {
            content
        }
    }
}

/// A result: who said it, where (in All) and when, then the words around the match with the match marked.
private struct FindRow: View {
    let hit: Find.Hit
    let terms: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(verbatim: ([hit.who] + (hit.place.map { [$0] } ?? [])).joined(separator: " · "))
                    .font(.geist(12.5, .medium)).foregroundStyle(Palette.ink2).lineLimit(1)
                Spacer(minLength: 6)
                if let at = hit.at { Text(verbatim: FindTime.text(at)).font(.geist(12.5)).foregroundStyle(Palette.ink2) }
            }
            Text(snippet).font(.geist(14.5)).foregroundStyle(Palette.ink).lineLimit(3).multilineTextAlignment(.leading)
        }
        .padding(.horizontal, 14).padding(.vertical, 11)
        .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var snippet: AttributedString {
        var out = AttributedString(hit.snippet)
        for range in Find.marks(hit.snippet, terms) {
            let lower = out.index(out.startIndex, offsetByCharacters: range.lowerBound)
            let upper = out.index(lower, offsetByCharacters: range.count)
            out[lower..<upper].foregroundColor = Palette.inkStrong
            out[lower..<upper].backgroundColor = Palette.accentSoft
            out[lower..<upper].font = .geist(14.5, .semibold)
        }
        return out
    }
}

/// Today only the time; otherwise the day too.
enum FindTime {
    static func text(_ at: Int64, now: Date = Date()) -> String {
        let date = Date(timeIntervalSince1970: TimeInterval(at) / 1000)
        return Calendar.current.isDate(date, inSameDayAs: now) ? Clock.time(date) : ClockFormat.stamp(date, "M/d HH:mm")
    }
}

/// The search field on Home, under the title: a tap opens the search sheet.
struct FindField: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").font(.geist(14)).foregroundStyle(Palette.ink2).accessibilityHidden(true)
                Text(L.find.searchTasksChat).font(.geist(15)).foregroundStyle(Palette.ink2).lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
            .background(Palette.card, in: RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Metrics.boxRadius, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L.common.search)
        .accessibilityHint(L.find.searchHint)
    }
}
