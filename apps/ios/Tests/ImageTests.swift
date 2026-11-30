import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import Heya

/// Test pictures drawn with Core Graphics.
enum Pictures {
    /// A `width` × `height` picture in `type`. `noisy` makes it hard to compress; `clear` leaves it fully transparent.
    static func make(width: Int, height: Int, type: UTType = .png, noisy: Bool = false, clear: Bool = false,
                     properties: [CFString: Any] = [:]) -> Data {
        let space = CGColorSpace(name: CGColorSpace.sRGB)!
        let info = clear ? CGImageAlphaInfo.premultipliedLast.rawValue : CGImageAlphaInfo.noneSkipLast.rawValue
        let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: info)!
        if noisy {
            let count = context.bytesPerRow * height
            let bytes = context.data!.bindMemory(to: UInt8.self, capacity: count)
            var state: UInt32 = 2_463_534_242
            for i in 0..<count {
                state ^= state << 13
                state ^= state >> 17
                state ^= state << 5
                bytes[i] = UInt8(truncatingIfNeeded: state)
            }
        } else if !clear {
            context.setFillColor(CGColor(srgbRed: 0.77, green: 0.32, blue: 0.18, alpha: 1))
            context.fill(CGRect(x: 0, y: 0, width: width, height: height))
            context.setFillColor(CGColor(srgbRed: 0.98, green: 0.96, blue: 0.94, alpha: 1))
            context.fill(CGRect(x: 0, y: 0, width: width / 2, height: height / 2))
        }
        let image = context.makeImage()!
        let data = NSMutableData()
        let destination = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(destination, image, properties as CFDictionary)
        precondition(CGImageDestinationFinalize(destination), "could not write \(type)")
        return data as Data
    }

    static var canWriteHEIC: Bool {
        (CGImageDestinationCopyTypeIdentifiers() as? [String])?.contains(UTType.heic.identifier) == true
    }

    /// The RGB of the pixel in the middle.
    static func middlePixel(_ data: Data) -> [UInt8] {
        let source = CGImageSourceCreateWithData(data as CFData, nil)!
        let image = CGImageSourceCreateImageAtIndex(source, 0, nil)!
        var pixel = [UInt8](repeating: 0, count: 4)
        let context = CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        context.draw(image, in: CGRect(x: -image.width / 2, y: -image.height / 2, width: image.width, height: image.height))
        return Array(pixel.prefix(3))
    }

    static func properties(_ data: Data) -> [CFString: Any] {
        let source = CGImageSourceCreateWithData(data as CFData, nil)!
        return CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] ?? [:]
    }

    static func isJPEG(_ data: Data) -> Bool { data.starts(with: [0xFF, 0xD8, 0xFF]) }
}

/// What happens to a picked picture before it is sent.
final class ImagePrepTests: XCTestCase {
    func testLargePicturesShrinkToTheLongEdgeAndBecomeJPEG() throws {
        let wide = try ImagePrep.prepare(Pictures.make(width: 6000, height: 4500))
        XCTAssertEqual([wide.width, wide.height], [4096, 3072])
        XCTAssertEqual(wide.mime, "image/jpeg")
        XCTAssertTrue(Pictures.isJPEG(wide.data))
        XCTAssertEqual(ImagePrep.pixelSize(wide.data), CGSize(width: 4096, height: 3072))

        let tall = try ImagePrep.prepare(Pictures.make(width: 1500, height: 4500, type: .jpeg))
        XCTAssertEqual(tall.height, 4096)
        XCTAssertTrue((1365...1366).contains(tall.width), "\(tall.width)")

        // A phone screenshot goes up whole (: at 2048 it kept 942×2048).
        let screenshot = try ImagePrep.prepare(Pictures.make(width: 1206, height: 2622))
        XCTAssertEqual([screenshot.width, screenshot.height], [1206, 2622])

        let small = try ImagePrep.prepare(Pictures.make(width: 800, height: 600))
        XCTAssertEqual([small.width, small.height], [800, 600], "never made larger")
    }

