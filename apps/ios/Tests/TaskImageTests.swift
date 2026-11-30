import XCTest
@testable import Heya

@MainActor
final class TaskImageTests: XCTestCase {
    private let detail = #"{"task":{"id":1,"title":"任务","status":"running"},"timeline":[]}"#
    private var image: PreparedImage { PreparedImage(data: Data([1, 2, 3]), mime: "image/jpeg", width: 1, height: 1) }

    /// Opening a task acknowledges its new report once, as on the Mac; the page polls without sending it again.
    func testOpeningATaskMarksItsNewReportSeenOnce() async throws {
        let body = #"{"task":{"id":1,"title":"任务","status":"idle","latestReport":"task:1:2","unseen":true},"timeline":[]}"#
        let server = StubServer { request in
            request.method == "GET" ? .json(body) : StubResponse(status: 204)
        }
        let model = TaskPanelModel(client: server.client(), id: 1)
        await model.refresh()
        await model.refresh()
        let seen = server.requests(to: "/api/tasks/1/seen")
        XCTAssertEqual(seen.count, 1)
        XCTAssertEqual(seen.first?.json?["report"] as? String, "task:1:2")
    }

    func testTaskMessageWithTextAndImageOnly() async throws {
        for text in ["看图继续", ""] {
            let body = detail
            let server = StubServer { request in
                if request.target == "/api/attachments" { return .json(#"{"id":"image-1"}"#, status: 201) }
                if request.method == "GET" { return .json(body) }
                return .json(#"{"requestId":"app:one"}"#)
            }
            let model = TaskPanelModel(client: server.client(), id: 1)
            await model.refresh()
            let sent = await model.send(text, images: [image])
            XCTAssertTrue(sent)
            let request = try XCTUnwrap(server.requests(to: "/api/tasks/1/messages").first)
            XCTAssertEqual(request.json?["text"] as? String, text)
            XCTAssertEqual(request.json?["attachments"] as? [String], ["image-1"])
            XCTAssertNotNil(request.json?["clientId"] as? String)
            XCTAssertTrue(request.signatureValid(publicKey: Fixture.key().publicKeyX963))
        }
    }

    func testAttachmentConflictReuploadsOnceKeepingClientIDAndText() async throws {
        let uploads = Counter(), sends = Counter()
        let body = detail
        let server = StubServer { request in
            if request.target == "/api/attachments" { return .json("{\"id\":\"image-\(uploads.next())\"}", status: 201) }
            if request.method == "GET" { return .json(body) }
            return sends.next() == 1 ? .error(409, "attachment") : .json(#"{"requestId":"app:one"}"#)
        }
        let model = TaskPanelModel(client: server.client(), id: 1)
        await model.refresh()
        let sent = await model.send("", images: [image])
        XCTAssertTrue(sent)
        let requests = server.requests(to: "/api/tasks/1/messages")
        XCTAssertEqual(requests.count, 2)
        XCTAssertEqual(requests[0].json?["clientId"] as? String, requests[1].json?["clientId"] as? String)
        XCTAssertEqual(requests.map { $0.json?["attachments"] as? [String] }, [["image-1"], ["image-2"]])
        XCTAssertEqual(server.requests(to: "/api/attachments").count, 2)
    }

    func testSecondAttachmentConflictStopsAndPreservesPending() async {
        let body = detail
        let server = StubServer { request in
            if request.target == "/api/attachments" { return .json(#"{"id":"image-1"}"#, status: 201) }
            return request.method == "GET" ? .json(body) : .error(409, "attachment")
        }
        let model = TaskPanelModel(client: server.client(), id: 1)
        await model.refresh()
        let sent = await model.send("原话", images: [image])
        XCTAssertFalse(sent)
        XCTAssertEqual(model.pending?.text, "原话")
        XCTAssertEqual(server.requests(to: "/api/attachments").count, 2)
    }

    func testTransportRetryKeepsUploadedPictureAndOriginalMessage() async throws {
        let body = detail, sends = Counter()
        let server = StubServer { request in
            if request.target == "/api/attachments" { return .json(#"{"id":"image-1"}"#, status: 201) }
            if request.method == "GET" { return .json(body) }
            return sends.next() == 1 ? .offline() : .json(#"{"requestId":"app:one"}"#)
        }
        let model = TaskPanelModel(client: server.client(), id: 1)
        await model.refresh()
        let first = await model.send("原话", images: [image])
        XCTAssertFalse(first)
        let second = await model.send("不应该发送")
        XCTAssertTrue(second)
        XCTAssertEqual(server.requests(to: "/api/attachments").count, 1)
        let posts = server.requests(to: "/api/tasks/1/messages")
        XCTAssertEqual(posts[0].json?["clientId"] as? String, posts[1].json?["clientId"] as? String)
        XCTAssertEqual(posts[1].json?["text"] as? String, "原话")
    }

    func testComposerClearsOnTapAndKeepsNewWordsAfterSend() async throws {
        let body = detail
        let server = StubServer { request in
            if request.method == "GET" { return .json(body) }
            if request.target == "/api/attachments" { return .json(#"{"id":"image-1"}"#, status: 201) }
            return .json(#"{"requestId":"app:one"}"#)
        }
        let model = TaskPanelModel(client: server.client(), id: 1)
        await model.refresh()
        let draft = TaskDraft(text: "原话", onChange: {})
        draft.images.restore([image])
        draft.replying = TaskReply(ref: "task:1:2", quote: "回报选段")
        draft.editing = 2

        let attempt = try XCTUnwrap(model.sendFromDraft(draft))
        XCTAssertTrue(model.busy)
        XCTAssertEqual(draft.text, "")
        XCTAssertTrue(draft.images.images.isEmpty)
        XCTAssertNil(draft.replying)
        XCTAssertNil(draft.editing)
        XCTAssertTrue(server.requests(to: "/api/tasks/1/messages").isEmpty)

        draft.text = "原话"
        let sent = await attempt.value
        XCTAssertTrue(sent)
        XCTAssertEqual(draft.text, "原话")
        let request = try XCTUnwrap(server.requests(to: "/api/tasks/1/messages").first)
        XCTAssertEqual(request.json?["attachments"] as? [String], ["image-1"])
        XCTAssertEqual(request.json?["reply"] as? String, "task:1:2")
        XCTAssertEqual(request.json?["quote"] as? String, "回报选段")
    }

    func testComposerFailureRestoresOriginalAndRetriesSameRequest() async throws {
        let body = detail, sends = Counter()
        let server = StubServer { request in
            if request.method == "GET" { return .json(body) }
            if request.target == "/api/attachments" { return .json(#"{"id":"image-1"}"#, status: 201) }
            return sends.next() == 1 ? .offline() : .json(#"{"requestId":"app:one"}"#)
        }
        let model = TaskPanelModel(client: server.client(), id: 1)
        await model.refresh()
        let draft = TaskDraft(text: "原话", onChange: {})
        let reply = TaskReply(ref: "task:1:2", quote: "回报选段")
        draft.images.restore([image])
        draft.replying = reply

        let first = try XCTUnwrap(model.sendFromDraft(draft))
        let failed = await first.value
        XCTAssertFalse(failed)
        XCTAssertEqual(draft.text, model.pending?.text)
        XCTAssertEqual(draft.images.ready, [image])
        XCTAssertEqual(draft.replying, reply)

        let retry = try XCTUnwrap(model.sendFromDraft(draft))
        XCTAssertEqual(draft.text, "")
        XCTAssertTrue(draft.images.images.isEmpty)
        XCTAssertNil(draft.replying)
        let sent = await retry.value
        XCTAssertTrue(sent)
        let requests = server.requests(to: "/api/tasks/1/messages")
        XCTAssertEqual(requests.count, 2)
        let original = try XCTUnwrap(requests.first?.json)
        let retried = try XCTUnwrap(requests.last?.json)
        XCTAssertEqual(NSDictionary(dictionary: original), NSDictionary(dictionary: retried))
        XCTAssertEqual(server.requests(to: "/api/attachments").count, 1)
    }

    func testComposerFailureAndPendingRetryKeepNewDraft() async throws {
        let body = detail, sends = Counter()
        let server = StubServer { request in
            if request.method == "GET" { return .json(body) }
            return sends.next() == 1 ? .offline() : .json(#"{"requestId":"app:one"}"#)
        }
        let model = TaskPanelModel(client: server.client(), id: 1)
        await model.refresh()
        let draft = TaskDraft(text: "原话", onChange: {})
        let first = try XCTUnwrap(model.sendFromDraft(draft))
        draft.text = "新话"
        let failed = await first.value
        XCTAssertFalse(failed)
        XCTAssertEqual(draft.text, "新话")

        let retry = try XCTUnwrap(model.sendFromDraft(draft))
        XCTAssertEqual(draft.text, "新话")
        let sent = await retry.value
        XCTAssertTrue(sent)
        XCTAssertEqual(draft.text, "新话")
        XCTAssertEqual(server.requests(to: "/api/tasks/1/messages").compactMap { $0.json?["text"] as? String }, ["原话", "原话"])
    }

    func testNewTaskBodyWithImagesAndConflictReupload() async throws {
        let uploads = Counter(), starts = Counter()
        let server = StubServer { request in
            if request.target == "/api/attachments" { return .json("{\"id\":\"image-\(uploads.next())\"}", status: 201) }
            return starts.next() == 1 ? .error(409, "attachment") : .json(#"{"id":2}"#)
        }
        let model = SeatsModel(client: server.client())
        let created = await model.createTask(CreateTaskRequest(title: "标题", prompt: "按图核对", cwd: "/work/demo", seat: "codex"), images: [image])
        XCTAssertNotNil(created)
        let requests = server.requests(to: "/api/tasks")
        XCTAssertEqual(requests.count, 2)
        XCTAssertEqual(requests[1].json?["prompt"] as? String, "按图核对")
        XCTAssertEqual(requests[1].json?["title"] as? String, "标题")
        XCTAssertEqual(requests[1].json?["cwd"] as? String, "/work/demo")
        XCTAssertEqual(requests[1].json?["seat"] as? String, "codex")
        XCTAssertEqual(requests[1].json?["attachments"] as? [String], ["image-2"])
        XCTAssertNil(requests[1].json?["clientId"], "新任务合同没有幂等 ID")
    }

    func testNewTaskDoesNotAutomaticallyRetryAnUncertainResult() async throws {
        let starts = Counter()
        let server = StubServer { request in
            if request.target == "/api/attachments" { return .json(#"{"id":"image-1"}"#, status: 201) }
            return starts.next() == 1 ? .offline() : .json(#"{"id":2}"#)
        }
        let model = SeatsModel(client: server.client())
        let request = CreateTaskRequest(title: "标题", prompt: "说明")
        let first = await model.createTask(request, images: [image])
        XCTAssertNil(first)
        XCTAssertEqual(server.requests(to: "/api/tasks").count, 1)
        let second = await model.createTask(request, images: [image])
        XCTAssertNotNil(second)
        XCTAssertEqual(server.requests(to: "/api/attachments").count, 1)
    }

    func testTimelineAttachmentsAndOldFields() throws {
        let json = #"{"task":{"id":1,"title":"旧任务","status":"idle","kind":"codex"},"timeline":[{"kind":"owner","text":"","at":1,"attachments":[{"id":"one","mime":"image/png","size":12}]},{"kind":"heya","text":"说明","at":2,"attachments":[{"id":"two","mime":"image/jpeg","size":24}]},{"kind":"report","at":3,"text":"旧回报","changes":"file.swift +1"}]}"#
        let decoded = try APIClient.decode(TaskDetail.self, Data(json.utf8))
        XCTAssertEqual(decoded.timeline[0].attachments?.first?.id, "one")
        XCTAssertEqual(decoded.timeline[1].attachments?.first?.size, 24)
        XCTAssertNil(decoded.timeline[2].attachments)
        XCTAssertEqual(decoded.timeline[2].changes, "file.swift +1")
        XCTAssertEqual(decoded.task.seatKey, "codex")
        let old = try APIClient.decode(TaskDetail.self, Data(detail.utf8))
        XCTAssertTrue(old.timeline.isEmpty)
        let request = try APIClient.encode(TaskMessage(clientId: "old", text: "旧文字"))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: request) as? [String: Any])
        XCTAssertNil(object["attachments"])
        XCTAssertEqual(object["text"] as? String, "旧文字")
    }
}
