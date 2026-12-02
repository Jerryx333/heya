#if DEBUG
import SwiftUI

/// In-process transport: even an accidental refresh or action never opens a socket.
final class DesignDemoProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        if url.path == "/api/events" { return }
        // A feature's calls go to a practice service run for the screenshots (`-HeyaDemoPlugin http://127.0.0.1:8772`).
        if url.path.hasPrefix("/api/plugins/"), let base = DesignDemoView.argument("-HeyaDemoPlugin") {
            var target = URLRequest(url: URL(string: base + url.path.replacingOccurrences(of: "^/api/plugins/[^/]+", with: "", options: .regularExpression) + (url.query.map { "?" + $0 } ?? ""))!)
            target.httpMethod = request.httpMethod
            target.httpBody = request.httpBody ?? request.httpBodyStream.map(Self.read)
            target.setValue(request.value(forHTTPHeaderField: "Content-Type"), forHTTPHeaderField: "Content-Type")
            URLSession.shared.dataTask(with: target) { [self] data, response, error in
                if let response, let data {
                    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
                    client?.urlProtocol(self, didLoad: data)
                    client?.urlProtocolDidFinishLoading(self)
                } else { client?.urlProtocol(self, didFailWithError: error ?? URLError(.badServerResponse)) }
            }.resume()
            return
        }
        let agents = url.path == "/app/agents" || url.path == "/app/agents/team"
            ? DemoAgents.response(request, body: request.httpBody ?? request.httpBodyStream.map(Self.read)) : nil
        let data = agents?.1 ?? DesignFixtures.response(url.path)
        let response = HTTPURLResponse(url: url, statusCode: agents?.0 ?? 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
    private static func read(_ stream: InputStream) -> Data {
        var data = Data(), buffer = [UInt8](repeating: 0, count: 4096)
        stream.open(); defer { stream.close() }
        while stream.hasBytesAvailable { let n = stream.read(&buffer, maxLength: buffer.count); if n <= 0 { break }; data.append(buffer, count: n) }
        return data
    }
}

enum DesignFixtures {
    static let now: Int64 = 1793155260000
    /// When the demo starts, for what the rows count from the real time: from the fixed `now` every task under way
    /// would show as gone quiet for days. The fixture has had nothing new for 40 minutes to show that state.
    static let live = Int64(Date().timeIntervalSince1970 * 1000)
    static func json(_ object: Any) -> Data { (try? JSONSerialization.data(withJSONObject: object)) ?? Data() }
    static let tasks: [[String: Any]] = [
        ["id": 1, "column": "running", "columnReason": "running", "title": "heya 首页改版", "dir": "heya", "seat": "opus", "status": "running", "createdAt": now - 3600000, "step": ["summary": "核对暗色版式与辅助功能字号", "at": live],
         "plan": ["done": 3, "total": 5, "steps": [["text": "读规格和设计稿", "done": true], ["text": "改首页分组和任务行", "done": true], ["text": "任务页顶部列出清单", "done": true], ["text": "跑相关测试", "done": false], ["text": "Mac 和 iPhone 各截一张图", "done": false]]],
         "then": [["id": 31, "title": "首页改版上线"]]],
        ["id": 2, "column": "running", "columnReason": "running", "title": "任务图片与请求重试", "dir": "heya", "seat": "codex", "status": "running", "createdAt": now - 2400000, "step": ["summary": "运行离线测试", "at": live], "plan": ["done": 1, "total": 4]],
        ["id": 3, "column": "you", "columnReason": "quiet-stuck", "title": "核对派单与失败恢复", "dir": "aiw", "seat": "sonnet", "status": "running", "createdAt": now - 1800000, "turnAt": live - 3000000, "step": ["summary": "检查失败记录", "at": live - 2400000]],
        ["id": 4, "column": "waiting", "columnReason": "scheduled", "title": "研究报告复核", "dir": "sample-research", "machine": "mac-b", "seat": "sample-assistant", "status": "idle", "createdAt": now - 1200000, "step": ["summary": "等待核对周报数据", "at": now],
         "waitingFor": ["title": "看周报出来没有", "at": now + 86_400_000]],
        ["id": 5, "column": "running", "columnReason": "background", "title": "空闲但后台还在构建", "dir": "heya", "seat": "opus", "status": "idle", "displayState": "done", "createdAt": now - 900000, "background": [["label": "xcodebuild", "startedAt": live - 300000]]],
        ["id": 6, "column": "done", "columnReason": "done", "title": "仿做网站并部署", "dir": "linshi", "seat": "opus", "status": "idle", "displayState": "done", "latestReport": "task:6:2", "unseen": true, "createdAt": now - 600000],
        ["id": 7, "column": "you", "columnReason": "card", "title": "等你批一条命令", "dir": "aiw", "seat": "codex", "status": "running", "displayState": "waiting", "createdAt": now - 300000],
        ["id": 8, "column": "you", "columnReason": "decide", "title": "站点要不要绑域名", "dir": "linshi", "seat": "opus", "status": "idle", "displayState": "done", "decide": true, "advice": true, "latestReport": "task:8:1", "reportedAt": now - 120000, "createdAt": now - 700000],
        ["id": 10, "column": "you", "columnReason": "decide", "title": "注册海外账号", "dir": "notes", "seat": "opus", "status": "idle", "displayState": "done", "decide": true, "asks": true, "latestReport": "task:10:1", "reportedAt": now - 30000, "createdAt": now - 500000,
         "plan": ["done": 2, "total": 4, "steps": [["text": "查注册要求", "done": true], ["text": "准备资料", "done": true], ["text": "填表提交", "done": false], ["text": "收验证邮件", "done": false]]]],
        // The groups as the server works them out: an older server's rows have no column.
        ["id": 11, "column": "done", "columnReason": "done", "title": "整理周报", "dir": "notes", "seat": "sonnet", "status": "idle", "displayState": "done", "latestReport": "task:11:1", "reportedAt": now - 1500000, "createdAt": now - 2000000],
        ["id": 12, "column": "running", "columnReason": "asking", "title": "迁移旧配置", "dir": "heya", "seat": "opus", "status": "idle", "displayState": "waiting", "incomplete": true, "createdAt": now - 1000000, "plan": ["done": 1, "total": 3]],
        ["id": 9, "column": "you", "columnReason": "error", "title": "English 改版对齐 example.invalid", "dir": "example.invalid", "seat": "opus", "status": "idle", "displayState": "error", "latestReport": "task:9:1", "reportedAt": now - 60000, "createdAt": now - 800000, "stuck": "会话没起来，多半卡在确认框上，发一句话会重开"]
    ]
    /// "children", "children-home", "children-board": a task with four it started, one in each
    /// group; one waits on the owner's approval, so the parent is in 等你 for it. The children are only on its page,
    /// on the board; the approval hangs under its card.
    static let family: [String: Any] = ["id": 20, "column": "you", "columnReason": "card", "title": "跨机派单", "dir": "heya", "seat": "opus",
        "status": "idle", "displayState": "waiting", "latestReport": "task:20:2", "reportedAt": now - 240000, "createdAt": now - 5400000,
        "childNeeds": [["id": 909, "title": "上线验收", "reason": "card"]],
        "childCounts": ["you": 1, "running": 1, "waiting": 1, "done": 1, "total": 4],
        "activity": ["kind": "you", "reason": "card", "cards": 1]]
    static var failedChildFamily: [String: Any] {
        var parent = family
        parent["status"] = "running"
        parent["displayState"] = "waiting"
        parent["columnReason"] = "error"
        let child: [String: Any] = ["id": 909, "title": "上线验收", "column": "you", "reason": "error"]
        parent["children"] = [child]
        parent["childNeeds"] = [child]
        parent["childCounts"] = ["you": 1, "running": 0, "waiting": 0, "done": 0, "total": 1]
        parent["activity"] = ["kind": "you", "reason": "error", "moving": true, "why": "子任务 #909 出错了",
                              "who": ["id": 909, "title": "上线验收"],
                              "actions": [
                                ["id": "retry", "label": "重试", "method": "POST", "path": "/api/tasks/909/messages", "body": ["text": "刚才出错了，重试一次"]],
                                ["id": "close", "label": "关掉", "method": "POST", "path": "/api/tasks/909/close"]
                              ]]
        return parent
    }