    /// A tile crops its picture to fill it, so the shorter side keeps the tile's pixels, a long screenshot too.
    @MainActor func testTilesKeepTheShorterSideTheyNeed() async throws {
        XCTAssertEqual(ImagePrep.longEdge(for: CGSize(width: 1600, height: 800), shortEdge: 720, maxPixels: 2_000_000), 1440)
        XCTAssertEqual(ImagePrep.longEdge(for: CGSize(width: 300, height: 200), shortEdge: 720, maxPixels: 2_000_000), 300,
                       "never made larger")
        let long = ImagePrep.longEdge(for: CGSize(width: 1280, height: 4000), shortEdge: 720, maxPixels: 2_000_000)
        XCTAssertEqual(long, 2250, "720 across, past the 540 its 9:16 tile needs, under 2 MP")
        XCTAssertEqual(ImagePrep.longEdge(for: CGSize(width: 1280, height: 12800), shortEdge: 720, maxPixels: 2_000_000), 4472,
                       "a very long one keeps 2 MP")
        XCTAssertEqual(ImagePrep.longEdge(for: CGSize(width: 1280, height: 4000), shortEdge: .max, maxPixels: 12_000_000), 4000,
                       "the viewer keeps a long screenshot whole")

        let image = try await PictureLoader.decode(Pictures.make(width: 1280, height: 4000), key: "test-long", short: 720,
                                                   maxPixels: PictureLoader.tilePixels)
        XCTAssertGreaterThanOrEqual(min(image.width, image.height), 540, "\(image.width)×\(image.height)")
        XCTAssertLessThanOrEqual(image.width * image.height, PictureLoader.tilePixels + 4000)
        let whole = try await PictureLoader.decode(Pictures.make(width: 1280, height: 4000), key: "test-long", short: .max,
                                                   maxPixels: PictureLoader.viewerPixels)
        XCTAssertEqual([whole.width, whole.height], [1280, 4000])
    }

    /// The pictures kept are bounded by their bytes, those shown longest ago going first.
    @MainActor func testKeptPicturesGoOldestFirstPastTheBudget() async throws {
        PictureLoader.forgetAll()
        defer { PictureLoader.forgetAll() }
        let data = Pictures.make(width: 2600, height: 2600) // some 27 MB decoded: three fit, four do not
        for key in ["a", "b", "c"] {
            _ = try await PictureLoader.decode(data, key: key, short: .max, maxPixels: 9_000_000)
        }
        XCTAssertNotNil(PictureLoader.cachedImage("a", short: .max, maxPixels: 9_000_000), "a, just shown, stays")
        _ = try await PictureLoader.decode(data, key: "d", short: .max, maxPixels: 9_000_000)
        XCTAssertLessThanOrEqual(PictureLoader.keptBytes, PictureLoader.budget)
        XCTAssertNil(PictureLoader.cachedImage("b", short: .max, maxPixels: 9_000_000), "b, shown longest ago, goes")
        XCTAssertNotNil(PictureLoader.cachedImage("a", short: .max, maxPixels: 9_000_000))
        XCTAssertNotNil(PictureLoader.cachedImage("d", short: .max, maxPixels: 9_000_000))

        _ = try await PictureLoader.decode(data, key: "viewer", short: .max, maxPixels: 9_000_000, kept: false)
        XCTAssertNil(PictureLoader.cachedImage("viewer", short: .max, maxPixels: 9_000_000), "the viewer's are not kept")
    }

    func testHEICFromTheCameraBecomesJPEG() throws {
        try XCTSkipUnless(Pictures.canWriteHEIC, "this simulator cannot write HEIC")
        let heic = Pictures.make(width: 4032, height: 3024, type: .heic)
        XCTAssertFalse(Pictures.isJPEG(heic))
        let prepared = try ImagePrep.prepare(heic)
        XCTAssertTrue(Pictures.isJPEG(prepared.data))
        XCTAssertEqual([prepared.width, prepared.height], [4032, 3024], "a camera photo goes up at its size")
        XCTAssertLessThanOrEqual(prepared.data.count, ImagePrep.maxBytes)
    }

