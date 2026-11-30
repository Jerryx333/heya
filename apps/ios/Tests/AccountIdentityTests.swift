import XCTest
@testable import Heya

final class AccountIdentityTests: XCTestCase {
    @MainActor
    func testMainSeatSheetKeepsDirectAndCLISelectableIndependentlyOfCanLead() async throws {
        let cli = Seat(identity: "api", name: "cli", label: "API", adapter: "claude", model: "opus", effort: nil,
                       cost: "paid", private: true, canMain: true, canLead: true, local: false)
        let direct = Seat(identity: "api", name: "direct", label: "API", adapter: "native-api", model: "opus", effort: nil,
                          cost: "paid", private: true, canMain: true, canLead: false, local: false)
        let blocked = Seat(name: "blocked", label: "Task only", adapter: "aiw", model: nil, effort: nil,
                           cost: "free", private: false, canMain: false, canLead: false, local: false)
        let data = try JSONEncoder().encode(SeatsResponse(seats: [cli, direct, blocked],
            main: MainSeat(seat: "direct", label: "API", model: "opus", effort: nil), roles: SeatRoles(), models: nil))
        let server = StubServer { request in
            switch request.target {
            case "/api/seats": return .json(String(decoding: data, as: UTF8.self))
            case "/api/messages": return .json(#"{"requestId":"app:ok"}"#)
            default: return .error(404, "not-found")
            }
        }
        let chat = ChatModel(client: server.client(), queue: SendQueue(store: MemoryOutboxStore()), sleep: SleepRecorder(.hang).sleep)
        defer { chat.stop() }
        await chat.seats.load()
        let sheet = MainSeatSheet(chat: chat)
        XCTAssertEqual(sheet.mainSeats.map(\.name), ["cli", "direct"])
        XCTAssertEqual(sheet.otherSeats.map(\.name), ["blocked"])
        XCTAssertTrue(try XCTUnwrap(sheet.mainSeats.first { $0.name == chat.seats.main?.seat }).canMain)
        XCTAssertEqual(chat.seats.leadSeats().map(\.name), ["cli"])
        XCTAssertTrue(chat.seats.selectMain(seat: "direct", effort: "high", chat: chat))
        await eventually { server.requests(to: "/api/messages").count == 1 }
        await eventually { chat.queue.items.isEmpty }
        XCTAssertEqual(server.requests(to: "/api/messages").first?.json?["text"] as? String, "/effort high")
        // Load a main chat on CLI: the same-identity direct connection can still be chosen.
        let cliData = try JSONEncoder().encode(SeatsResponse(seats: [cli, direct],
            main: MainSeat(seat: "cli", label: "API", model: "opus", effort: nil), roles: SeatRoles(), models: nil))
        let cliServer = StubServer { request in
            request.target == "/api/seats" ? .json(String(decoding: cliData, as: UTF8.self)) : .json(#"{"requestId":"app:ok"}"#)
        }
        let cliChat = ChatModel(client: cliServer.client(), queue: SendQueue(store: MemoryOutboxStore()), sleep: SleepRecorder(.hang).sleep)
        defer { cliChat.stop() }
        await cliChat.seats.load()
        XCTAssertTrue(cliChat.seats.selectMain(seat: "direct", effort: nil, chat: cliChat))
        XCTAssertEqual(cliChat.queue.items.map(\.text), ["/seat direct"])
        XCTAssertFalse(cliChat.seats.selectMain(seat: "blocked", effort: nil, chat: cliChat))
    }

    @MainActor
    func testTaskDetailRestoresCurrentDirectAfterCanLeadFiltering() async throws {
        let cli = Seat(identity: "api", name: "cli", label: "API", adapter: "claude", model: "opus", effort: nil,
                       cost: "paid", private: true, canMain: true, canLead: true, local: false)
        let direct = Seat(identity: "api", name: "direct", label: "API", adapter: "native-api", model: "opus", effort: nil,
                          cost: "paid", private: true, canMain: false, canLead: false, local: false)
        let data = try JSONEncoder().encode(SeatsResponse(seats: [cli, direct], main: nil, roles: SeatRoles(), models: nil))
        let server = StubServer { request in
            request.target == "/api/seats" ? .json(String(decoding: data, as: UTF8.self)) : .error(404, "not-found")
        }
        let model = SeatsModel(client: server.client())
        await model.load()
        XCTAssertEqual(model.leadSeats().map(\.name), ["cli"])
        XCTAssertEqual(model.taskLeadSeats(keeping: "direct").map(\.name), ["cli", "direct"])
        XCTAssertEqual(identitySeats(model.taskLeadSeats(keeping: "direct"), keeping: "direct").map(\.name), ["direct"])
        XCTAssertEqual(model.taskLeadSeats(keeping: "cli").map(\.name), ["cli"])
    }
    func testLeadMergesOnlySameIdentityModelEffortAndPartitionsAvailability() {
        func seat(_ name: String, _ adapter: String, _ model: String, _ effort: String?) -> Seat {
            Seat(identity: "api", name: name, label: "API", adapter: adapter, model: model, effort: effort,
                 cost: "paid", private: true, canMain: true, canLead: true, local: false)
        }
        let cli = seat("cli", "claude", "opus", nil), direct = seat("direct", "native-api", "opus", nil)
        let other = seat("other", "claude", "sonnet", nil), tier = seat("tier", "claude", "opus", "high")
        let all = [cli, direct, other, tier]
        XCTAssertEqual(identitySeats(all, keeping: nil).map(\.name), ["cli", "other", "tier"])
        let lead = panelSeatGroups(all, keeping: nil, merge: true, isOff: { $0.name == "cli" })
        XCTAssertEqual(lead.on.map(\.name), ["direct", "other", "tier"])
        XCTAssertEqual(lead.off.map(\.name), ["cli"])
        let dispatch = panelSeatGroups(all, keeping: nil, merge: false, isOff: { _ in false })
        XCTAssertEqual(dispatch.on, all)
    }
    func testCredentialRowsPreferCLIAndKeepDirectSession() {
        func seat(_ name: String, _ adapter: String) -> Seat {
            Seat(identity: "api", name: name, label: "API", adapter: adapter, model: nil, effort: nil,
                 cost: "paid", private: true, canMain: true, canLead: true, local: false)
        }
        let direct = seat("direct", "native-api"), cli = seat("cli", "claude")
        XCTAssertEqual(identitySeats([direct, cli], keeping: nil).map(\.name), ["cli"])
        XCTAssertEqual(identitySeats([direct, cli], keeping: "direct").map(\.name), ["direct"])
    }
}
