#if DEBUG
import Foundation

/// Generic, in-memory examples. Writes update the returned snapshot just like /app/agents/team.
enum DemoAgents {
    private static let lock = NSLock()
    private static var saved: [String: Any]?

    static func response(_ request: URLRequest, body: Data?) -> (Int, Data) {
        lock.lock()
        defer { lock.unlock() }
        if DesignDemoView.argument("-HeyaDesignDemo") == "agents-old" {
            return (404, DesignFixtures.json(["error": "not-found"]))
        }
        var page = saved ?? fixture(friend: DesignDemoView.argument("-HeyaDesignDemo") == "agents-friend")
        if request.httpMethod == "PUT", let body,
           let change = try? JSONSerialization.jsonObject(with: body) as? [String: Any] {
            guard change["rev"] as? String == page["rev"] as? String else {
                return (409, DesignFixtures.json(["error": "Conflict"]))
            }
            var team = page["team"] as! [String: Any]
            if let main = change["main"] { team["main"] = main }
            if let lanes = change["lanes"] as? [String: Any] {
                var hand = team["hand"] as! [String: Any]
                hand.merge(lanes) { _, new in new }
                team["hand"] = hand
            }
            if let pauses = change["pauses"] as? [[String: Any]] {
                for pause in pauses {
                    apply(pause: pause, to: &page)
                }
            }
            let rev = UUID().uuidString
            team["rev"] = rev
            page["team"] = team
            page["rev"] = rev
            saved = page
        }
        return (200, DesignFixtures.json(page))
    }

    /// Mirrors the backend's three pause targets in the in-memory demo page.
    private static func apply(pause: [String: Any], to page: inout [String: Any]) {
        guard let target = pause["target"] as? String, let paused = pause["paused"] as? Bool,
              var agents = page["agents"] as? [[String: Any]] else { return }
        if target.hasPrefix("agent:") {
            let id = String(target.dropFirst("agent:".count))
            for i in agents.indices where agents[i]["id"] as? String == id { agents[i]["on"] = !paused }
            page["agents"] = agents
            return
        }
        if target.hasPrefix("account:") {
            let source = String(target.dropFirst("account:".count))
            guard let slash = source.firstIndex(of: "/") else { return }
            let agent = String(source[..<slash]), name = String(source[source.index(after: slash)...])
            for i in agents.indices {
                guard agents[i]["id"] as? String == agent, var accounts = agents[i]["accounts"] as? [[String: Any]] else { continue }
                for j in accounts.indices where accounts[j]["id"] as? String == name { accounts[j]["on"] = !paused }
                agents[i]["accounts"] = accounts
            }
            page["agents"] = agents
            return
        }
        guard target.hasPrefix("model:") else { return }
        let key = String(target.dropFirst("model:".count))
        let base = key.split(separator: "@", maxSplits: 1).first.map(String.init) ?? key
        guard let slash = base.firstIndex(of: "/"), let colon = base.firstIndex(of: ":") else { return }
        let agent = String(base[..<slash]), name = String(base[base.index(after: slash)..<colon])
        let modelID = String(base[base.index(after: colon)...])
        for i in agents.indices {
            guard agents[i]["id"] as? String == agent, var accounts = agents[i]["accounts"] as? [[String: Any]] else { continue }
            for j in accounts.indices where accounts[j]["id"] as? String == name {
                guard var models = accounts[j]["models"] as? [[String: Any]] else { continue }
                for k in models.indices where models[k]["id"] as? String == modelID {
                    var picks = models[k]["pausedPicks"] as? [String] ?? []
                    if paused {
                        if !picks.contains(key) { picks.append(key) }
                    } else {
                        picks.removeAll { $0 == key }
                    }
                    models[k]["pausedPicks"] = picks
                    models[k]["on"] = !picks.contains(base)
                }
                accounts[j]["models"] = models
            }
            agents[i]["accounts"] = accounts
        }
        page["agents"] = agents
    }

    static func fixture(friend: Bool) -> [String: Any] {
        let main: [String: Any] = ["agent": "example", "account": "subscription", "model": "model", "effort": "high"]
        let low: [String: Any] = ["agent": "example", "account": "subscription", "model": "model", "effort": "low"]
        let research: [String: Any] = ["agent": "lookup", "account": "free", "model": "lookup"]
        let selfPlan: [String: Any] = ["primary": ["kind": "self"], "backups": [Any]()]
        let tool: [String: Any] = [
            "id": "example", "label": "示例工具", "installed": NSNull(), "signedIn": NSNull(), "on": true, // l10n:content generic demo tool
            "accounts": [["id": "subscription", "label": "示例订阅", "cost": "subscription", "private": true, "trusted": true, // l10n:content generic demo account
                          "credential": "demo", // l10n:content generic demo credential name
                          "on": true, "freeOnly": false, "default": "model@high", "models": [
                            ["id": "model", "label": "示例模型", "efforts": ["low", "high", "max"], "on": true, "pausedPicks": ["example/subscription:model@max"]], // l10n:content generic demo model
                            ["id": "paused", "label": "示例备用模型", "on": false, "pausedPicks": [String]()]]], // l10n:content generic demo model
                         ["id": "api", "label": "示例按量账号", "cost": "metered", "private": true, "trusted": false, // l10n:content generic demo account
                          "credential": "spare", // l10n:content generic demo credential name
                          "on": true, "freeOnly": false, "default": "alternative", "models": [
                            ["id": "alternative", "label": "示例模型 B", "on": true, "pausedPicks": [String]()]]]] // l10n:content generic demo model
        ]
        let lookup: [String: Any] = [
            "id": "lookup", "label": "示例资料工具", "on": true, // l10n:content generic demo tool
            "accounts": [["id": "free", "label": "示例免费账号", "cost": "free", "private": false, "trusted": false, // l10n:content generic demo account
                          "on": true, "freeOnly": true, "default": "lookup", "models": [
                            ["id": "lookup", "label": "示例资料模型", "on": true, "pausedPicks": [String]()]]]] // l10n:content generic demo model
        ]
        return ["rev": "demo-revision", "team": ["rev": "demo-revision", "main": main, "hand": [
            "change": friend ? selfPlan : ["primary": ["kind": "pick", "pick": main], "backups": [research, low]],
            "check": friend ? selfPlan : ["primary": ["kind": "pick", "pick": research], "backups": [Any]()],
            "research": selfPlan]],
                "agents": friend ? [tool] : [tool, lookup], "connectable": [Any](),
                "labels": ["example/subscription:model": "示例工具 · 示例订阅 · 示例模型", // l10n:content server-provided demo labels
                           "example/api:alternative": "示例工具 · 示例按量账号 · 示例模型 B", // l10n:content server-provided demo labels
                           "lookup/free:lookup": "示例资料工具 · 示例免费账号 · 示例资料模型"]] // l10n:content server-provided demo labels
    }
}
#endif