    func testRotationIsAppliedAndLocationLeftBehind() throws {
        let gps: [CFString: Any] = [kCGImagePropertyGPSLatitude: 31.23, kCGImagePropertyGPSLatitudeRef: "N",
                                    kCGImagePropertyGPSLongitude: 121.47, kCGImagePropertyGPSLongitudeRef: "E"]
        // Stored 300 × 100, to be shown turned a quarter (EXIF 6): 100 × 300.
        let photo = Pictures.make(width: 300, height: 100, type: .jpeg,
                                  properties: [kCGImagePropertyOrientation: 6, kCGImagePropertyGPSDictionary: gps])
        XCTAssertNotNil(Pictures.properties(photo)[kCGImagePropertyGPSDictionary], "the fixture has a location")
        let prepared = try ImagePrep.prepare(photo)
        XCTAssertEqual([prepared.width, prepared.height], [100, 300])
        let kept = Pictures.properties(prepared.data)
        XCTAssertNil(kept[kCGImagePropertyGPSDictionary])
        XCTAssertEqual((kept[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1, 1)
    }

    func testTransparencyTurnsWhite() throws {
        let prepared = try ImagePrep.prepare(Pictures.make(width: 64, height: 64, clear: true))
        XCTAssertTrue(Pictures.middlePixel(prepared.data).allSatisfy { $0 >= 250 }, "\(Pictures.middlePixel(prepared.data))")
    }

    func testOverTheLimitItGetsSmallerUntilItFits() throws {
        let noisy = Pictures.make(width: 1600, height: 1200, noisy: true)
        let limit = 400_000
        let full = try ImagePrep.prepare(noisy)
        XCTAssertGreaterThan(full.data.count, limit, "the fixture is too big at full quality")
        let fitted = try ImagePrep.prepare(noisy, maxBytes: limit)
        XCTAssertLessThanOrEqual(fitted.data.count, limit)
        XCTAssertTrue(Pictures.isJPEG(fitted.data))

        XCTAssertThrowsError(try ImagePrep.prepare(noisy, maxBytes: 2_000)) { error in
            XCTAssertEqual(error as? ImagePrepError, .tooLarge)
        }
    }

    func testWhatIsNotAPictureIsNotSent() {
        for junk in [Data(), Data("not a picture".utf8), Data([0xFF, 0xD8, 0xFF, 0xE0, 0x00])] {
            XCTAssertThrowsError(try ImagePrep.prepare(junk)) { error in
                XCTAssertEqual(error as? ImagePrepError, .unreadable)
            }
        }
        XCTAssertEqual(ImagePrepError.unreadable.errorDescription, "这张图读不出来，没有发送。")
    }
}

/// Picking, uploading and sending pictures, and fetching them back.
@MainActor
final class ImageSendTests: XCTestCase {
    private var models: [ChatModel] = []
    private var folders: [URL] = []

    override func tearDown() async throws {
        for model in models { model.stop() }
        models = []
        for folder in folders { try? FileManager.default.removeItem(at: folder) }
        folders = []
    }

    private func folder(_ name: String) -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("heya-test-\(name)-\(UUID().uuidString)", isDirectory: true)
        folders.append(url)
        return url
    }

    private func files(in folder: URL) -> [String] {
        (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
    }

    private struct Setup {
        let model: ChatModel
        let outbox: URL
        let cache: URL
    }

    private func makeModel(_ server: StubServer, sleep: SleepRecorder? = nil, store: OutboxStore = MemoryOutboxStore(),
                           outbox: URL? = nil) -> Setup {
        let outbox = outbox ?? folder("outbox")
        let cache = folder("cache")
        let model = ChatModel(client: server.client(), queue: SendQueue(store: store, files: OutboxFiles(directory: outbox)),
                              sleep: (sleep ?? SleepRecorder(.hang)).sleep, attachmentDirectory: cache)
        models.append(model)
        return Setup(model: model, outbox: outbox, cache: cache)
    }

    /// Uploads get `hexId(1)`, `hexId(2)`… in turn; messages get whatever `messages` says for the n-th one.
    private func server(messages: @escaping (Int) -> StubResponse = { _ in .json(#"{"requestId":"app:x"}"#) },
                        upload: @escaping (Int) -> StubResponse = { n in
                            .json("{\"id\":\"\(hexId(n))\",\"mime\":\"image/jpeg\",\"size\":1}", status: 201)
                        }) -> StubServer {
        let uploads = Counter()
        let posts = Counter()
        return StubServer { request in
            switch (request.method, request.target) {
            case (_, "/api/history?limit=50"): return .json(historyJSON([], oldest: 0, watermark: 0))
            case ("POST", "/api/attachments"): return upload(uploads.next())
            case ("POST", "/api/messages"): return messages(posts.next())
            default: return .silent()
            }
        }
    }

    private func pick(_ model: ChatModel, _ pictures: [Data]) async {
        for data in pictures { model.addDraftImage { data } }
        await eventually { model.draftImages.allSatisfy { $0.state != .preparing } }
    }

    func testPicturesGoUpFirstAndTheMessageCarriesTheirIDs() async throws {
        let server = server()
        let setup = makeModel(server)
        let model = setup.model
        model.start()
        XCTAssertFalse(model.canSend(""), "nothing to send")
        await pick(model, [Pictures.make(width: 4000, height: 3000), Pictures.make(width: 300, height: 400, type: .jpeg)])
        let ready = model.readyImages
        XCTAssertEqual(ready.map(\.width), [4000, 300])

        XCTAssertTrue(model.send("  看看这两张 "))
        XCTAssertEqual(model.draftImages, [], "the strip empties once it is sent")
        let queued = try XCTUnwrap(model.queue.items.first)
        XCTAssertEqual(queued.pictures.count, 2)
        XCTAssertEqual(files(in: setup.outbox).count, 2, "kept on disk until the server has them")
        await eventually { model.queue.items.isEmpty && model.queue.delivered.count == 1 }

        XCTAssertEqual(server.requests.map(\.target).filter { $0.hasPrefix("/api/attachments") || $0 == "/api/messages" },
                       ["/api/attachments", "/api/attachments", "/api/messages"])
        let uploads = server.requests(to: "/api/attachments")
        for (upload, image) in zip(uploads, ready) {
            XCTAssertEqual(upload.method, "POST")
            XCTAssertEqual(upload.header("Content-Type"), "image/jpeg")
            XCTAssertEqual(upload.body, image.data, "the bytes as they are")
            XCTAssertTrue(upload.signatureValid(publicKey: Fixture.key().publicKeyX963), "the signature covers the bytes")
        }
        let message = try XCTUnwrap(server.requests(to: "/api/messages").first?.json)
        XCTAssertEqual(message["text"] as? String, "看看这两张")
        XCTAssertEqual(message["attachments"] as? [String], [hexId(1), hexId(2)])
        XCTAssertEqual(message["clientId"] as? String, queued.clientId)

        // The bubble shows them from the cache; the queue's files are gone.
        let delivered = try XCTUnwrap(model.queue.delivered.first?.message)
        XCTAssertEqual(ChatPicture.of(delivered, files: model.queue.files), [.attachment(hexId(1)), .attachment(hexId(2))])
        XCTAssertEqual(model.attachments.cached(hexId(1)), ready[0].data)
        XCTAssertEqual(model.attachments.sizes[hexId(1)], CGSize(width: 4000, height: 3000))
        XCTAssertEqual(files(in: setup.outbox), [])
        await eventually { self.files(in: setup.cache).count == 2 }
    }

    func testPicturesAloneMakeAMessage() async throws {
        let server = server()
        let model = makeModel(server).model
        model.start()
        XCTAssertFalse(model.send(""))
        await pick(model, [Pictures.make(width: 120, height: 90)])
        XCTAssertTrue(model.canSend(""))
        XCTAssertTrue(model.send("  "))
        await eventually { model.queue.items.isEmpty }
        let message = try XCTUnwrap(server.requests(to: "/api/messages").first?.json)
        XCTAssertEqual(message["text"] as? String, "")
        XCTAssertEqual(message["attachments"] as? [String], [hexId(1)])
    }

    func testPlainMessagesCarryNoAttachmentsField() async throws {
        let server = server()
        let model = makeModel(server).model
        model.start()
        model.send("纯文字")
        await eventually { model.queue.items.isEmpty }
        let message = try XCTUnwrap(server.requests(to: "/api/messages").first?.json)
        XCTAssertNil(message["attachments"], "exactly what phase 1 sent")
        XCTAssertTrue(server.requests(to: "/api/attachments").isEmpty)
    }

    func testARetryKeepsItsClientIDAndDoesNotUploadAgain() async throws {
        let server = server(messages: { n in
            switch n {
            case 1: return .offline()
            case 2: return .error(503, "busy")
            default: return .json(#"{"requestId":"app:x"}"#)
            }
        })
        let model = makeModel(server, sleep: SleepRecorder(.immediate)).model
        model.start()
        await pick(model, [Pictures.make(width: 200, height: 200)])
        model.send("重试")
        await eventually { model.queue.items.isEmpty }
        XCTAssertEqual(server.requests(to: "/api/attachments").count, 1, "uploaded once")
        let posts = server.requests(to: "/api/messages").compactMap(\.json)
        XCTAssertEqual(posts.count, 3)
        XCTAssertEqual(Set(posts.compactMap { $0["clientId"] as? String }).count, 1)
        XCTAssertEqual(posts.map { $0["attachments"] as? [String] }, Array(repeating: [hexId(1)], count: 3))
    }

    func testUploadsTheServerWillNotUseGoUpOnceMore() async throws {
        let server = server(messages: { n in n == 1 ? .error(409, "attachment") : .json(#"{"requestId":"app:x"}"#) })
        let model = makeModel(server).model
        model.start()
        await pick(model, [Pictures.make(width: 200, height: 200)])
        model.send("过期的图")
        await eventually { model.queue.items.isEmpty }
        XCTAssertEqual(server.requests(to: "/api/attachments").count, 2)
        let posts = server.requests(to: "/api/messages").compactMap(\.json)
        XCTAssertEqual(posts.map { $0["attachments"] as? [String] }, [[hexId(1)], [hexId(2)]])
        XCTAssertEqual(Set(posts.compactMap { $0["clientId"] as? String }).count, 1, "the same message, not a new one")
    }

    func testRefusedTwiceTheMessageFails() async throws {
        let server = server(messages: { _ in .error(409, "attachment") })
        let model = makeModel(server).model
        model.start()
        await pick(model, [Pictures.make(width: 200, height: 200)])
        model.send("还是不行")
        await eventually { model.queue.items.first?.failure != nil }
        XCTAssertEqual(model.queue.items.first?.failure, "图片没传上去")
        XCTAssertEqual(server.requests(to: "/api/attachments").count, 2)
        XCTAssertEqual(server.requests(to: "/api/messages").count, 2)
    }

    func testAPictureTheServerRefusesFailsOnlyItsMessage() async throws {
        let server = server(upload: { _ in .error(415, "unsupported") })
        let model = makeModel(server).model
        model.start()
        await pick(model, [Pictures.make(width: 200, height: 200)])
        model.send("这张不行")
        model.send("下一条照常")
        await eventually { model.queue.items.count == 1 && model.queue.items.first?.failure != nil }
        XCTAssertEqual(model.queue.items.first?.failure, "图片格式不对")
        let posts = server.requests(to: "/api/messages").compactMap(\.json)
        XCTAssertEqual(posts.map { $0["text"] as? String }, ["下一条照常"])

        // Deleting the failed message deletes its picture too.
        let outbox = model.queue.files.directory
        XCTAssertEqual(files(in: outbox).count, 1)
        model.deleteFailed(try XCTUnwrap(model.queue.items.first?.clientId))
        XCTAssertEqual(files(in: outbox), [])
    }

    func testQueuedPicturesSurviveARestart() async throws {
        let store = FileOutboxStore(url: folder("store").appendingPathComponent("outbox.json"))
        let outbox = folder("outbox")
        // First run: the picture goes up, the message waits (heya busy, the retry never comes).
        let first = server(messages: { _ in .error(503, "busy") })
        let before = makeModel(first, store: store, outbox: outbox).model
        before.start()
        await pick(before, [Pictures.make(width: 200, height: 200)])
        before.send("重启以后再发")
        await eventually { first.requests(to: "/api/messages").count == 1 }
        before.stop()
        let saved = try XCTUnwrap(store.load().first)
        XCTAssertEqual(saved.pictures.map(\.uploadedId), [hexId(1)])
        XCTAssertEqual(files(in: outbox).count, 1)

        // Second run: the same message, the same ID, no second upload. A file nothing refers to is cleaned away.
        try Data([1]).write(to: outbox.appendingPathComponent("left-by-a-crash.jpg"))
        let second = server()
        let after = makeModel(second, store: store, outbox: outbox).model
        XCTAssertEqual(files(in: outbox), [saved.pictures[0].file])
        after.start()
        after.drainQueue()
        await eventually { after.queue.items.isEmpty }
        XCTAssertTrue(second.requests(to: "/api/attachments").isEmpty)
        let message = try XCTUnwrap(second.requests(to: "/api/messages").first?.json)
        XCTAssertEqual(message["clientId"] as? String, saved.clientId)
        XCTAssertEqual(message["attachments"] as? [String], [hexId(1)])
        XCTAssertEqual(files(in: outbox), [])
    }

    func testTheStripTakesMaxCountAndWaitsForConversion() async throws {
        let model = makeModel(server()).model
        let gate = Gate()
        model.addDraftImage {
            await gate.wait()
            return Pictures.make(width: 100, height: 100)
        }
        XCTAssertEqual(model.draftImages.map(\.state), [.preparing])
        XCTAssertFalse(model.canSend("文字也等着"), "not while a picture is still being converted")
        gate.open()
        await eventually { model.readyImages.count == 1 }
        XCTAssertTrue(model.canSend("文字也等着"))

        let fill = (2..<ImagePrep.maxCount).map { _ in Pictures.make(width: 10, height: 10) }
        await pick(model, [Data("坏的".utf8)] + fill)
        XCTAssertEqual(model.draftImages.count, ImagePrep.maxCount)
        XCTAssertFalse(model.canAddImages)
        model.addDraftImage { Pictures.make(width: 10, height: 10) }
        XCTAssertEqual(model.draftImages.count, ImagePrep.maxCount, "at most maxCount")
        guard case let .failed(reason) = model.draftImages[1].state else { return XCTFail("the junk failed") }
        XCTAssertEqual(reason, "这张图读不出来，没有发送。")
        XCTAssertEqual(model.readyImages.count, ImagePrep.maxCount - 1, "only the good ones go")

        model.removeDraftImage(model.draftImages[0].id)
        XCTAssertEqual(model.draftImages.count, ImagePrep.maxCount - 1)
        XCTAssertTrue(model.canAddImages)
    }
}

/// Opens once, letting everything that waits on it go on.
@MainActor
final class Gate {
    private var isOpen = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        if isOpen { return }
        await withCheckedContinuation { waiters.append($0) }
    }

    func open() {
        isOpen = true
        for waiter in waiters { waiter.resume() }
        waiters = []
    }
}

/// Attachment bytes: memory, disk, then the server, one download at a time.
@MainActor
final class AttachmentCacheTests: XCTestCase {
    private var folders: [URL] = []

    override func tearDown() async throws {
        for folder in folders { try? FileManager.default.removeItem(at: folder) }
        folders = []
    }

    private func folder() -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("heya-test-cache-\(UUID().uuidString)", isDirectory: true)
        folders.append(url)
        return url
    }

    /// Counts downloads; each takes a moment, so overlapping asks can meet.
    @MainActor
    final class Downloads {
        var asked: [String] = []
        var fail = false
        let bytes = Pictures.make(width: 30, height: 20)

        func fetch(_ id: String) async throws -> Data {
            asked.append(id)
            try await Task.sleep(nanoseconds: 50_000_000)
            if fail { throw APIError.http(status: 404, code: "not-found", retryAfter: nil) }
            return bytes
        }
    }

    func testAPictureIsDownloadedOnceThenKept() async throws {
        let directory = folder()
        let downloads = Downloads()
        let cache = AttachmentCache(directory: directory) { try await downloads.fetch($0) }
        async let first = cache.data(for: hexId(1))
        async let second = cache.data(for: hexId(1))
        let both = try await [first, second]
        XCTAssertEqual(both, [downloads.bytes, downloads.bytes])
        XCTAssertEqual(downloads.asked, [hexId(1)], "asked at the same time: one download")
        _ = try await cache.data(for: hexId(1))
        XCTAssertEqual(downloads.asked.count, 1, "then from memory")
        XCTAssertEqual(cache.sizes[hexId(1)], CGSize(width: 30, height: 20))

        // Another run of the app: from the disk.
        let later = AttachmentCache(directory: directory) { try await downloads.fetch($0) }
        let fromDisk = try await later.data(for: hexId(1))
        XCTAssertEqual(fromDisk, downloads.bytes)
        XCTAssertEqual(downloads.asked.count, 1)
    }

    func testAFailedDownloadIsNotKept() async throws {
        let downloads = Downloads()
        downloads.fail = true
        let cache = AttachmentCache(directory: folder()) { try await downloads.fetch($0) }
        do {
            _ = try await cache.data(for: hexId(2))
            XCTFail("404")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 404)
        }
        downloads.fail = false
        let again = try await cache.data(for: hexId(2))
        XCTAssertEqual(again, downloads.bytes)
        XCTAssertEqual(downloads.asked, [hexId(2), hexId(2)])
    }

    func testUploadedBytesNeedNoDownload() async throws {
        let directory = folder()
        let downloads = Downloads()
        let cache = AttachmentCache(directory: directory) { try await downloads.fetch($0) }
        let mine = Pictures.make(width: 40, height: 40, type: .jpeg)
        cache.store(mine, for: hexId(3))
        let held = try await cache.data(for: hexId(3))
        XCTAssertEqual(held, mine)
        let file = directory.appendingPathComponent(hexId(3))
        await eventually { FileManager.default.fileExists(atPath: file.path) }
        let fromDisk = try await AttachmentCache(directory: directory) { try await downloads.fetch($0) }.data(for: hexId(3))
        XCTAssertEqual(fromDisk, mine)
        XCTAssertEqual(downloads.asked, [])
    }

    func testOddIDsNeverReachTheDiskOrTheServer() async {
        let downloads = Downloads()
        let cache = AttachmentCache(directory: folder()) { try await downloads.fetch($0) }
        for odd in ["", "../outbox.json", "a/b", "a b", String(repeating: "x", count: 300)] {
            do {
                _ = try await cache.data(for: odd)
                XCTFail(odd)
            } catch {}
            cache.store(Data([1]), for: odd)
        }
        XCTAssertEqual(downloads.asked, [])
    }

    func testOldFilesGoWhenTheFolderIsFull() async throws {
        let directory = folder()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        for n in 1...4 {
            let file = directory.appendingPathComponent(hexId(n))
            try Data(repeating: UInt8(n), count: 100).write(to: file)
            try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: TimeInterval(1_000 * n))],
                                                  ofItemAtPath: file.path)
        }
        await AttachmentCache.trim(directory, limit: 350)
        let left = try FileManager.default.contentsOfDirectory(atPath: directory.path).sorted()
        XCTAssertEqual(left, [hexId(3), hexId(4)], "the least recently used go until three quarters are left")
    }

    func testClearingLeavesNothing() async throws {
        let directory = folder()
        let downloads = Downloads()
        let cache = AttachmentCache(directory: directory) { try await downloads.fetch($0) }
        _ = try await cache.data(for: hexId(1))
        cache.clear()
        XCTAssertNil(cache.cached(hexId(1)))
        XCTAssertEqual(cache.sizes, [:])
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))
    }

