#if DEBUG
import Foundation

extension DesignFixtures {
    static let teamSettings: [String: Any] = [
        "updatedAt": 7,
        "guards": ["cross-vendor-review": true],
        "dispatchOn": true, "dispatchNote": "AI 不会自己转；你点名的照样转。已暂停的 AI 不会接活。",
        "fallback": ["write": ["example/subscription:model@high"], "review": ["example/api:alternative"], "draft": []],
        "fallbackOwned": ["write": true, "review": true, "draft": true],
        "rules": [["id": 12, "revision": 3, "kind": "写文档", "lane": "draft", "seats": ["example/subscription:model@high", "example/api:alternative"], "uses": 4]],
        "recent": [["taskId": 21, "title": "整理项目说明", "pick": ["by": "auto", "lanes": [
            "write": ["seat": "example/subscription:model@high", "reason": "适合这类活"],
            "review": ["seat": "example/api:alternative", "reason": "由另一家检查"]]]]]
    ]
    /// Catalog-backed ids everywhere: sources and picks use `agent/account`, seats `agent/account:model@effort`,
    /// the same shapes `/app/ais` and `/app/team` return in roster mode.
    static let aiSettings: [String: Any] = ["sources": [
        ["id": "example/subscription", "label": "示例订阅", "kind": "account", "vendor": "示例厂商", "paused": false, "trusted": true,
         "quotaAt": live, "quota": [["window": "week", "used": 42, "resetsAt": live + 86_400_000]],
         "models": [["seat": "example/subscription:model@high", "label": "示例模型", "cost": "subscription", "state": "working", "paused": false,
                     "usedBy": ["聊天", "默认分工"], "recent": ["id": 21, "title": "整理项目说明"]]]],
        ["id": "example/api", "label": "示例按量账号", "kind": "account", "vendor": "示例厂商", "paused": false, "trusted": false,
         "models": [["seat": "example/api:alternative", "label": "示例模型 B", "cost": "metered", "state": "idle", "paused": false,
                     "usedBy": ["写文档"], "recent": ["dispatch": ["state": "done"]]]]]
    ]]
    static let aiAccounts: [String: Any] = [
        "accounts": [["name": "demo", "label": "示例订阅", "kind": "chatgpt", "main": true,
                      "seats": [["name": "codex", "label": "示例编程 AI"]]],
                     ["name": "spare", "label": "备用来源", "kind": "api", "main": false, "seats": []]],
        "local": [["kind": "chatgpt", "cli": "Codex", "found": true, "version": "99.0.0", "minVersion": "0.165.0",
                   "signedIn": true, "tooOld": false, "added": false]], "restarting": false
    ]

}

extension DemoCloud {
    @MainActor static func settingsModel() -> CloudModel {
        let cloud = model(signedIn: true)
        cloud.showDemo(.ready(CloudLink(account: "u_demo", device: "d_phone", host: "d_mac", hostName: "示例 Mac",
                                        hostKey: hostKey)))
        return cloud
    }
}
#endif

#if DEBUG
import SwiftUI

struct DemoAIPage: View {
    let chat: ChatModel
    let page: String
    @State private var model: TeamSettingsModel
    @State private var accounts: AIAccountsModel
    init(chat: ChatModel, page: String) {
        self.chat = chat
        self.page = page
        _model = State(initialValue: TeamSettingsModel(client: chat.client))
        _accounts = State(initialValue: AIAccountsModel(client: chat.client))
    }
    var body: some View {
        NavigationStack {
            Group {
                if page == "ai-add-api" {
                    AIAddAPIView(client: chat.client) {}
                } else if page == "ai-model" {
                    AIModelView(chat: chat, model: model, sourceID: "example/subscription", seatID: "example/subscription:model@high")
                } else {
                    AISourceView(chat: chat, model: model, accounts: accounts, sourceID: "example/subscription", credential: "demo")
                }
            }
            .task { await model.load(); await accounts.load(); await chat.seats.load() }
        }
    }
}
#endif
