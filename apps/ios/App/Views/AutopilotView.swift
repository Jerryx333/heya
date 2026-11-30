import SwiftUI

struct TaskAutopilotControls: View {
    let client: APIClient
    let id: Int
    let autopilot: TaskAutopilot
    let stale: Bool
    let refresh: () async -> Void
    @State private var busy = false
    @State private var error: String?

    @ViewBuilder
    static func section(_ autopilot: TaskAutopilot?, id: Int, client: APIClient, stale: Bool, refresh: @escaping () async -> Void) -> some View {
        if let autopilot {
            TaskAutopilotControls(client: client, id: id, autopilot: autopilot, stale: stale, refresh: refresh)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Toggle(L.autopilot.mode, isOn: Binding(get: { autopilot.enabled }, set: { enabled in
                busy = true
                Task {
                    defer { busy = false }
                    do {
                        try await client.setTaskAutopilot(id: id, enabled: enabled)
                        error = nil
                        await refresh()
                    } catch { self.error = error.localizedDescription }
                }
            }))
            .disabled(busy || stale || !autopilot.editable)
            if let error { Text(verbatim: error).foregroundStyle(Palette.danger) }
            if !autopilot.grants.isEmpty {
                Text(L.autopilot.granted).font(.headline)
                ForEach(autopilot.grants) { grant in
                    Text(verbatim: grant.summary)
                }
            }
        }
    }
}

struct AutopilotReportView: View {
    let client: APIClient
    let openTask: (Int) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var report: AutopilotReport?
    @State private var selected: Set<Int> = []
    @State private var results: [AutopilotCloseResult] = []
    @State private var error: String?
    @State private var busy = true

    var body: some View {
        NavigationStack {
            List {
                if let error { Text(verbatim: error).foregroundStyle(Palette.danger) }
                if let report {
                    Text(verbatim: report.date)
                    Section(L.autopilot.done) {
                        ForEach(report.done.indices, id: \.self) { index in
                            let item = report.done[index]
                            let taskLabel = "#\(item.taskId) · \(item.title)"
                            Toggle(taskLabel, isOn: Binding(get: { selected.contains(item.taskId) }, set: {
                                if $0 { selected.insert(item.taskId) } else { selected.remove(item.taskId) }
                            }))
                            if let evidence = item.evidence {
                                Button { show(item.taskId) } label: { Text(verbatim: evidence) }
                            }
                        }
                        if !report.done.isEmpty {
                            Button(L.autopilot.closeSelected) { Task { await close(date: report.date) } }
                                .disabled(busy || selected.isEmpty)
                        }
                        ForEach(results) { result in
                            Text(verbatim: "#\(result.id) · \(result.why ?? L.autopilot.closed)")
                        }
                    }
                    Section(L.autopilot.granted) {
                        ForEach(report.granted) { grant in
                            Button { if let id = grant.taskId { show(id) } } label: {
                                Text(verbatim: "#\(grant.taskId ?? 0) · \(grant.summary)")
                            }
                        }
                    }
                    items(L.autopilot.held, report.held)
                    items(L.autopilot.failed, report.failed)
                } else if busy {
                    ProgressView()
                } else if error == nil {
                    Text(L.autopilot.empty)
                }
            }
            .navigationTitle(L.autopilot.report)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L.common.cancel) { dismiss() } } }
        }
        .task {
            defer { busy = false }
            do { report = try await client.autopilotReport() }
            catch { self.error = error.localizedDescription }
        }
    }

    private func items(_ title: String, _ rows: [AutopilotReport.Item]) -> some View {
        Section(title) {
            ForEach(rows.indices, id: \.self) { index in
                let item = rows[index]
                Button { show(item.taskId) } label: {
                    VStack(alignment: .leading) {
                        Text(verbatim: "#\(item.taskId) · \(item.title)")
                        if let why = item.why { Text(verbatim: why).foregroundStyle(Palette.ink2) }
                    }
                }
            }
        }
    }

    private func show(_ id: Int) {
        dismiss()
        openTask(id)
    }

    private func close(date: String) async {
        busy = true
        defer { busy = false }
        do {
            results = try await client.closeAutopilotTasks(date: date, ids: selected.sorted())
            selected.removeAll()
            error = nil
        } catch { self.error = error.localizedDescription }
    }
}