    func testTheChatDownloadsThroughItsClient() async throws {
        let bytes = Pictures.make(width: 16, height: 16, type: .jpeg)
        let server = StubServer { request in
            switch request.target {
            case "/api/attachments/" + hexId(5):
                return StubResponse(status: 200, headers: ["Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400"],
                                    chunks: [bytes])
            case "/api/attachments/" + hexId(6): return .error(404, "not-found")
            default: return .silent()
            }
        }
        let model = ChatModel(client: server.client(), queue: SendQueue(store: MemoryOutboxStore(), files: OutboxFiles(directory: folder())),
                              sleep: SleepRecorder(.hang).sleep, attachmentDirectory: folder())
        let fetched = try await model.attachments.data(for: hexId(5))
        XCTAssertEqual(fetched, bytes)
        let request = try XCTUnwrap(server.requests(to: "/api/attachments/" + hexId(5)).first)
        XCTAssertEqual(request.method, "GET")
        XCTAssertEqual(request.header("Accept"), "image/*")
        XCTAssertTrue(request.signatureValid(publicKey: Fixture.key().publicKeyX963))
        do {
            _ = try await model.attachments.data(for: hexId(6))
            XCTFail("gone")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 404)
        }
    }
}

/// Pictures on events and rows, and what unpairing leaves.
@MainActor
final class PictureRowTests: XCTestCase {
    func testEventsCarryTheirPictures() {
        let owner = decodeEvent(jsonText(["id": 7, "kind": "in", "outlet": "app", "via": "app", "text": "", "createdAt": 1_792_690_000_000,
                                          "attachments": [["id": hexId(1), "mime": "image/jpeg", "size": 1234],
                                                          ["id": "../etc/passwd"], 5, ["mime": "image/png"], ["id": hexId(2)]]]
                                         as [String: Any]))
        XCTAssertEqual(owner.attachments.map(\.id), [hexId(1), hexId(2)], "odd entries are dropped, not fatal")
        XCTAssertEqual(owner.attachments.first?.size, 1234)
        XCTAssertEqual(EventDisplay.of(owner)?.pictures, [.attachment(hexId(1)), .attachment(hexId(2))])

        let heya = decodeEvent(jsonText(["id": 8, "kind": "out", "outlet": "app", "type": "image", "text": "登录二维码",
                                        "createdAt": 1_792_690_000_000,
                                        "attachments": [["id": hexId(3), "mime": "image/png", "size": 99, "name": "image.png"]]]
                                       as [String: Any]))
        let shown = EventDisplay.of(heya)
        XCTAssertEqual(shown?.pictures, [.attachment(hexId(3))])
        XCTAssertNil(shown?.note)
        XCTAssertEqual(shown?.text, "登录二维码")
        XCTAssertEqual(heya.attachments.first?.name, "image.png")

        let older = decodeEvent(eventJSON(9, text: "截图", type: "image"))
        XCTAssertEqual(EventDisplay.of(older)?.pictures, [])
        XCTAssertEqual(EventDisplay.of(older)?.note, "图片 · 这张在 App 里看不到")

        let notAList = decodeEvent(jsonText(["id": 10, "kind": "in", "text": "x", "attachments": "nope"] as [String: Any]))
        XCTAssertEqual(notAList.attachments, [])
    }

