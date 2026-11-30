import XCTest
@testable import Heya

final class EventDecodingTests: XCTestCase {
    private func decode(_ json: String) throws -> ChatEvent {
        try JSONDecoder().decode(ChatEvent.self, from: Data(json.utf8))
    }

    func testContractExampleInEvent() throws {
        let event = try decode("""
        {"id":123,"kind":"in","outlet":"app","text":"帮我看看今天的日程","createdAt":1792690000000,"via":"app","clientId":"6f1c0f6e-2b7a-4c3e-9d4f-1a2b3c4d5e6f"}
        """)
        XCTAssertEqual(event.id, 123)
        XCTAssertEqual(event.kind, .incoming)
        XCTAssertEqual(event.outlet, .app)
        XCTAssertEqual(event.text, "帮我看看今天的日程")
        XCTAssertEqual(event.createdAt, 1_792_690_000_000)
        XCTAssertEqual(event.via, "app")
        XCTAssertEqual(event.clientId, "6f1c0f6e-2b7a-4c3e-9d4f-1a2b3c4d5e6f")
        XCTAssertNil(event.type)
        XCTAssertEqual(event.date, Date(timeIntervalSince1970: 1_792_690_000))
    }

    func testOutEventWithoutReplyTo() throws {
        let event = try decode(#"{"id":124,"kind":"out","outlet":"discord-dm","text":"**好**","createdAt":1792690001000,"type":"reply"}"#)
        XCTAssertEqual(event.kind, .outgoing)
        XCTAssertEqual(event.outlet, .discordDM)
        XCTAssertEqual(event.type, .reply)
        XCTAssertNil(event.replyTo, "phase 1 servers do not send replyTo")
        // A phase 2 server may; it is read, not required.
        let later = try decode(#"{"id":125,"kind":"out","outlet":"app","text":"x","type":"reply","replyTo":"app:abc"}"#)
        XCTAssertEqual(later.replyTo, "app:abc")
    }

    func testSessionEventHasNoOutlet() throws {
        let event = try decode(#"{"id":126,"kind":"session","text":"","createdAt":1792690002000}"#)
        XCTAssertEqual(event.kind, .session)
        XCTAssertNil(event.outlet)
        XCTAssertEqual(event.text, "")
        // Without a reason (the first session, one after a crash, or phase 1 history) the rule says only that a
        // session began.
        XCTAssertEqual(EventDisplay.of(event), EventDisplay(side: .divider, tags: [], note: nil, text: "Heya 开了个新会话"))
    }

    func testUnknownKindTypeAndFieldsDoNotBreakDecoding() throws {
        let progress = try decode(#"{"id":127,"kind":"progress","text":"step","steps":[1,2],"nested":{"a":null}}"#)
        XCTAssertEqual(progress.kind, .unknown("progress"))
        XCTAssertNil(EventDisplay.of(progress), "unknown kinds are not shown")

        let card = try decode(#"{"id":128,"kind":"out","outlet":"app","text":"?","type":"card","buttons":["a"]}"#)
        XCTAssertEqual(card.type, .unknown("card"))
        XCTAssertNil(EventDisplay.of(card), "unknown out types are not shown")

        let oddOutlet = try decode(#"{"id":129,"kind":"in","outlet":"telegram","text":"hi","via":"carrier-pigeon"}"#)
        XCTAssertEqual(oddOutlet.outlet, .unknown("telegram"))
        XCTAssertEqual(EventDisplay.of(oddOutlet)?.side, .owner)
        XCTAssertEqual(EventDisplay.of(oddOutlet)?.tags, [])
    }

    func testMissingOrMistypedOptionalFields() throws {
        let bare = try decode(#"{"id":130,"kind":"out"}"#)
        XCTAssertEqual(bare.text, "")
        XCTAssertNil(bare.outlet)
        XCTAssertNil(bare.createdAt)
        XCTAssertNil(bare.type)
        XCTAssertEqual(EventDisplay.of(bare)?.side, .heya, "an out event without a type is still shown as text")

        let mistyped = try decode(#"{"id":131,"kind":"in","outlet":5,"text":null,"createdAt":"yesterday","clientId":7}"#)
        XCTAssertNil(mistyped.outlet)
        XCTAssertEqual(mistyped.text, "")
        XCTAssertNil(mistyped.createdAt)
        XCTAssertNil(mistyped.clientId)

        let fractional = try decode(#"{"id":132,"kind":"in","createdAt":1792690000000.0}"#)
        XCTAssertEqual(fractional.createdAt, 1_792_690_000_000)
    }

    func testIdAndKindAreRequired() {
        XCTAssertThrowsError(try decode(#"{"kind":"in","text":"x"}"#))
        XCTAssertThrowsError(try decode(#"{"id":1,"text":"x"}"#))
        XCTAssertThrowsError(try decode(#"{"id":"1","kind":"in"}"#))
    }

    func testHistoryPageSkipsUnreadableEvents() throws {
        let json = historyJSON([
            eventJSON(12, kind: "out"),
            #"{"kind":"in","text":"no id"}"#,
            eventJSON(10, kind: "in", outlet: "discord-home", via: "discord"),
            #"{"id":9,"kind":"wobble"}"#,
        ], oldest: 3, watermark: 12)
        let page = try JSONDecoder().decode(HistoryPage.self, from: Data(json.utf8))
        XCTAssertEqual(page.events.map(\.id), [12, 10, 9])
        XCTAssertEqual(page.oldest, 3)
        XCTAssertEqual(page.watermark, 12)
    }

    func testHelloAndOtherResponses() throws {
        let hello = try JSONDecoder().decode(StreamHello.self, from: Data(#"{"watermark":40,"oldest":0,"serverTime":1792690000000}"#.utf8))
        XCTAssertEqual(hello, StreamHello(watermark: 40, oldest: 0, serverTime: 1_792_690_000_000))
        let me = try JSONDecoder().decode(MeResponse.self, from: Data(#"{"deviceId":"d","name":"iPhone","fingerprint":"F","status":"pending","extra":1}"#.utf8))
        XCTAssertEqual(me.status, "pending")
    }

    func testDisplayRules() throws {
        func display(_ json: String) throws -> EventDisplay? { EventDisplay.of(try decode(json)) }

        XCTAssertEqual(try display(#"{"id":1,"kind":"in","outlet":"app","text":"hi","via":"app","clientId":"c"}"#),
                       EventDisplay(side: .owner, tags: [], note: nil, text: "hi"))
        XCTAssertEqual(try display(#"{"id":2,"kind":"in","outlet":"discord-dm","text":"hi","via":"discord"}"#)?.tags, ["Discord 私聊"])
        XCTAssertEqual(try display(#"{"id":3,"kind":"in","outlet":"discord-home","text":"run","via":"schedule"}"#)?.tags, ["主频道", "定时任务"])
        XCTAssertEqual(try display(#"{"id":4,"kind":"out","outlet":"discord-home","text":"ok","type":"notice"}"#),
                       EventDisplay(side: .heya, tags: [], note: nil, text: "ok"))
        // Without the structured fields an approval or question cannot be a card; its text is shown instead.
        XCTAssertEqual(try display(#"{"id":5,"kind":"out","outlet":"app","text":"rm -rf?","type":"approval"}"#)?.note, "审批")
        XCTAssertEqual(try display(#"{"id":6,"kind":"out","outlet":"app","text":"which?","type":"question"}"#)?.note, "提问")
        // An image event without attachments (sent before pictures reached the App) has nothing to fetch.
        XCTAssertEqual(try display(#"{"id":7,"kind":"out","outlet":"app","text":"a chart","type":"image"}"#)?.note, "图片 · 这张在 App 里看不到")
    }
}
