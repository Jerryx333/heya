import XCTest
@testable import Heya

@MainActor
final class EnglishCircleTests: XCTestCase {
    private let fixture = #"{"me":{"key":"me","name":"我","named":false,"hidden":true},"peers":[{"key":"a","name":"小王","online":true,"active":true,"today":12,"streak":5},{"key":"b","name":"小李","online":true,"active":false,"today":1,"streak":2}],"prefs":{"notifyStarts":true}}"#
    func testCircleParsingAndFailureClears() async throws {
        let fixture = fixture
        let server = StubServer { _ in .json(fixture) }
        let circle = EnglishCircle(context: FeatureContext(name: "english", client: server.client()))
        await circle.refresh()
        XCTAssertEqual(circle.view?.summary, "2 人在线：小王、小李")
        XCTAssertEqual(circle.view?.peers.first?.active, true)
        XCTAssertEqual(circle.view?.peers.first?.today, 12)
        XCTAssertEqual(server.requests(to: "/api/circle?app=english").count, 1)
        server.setHandler { _ in .offline() }
        await circle.refresh()
        XCTAssertNil(circle.view)
        XCTAssertTrue(circle.failed)
    }
    func testHiddenDiscardsInFlight() async throws {
        let fixture = fixture
        let server = StubServer { _ in .json(fixture).delayed(0.1) }
        let circle = EnglishCircle(context: FeatureContext(name: "english", client: server.client()))
        let fetch = Task { await circle.refresh() }
        try await Task.sleep(for: .milliseconds(20))
        circle.hidden()
        await fetch.value
        XCTAssertNil(circle.view)
    }