    static let familyChildren: [[String: Any]] = [
        ["id": 905, "title": "写测试", "column": "done", "reason": "done", "plan": ["done": 3, "total": 3], "lastActionAt": live - 900_000],
        ["id": 909, "title": "上线验收", "column": "you", "reason": "card", "plan": ["done": 4, "total": 6],
         "step": "在 example-mac-b 上换新版", "machine": "example-mac-b", "lastActionAt": live - 300_000],
        ["id": 912, "title": "整理文档", "column": "running", "reason": "background", "plan": ["done": 2, "total": 5],
         "step": "改 README 的安装一节", "machine": "example-mac-a", "lastActionAt": live - 18 * 60_000,
         "background": [["kind": "agent", "label": "codex 复审", "startedAt": live - 3 * 60_000] as [String: Any]]],
        ["id": 915, "title": "对账脚本", "column": "waiting", "reason": "scheduled", "plan": ["done": 1, "total": 4],
         "step": "等写测试的结果", "machine": "example-mac-a", "lastActionAt": live - 32 * 60_000],
    ]
    /// "children": the approval 上线验收 waits on, shown under its row on the parent's page.
    static var familyCard: [String: Any] {
        var asked = approval
        asked["id"] = "demo-child-approval"; asked["task"] = 909; asked["summary"] = "重启后台"; asked["preview"] = "launchctl kickstart -k gui/501/heya" // l10n:content 演示数据
        asked["why"] = "换上新版后重启一次，约十秒。" // l10n:content 演示数据
        return ["target": "approval", "id": "demo-child-approval", "outlet": "app", "createdAt": now - 120000, "eventId": 21, "task": 20, "child": 909, "approval": asked]
    }
    static let names = [("opus", "Opus"), ("sonnet", "Sonnet"), ("codex", "Codex"), ("sample-assistant", "示例助手"), ("wb-cn", "示例助手 国内"), ("qoder", "Qoder"), ("doubao", "豆包"), ("codex-read", "Codex 只读"), ("local", "本地 Qwen"), ("opencode", "OpenCode"), ("qwen", "千问")]
    static let report = """
    暗色细线表已完成，正在核对字号与图片流程。

    ### 已完成
    - 首页改成整宽细线表
    - 任务日志按时间顺序排列
    - 图片上传后随文字一起发送
    - 保留失败草稿，重试沿用同一请求

    ### 验证
    辅助功能字号下，标题与状态允许换行。

    ```swift
    let attachments = try await images.upload(client: client)
    await send(text, attachments: attachments)
    ```

    下一步检查截图，再核对完整报告。
    """
    static func question(_ id: String, _ title: String, task: Int? = nil, plan: Bool = false) -> [String: Any] {
        var q: [String: Any] = ["id": id, "index": 0, "kind": plan ? "plan" : "ask", "item": ["question": title, "header": "等你决定", "options": [["label": "首页", "description": "先看待办和任务"], ["label": "聊天", "description": "直接开始对话"]], "multiSelect": false]]
        if let task { q["task"] = task }
        return q
    }
    static let approval: [String: Any] = ["id": "demo-approval", "tool": "Bash", "summary": "递归删除", "preview": "rm -r /work/demo/build", "why": "删除构建产物，之后可以重新生成。", "expiresAt": now + 86400000]
    static var pending: [[String: Any]] {
        var result: [[String: Any]] = [["target": "approval", "id": "demo-approval", "outlet": "app", "createdAt": now, "eventId": 4, "approval": approval]]
        for (i, task, title, plan) in [(0, 4, "周报用哪一份数据核对？", false), (1, 1, "首页默认打开哪一页？", false), (2, 2, "按这份计划开始暗色改版？", true), (3, 2, "图片失败后保留草稿，可以吗？", false)] {
            result.append(["target": "question", "id": "demo-q\(i)", "index": 0, "outlet": "app", "createdAt": now, "eventId": 10 + i, "task": task, "question": question("demo-q\(i)", title, task: task, plan: plan)])
        }
        return result
    }
    /// The 要事 page: two alerts, heya's own approval and a question, three digests, five records, around now.
    static var highlights: [String: Any] {
        let at = Int64(Date().timeIntervalSince1970 * 1000), hour: Int64 = 3_600_000
        let cards: [[String: Any]] = [
            ["target": "approval", "id": "demo-approval", "outlet": "app", "createdAt": at - hour / 4, "eventId": 4, "approval": approval],
            ["target": "question", "id": "demo-q9", "index": 0, "outlet": "app", "createdAt": at - hour / 6, "eventId": 20, "question": question("demo-q9", "周末的定时任务要不要停？")]]
        return ["pending": [
            "live": [],
            "alerts": [
                ["eventId": 812, "createdAt": at - hour / 2, "line": "heya 卡在一个界面弹窗上，消息先排着。",
                 "text": "heya 卡在一个界面弹窗上，消息先排着。\n\n在 Mac 上关掉弹窗后 heya 会接着处理；也可以在终端里看 `heya status`。"],
                ["eventId": 790, "createdAt": at - 3 * hour, "line": "飞书群「出海项目」有一件事要你拍板：下周发布日期。",
                 "text": "飞书群「出海项目」有一件事要你拍板：下周发布日期。\n\n- 周二：测试刚好跑完\n- 周四：多留两天给文案"]],
            "cards": cards],
          "digests": [
            ["eventId": 900, "createdAt": at - 9 * hour, "title": "GitHub 精选", "line": "今天 5 个项目，两个和 agent 记忆有关。",
             "text": "**GitHub 精选**\n\n今天 5 个项目，两个和 agent 记忆有关。\n\n1. **mem-kit**：给编程代理加可写的记忆目录\n2. **trace-lens**：看清每一步工具调用花了多久\n3. 其余三个是常规更新"],
            ["eventId": 905, "createdAt": at - 7 * hour, "title": "安全漏洞速报", "line": "安全速报：两条和你用的工具有关，都已有补丁。",
             "text": "安全速报：两条和你用的工具有关，都已有补丁。\n\n- OpenSSH 9.9p2 修了一处转发问题\n- Node 22.21 修了 HTTP 解析的一处问题"],
            ["createdAt": at - 4 * hour, "title": "每日邮箱报告", "line": "今天 3 封要回：房东、银行、学校。", "task": 383, "ref": "report:task-report:demo-mail",
             "text": "**今天 3 封要回**\n\n- 房东：问续租\n- 银行：卡快到期\n- 学校：家长会改期"],
            ["eventId": 910, "createdAt": at - 2 * hour, "line": "未收尾清单：3 件事开着超过两天。", "text": "未收尾清单：3 件事开着超过两天。"]],
          "records": [
            ["eventId": 880, "createdAt": at - hour, "title": "推特关注取关", "line": "本轮确认关注 4 人、取关 10 人。", "text": "本轮确认关注 4 人、取关 10 人。\n\n名单在 x_daily 的记录里。"],
            ["eventId": 860, "createdAt": at - 5 * hour, "title": "记忆整理", "line": "今天记住了三条：机票提醒、NAS 备份时间、周报口径。", "text": "今天记住了三条：机票提醒、NAS 备份时间、周报口径。"],
            ["eventId": 820, "createdAt": at - 26 * hour, "title": "复盘", "line": "昨天 6 个任务，5 个做完，1 个等你定。", "text": "昨天 6 个任务，5 个做完，1 个等你定。"],
            ["eventId": 760, "createdAt": at - 50 * hour, "title": "全家桶检查", "line": "chrome-use 有新版本，其余都是最新。", "text": "chrome-use 有新版本，其余都是最新。"],
            ["eventId": 700, "createdAt": at - 74 * hour, "title": "推特关注取关", "line": "本轮确认关注 2 人、取关 3 人。", "text": "本轮确认关注 2 人、取关 3 人。"]]]
    }
    /// The lead seats' models and own tiers, and the tiers each model takes (: Effort follows the seat).
    static let seatModels: [String: [String: Any]] = [
        "opus": ["model": "claude-opus-5-5", "effort": "medium", "private": true, "adapter": "claude"],
        "sonnet": ["model": "claude-sonnet-5-5", "effort": "low", "private": true],
        "codex": ["model": "gpt-6-astra", "effort": "high", "private": true, "adapter": "codex"],
        "local": ["model": "qwen3.6", "private": true]]
    static let modelOptions: [String: Any] = [
        // Opus's seat offers a task Fable too (: the Seat panel's Model row).
        "opus": [["id": "claude-opus-5-5", "label": "Opus 5.5", "efforts": ["low", "medium", "high", "xhigh", "max"], "defaultEffort": NSNull()],
                 ["id": "claude-fable-5-1", "label": "Fable 5.1", "efforts": ["low", "medium", "high"], "defaultEffort": "high"]],
        "sonnet": [["id": "claude-sonnet-5-5", "label": "Sonnet 5.5", "efforts": ["low", "medium", "high", "xhigh", "max"], "defaultEffort": NSNull()]],
        "codex": [["id": "gpt-6-astra", "label": "GPT-6-Astra", "efforts": ["low", "medium", "high", "xhigh", "max", "ultra"], "defaultEffort": "low"]],
        "local": [["id": "qwen3.6", "label": "qwen3.6", "efforts": [String](), "defaultEffort": NSNull()]]]
    /// The settings demo pages open in roster mode: `/app/ais` names seats `agent/account:model@effort`,
    /// and `/api/seats` on the same Mac returns those same names (the keys `activeSeats()` builds).
    static let catalogSeats: [[String: Any]] = [
        ["name": "example/subscription:model@high", "label": "示例模型", "adapter": "demo", "model": "model", "effort": "high",
         "cost": "subscription", "private": true, "canMain": true, "canLead": true, "local": false], // l10n:content generic demo seat
        ["name": "example/api:alternative", "label": "示例模型 B", "adapter": "demo", "model": "alternative", "effort": NSNull(),
         "cost": "metered", "private": true, "canMain": true, "canLead": true, "local": false]] // l10n:content generic demo seat
    static let catalogModelOptions: [String: Any] = [
        "example/subscription:model@high": [["id": "model", "label": "示例模型", "efforts": ["low", "high", "max"], "defaultEffort": "high"]], // l10n:content generic demo model
        "example/api:alternative": [["id": "alternative", "label": "示例模型 B", "efforts": [String](), "defaultEffort": NSNull()]]] // l10n:content generic demo model
    /// A task gone on for a day, as the owner's long ones are: 25 rounds of his words and a full report (`tasklong`,
    ///: where scrolling, the keyboard and going back are slow shows only at this length).
    static let longTimeline: [[String: Any]] = (0..<25).flatMap { i -> [[String: Any]] in
        let at = now - Int64(25 - i) * 1_800_000
        return [["kind": "owner", "at": at, "text": "第 \(i + 1) 轮：接着做，顺手把上一轮说的两处也改掉。", "status": "answered", "id": 1000 + i],
                ["kind": "report", "ref": "report:long-\(i)", "at": at + 900_000, "text": "第 \(i + 1) 轮做完了。\n\n" + report]]
    }

