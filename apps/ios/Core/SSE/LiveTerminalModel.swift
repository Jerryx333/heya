import Foundation
import Observation

/// A task's real terminal (; docs/app-api.md「任务的实时终端」). Three levels, the least first:
/// watching (hc only shows it), keys and the input box (named keys, a pasted line, a message to the task) while
/// watching, and taking over (raw keys and the phone's size), which the owner turns on and which ends after two
/// quiet minutes, on leaving the page or going to the background. Nothing it shows is kept.
@MainActor @Observable
final class LiveTerminalModel {
    enum Mode: Equatable { case watch, control }
    private(set) var mode = Mode.watch
    private(set) var status = ""
    private var messageText: DeferredText?
    private(set) var message: String? {
        get { messageText?.value }
        set { messageText = newValue.map { DeferredText(verbatim: $0) } }
    }
    private(set) var connected = false
    /// Bumped (at most twenty times a second) when the screen changed.
    private(set) var version = 0
    @ObservationIgnored let emulator = TerminalEmulator(cols: 80, rows: 24)
    private let client: APIClient
    let task: Int
    @ObservationIgnored private var stream: String?
    @ObservationIgnored private var seq = 0
    @ObservationIgnored private var typed = Data()
    @ObservationIgnored private var typingFlush: Task<Void, Never>?
    @ObservationIgnored private var redraw: Task<Void, Never>?
    /// What a control stream asks for: the phone's grid.
    @ObservationIgnored var phoneGrid = (cols: 60, rows: 30)

    init(client: APIClient, task: Int) { self.client = client; self.task = task }

    /// hc reports blocked while the program waits on a choice: the box then fills the line in without Enter.
    var blocked: Bool { status == "blocked" }

    /// Owned by the view's task, keyed by the mode it wants; cancelling closes the stream.
    func connect(control: Bool) async {
        message = nil; connected = false; stream = nil; seq = 0; typed = Data(); typingFlush?.cancel(); typingFlush = nil; tail = nil; epoch &+= 1
        defer { connected = false; stream = nil }
        do {
            let grid = phoneGrid
            let bytes = try await client.openLive(task: task, cols: grid.cols, rows: grid.rows, control: control)
            try Task.checkCancellation()
            var parser = SSEParser()
            for try await byte in bytes {
                try Task.checkCancellation()
                for item in parser.feed([byte]) {
                    if handle(item) { return }
                }
            }
            if !Task.isCancelled { messageText = DeferredText(L.connection.terminalDisconnected) }
        } catch is CancellationError {} catch {
            guard !Task.isCancelled else { return }
            if let api = error as? APIError { messageText = DeferredText(api.status == 404 ? L.connection.noTaskTerminal : api.userMessage) } else { messageText = DeferredText(L.connection.terminalDisconnected) }
        }
        if control, mode == .control, !Task.isCancelled { mode = .watch }
    }

    func setMode(_ next: Mode) { mode = next; message = nil }

    private struct Hello: Decodable { let stream: String; let mode: String; let cols: Int; let rows: Int; let status: String? }
    private struct Bytes: Decodable { let b64: String }
    private struct Size: Decodable { let cols: Int; let rows: Int }
    private struct Status: Decodable { let status: String }
    private struct Ended: Decodable { let reason: String }

    /// True when the stream is over.
    func handle(_ item: SSEItem) -> Bool {
        guard case let .frame(frame) = item else { return false }
        let data = Data(frame.data.utf8), decoder = JSONDecoder()
        switch frame.event {
        case "hello":
            guard let value = try? decoder.decode(Hello.self, from: data) else { return false }
            stream = value.stream; connected = true; status = value.status ?? ""
            emulator.reset(); emulator.resize(cols: value.cols, rows: value.rows); changed()
        case "data":
            guard let value = try? decoder.decode(Bytes.self, from: data), let bytes = Data(base64Encoded: value.b64) else { return false }
            emulator.feed(bytes); changed()
        case "size":
            guard let value = try? decoder.decode(Size.self, from: data) else { return false }
            emulator.resize(cols: value.cols, rows: value.rows); changed()
        case "status":
            if let value = try? decoder.decode(Status.self, from: data) { status = value.status }
        case "ended":
            let reason = (try? decoder.decode(Ended.self, from: data))?.reason
            connected = false
            switch reason {
            case "idle": messageText = DeferredText(L.connection.controlIdle); mode = .watch; return true
            case "replaced": let wasControl = mode == .control; messageText = DeferredText(wasControl ? L.connection.controlReplaced : L.connection.terminalReplaced)
            case "gone": messageText = DeferredText(L.connection.taskTerminalEnded)
            default: messageText = DeferredText(L.connection.terminalDisconnected)
            }
            if mode == .control { mode = .watch }
            return true
        default: break
        }
        return false
    }

