import Darwin
import Foundation
import Network

/// Which network the phone is on, sent as `X-Heya-Network` with each request so heya can tell whether the owner is at
/// home, at the office or out. A free Apple team cannot read the Wi-Fi's name, so the address stands in for it:
/// `wifi 10.1.1.57/24` when the Wi-Fi interface (en0) has an IPv4 address, `cellular` when only the cellular one
/// (pdp_ip0) is up, plain `wifi` on a Wi-Fi that gave only IPv6, nil otherwise. Reading interface addresses needs no permission.
///
/// On Wi-Fi the phone also tries the computers heya names (`GET /api/me` → `probes`, `host:port` such as the home
/// Mac's `<name>.local:22`) over the Wi-Fi alone, and adds `near <probe>` for the first one it reaches: a computer
/// that answers on the local network says where the phone is better than a subnet another café may share. The
/// probe runs in the background when the Wi-Fi address changes or the last result is five minutes old, so a
/// request never waits for it; the first time iOS asks the owner for local network access.
enum NetworkHint {
    static let header = "X-Heya-Network"

    /// Tests replace this; the app reads the interfaces on every request.
    nonisolated(unsafe) static var current: () -> String? = { annotate(read()) }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var probes: [String] = []
    nonisolated(unsafe) private static var reached: (network: String, probe: String?, at: Date)?
    nonisolated(unsafe) private static var probing = false
    /// Bumped when the probes change: a probe started before only ends, it records nothing.
    nonisolated(unsafe) private static var generation = 0
    /// The Mac asked last (its address) and when; `asks` counts the askings, so an answer that comes after another
    /// Mac was asked is dropped.
    nonisolated(unsafe) private static var learnedFrom: URL?
    nonisolated(unsafe) private static var learnedAt: Date?
    nonisolated(unsafe) private static var asks = 0
    static var knownProbes: [String] { lock.withLock { probes } }
    private static let queue = DispatchQueue(label: "heya.network-hint", qos: .utility)

    /// Asks heya for the probes, the same Mac at most once every ten minutes. Another Mac (the account may connect
    /// the phone to any of its Macs) is asked at once and the last Mac's probes are dropped: heya knows only
    /// its own. Each step checks and writes under the one lock, so an answer that comes after another Mac was
    /// asked writes nothing (codex-sol).
    static func learn(from client: APIClient) {
        let now = Date(), from = client.baseURL
        let ask = lock.withLock { () -> Int? in
            let other = learnedFrom != nil && learnedFrom != from
            if !other, let learnedAt, now.timeIntervalSince(learnedAt) < 600 { return nil }
            if other { keep([]) }
            learnedFrom = from
            learnedAt = now
            asks += 1
            return asks
        }
        guard let ask else { return }
        Task.detached(priority: .utility) {
            let me = try? await client.me()
            let kept = lock.withLock { () -> Bool in
                guard ask == asks else { return false }
                guard let me else { learnedAt = nil; return false }
                keep(me.probes ?? [])
                return true
            }
            if kept { _ = annotate(read()) }
        }
    }

    static func setProbes(_ list: [String]) {
        lock.withLock { keep(list) }
        _ = annotate(read())
    }

    /// With the lock held.
    private static func keep(_ list: [String]) {
        if probes != list { probes = list; reached = nil; probing = false; generation += 1 }
    }

    /// The header for `base`, with the probe reached on this same Wi-Fi when there is a fresh one; starts a probe
    /// when there is none.
    static func annotate(_ base: String?, now: Date = Date()) -> String? {
        guard let base, base.hasPrefix("wifi ") else { return base }
        let (known, start, targets, round) = lock.withLock { () -> (String?, Bool, [String], Int) in
            let fresh = reached.map { $0.network == base && now.timeIntervalSince($0.at) < 300 } ?? false
            let start = !fresh && !probing && !probes.isEmpty
            if start { probing = true }
            return (fresh ? reached?.probe : nil, start, probes, generation)
        }
        if start { probe(targets, network: base, round: round) }
        return known.map { "\(base) near \($0)" } ?? base
    }

