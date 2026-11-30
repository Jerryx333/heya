import XCTest
@testable import Heya

final class ShareTests: XCTestCase {
    // MARK: Text the sheet starts with

    func testWebPageBecomesTitleThenLink() {
        let url = URL(string: "https://example.com/a?b=1")!
        XCTAssertEqual(ShareText.initial(title: " Example Domain ", url: url, text: nil), "Example Domain\nhttps://example.com/a?b=1")
        // Safari sometimes passes the link again as text, or no title at all.
        XCTAssertEqual(ShareText.initial(title: nil, url: url, text: url.absoluteString), "https://example.com/a?b=1")
        XCTAssertEqual(ShareText.initial(title: url.absoluteString, url: url, text: nil), "https://example.com/a?b=1")
    }

    func testSharedTextStaysAsItIs() {
        XCTAssertEqual(ShareText.initial(title: nil, url: nil, text: "  明天十点开会\n带电脑 "), "明天十点开会\n带电脑")
        XCTAssertEqual(ShareText.initial(title: "明天十点开会", url: nil, text: "明天十点开会"), "明天十点开会")
        XCTAssertEqual(ShareText.initial(title: nil, url: nil, text: nil), "")
    }

    // MARK: Sending

    private final class Counter: @unchecked Sendable {
        private let lock = NSLock()
        private var n = 0
        func next() -> Int {
            lock.lock()
            defer { lock.unlock() }
            n += 1
            return n
        }
    }

    private func server(messages: @escaping (Int) -> StubResponse = { _ in .json(#"{"requestId":"app:x"}"#) }) -> StubServer {
        let uploads = Counter()
        let posts = Counter()
        return StubServer { request in
            switch (request.method, request.target) {
            case ("POST", "/api/attachments"):
                return .json("{\"id\":\"\(String(format: "%032x", uploads.next()))\",\"mime\":\"image/jpeg\",\"size\":1}", status: 201)
            case ("POST", "/api/messages"): return messages(posts.next())
            default: return .error(404, "not-found")
            }
        }
    }

    func testPicturesGoUpFirstThenOneMessageCarriesThem() async throws {
        let server = server()
        let sender = ShareSender(client: server.client())
        try await sender.send(text: "第三个按钮的字被截断了", images: [Data([1]), Data([2])])

        let uploads = server.requests(to: "/api/attachments")
        XCTAssertEqual(uploads.map(\.body), [Data([1]), Data([2])])
        XCTAssertEqual(uploads.map { $0.header("Content-Type") }, ["image/jpeg", "image/jpeg"])
        let posts = server.requests(to: "/api/messages")
        XCTAssertEqual(posts.count, 1)
        XCTAssertEqual(posts[0].json?["text"] as? String, "第三个按钮的字被截断了")
        XCTAssertEqual(posts[0].json?["attachments"] as? [String], [String(format: "%032x", 1), String(format: "%032x", 2)])
        XCTAssertEqual(posts[0].json?["clientId"] as? String, sender.clientId)
        XCTAssertEqual(sender.clientId, sender.clientId.lowercased())
        XCTAssertNotNil(UUID(uuidString: sender.clientId))
    }

    func testRetryAfterNoNetworkKeepsTheClientIdAndUploads() async throws {
        let server = server(messages: { n in n == 1 ? .offline() : .json(#"{"requestId":"app:x"}"#) })
        let sender = ShareSender(client: server.client())
        do {
            try await sender.send(text: "", images: [Data([7])])
            XCTFail("the first try should fail")
        } catch {
            XCTAssertEqual(ShareSender.reason(error), "网络断开了")
        }
        try await sender.send(text: "", images: [Data([7])])

        XCTAssertEqual(server.requests(to: "/api/attachments").count, 1, "the picture went up once")
        let posts = server.requests(to: "/api/messages")
        XCTAssertEqual(posts.count, 2)
        XCTAssertEqual(Set(posts.compactMap { $0.json?["clientId"] as? String }), [sender.clientId])
    }

    func testRefusedUploadsGoUpAgainOnce() async throws {
        let server = server(messages: { n in n == 1 ? .error(409, "attachment") : .json(#"{"requestId":"app:x"}"#) })
        try await ShareSender(client: server.client()).send(text: "看这里", images: [Data([3])])
        XCTAssertEqual(server.requests(to: "/api/attachments").count, 2)
        let posts = server.requests(to: "/api/messages")
        XCTAssertEqual(posts.last?.json?["attachments"] as? [String], [String(format: "%032x", 2)])

        let stubborn = self.server(messages: { _ in .error(409, "attachment") })
        do {
            try await ShareSender(client: stubborn.client()).send(text: "看这里", images: [Data([3])])
            XCTFail("a second refusal should fail")
        } catch {
            XCTAssertEqual((error as? APIError)?.status, 409)
        }
        XCTAssertEqual(stubborn.requests(to: "/api/messages").count, 2)
    }

    func testReasonsSayWhatToDo() {
        XCTAssertEqual(ShareSender.reason(APIError.transport(.cannotConnectToHost)), "连不上你的 Mac，看看 Mac 上的 Heya 开着没有")
        XCTAssertEqual(ShareSender.reason(APIError.http(status: 403, code: "revoked", retryAfter: nil)),
                       "这台手机已被移出，打开 Heya 重新登录")
        XCTAssertEqual(ShareSender.reason(ImagePrepError.tooLarge), ImagePrepError.tooLarge.errorDescription)
    }
}
