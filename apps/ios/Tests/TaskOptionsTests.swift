import XCTest
@testable import Heya

@MainActor
final class TaskOptionsTests: XCTestCase {
    func testDefaultEffortIsLastAndAutoUsesReadySubscription() throws {
        let data = Data(#"{"models":[{"choice":"anthropic/claude-opus-5-5","selection":{"ns":"anthropic","id":"claude-opus-5-5"},"label":"Opus 5.5","maker":"anthropic","efforts":[null,"high","low","medium"],"local":null}],"computers":[{"id":"local","name":"office","self":true},{"id":"home","name":"home","self":false}],"cells":[{"choice":"anthropic/claude-opus-5-5","effort":null,"computer":"local","state":"metered-consent"},{"choice":"anthropic/claude-opus-5-5","effort":null,"computer":"home","state":"ready","billing":"subscription"}]}"#.utf8)
        let options = try JSONDecoder().decode(TaskOptions.self, from: data)
        let model = options.models[0]
        XCTAssertEqual(SeatEffort.ordered(model.efforts.compactMap { $0 }) + model.efforts.filter { $0 == nil }, ["low", "medium", "high", nil])
        XCTAssertEqual(SeatEffort.ordered([]) + [nil], [nil])
        XCTAssertEqual(SeatEffort.ordered(["high", "ultra"]), ["high", "ultra"])
        XCTAssertEqual(L.newTask.effortDefault, "默认")
        L.with(.en) { XCTAssertEqual(L.newTask.effortDefault, "Default") }
        XCTAssertEqual(options.cell(model.choice, nil, "")?.computer, "home")
        XCTAssertEqual(options.cell(model.choice, nil, "")?.state, "ready")
        XCTAssertNil(options.autoMetered(model.choice, nil))
    }

    func testNewTaskModelDeviceCellsAndMeteredConsent() throws {
        let data = Data(#"{"models":[{"choice":"anthropic/claude-opus-5-5","selection":{"ns":"anthropic","id":"claude-opus-5-5"},"label":"Opus 5.5","maker":"anthropic","efforts":["medium"],"local":null}],"computers":[{"id":"local","name":"office","self":true},{"id":"home","name":"home","self":false}],"cells":[{"choice":"anthropic/claude-opus-5-5","effort":"medium","computer":"local","state":"ready"},{"choice":"anthropic/claude-opus-5-5","effort":"medium","computer":"home","state":"metered-consent"}]}"#.utf8)
        let options = try JSONDecoder().decode(TaskOptions.self, from: data)
        XCTAssertEqual(options.models.count, 1)
        XCTAssertEqual(options.cell(options.models[0].choice, "medium", "")?.computer, "local")
        XCTAssertEqual(options.cell(options.models[0].choice, "medium", "home")?.state, "metered-consent")
        XCTAssertNil(options.cell(options.models[0].choice, "ultra", "home"))
        let selection = TaskSelection(model: options.models[0].selection, effort: nil)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(selection)) as? [String: Any])
        XCTAssertTrue(object["effort"] is NSNull)
        var request = CreateTaskRequest(prompt: "hello")
        request.selection = selection
        XCTAssertNil(request.meteredOk)
        request.meteredOk = true
        XCTAssertNil(CreateTaskRequest(prompt: "next").meteredOk)
    }
    ///: on Auto a metered-only model is pickable and names the computer it pins; ready ones are left to Auto.
    func testAutoMeteredPinsComputer() throws {
        let model = TaskModelRef(ns: "deepseek", id: "v4")
        let options = TaskOptions(models: [.init(choice: "deepseek/v4", selection: model, label: "DeepSeek", maker: "deepseek", efforts: [nil], local: nil)],
                                  computers: [.init(id: "home", name: "home", isSelf: false), .init(id: "local", name: "office", isSelf: true)], cells: [
            .init(choice: "deepseek/v4", effort: nil, computer: "home", state: "metered-consent", why: nil),
            .init(choice: "deepseek/v4", effort: nil, computer: "local", state: "metered-consent", why: nil),
            .init(choice: "anthropic/opus", effort: nil, computer: "local", state: "ready", why: nil),
            .init(choice: "anthropic/opus", effort: nil, computer: "home", state: "metered-consent", why: nil)])
        XCTAssertEqual(options.autoMetered("deepseek/v4", nil)?.id, "local")
        XCTAssertNil(options.autoMetered("anthropic/opus", nil))
        XCTAssertNil(options.autoMetered("missing", nil))
    }
    ///: the tier left alone never lands on the metered account's no-tier cell.
    func testEffortLeftAloneTakesANamedTierNotMetered() throws {
        let opus = "anthropic/claude-opus-5-5", tiers = ["low", "medium", "high", "xhigh", "max"]
        func options(_ efforts: [String?], lowReady: Bool = true) -> TaskOptions {
            TaskOptions(models: [.init(choice: opus, selection: TaskModelRef(ns: "anthropic", id: "claude-opus-5-5"), label: "Opus 5.5", maker: "anthropic", efforts: efforts, local: nil),
                                 .init(choice: "deepseek/v4", selection: TaskModelRef(ns: "deepseek", id: "v4"), label: "DeepSeek", maker: "deepseek", efforts: [nil], local: nil)],
                        computers: [.init(id: "local", name: "office", isSelf: true)],
                        cells: tiers.map { .init(choice: opus, effort: $0, computer: "local", state: $0 == "low" && !lowReady ? "blocked" : "ready", why: nil) } + [
                            .init(choice: opus, effort: nil, computer: "local", state: "metered-consent", why: nil),
                            .init(choice: "deepseek/v4", effort: nil, computer: "local", state: "metered-consent", why: nil)])
        }
        // The subscription's five tiers and the metered account's none, in either order the offers came in.
        for efforts in [tiers + [nil], [nil] + tiers] as [[String?]] {
            let table = options(efforts)
            let tier = table.effort(opus, nil, "")
            XCTAssertEqual(tier, "low")
            XCTAssertEqual(table.cell(opus, tier, "")?.state, "ready")
            XCTAssertEqual(table.effort(opus, "ultra", ""), "low", "a tier the model does not take")
            XCTAssertEqual(table.effort(opus, "ultra", "local"), "low")
            XCTAssertEqual(table.effort(opus, "high", ""), "high", "a tier picked stays")
            XCTAssertNil(table.effort(opus, nil, "local"), "默认 picked with its computer pinned stays, and still asks")
        }
        XCTAssertEqual(options(tiers + [nil], lowReady: false).effort(opus, nil, ""), "medium", "the first tier a computer runs ready")
        XCTAssertNil(options(tiers + [nil]).effort("deepseek/v4", nil, ""), "a model with no named tier keeps none")
        XCTAssertNil(options(tiers + [nil]).effort("deepseek/v4", "high", ""))
        XCTAssertEqual(options(tiers + [nil]).effort("missing", "high", ""), "high")
    }
    func testTiersListLightToHeavy() {
        // The backend lists tiers by name; the panel lists them light to heavy, unknown ones after.
        XCTAssertEqual(SeatEffort.ordered(["high", "low", "max", "medium", "xhigh", "ultra"]), ["low", "medium", "high", "xhigh", "max", "ultra"])
    }
    ///: the panel's maker step follows the order models first come in, each maker's models under it; the models
    /// naming no maker share one group where the first of them comes.
    func testModelGroupsByMakerInFirstAppearanceOrder() {
        func model(_ choice: String, _ label: String, _ maker: String?) -> TaskOptions.Model {
            TaskOptions.Model(choice: choice, selection: TaskModelRef(ns: "x", id: choice), label: label, maker: maker,
                              efforts: [nil], local: nil)
        }
        let options = TaskOptions(models: [
            model("anthropic/opus", "Opus 5.5", "anthropic"),
            model("deepseek/v4", "DeepSeek V4", "deepseek"),
            model("anthropic/sonnet", "Sonnet 5.5", "anthropic"),
            model("local/qwen", "Qwen", nil),
            model("deepseek/r1", "DeepSeek R1", "deepseek"),
            model("local/llama", "Llama", nil),
        ], computers: [], cells: [])
        let groups = options.modelGroups()
        XCTAssertEqual(groups.map(\.maker), ["anthropic", "deepseek", nil])
        XCTAssertEqual(groups.map { $0.models.map(\.choice) },
                       [["anthropic/opus", "anthropic/sonnet"],
                        ["deepseek/v4", "deepseek/r1"],
                        ["local/qwen", "local/llama"]])
        XCTAssertEqual(groups.last?.id, "\u{0}maker-other")
        let otherFirst = TaskOptions(models: [model("local/qwen", "Qwen", nil),
                                              model("anthropic/opus", "Opus 5.5", "anthropic")],
                                     computers: [], cells: [])
        XCTAssertEqual(otherFirst.modelGroups().map(\.maker), [nil, "anthropic"])
    }
    func testNewTaskLocalModelAndRefusalReasons() throws {
        let model = TaskModelRef(ns: "local", id: "qwen")
        let options = TaskOptions(models: [.init(choice: "local/qwen", selection: model, label: "Qwen", maker: "qwen", efforts: [nil], local: "home")], computers: [], cells: [
            .init(choice: "local/qwen", effort: nil, computer: "local", state: "blocked", why: "model-missing"),
            .init(choice: "local/qwen", effort: nil, computer: "home", state: "ready", why: nil)])
        XCTAssertEqual(options.cell("local/qwen", nil, "")?.computer, "home")
        for why in ["computer-offline", "computer-old", "model-missing", "effort-unsupported", "seat-private", "lock-maker", "cannot-lead", "paused"] {
            XCTAssertNotNil(L.newTask.computerError(why))
        }
    }
    ///: a model only a handed-jobs tool has is greyed saying which tool; one paused in Settings says so.
    func testHandedOnlyAndPausedSayWhy() throws {
        let data = Data(#"{"models":[{"choice":"tencent/hy4-preview","selection":{"ns":"tencent","id":"hy4-preview"},"label":"Hy4 Preview","maker":"tencent","efforts":[null],"local":null}],"computers":[{"id":"local","name":"home","self":true}],"cells":[{"choice":"tencent/hy4-preview","effort":null,"computer":"local","state":"blocked","why":"cannot-lead","tool":"WorkBuddy"}]}"#.utf8)
        let options = try JSONDecoder().decode(TaskOptions.self, from: data)
        XCTAssertEqual(options.cell("tencent/hy4-preview", nil, "local")?.note, "只在 WorkBuddy 里能用，不能主导任务")
        XCTAssertEqual(TaskOptions.Cell(choice: "x/y", effort: nil, computer: "local", state: "blocked", why: "paused").note, "在设置里暂停了")
        XCTAssertEqual(TaskOptions.Cell(choice: "x/y", effort: nil, computer: "local", state: "blocked", why: "cannot-lead").note, "只接派出去的活，不能主导任务")
    }
}

@MainActor
final class TaskOptionsCompatibilityTests: XCTestCase {
    func testEmptyCatalogFallsBackAndPrivateQueryIsSent() async {
        let server = StubServer { _ in .json(#"{"models":[],"computers":[],"cells":[]}"#) }
        let model = SeatsModel(client: server.client())
        await model.loadTaskOptions(privateWork: true)
        XCTAssertNil(model.taskOptions)
        XCTAssertTrue(server.requests(to: "/api/task-options").first?.target.contains("privateWork=true") == true)
    }
    func testOldServerFallsBack() async {
        let server = StubServer { _ in .json(#"{"error":"not-found"}"#, status: 404) }
        let model = SeatsModel(client: server.client())
        await model.loadTaskOptions()
        XCTAssertNil(model.taskOptions)
    }
}
