import XCTest
@testable import Heya

final class SSEParserTests: XCTestCase {
    private func parse(_ chunks: [String]) -> [SSEItem] {
        var parser = SSEParser()
        return chunks.flatMap { parser.feed(Array($0.utf8)) }
    }

    private func frames(_ items: [SSEItem]) -> [SSEFrame] {
        items.compactMap { if case let .frame(frame) = $0 { return frame } else { return nil } }
    }

    func testHelloFrame() {
        let items = parse(["event: hello\ndata: {\"watermark\":7,\"oldest\":1,\"serverTime\":1792690000000}\n\n"])
        XCTAssertEqual(items, [.frame(SSEFrame(event: "hello", data: "{\"watermark\":7,\"oldest\":1,\"serverTime\":1792690000000}", id: nil))])
    }

    func testIdEventAndData() {
        var parser = SSEParser()
        let items = parser.feed(Array("id: 42\nevent: event\ndata: {\"id\":42}\n\n".utf8))
        XCTAssertEqual(items, [.frame(SSEFrame(event: "event", data: "{\"id\":42}", id: "42"))])
        XCTAssertEqual(parser.lastEventId, "42")
    }

    func testMultiLineDataJoinsWithNewlines() {
        XCTAssertEqual(frames(parse(["data: line one\ndata: line two\ndata:\ndata: four\n\n"])),
                       [SSEFrame(event: "message", data: "line one\nline two\n\nfour", id: nil)])
    }

    func testCommentHeartbeatIsNotAFrame() {
        XCTAssertEqual(parse([": ping\n\n"]), [.comment("ping")])
        XCTAssertEqual(parse([":\n"]), [.comment("")])
        // A heartbeat between frames changes nothing about them.
        XCTAssertEqual(frames(parse(["data: a\n", ": ping\n", "\n"])), [SSEFrame(event: "message", data: "a", id: nil)])
    }

    func testLinesSplitAcrossChunks() {
        let whole = "id: 5\nevent: event\ndata: {\"id\":5,\"text\":\"你好\"}\n\n"
        let bytes = Array(whole.utf8)
        let expected = [SSEItem.frame(SSEFrame(event: "event", data: "{\"id\":5,\"text\":\"你好\"}", id: "5"))]
        // Every possible single split point, including inside the multi-byte characters.
        for cut in 0...bytes.count {
            var parser = SSEParser()
            let items = parser.feed(bytes[..<cut]) + parser.feed(bytes[cut...])
            XCTAssertEqual(items, expected, "cut at \(cut)")
        }
        // And one byte at a time.
        var parser = SSEParser()
        XCTAssertEqual(bytes.flatMap { parser.feed([$0]) }, expected)
    }

    func testCRLFSplitBetweenChunksIsOneLineEnd() {
        XCTAssertEqual(frames(parse(["data: x\r", "\n\r", "\n"])), [SSEFrame(event: "message", data: "x", id: nil)])
        XCTAssertEqual(frames(parse(["data: a\r\ndata: b\r\n\r\n"])), [SSEFrame(event: "message", data: "a\nb", id: nil)])
    }

    func testBareCRLineEnds() {
        XCTAssertEqual(frames(parse(["data: a\rdata: b\r\r"])), [SSEFrame(event: "message", data: "a\nb", id: nil)])
    }

    func testSpaceAfterColon() {
        XCTAssertEqual(frames(parse(["data:x\n\n"])).first?.data, "x")
        XCTAssertEqual(frames(parse(["data:  x\n\n"])).first?.data, " x", "only one space is dropped")
        XCTAssertEqual(frames(parse(["data\n\n"])).first?.data, "", "a field with no colon has an empty value")
    }

    func testUnknownFieldsIgnoredAndRetryRead() {
        var parser = SSEParser()
        let items = parser.feed(Array("foo: bar\nretry: 3000\nretry: soon\ndata: y\n\n".utf8))
        XCTAssertEqual(items, [.frame(SSEFrame(event: "message", data: "y", id: nil))])
        XCTAssertEqual(parser.retry, 3000)
    }

    func testBlockWithoutDataIsNotDispatched() {
        XCTAssertEqual(parse(["event: reset\n\n"]), [])
        XCTAssertEqual(parse(["event: reset\ndata: {}\n\n"]), [.frame(SSEFrame(event: "reset", data: "{}", id: nil))])
    }

    func testIdOnlyAppliesToItsBlockButIsRemembered() {
        var parser = SSEParser()
        let items = parser.feed(Array("id: 9\nevent: event\ndata: {}\n\nevent: progress\ndata: {}\n\n".utf8))
        XCTAssertEqual(items, [
            .frame(SSEFrame(event: "event", data: "{}", id: "9")),
            .frame(SSEFrame(event: "progress", data: "{}", id: nil)),
        ])
        XCTAssertEqual(parser.lastEventId, "9")
        _ = parser.feed(Array("id: a\u{0}b\ndata: x\n\n".utf8))
        XCTAssertEqual(parser.lastEventId, "9", "an id containing NULL is ignored")
    }

    func testByteOrderMarkAtStart() {
        XCTAssertEqual(frames(parse(["\u{FEFF}data: x\n\n"])), [SSEFrame(event: "message", data: "x", id: nil)])
    }

    func testUnfinishedBlockIsDroppedAtEnd() {
        var parser = SSEParser()
        XCTAssertEqual(parser.feed(Array("data: half".utf8)), [])
        parser.finish()
        XCTAssertEqual(parser.feed(Array("\n\n".utf8)), [], "the half line and block are gone")
    }

    func testSeveralFramesInOneChunk() {
        let text = "event: hello\ndata: {}\n\n: ping\n\nid: 1\nevent: event\ndata: {\"id\":1}\n\nid: 2\nevent: event\ndata: {\"id\":2}\n\n"
        XCTAssertEqual(parse([text]), [
            .frame(SSEFrame(event: "hello", data: "{}", id: nil)),
            .comment("ping"),
            .frame(SSEFrame(event: "event", data: "{\"id\":1}", id: "1")),
            .frame(SSEFrame(event: "event", data: "{\"id\":2}", id: "2")),
        ])
    }

    @MainActor
    func testReaderHandsOverItemsFromAnAsyncByteStream() async throws {
        let chunks = ["event: hel", "lo\ndata: {}\n", "\n: pi", "ng\n\nid: 3\nevent: event\r\ndata: {\"id\":3}\r", "\n\r\n", "data: tail-without-blank-line"]
        let stream = AsyncStream<UInt8> { continuation in
            Task {
                for chunk in chunks {
                    for byte in chunk.utf8 { continuation.yield(byte) }
                    await Task.yield()
                }
                continuation.finish()
            }
        }
        var items: [SSEItem] = []
        try await SSEReader.read(stream) { items.append($0) }
        XCTAssertEqual(items, [
            .frame(SSEFrame(event: "hello", data: "{}", id: nil)),
            .comment("ping"),
            .frame(SSEFrame(event: "event", data: "{\"id\":3}", id: "3")),
        ])
    }
}