    func testQueuedPicturesShowFromTheirFilesUntilUploaded() {
        let files = OutboxFiles(directory: URL(fileURLWithPath: "/tmp/heya-outbox"))
        let message = OutgoingMessage(clientId: "c1", text: "", createdAt: Date(), failure: nil,
                                      images: [OutgoingImage(file: "a.jpg", mime: "image/jpeg", size: 10, width: 4, height: 3,
                                                             uploadedId: hexId(4)),
                                               OutgoingImage(file: "b.jpg", mime: "image/jpeg", size: 10, width: 3, height: 4),
                                               OutgoingImage(file: "../c.jpg", mime: "image/jpeg", size: 10, width: 3, height: 4)])
        XCTAssertEqual(ChatPicture.of(message, files: files),
                       [.attachment(hexId(4)), .file(URL(fileURLWithPath: "/tmp/heya-outbox/b.jpg"), width: 3, height: 4)])
    }

    /// Picked pictures open in the viewer before they are sent: the ready ones, in order, read from their own
    /// bytes with no attachment cache; one converting or failed is left out.
    @MainActor func testPickedPicturesOpenInTheViewerFromTheirBytes() async throws {
        let data = Pictures.make(width: 30, height: 60, type: .jpeg)
        let prepared = PreparedImage(data: data, mime: "image/jpeg", width: 30, height: 60)
        let first = UUID(), converting = UUID(), failed = UUID(), last = UUID()
        let drafts = [DraftImage(id: first, state: .ready(prepared)), DraftImage(id: converting, state: .preparing),
                      DraftImage(id: failed, state: .failed("读不出来")), DraftImage(id: last, state: .ready(prepared))]
        let pictures = ChatPicture.of(drafts)
        XCTAssertEqual(pictures, [.draft(first, prepared), .draft(last, prepared)])
        XCTAssertEqual(pictures.map(\.id), ["d-" + first.uuidString, "d-" + last.uuidString])

        let read = try await PictureLoader.data(pictures[1], cache: nil)
        XCTAssertEqual(read, data)
        let image = try await PictureLoader.decode(read, key: pictures[1].id, short: .max, maxPixels: PictureLoader.viewerPixels,
                                                   kept: false)
        XCTAssertEqual([image.width, image.height], [30, 60])
        do {
            _ = try await PictureLoader.data(.attachment(hexId(5)), cache: nil)
            XCTFail("a sent one needs the cache")
        } catch {}
    }

    func testOlderOutboxesStillLoad() throws {
        let old = #"[{"clientId":"c1","text":"hi","createdAt":800000000}]"#
        let items = try JSONDecoder().decode([OutgoingMessage].self, from: Data(old.utf8))
        XCTAssertEqual(items.first?.pictures, [])
    }

}