    private static func probe(_ targets: [String], network: String, round: Int) {
        Task.detached(priority: .utility) {
            var hit: String?
            for target in targets where await reach(target) { hit = target; break }
            // The Wi-Fi may have changed while probing (its address says so): then the result stands for no network,
            // and the next request starts again. Two Wi-Fis handing out the very same address are not told apart.
            let still = read() == network
            lock.withLock {
                guard round == generation else { return }
                if still { reached = (network, hit, Date()) }
                probing = false
            }
        }
    }

    /// Whether a TCP connection to `host:port` opens over the Wi-Fi within two seconds.
    static func reach(_ target: String) async -> Bool {
        let parts = target.split(separator: ":")
        guard parts.count == 2, let port = NWEndpoint.Port(String(parts[1])) else { return false }
        let parameters = NWParameters.tcp
        // Never over cellular or a VPN that could reach the same computer from anywhere.
        parameters.requiredInterfaceType = .wifi
        let connection = NWConnection(host: NWEndpoint.Host(String(parts[0])), port: port, using: parameters)
        let result = await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
            let once = Once(continuation)
            connection.stateUpdateHandler = { state in
                switch state {
                case .ready: once.resume(true)
                case .failed, .cancelled, .waiting: once.resume(false)
                default: break
                }
            }
            connection.start(queue: queue)
            queue.asyncAfter(deadline: .now() + 2) { once.resume(false) }
        }
        connection.cancel()
        return result
    }

    /// Resumes a continuation once, from whichever callback comes first.
    private final class Once: @unchecked Sendable {
        private let lock = NSLock()
        private var continuation: CheckedContinuation<Bool, Never>?
        init(_ continuation: CheckedContinuation<Bool, Never>) { self.continuation = continuation }
        func resume(_ value: Bool) {
            lock.withLock {
                continuation?.resume(returning: value)
                continuation = nil
            }
        }
    }

    static func read() -> String? {
        var head: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&head) == 0, let first = head else { return nil }
        defer { freeifaddrs(head) }
        var wifi: String?, wifiOnly6 = false, cellular = false
        for pointer in sequence(first: first, next: { $0.pointee.ifa_next }) {
            let entry = pointer.pointee
            let flags = Int32(entry.ifa_flags), name = String(cString: entry.ifa_name)
            guard flags & IFF_UP != 0, flags & IFF_RUNNING != 0, let address = entry.ifa_addr else { continue }
            if name.hasPrefix("pdp_ip"), [AF_INET, AF_INET6].contains(Int32(address.pointee.sa_family)) { cellular = true }
            // A Wi-Fi with only IPv6 (some hotspots): on Wi-Fi, but no subnet to name it by. Link-local fe80:: does not count.
            if name == "en0", address.pointee.sa_family == sa_family_t(AF_INET6) {
                let link = address.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { $0.pointee.sin6_addr.__u6_addr.__u6_addr8.0 == 0xfe && $0.pointee.sin6_addr.__u6_addr.__u6_addr8.1 & 0xc0 == 0x80 }
                if !link { wifiOnly6 = true }
            }
            guard name == "en0", address.pointee.sa_family == sa_family_t(AF_INET), let mask = entry.ifa_netmask else { continue }
            wifi = describe(address: address, mask: mask)
        }
        if let wifi { return "wifi \(wifi)" }
        if wifiOnly6 { return "wifi" }
        return cellular ? "cellular" : nil
    }

    /// `a.b.c.d/prefix` from an IPv4 address and its netmask.
    static func describe(address: UnsafePointer<sockaddr>, mask: UnsafePointer<sockaddr>) -> String? {
        let ip = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_addr.s_addr }
        let netmask = mask.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_addr.s_addr }
        return format(ip: UInt32(bigEndian: ip), mask: UInt32(bigEndian: netmask))
    }

    /// Host-order address and mask; nil for a mask whose bits are not contiguous.
    static func format(ip: UInt32, mask: UInt32) -> String? {
        let prefix = mask.nonzeroBitCount
        guard mask == (prefix == 0 ? 0 : UInt32.max << (32 - prefix)) else { return nil }
        let parts = [24, 16, 8, 0].map { String((ip >> UInt32($0)) & 0xff) }
        return parts.joined(separator: ".") + "/\(prefix)"
    }
}