    func testNoCloudAndEmptyAndLongNames() throws {
        let decoder = JSONDecoder()
        let none = try decoder.decode(EnglishCircleView.self, from: Data(#"{"me":null,"peers":[],"prefs":{"notifyStarts":false}}"#.utf8))
        XCTAssertNil(none.me)
        XCTAssertEqual(none.summary, "现在没人在线")
        let long = fixture.replacingOccurrences(of: "小王", with: String(repeating: "王", count: 20))
        XCTAssertTrue(try decoder.decode(EnglishCircleView.self, from: Data(long.utf8)).summary.hasSuffix("…等 2 人"))
    }
    func testFirstNameAndPreferences() async throws {
        let fixture = fixture
        let server = StubServer { request in request.method == "GET" ? .json(fixture) : .json("{}") }
        let circle = EnglishCircle(context: FeatureContext(name: "english", client: server.client()))
        await circle.refresh()
        XCTAssertEqual(circle.view?.me?.named, false)
        circle.name = ""
        await circle.saveName(first: true)
        XCTAssertTrue(server.requests(to: "/api/circle/profile").isEmpty)
        circle.name = "小王"
        await circle.saveName(first: true)
        let profile = try XCTUnwrap(server.requests(to: "/api/circle/profile").last)
        XCTAssertEqual(profile.json?["name"] as? String, "小王")
        XCTAssertEqual(profile.json?["hidden"] as? Bool, false)
        await circle.save("/api/circle/prefs", ["notifyStarts": false])
        XCTAssertEqual(server.requests(to: "/api/circle/prefs").last?.json?["notifyStarts"] as? Bool, false)
    }
    func testCircleSummaryAndKeptValidationInEnglish() async throws {
        let view = try JSONDecoder().decode(EnglishCircleView.self, from: Data(fixture.utf8))
        let circle = EnglishCircle(context: FeatureContext(name: "english", client: StubServer { _ in .offline() }.client()))
        await circle.saveName(first: true)
        L.with(.en) {
            XCTAssertEqual(view.summary, "2 online: 小王, 小李")
            XCTAssertEqual(ET.t.onlineSummary([]), "No one is online right now")
            XCTAssertEqual(ET.t.onlineSummary(["A"]), "1 online: A")
            XCTAssertEqual(ET.t.peerStats(1, 1), "1 sentence today · 1-day streak")
            XCTAssertEqual(ET.t.peerStats(2, 3), "2 sentences today · 3-day streak")
            XCTAssertEqual(circle.error, "Enter a name with 1–20 characters and no line breaks.")
        }
        XCTAssertEqual(view.summary, "2 人在线：小王、小李")
        XCTAssertEqual(circle.error, "名字请填 1 到 20 个字，不要换行")
    }

    ///: an away row says when the companion's page was last open; no time kept still says 离线.
    func testAwayRowSaysWhenLastSeen() throws {
        let now = Date(timeIntervalSince1970: 1_794_720_694)
        func peer(_ ago: TimeInterval?) throws -> EnglishCircleView.Peer {
            let seen = ago.map { #","seen":\#(Int64((now.timeIntervalSince1970 - $0) * 1000))"# } ?? ""
            return try JSONDecoder().decode(EnglishCircleView.Peer.self, from: Data(#"{"key":"c","name":"阿青","online":false,"active":false,"today":0,"streak":0\#(seen)}"#.utf8))
        }
        XCTAssertEqual(try peer(nil).away(now: now), "离线")
        XCTAssertEqual(try peer(20).away(now: now), "刚刚在线")
        XCTAssertEqual(try peer(-60).away(now: now), "刚刚在线")
        XCTAssertEqual(try peer(5 * 60).away(now: now), "5 分钟前在线")
        XCTAssertEqual(try peer(3 * 3600 + 59 * 60).away(now: now), "3 小时前在线")
        XCTAssertEqual(try peer(25 * 3600).away(now: now), "1 天前在线")
        let nine = try peer(9 * 86400), one = try peer(25 * 3600), offline = try peer(nil)
        L.with(.en) {
            XCTAssertEqual(nine.away(now: now), "Seen 9 days ago")
            XCTAssertEqual(one.away(now: now), "Seen 1 day ago")
            XCTAssertEqual(offline.away(now: now), "Offline")
        }
    }


    /// 扔东西: the throw goes to heya's route with the picked thing; the ammo heya says is kept; no ammo, refused
    /// say so without another request; consecutive throws with ammo succeed.
    func testThrow() async throws {
        let fixture = #"{"me":{"key":"me","name":"example-user","named":true,"hidden":false,"throws":true},"peers":[{"key":"0123456789ab","name":"el","online":true,"active":false,"today":1,"streak":1}],"prefs":{"notifyStarts":true},"ammo":1}"#
        let server = StubServer { request in
            switch request.target {
            case "/api/circle/throw": return .json(#"{"ammo":0}"#)
            case "/api/circle/earn": return .json(#"{"ammo":1}"#)
            default: return .json(fixture)
            }
        }
        let circle = EnglishCircle(context: FeatureContext(name: "english", client: server.client()))
        await circle.refresh()
        XCTAssertEqual(circle.view?.canThrow, true)
        XCTAssertEqual(circle.view?.me?.takes, true)
        circle.item = .tomato
        await circle.throwAt(circle.view!.peers[0])
        let sent = try XCTUnwrap(server.requests(to: "/api/circle/throw").first?.body)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: sent) as? [String: String])
        XCTAssertEqual(body, ["app": "english", "to": "0123456789ab", "item": "tomato"])
        XCTAssertEqual(circle.view?.ammo, 0)
        XCTAssertEqual(circle.throwNote, "砸中 el 了")
        await circle.throwAt(circle.view!.peers[0])
        XCTAssertEqual(server.requests(to: "/api/circle/throw").count, 1)
        XCTAssertEqual(circle.throwNote, "每打对一题攒一个")
        XCTAssertNil(circle.gained)
        await circle.earn()  // a screen typed right: heya counts it and the +1 shows
        XCTAssertEqual(circle.view?.ammo, 1)
        XCTAssertNotNil(circle.gained)
        XCTAssertEqual(try XCTUnwrap(server.requests(to: "/api/circle/earn").first?.body), Data(#"{"app":"english"}"#.utf8))
        await circle.throwAt(circle.view!.peers[0])
        XCTAssertEqual(circle.throwNote, "砸中 el 了")
        XCTAssertEqual(server.requests(to: "/api/circle/throw").count, 2)
        let old = try JSONDecoder().decode(EnglishCircleView.self, from: Data(self.fixture.utf8))
        XCTAssertFalse(old.canThrow, "an older heya shows no throwing")
    }

    /// What was thrown shows once the screen is up; one that waited is a summary of who threw what.
    func testHits() throws {
        let hits = EnglishHits(context: FeatureContext(name: "english", client: StubServer { _ in .offline() }.client()))
        let frame = { (late: Bool, items: String) in
            FeatureFrames.Frame(name: "circle-throw", data: Data(#"{"app":"english","late":\#(late),"items":[\#(items)]}"#.utf8), tick: 1)
        }
        hits.take(frame(false, #"{"id":"a1","from":{"key":"k","name":"el"},"item":"egg","at":1}"#))
        hits.take(FeatureFrames.Frame(name: "circle-throw", data: Data(#"{"app":"other","items":[{"id":"x","from":{"key":"k","name":"x"},"item":"egg","at":1}]}"#.utf8), tick: 2))
        XCTAssertEqual(hits.hits.count, 1)
        let now = Date()
        hits.show(at: now)
        XCTAssertFalse(hits.late)
        hits.show(at: now.addingTimeInterval(3.1))
        XCTAssertTrue(hits.hits.isEmpty)
        hits.take(frame(true, #"{"id":"b1","from":{"key":"k","name":"el"},"item":"egg","at":1},{"id":"b2","from":{"key":"k","name":"el"},"item":"egg","at":2},{"id":"b3","from":{"key":"k","name":"el"},"item":"flower","at":3},{"id":"b4","from":{"key":"t","name":"测试号"},"item":"leaf","at":4}"#))
        XCTAssertEqual(hits.summary, "你不在时 el 扔了你 2 个鸡蛋、1 朵花；测试号 扔了你 1 片菜叶")
        hits.clear()
        hits.take(frame(true, #"{"id":"n7","from":{"key":"k","name":"el"},"item":"egg","n":7}"#))
        XCTAssertEqual(hits.summary, "你不在时 el 扔了你 7 个鸡蛋")
        // Come while in the background (shown over 2 s later): a summary even when heya did not say late.
        hits.clear()
        hits.take(frame(false, #"{"id":"c1","from":{"key":"k","name":"el"},"item":"tomato","at":5}"#))
        hits.show(at: Date().addingTimeInterval(5))
        XCTAssertTrue(hits.late)
    }

    ///: an away peer decodes, sorts between online and offline, is not
    /// counted online, and its row spells out 「离开 · N 分钟前在线」; an older
    /// cloud that omits away behaves as before.
    func testAwayStatusSortingAndCount() throws {
        let fixture = #"{"me":{"key":"me","name":"我","named":true,"hidden":false},"peers":[{"key":"c","name":"离线者","online":false,"active":false,"today":0,"streak":0},{"key":"b","name":"离开者","online":false,"active":false,"away":true,"seen":1794720394000,"today":1,"streak":2},{"key":"a","name":"在线者","online":true,"active":false,"today":3,"streak":4}],"prefs":{"notifyStarts":true}}"#
        let view = try JSONDecoder().decode(EnglishCircleView.self, from: Data(fixture.utf8))
        XCTAssertEqual(view.peers.map(\.name), ["离线者", "离开者", "在线者"])
        XCTAssertEqual(view.sortedPeers.map(\.name), ["在线者", "离开者", "离线者"])
        XCTAssertEqual(view.summary, "1 人在线：在线者")
        let away = view.peers[1]
        XCTAssertTrue(away.isAway)
        let now = Date(timeIntervalSince1970: 1_794_720_694)
        XCTAssertEqual(ET.t.awaySeen(away.away(now: now)), "离开 · 5 分钟前在线")
        L.with(.en) {
            XCTAssertEqual(ET.t.awaySeen(away.away(now: now)), "Away · Seen 5m ago")
        }
        let old = try JSONDecoder().decode(EnglishCircleView.self, from: Data(fixture.replacingOccurrences(of: "\"away\":true,", with: "").utf8))
        XCTAssertFalse(old.peers[1].isAway)
        XCTAssertEqual(old.summary, view.summary)
    }
}