    static func response(_ path: String) -> Data {
        switch path {
        case "/app/team": return json(teamSettings)
        case "/app/ais": return json(aiSettings)
        case "/api/accounts": return json(aiAccounts)
        case "/app/team/rules/draft": return json(["kind": "写文档", "lane": "draft", "seats": ["example/subscription:model@high", "example/api:alternative"]])
        case let cloud where cloud.hasPrefix("/v1/"): return DemoCloud.response(cloud)
        case "/api/highlights": return json(highlights)
        case "/api/seats":
            let rosterPages = ["ai-source", "ai-model"].contains(DesignDemoView.argument("-HeyaDesignDemo") ?? "")
            return json(["seats": rosterPages ? catalogSeats : names.map { seat in
                ["name": seat.0, "label": seat.1, "adapter": "demo", "cost": "free", "private": false, "canMain": true, "canLead": true, "local": false]
                    .merging(seatModels[seat.0] ?? [:]) { _, own in own }
            }, "main": ["seat": "opus", "label": "Opus"], "roles": ["write": ["codex"], "review": ["sonnet"], "draft": ["opus"]],
            "models": ["seats": rosterPages ? catalogModelOptions : modelOptions]]
                // newtask-friend: a friend's Mac, its seats ordered from its accounts, so New task shows no delegation or lock.
                .merging(DesignDemoView.argument("-HeyaDesignDemo") == "newtask-friend" ? ["recommended": ["write": ["codex"], "review": ["sonnet"], "draft": ["opus"]]] : [:]) { own, _ in own })
        case "/api/tasks/lock":
            return json(["makers": [["maker": "anthropic", "label": "Anthropic", "lead": ["opus", "sonnet"], "dispatch": [String]()],
                                    ["maker": "openai", "label": "OpenAI", "lead": ["codex"], "dispatch": ["codex-read"]]],
                         "notice": ["你贴进来的内容和图片，选的这家照样看得到", "这家自己的工具（联网搜索等）照样会用"]]) // l10n:content 演示锁定说明
        case "/api/seats/status":
            return json(["seats": names.enumerated().map { i, n -> [String: Any] in
                var row: [String: Any] = ["name": n.0, "state": i < 4 ? "working" : i < 6 ? "error" : i == 6 ? "paused" : "idle", "working": i == 0 ? 2 : 1]
                if i == 4 { row["error"] = "登录失效" }; if i == 5 { row["error"] = "503" }; if i == 6 { row["until"] = Int64(Calendar.current.date(bySettingHour: 22, minute: 18, second: 0, of: Date())!.timeIntervalSince1970 * 1000) }
                // aiw dispatches to all but the main chat's seats; 千问 is switched off.
                row["switchable"] = !["opus", "sonnet", "local"].contains(n.0); row["disabled"] = n.0 == "qwen"
                return row
            }, "dispatch": ["off": true, "until": NSNull()],
            "dispatches": [["owner": ["kind": "task", "task": 912], "state": "running", "startedAt": live - 12 * 60_000,
                            "activity": ["lastAt": live - 60_000, "steps": [
                                ["text": "读 README.md", "at": live - 60_000], // l10n:content demo activity
                                ["text": "搜代码", "at": live - 120_000]]]]], // l10n:content demo activity
            // Claude near its week's end (red in a task's header), Codex light.
            "quota": [["name": "claude", "at": Int64(Date().timeIntervalSince1970 * 1000),
                       "windows": [["window": "week", "used": 84, "resetsAt": Int64(Date().timeIntervalSince1970 * 1000) + 86_400_000]]],
                      ["name": "codex", "at": Int64(Date().timeIntervalSince1970 * 1000) - 3_600_000,
                       "windows": [["window": "week", "used": 16, "resetsAt": Int64(Date().timeIntervalSince1970 * 1000) + 4 * 86_400_000]]]]])
        case "/api/plugins": return json(["plugins": [["name": "english"]]])
        case "/api/plugins/english/api/packs":
            return json(["version": 2, "courses": [["id": "xingrong", "title": "星荣英语", "lessons": [
                ["pack": "l1", "lesson": 1, "title": "第1课", "count": 61, "position": 0, "studied": 2],
                ["pack": "l2", "lesson": 2, "title": "第2课", "count": 61, "position": 12, "studied": 0]]]],
                "packs": [["id": "own", "title": "日常问候", "count": 10, "position": 3, "studied": 1]], "current": "l2"]) // l10n:content 离线课程目录演示
        case "/api/plugins/english/api/session": return json(["version": 1, "today": ["typed": 12, "seconds": 180, "streak": 3]])

        case "/api/tasks": return json(["tasks": tasks])
        case "/api/tasks/dirs": return json(["dirs": ["/Users/demo/code/heya", "/Users/demo/code/heya-site", "/Users/demo/notes"]])
        case "/api/computers": return json(["computers": [["id": "d_home", "name": "home-mac", "mode": "peer", "reading": ["receivedAt": 1, "status": ["capacity": 2, "running": 0]]],
                                                          ["id": "d_office", "name": "office-mini", "mode": "peer"]], "self": ["name": "studio-mac"]]) // l10n:content 演示电脑名
        case "/api/tasks/1" where DesignDemoView.argument("-HeyaDesignDemo") == "tasklong" || DesignDemoView.argument("-HeyaDesignDemo") == "topbar-scroll": return json(["task": tasks[0], "timeline": longTimeline])
        case "/api/tasks/1":
            return json(["task": tasks[0], "timeline": [
                ["kind": "heya", "at": now - 3600000, "text": "按暗色 A 稿重做首页和任务详情，先核对数据来源。"],
                ["kind": "owner", "at": now - 3300000, "text": "照这个方向做，座位不要卡片。"],
                ["kind": "report", "ref": "report:demo-1", "at": now - 3000000, "text": "首页细线表已排好，状态改为形状加文字。"],
                ["kind": "owner", "at": now - 2400000, "text": "这两张作参考，任务往来直接展开。", "reply": ["ref": "report:demo-1", "kind": "report", "at": now - 3000000, "text": "首页细线表已排好，状态改为形状加文字。"], "attachments": [["id": "demo-image-1", "mime": "image/png", "size": 100], ["id": "demo-image-2", "mime": "image/png", "size": 100]]],
                ["kind": "report", "ref": "report:demo-2", "at": now - 600000, "text": report, "changes": "App/Views/HomeView.swift +84 -62\nApp/Views/TasksView.swift +120 -90"],
                ["kind": "review", "ref": "review:1", "at": now - 590000, "text": "#1 首页改版做完了，我核对过截图和测试，有一处要你定：任务往来要不要默认展开。"]
            ]])
        case "/api/tasks/20" where DesignDemoView.argument("-HeyaDesignDemo") == "children-error":
            return json(["task": failedChildFamily, "timeline": []])
        case "/api/tasks/20":
            var parent = family
            parent["children"] = DesignDemoView.argument("-HeyaDesignDemo") == "topbar-board" ? (0..<24).map { i in
                var child = familyChildren[i % familyChildren.count]
                child["id"] = 2000 + i
                return child
            } : familyChildren
            return json(["task": parent, "timeline": [
                ["kind": "owner", "at": now - 5400000, "text": "把派单改成一单一台电脑，测试、上线验收、文档分开做。", "status": "answered", "id": 200],
                ["kind": "report", "ref": "report:demo-20", "at": now - 240000, "text": "写测试那一单做完了：新加的 12 个测试都过了。上线验收还等你在下面批一条命令。"],
            ]])
        case "/api/tasks/909": // the subtask's own record, for its card's sheet and 看全部记录
            return json(["task": ["id": 909, "title": "上线验收", "status": "idle", "parent": 20, "plan": ["done": 4, "total": 6, "steps": [
                    ["text": "换上新版", "done": true], ["text": "核对版本号", "done": true], ["text": "清掉旧构建", "done": true],
                    ["text": "发审批", "done": true], ["text": "重启后台", "done": false], ["text": "核对日志", "done": false]]]],
                "timeline": [
                    ["kind": "owner", "at": now - 3000000, "text": "把新版换上去，重启后核对一遍日志。", "status": "answered", "id": 9090],
                    ["kind": "report", "ref": "report:demo-909a", "at": now - 1800000, "text": "新版已经换到这台电脑上，版本号对得上。"],
                    ["kind": "report", "ref": "report:demo-909b", "at": now - 300000, "text": "要重启后台才能生效，重启大约十秒，期间消息先排着。已经发了审批，等你批准这条命令。"],
                ]])
        case "/api/tasks/10":
            return json(["task": tasks[8], "timeline": [
                ["kind": "owner", "at": now - 500000, "text": "帮我注册一个海外账号", "status": "answered", "id": 100],
                ["kind": "report", "ref": "report:demo-10", "at": now - 30000, "text": "问你：登录用主邮箱还是备用邮箱？资料已准备好，选好就填表提交。"],
            ]])
        case "/api/tasks/5":
            return json(["task": tasks[4], "timeline": [
                ["kind": "owner", "at": now - 900000, "text": "装一版到模拟器看看", "status": "answered", "id": 50],
                ["kind": "report", "ref": "report:demo-5", "at": now - 300000, "text": "构建还在后台跑，跑完我再装。"],
            ]])
        case "/api/tasks/6":
            return json(["task": tasks[5], "timeline": [
                ["kind": "owner", "at": now - 900000, "text": "仿做 1in8b.life 并部署到 Pages", "status": "answered", "id": 60],
                ["kind": "report", "ref": "report:demo-6", "at": now - 600000, "text": "已部署，链接在这里。\n\n要你定：要不要绑自己的域名？直接回「绑域名」或「先不绑」就行。"],
            ]])
        case "/api/todos":
            return json(["items": [
                ["id": 3, "title": "Heya iOS 补 Sessions 页", "detail": "你问手机上怎么没有 Sessions。\n要先加接口。", "origin": "mac-a 2026-11-01 21:10", "createdAt": now - 86400000, "closedAt": NSNull(), "closeNote": NSNull()],
                ["id": 5, "title": "x_daily 恢复后核对一周", "detail": "看 schedule_runs 有没有漏。", "origin": "mac-b 2026-10-31 09:02", "createdAt": now - 160000000, "closedAt": NSNull(), "closeNote": NSNull()],
                ["id": 2, "title": "9334 守护脚本换 CfT", "detail": "", "origin": "mac-a 2026-10-30 18:40", "createdAt": now - 250000000, "closedAt": now - 3600000, "closeNote": "已换，10-30 起跑 Chrome for Testing"],
                ["id": 7, "title": "机票价格提醒", "detail": "", "origin": NSNull(), "createdAt": now - 50000000, "closedAt": NSNull(), "closeNote": NSNull()],
            ]])
        case "/api/research":
            return json(["reports": [
                ["slug": "agent-memory", "title": "编程代理怎么记住上下文", "question": "Claude Code、Codex 这类工具怎么跨会话记事？", "status": "published", "created": "2026-10-30", "published": "2026-10-31", "tweet": "", "url": "https://example.com/agent-memory"],
                ["slug": "ios-input", "title": "手机聊天输入框的好做法", "question": "主流聊天 App 的输入框怎么排？", "status": "draft", "created": "2026-11-02", "published": "", "tweet": "", "url": ""],
            ]])
        case "/api/research/agent-memory":
            return json(["report": ["slug": "agent-memory", "title": "编程代理怎么记住上下文", "question": "Claude Code、Codex 这类工具怎么跨会话记事？", "status": "published", "created": "2026-10-30", "published": "2026-10-31", "tweet": "", "url": "https://example.com/agent-memory",
                                    "body": "## 摘要\n\n多数工具靠**项目里的说明文件**加一份可写的记忆目录。\n\n- 说明文件随仓库走\n- 记忆按事实一条一个\n\n## 结论\n\n先做说明文件，再做记忆。"]])
        case "/api/toolkit":
            let cell = { (v: String, s: String) -> [String: Any] in ["version": v, "state": s] }
            return json(["checkedAt": now - 5400000, "machines": [["name": "example-mac-a", "checkedAt": now - 5400000], ["name": "example-mac-b", "checkedAt": now - 91800000, "triedAt": now - 5400000, "error": "unreachable"]],
                         "tools": [["name": "use", "cells": ["example-mac-a": cell("0.15.5", "current"), "example-mac-b": cell("0.15.5", "current")]],
                                   ["name": "chrome-use", "cells": ["example-mac-a": ["version": "1.5.280", "state": "behind", "latest": "1.5.281"], "example-mac-b": cell("1.5.281", "current")]],
                                   ["name": "sample-device", "cells": ["example-mac-a": ["version": "0.27.39", "state": "pinned", "pinned": "Self Runner fork build, deployed from source", "fork": ["state": "behind", "behind": 3]], "example-mac-b": ["version": "0.27.39", "state": "pinned", "pinned": "fork build with 1Password login"]]],
                                   ["name": "sample-profile", "cells": ["example-mac-a": ["version": NSNull(), "state": "manual", "note": "installed version has no upgrade command"], "example-mac-b": ["version": NSNull(), "state": "manual"]]],
                                   ["name": "sample-messenger", "cells": ["example-mac-a": cell("1.19.17", "current")]]]])
        case "/api/pending": return json(["items": pending])
        case "/api/history":
            let events: [[String: Any]] = [
                ["id": 1, "kind": "in", "via": "app", "outlet": "app", "text": "帮我核对今天的任务。", "createdAt": now - 120000],
                ["id": 2, "kind": "out", "type": "reply", "outlet": "app", "text": "已核对，四个任务都在继续。\n\n| 仓库 | 任务 |\n| --- | --- |\n| heya | 首页、图片 |\n| aiw | 派单恢复 |\n\n**下一步**先处理等你决定的事。", "createdAt": now - 100000],
                ["id": 3, "kind": "in", "via": "app", "outlet": "app", "text": "按这张图继续。", "attachments": [["id": "demo-image-1"]], "createdAt": now - 80000],
                ["id": 4, "kind": "out", "type": "approval", "outlet": "app", "text": "", "approval": approval, "createdAt": now - 60000],
                ["id": 5, "kind": "out", "type": "reply", "outlet": "app", "text": "#6 部署好了，有两处要你定。", "tasks": [6], "createdAt": now - 30000]
            ]

            return json(["events": events.reversed().map { $0 }, "oldest": 1, "watermark": 13, "hasMore": false])
        default: return json([:])
        }
    }
}

