import Foundation
import Observation

@MainActor @Observable
final class TeamSettingsModel {
    private(set) var policy: TeamPolicy?
    private(set) var roster: AIRoster?
    private(set) var loading = false
    private(set) var saving = false
    private(set) var changeConflict = false
    private var messageText: DeferredText?
    private(set) var message: String? {
        get { messageText?.value }
        set { messageText = newValue.map { DeferredText(verbatim: $0) } }
    }
    private var loadErrorText: DeferredText?
    private(set) var loadError: String? {
        get { loadErrorText?.value }
        set { loadErrorText = newValue.map { DeferredText(verbatim: $0) } }
    }
    @ObservationIgnored private let client: APIClient

    init(client: APIClient) { self.client = client }
    var busy: Bool { loading || saving }

    func load() async {
        guard !busy else { return }
        loading = true
        defer { loading = false }
        await refresh()
    }

    private func refresh() async {
        // One snapshot replaces both only after both reads succeed. A failed refresh keeps the last good view.
        do {
            async let team = client.teamPolicy()
            async let ais = client.aiRoster()
            let snapshot = try await (team, ais)
            policy = snapshot.0
            roster = snapshot.1
            loadError = nil
        } catch { loadErrorText = DeferredText((error as? APIError)?.userMessage ?? L.team.loadFailed) }
    }

    func change(_ change: TeamChange) async {
        guard !busy else { return }
        saving = true
        message = nil
        changeConflict = false
        defer { saving = false }
        do {
            try await client.changeTeam(change)
        } catch let error as APIError where error.status == 409 {
            changeConflict = true
            messageText = DeferredText(L.team.changed)
            await refresh()
            return
        } catch {
            messageText = DeferredText((error as? APIError)?.userMessage ?? L.team.saveFailed)
            return
        }
        await refresh()
    }

    func aiLabel(_ seat: String) -> String {
        for source in roster?.sources ?? [] {
            if let model = source.models.first(where: { $0.seat == seat }) {
                return L.team.modelLabel(model.label, paused: model.paused || source.paused)
            }
        }
        return seat
    }

    func orderText(_ seats: [String]) -> String {
        seats.isEmpty ? L.team.none : L.team.order(seats.map(aiLabel))
    }
}