    private func changed() {
        guard redraw == nil else { return }
        redraw = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(50))
            guard let self else { return }
            self.redraw = nil; self.version &+= 1
        }
    }

    // MARK: Input

    /// Every input goes through one queue, in the order it was made: typed bytes still waiting go out before a
    /// key pressed after them, so Enter never overtakes the text it submits.
    /// Bumped on every (re)connect and on any failed input: whatever was queued before it is dropped, so a key
    /// never follows text that did not arrive, and nothing queued for an old connection reaches a new one.
    @ObservationIgnored private var epoch = 0
    @ObservationIgnored private var tail: Task<Bool, Never>?
    /// The operation gets the stream it was queued for and a check to make again after every wait.
    private func enqueue(_ operation: @escaping @MainActor (_ stream: String, _ valid: @escaping @MainActor () -> Bool) async -> Bool) async -> Bool {
        let previous = tail, mine = epoch, bound = stream
        let next = Task { @MainActor [weak self] in
            _ = await previous?.value
            guard let self, let bound else { return false }
            let valid = { [weak self] in self != nil && mine == self!.epoch && bound == self!.stream }
            guard valid() else { return false }
            if await operation(bound, valid) { return true }
            if mine == self.epoch { self.epoch &+= 1 }
            return false
        }
        tail = next
        return await next.value
    }

    @discardableResult
    func keys(_ names: [String]) async -> Bool {
        let waiting = takeTyped()
        return await enqueue { [weak self] stream, valid in
            guard let self else { return false }
            guard await self.sendTyped(waiting, on: stream, valid: valid), valid() else { return false }
            return await self.post("keys", ["keys": names, "stream": stream])
        }
    }

    /// Fills a line in without Enter (inside bracketed paste).
    @discardableResult
    func paste(_ text: String) async -> Bool {
        await enqueue { [weak self] stream, _ in await self?.post("live/paste", ["stream": stream, "text": text]) ?? false }
    }

    /// Raw keys while taking over, gathered for 30 ms; a failed batch drops what it carried and says so.
    func type(_ bytes: Data) {
        guard mode == .control, stream != nil, !bytes.isEmpty else { return }
        typed.append(bytes)
        guard typingFlush == nil else { return }
        typingFlush = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(30))
            guard let self, !Task.isCancelled else { return }
            self.typingFlush = nil
            let waiting = self.takeTyped()
            _ = await self.enqueue { [weak self] stream, valid in await self?.sendTyped(waiting, on: stream, valid: valid) ?? false }
        }
    }
    private func takeTyped() -> Data {
        typingFlush?.cancel(); typingFlush = nil
        let waiting = typed; typed = Data(); return waiting
    }
    private func sendTyped(_ data: Data, on stream: String, valid: @MainActor () -> Bool) async -> Bool {
        var rest = data
        while !rest.isEmpty {
            guard valid() else { return false }
            let chunk = Data(rest.prefix(4096)); rest.removeFirst(chunk.count)
            seq += 1
            guard await post("live/input", ["stream": stream, "seq": seq, "b64": chunk.base64EncodedString()]) else {
                messageText = DeferredText(L.connection.keysFailed); return false
            }
        }
        return true
    }

    func resizeControl(cols: Int, rows: Int) async {
        phoneGrid = (cols, rows)
        guard mode == .control, let stream, cols != emulator.cols || rows != emulator.rows else { return }
        emulator.resize(cols: cols, rows: rows); changed()
        _ = await post("live/resize", ["stream": stream, "cols": cols, "rows": rows])
    }

    private func post(_ action: String, _ body: [String: Any]) async -> Bool {
        do { try await client.livePost(task: task, action: action, body: body); return true } catch {
            messageText = DeferredText((error as? APIError).map { $0.status == 409 ? L.connection.terminalChanged : $0.userMessage } ?? L.connection.sendFailed)
            return false
        }
    }
}
