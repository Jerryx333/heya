import Foundation

/// One dispatched server-sent event.
struct SSEFrame: Equatable {
    /// The `event:` field; `message` when the block had none.
    var event: String
    /// The `data:` lines joined with `\n`.
    var data: String
    /// The `id:` field given in this block, if any. (Phase 2 adds frames without one.)
    var id: String?
}

enum SSEItem: Equatable {
    case frame(SSEFrame)
    /// A `:` line. The server sends `: ping` every 25 seconds as a heartbeat.
    case comment(String)
}

/// Incremental parser for `text/event-stream` following the WHATWG rules: lines end in CRLF, LF or CR, which
/// may arrive split across chunks; a blank line dispatches; `:` starts a comment; one space after the field's
/// colon is dropped; unknown fields are ignored; a block without `data` is not dispatched.
struct SSEParser {
    private var line: [UInt8] = []
    private var lastByteWasCR = false
    private var atStreamStart = true
    private var eventType = ""
    private var data = ""
    private var sawData = false
    private var blockId: String?

    /// The last `id:` seen on the stream (the spec's "last event ID buffer").
    private(set) var lastEventId: String?
    /// The last valid `retry:` value, in milliseconds.
    private(set) var retry: Int?

    init() {}

    mutating func feed<Bytes: Sequence>(_ bytes: Bytes) -> [SSEItem] where Bytes.Element == UInt8 {
        var out: [SSEItem] = []
        for byte in bytes {
            switch byte {
            case 0x0A:
                if lastByteWasCR {
                    lastByteWasCR = false // the LF of a CRLF whose CR already ended the line
                } else {
                    endLine(into: &out)
                }
            case 0x0D:
                endLine(into: &out)
                lastByteWasCR = true
            default:
                lastByteWasCR = false
                line.append(byte)
            }
        }
        return out
    }

    /// Call when the stream ends. Per the spec a block that never got its blank line is dropped.
    mutating func finish() {
        line.removeAll()
        resetBlock()
    }

    private mutating func endLine(into out: inout [SSEItem]) {
        var text = String(decoding: line, as: UTF8.self)
        line.removeAll(keepingCapacity: true)
        if atStreamStart {
            atStreamStart = false
            if text.hasPrefix("\u{FEFF}") { text.removeFirst() }
        }
        if text.isEmpty {
            if let frame = dispatch() { out.append(.frame(frame)) }
            return
        }
        if text.hasPrefix(":") {
            var comment = text.dropFirst()
            if comment.hasPrefix(" ") { comment = comment.dropFirst() }
            out.append(.comment(String(comment)))
            return
        }
        let field: Substring
        var value: Substring
        if let colon = text.firstIndex(of: ":") {
            field = text[..<colon]
            value = text[text.index(after: colon)...]
            if value.hasPrefix(" ") { value = value.dropFirst() }
        } else {
            field = Substring(text)
            value = ""
        }
        switch field {
        case "event":
            eventType = String(value)
        case "data":
            data += value
            data += "\n"
            sawData = true
        case "id":
            if !value.contains("\u{0}") {
                lastEventId = String(value)
                blockId = String(value)
            }
        case "retry":
            if !value.isEmpty, value.allSatisfy({ $0.isASCII && $0.isNumber }) { retry = Int(value) }
        default:
            break
        }
    }

    private mutating func dispatch() -> SSEFrame? {
        defer { resetBlock() }
        guard sawData else { return nil }
        var payload = data
        if payload.hasSuffix("\n") { payload.removeLast() }
        return SSEFrame(event: eventType.isEmpty ? "message" : eventType, data: payload, id: blockId)
    }

    private mutating func resetBlock() {
        eventType = ""
        data = ""
        sawData = false
        blockId = nil
    }
}

enum SSEReader {
    /// Reads `bytes` to the end, handing every parsed item to `handle` in order. Bytes are fed to the parser
    /// a line at a time, so the per-byte loop stays off the main actor and `handle` runs once per item.
    static func read<Bytes: AsyncSequence>(
        _ bytes: Bytes, handle: @escaping @MainActor (SSEItem) -> Void
    ) async throws where Bytes.Element == UInt8 {
        var parser = SSEParser()
        var chunk: [UInt8] = []
        chunk.reserveCapacity(1024)
        for try await byte in bytes {
            chunk.append(byte)
            if byte == 0x0A || byte == 0x0D || chunk.count >= 16 * 1024 {
                let items = parser.feed(chunk)
                chunk.removeAll(keepingCapacity: true)
                for item in items { await handle(item) }
            }
        }
        for item in parser.feed(chunk) { await handle(item) }
        parser.finish()
    }
}