@MainActor
struct DesignDemoView: View {
    static let demoReport = try! JSONDecoder().decode(ResearchReport.self, from: Data(#"{"slug":"agent-memory","title":"编程代理怎么记住上下文","question":"Claude Code、Codex 这类工具怎么跨会话记事？","status":"published","created":"2026-10-30","published":"2026-10-31","url":"https://example.com/agent-memory"}"#.utf8))

    static var page: String? { argument("-HeyaDesignDemo") }
    static var showsComposerDemo: Bool { page == "children" && argument("-HeyaDemoComposer") == "yes" }
    nonisolated static func argument(_ name: String) -> String? {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: name), args.indices.contains(i + 1) else { return nil }
        return args[i + 1]
    }
    let page: String
    @State private var chat: ChatModel
    static let demoURL = URL(string: "https://demo.invalid")!
    init(page: String) {
        self.page = page
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DesignDemoProtocol.self]
        let session = URLSession(configuration: config)
        let client = APIClient(baseURL: Self.demoURL, signer: RequestSigner(key: SoftwareDeviceKey()), deviceId: "demo", session: session, streamSession: session, checksAPIVersion: false)
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("heya-design")
        let chat = ChatModel(client: client, queue: SendQueue(store: MemoryOutboxStore(), files: OutboxFiles(directory: temp)), sleep: { _ in try await Task.sleep(for: .seconds(3600)) }, attachmentDirectory: temp)
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 320, height: 200))
        let bytes = renderer.pngData { context in
            UIColor(Palette.card2).setFill(); context.fill(CGRect(x: 0, y: 0, width: 320, height: 200))
            ("heya / 暗色 A\n细线表 · 参考" as NSString).draw(at: CGPoint(x: 24, y: 50), withAttributes: [.font: Typeface.uiFont(size: 22), .foregroundColor: Palette.inkUI])
        }
        chat.attachments.store(bytes, for: "demo-image-1"); chat.attachments.store(bytes, for: "demo-image-2")
        let history = try! APIClient.decode(HistoryPage.self, DesignFixtures.response("/api/history"))
        let pending = try! APIClient.decode(PendingList.self, DesignFixtures.response("/api/pending"))
        let tasks = try! APIClient.decode(TaskList.self, DesignFixtures.response("/api/tasks"))
        let progress = RoundProgress.parse(String(decoding: DesignFixtures.json(["phase": "working", "startedAt": Int64(Date().timeIntervalSince1970 * 1000) - 45000, "step": ["summary": "正在核对四个后台任务", "at": Int64(Date().timeIntervalSince1970 * 1000)]]), as: UTF8.self))
        // "apps": nothing waiting, so the Apps group is on the first screen.
        // "english-none", "-dot", "-done", "-left": nothing waiting on entering English; the others add some later.
        let quiet = page == "apps" || page.hasPrefix("english-")
        // "columns": the four groups, a few of each and no cards, so all four are on one screen.
        let columns = page == "columns"
        let familyFixture = page == "children-error" || page == "children-error-row" ? DesignFixtures.failedChildFamily : DesignFixtures.family
        let family = page.hasPrefix("children") ? [try! APIClient.decode(TaskSummary.self, DesignFixtures.json(familyFixture))] : []
        let waitTask = Self.waitReasonTask(page)
        let shown = waitTask.map { [$0] } ?? (columns ? tasks.tasks.filter { [3, 12, 4, 6, 11].contains($0.id) }
            : family.isEmpty ? tasks.tasks : family + tasks.tasks.filter { [12, 4, 11].contains($0.id) })
        let incompatibility: APIIncompatibility? = switch page {
        case "backend-too-old", "send-after-mac-upgrade": .backendTooOld
        case "app-too-old": .appTooOld
        default: nil
        }
        let queuedDemo = page == "send-after-mac-upgrade"
        if queuedDemo { chat.queue.enqueue("请继续核对任务状态") } // l10n:content 演示消息
        chat.configureDesignDemo(events: queuedDemo ? [] : history.events, pending: page == "children" || page == "children-board" ? [try! APIClient.decode(PendingItem.self, DesignFixtures.json(DesignFixtures.familyCard))]
                                    : quiet || columns || waitTask != nil || !family.isEmpty ? [] : pending.items, tasks: quiet ? [] : shown, progress: queuedDemo ? nil : progress, incompatibility: incompatibility)
        if page == "highlights", let data = try? APIClient.decode(Highlights.self, DesignFixtures.json(DesignFixtures.highlights)) {
            chat.highlights.configureDesignDemo(data, expanded: Set(data.digests.filter { $0.eventId == 905 || $0.task != nil }.map { HighlightsModel.key("digest", $0) }))
        }
        if Self.showsComposerDemo {
            let draft = chat.drafts.task(20)
            draft.text = "请对照这张参考图，核对任务页的输入和滚动。\n键盘展开时，我想继续检查前面的对话。\n确认长文字可以继续修改，图片也在草稿里。" // l10n:content 演示草稿
            draft.images.add { bytes }
        }
        _chat = State(initialValue: chat)
    }
    private static func waitReasonTask(_ page: String) -> TaskSummary? {
        let reason: [String: Any]
        let columnReason: String
        let detail: String
        let why: String
        switch page {
        case "wait-approval": (reason, columnReason) = (["kind": "approval"], "card")
            why = "2 张卡等你批" // l10n:content 演示接口文案
            detail = "等你批准发布构建" // l10n:content 演示任务副标题
        case "wait-question": (reason, columnReason) = (["kind": "question"], "decide")
            why = "要你定" // l10n:content 演示接口文案
            detail = "确认用哪个邮箱接收回执" // l10n:content 演示任务副标题
        case "wait-do": (reason, columnReason) = (["kind": "do"], "do")
            why = "要你做" // l10n:content 演示接口文案
            detail = "请上传审核所需的附件" // l10n:content 演示任务副标题
        case "wait-auth": (reason, columnReason) = (["kind": "auth", "machineName": "B"], "stuck")
            why = "要去 B 登录" // l10n:content 演示接口文案
            detail = "B 上的会话需要重新登录" // l10n:content 演示任务副标题
        case "wait-error": (reason, columnReason) = (["kind": "error"], "error")
            why = "出错了" // l10n:content 演示接口文案
            detail = "发布构建失败" // l10n:content 演示任务副标题
        case "wait-stale": (reason, columnReason) = (["kind": "auth", "machineName": "B", "stale": true], "stuck")
            why = "要去 B 登录 · 状态可能过时" // l10n:content 演示接口文案
            detail = "上次看到 B 上的会话需要重新登录" // l10n:content 演示任务副标题
        default: return nil
        }
        return try! APIClient.decode(TaskSummary.self, DesignFixtures.json([
            "id": 1372, "title": "核对任务状态", "status": "idle", "column": "you", // l10n:content 演示任务
            "columnReason": columnReason, "waitReason": reason,
            "activity": ["kind": "you", "why": why, "who": ["id": 1372, "title": "核对任务状态"]], // l10n:content 演示接口数据
            "step": ["summary": detail, "at": 0]
        ]))
    }

    var body: some View {
        Group {
            switch page {
            case let cloud where cloud.hasPrefix("cloud-"): DemoCloud.view(cloud)
            case "model-source": DemoModelSource()
            case "agents", "agents-friend", "agents-old": NavigationStack { AgentsView(chat: chat) }
            case "team", "dispatch": NavigationStack { AgentDispatchView(chat: chat) }
            case "ai-source", "ai-model", "ai-add-api": DemoAIPage(chat: chat, page: page)
            case "language": NavigationStack { LanguageView() }
            case "theme": NavigationStack { ThemeView() }
            case "devices": NavigationStack { DeviceSettingsView(chat: chat, cloud: DemoCloud.settingsModel()) }
            case "photos": PhotoPickerView(limit: 9) { _ in } // Heya's own picker on the simulator's library
            default:
                english(HeyaTabs(chat: chat,
                         cloud: page == "settings" ? DemoCloud.settingsModel() : nil,
                         tab: page == "settings" ? .settings : page == "newtask" || page == "newtask-friend" ? .new : .home,
                         path: page == "task" || page == "tasklong" || page == "topbar-scroll" ? [.task(1)] : page == "children" || page == "children-board" || page == "children-error" || page == "topbar-board" ? [.task(20)] : page == "taskplan" ? [.task(10)] : page == "taskbg" ? [.task(5)] : page == "taskidle" || page == "closesheet" ? [.task(6)] : page == "todo" ? [.todos] : page == "research" ? [.research] : page == "toolkit" ? [.toolkit] : page == "report" ? [.research, .report(Self.demoReport)] : page == "chat" || page == "send-after-mac-upgrade" ? [.chat] : page == "highlights" ? [.highlights] : []))
            }
        }
            .task { await chat.seats.load(); await chat.seats.loadStatus() }
            .onDisappear { chat.stop() }
            // As the app's root sets it.
            .tint(Palette.accentInk)
    }

    /// English's tab: entered, then for "-dot" a round started and a task come to wait, for "-done" the round
    /// finished seven minutes in with a new report too, for "-left" the owner gone back Home after it.
    private func english(_ tabs: HeyaTabs) -> HeyaTabs {
        guard page.hasPrefix("english") else { return tabs }
        var tabs = tabs
        let chat = chat, page = page
        tabs.demo = { features, select in
            await features.apps.load()
            select(.feature("english"))
            guard page != "english", page != "english-none" else { return }
            try? await Task.sleep(for: .seconds(1))
            let lists = HomeLists.make(tasks: [], pending: [])
            features.enter("english", lists: lists, tasks: [], now: Date().addingTimeInterval(page == "english-dot" ? -60 : -7 * 60 - 20))
            features.contexts["english"]?.tell(.started)
            try? await Task.sleep(for: .seconds(3))
            let all = (try? APIClient.decode(TaskList.self, DesignFixtures.response("/api/tasks")).tasks) ?? []
            chat.configureDesignDemo(events: [], pending: [], tasks: all.filter { [7, 8, 6].contains($0.id) }, progress: nil)
            guard page != "english-dot" else { return }
            features.contexts["english"]?.tell(.finished(units: 5, seconds: 420))
            if page == "english-left" { select(.home) }
        }
        return tabs
    }
}
#endif
