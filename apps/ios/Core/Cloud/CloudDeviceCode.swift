import Foundation

/// A sign-in waiting for a signed-in Heya on a Mac to approve its code (; heya-relay
/// docs/design/cloud-account.md §1.4b). The code lives on the node it began on alone.
struct DeviceCodeFlow: Equatable {
    let node: CloudNode
    /// Secret: only this phone polls with it. Never shown or logged.
    let deviceCode: String
    /// `ABCD-EFGH`, shown for the person to type on the Mac.
    let userCode: String
    let expires: Date
    let interval: TimeInterval
}

extension CloudClient {
    /// What a device signs to ask for a code (heya-relay cloud/auth.go `HostMessage("devicecode", "", key, nil)`).
    static func deviceCodeMessage(key: Data) -> Data {
        Data(("heya-cloud-v1 devicecode\n\n" + key.base64EncodedString() + "\n").utf8)
    }

    /// `POST /v1/auth/device/start` on the first node that answers.
    func startDeviceCode(name: String, key: DeviceKey, now: Date) async throws -> DeviceCodeFlow {
        struct Out: Decodable { let deviceCode: String; let userCode: String; let expiresIn: Int; var interval: Int? }
        let publicKey = key.publicKeyX963
        let sig = try key.signature(for: Self.deviceCodeMessage(key: publicKey))
        let body: [String: Any] = ["device": ["kind": "client", "platform": "ios", "name": name, "key": publicKey.base64EncodedString()],
                                   "sig": sig.base64EncodedString()]
        var out: Out?
        let node = try await call(order.current(), Request(method: "POST", path: "/v1/auth/device/start", body: body)) { out = try Self.decode($0) }
        guard let out, !out.deviceCode.isEmpty, !out.userCode.isEmpty else { throw CloudFailure.unreadable }
        return DeviceCodeFlow(node: node, deviceCode: out.deviceCode, userCode: out.userCode,
                              expires: now.addingTimeInterval(TimeInterval(out.expiresIn)), interval: TimeInterval(max(out.interval ?? 3, 1)))
    }

    /// One `POST /v1/auth/device/poll`: the login once approved, nil while it waits (`pending`).
    func pollDeviceCode(_ flow: DeviceCodeFlow) async throws -> CloudLogin? {
        var out: CloudLogin?
        do {
            _ = try await call([flow.node], Request(method: "POST", path: "/v1/auth/device/poll", body: ["deviceCode": flow.deviceCode])) {
                out = try Self.decode($0)
            }
        } catch let e as CloudError where e.code == "pending" {
            return nil
        }
        guard let out, !out.account.isEmpty, !out.device.isEmpty else { throw CloudFailure.unreadable }
        return out
    }
}

/// A device shown for approving, with the code that showed it and the node that has it: 批准 sends this code, not
/// what the box says by then (codex-sol 第五轮).
struct DeviceApproval: Equatable {
    let asking: DeviceCodeAsking
    let node: CloudNode
    let code: String
}

/// The device that shows a code, as the node that has the code tells (approving from this phone).
struct DeviceCodeAsking: Equatable, Decodable {
    let device: String
    let kind: String
    var platform: String?
    let name: String

    /// How the approval names the device (as the Mac's `askingKind`).
    var kindWord: String {
        if kind == "host" { return L.cloud.hostKind }
        switch platform {
        case "ios": return "iPhone"
        case "android": return L.cloud.androidKind
        case "windows": return L.cloud.windowsKind
        case "mac": return L.cloud.macKind
        default: return "Heya"
        }
    }
}

extension CloudClient {
    /// `POST /v1/auth/device/show` on every node until one has the code (it lives on the node it began on alone).
    /// A node that did not answer may be the one with it: then that is no answer, not a wrong code (as the Mac's
    /// `ShowDeviceCode`, codex-sol 第三轮). Returns the asking device and the node to approve on.
    func showDeviceCode(_ s: CloudSigner, userCode: String) async throws -> (DeviceCodeAsking, CloudNode) {
        var unknown: Error?
        var unanswered = false
        for node in order.current() {
            do {
                var out: DeviceCodeAsking?
                let at = try await call([node], Request(method: "POST", path: "/v1/auth/device/show", body: ["userCode": userCode], signer: s)) {
                    out = try Self.decode($0)
                }
                guard let out, !out.device.isEmpty else { throw CloudFailure.unreadable }
                return (out, at)
            } catch let e as CloudError where e.code == "flow-gone" || e.code == "not-found" {
                unknown = e
            } catch let e as CloudFailure where e == .unreachable {
                unanswered = true
            } catch let e as CloudError where (502...504).contains(e.status) {
                unanswered = true // the node is there but not answering for itself
            }
        }
        if unanswered { throw CloudFailure.unreachable }
        throw unknown ?? CloudFailure.unreachable
    }

    /// `POST /v1/auth/device/approve` on the node that showed it. The node answers with the device it let in: one
    /// that is not the device shown (the code changed hands in between) is refused here.
    func approveDeviceCode(_ s: CloudSigner, _ approval: DeviceApproval) async throws {
        let (asking, userCode, node) = (approval.asking, approval.code, approval.node)
        struct Out: Decodable { let device: String }
        var out: Out?
        _ = try await call([node], Request(method: "POST", path: "/v1/auth/device/approve", body: ["userCode": userCode], signer: s)) {
            out = try Self.decode($0)
        }
        guard let out else { throw CloudFailure.unreadable }
        guard out.device == asking.device else { throw CloudError(status: 409, code: "changed") }
    }

    /// The words for a failed show or approve.
    static func describeApproval(_ error: Error) -> String {
        if let e = error as? CloudError {
            switch e.code {
            case "flow-gone", "not-found": return L.cloud.approvalExpired
            case "forbidden": return L.cloud.approvalForbidden
            case "changed": return L.cloud.approvalChanged
            case "rate-limited": return L.cloud.approvalRateLimited
            default: break
            }
        }
        if let f = error as? CloudFailure, f == .unreachable {
            return L.cloud.approvalUnreachable
        }
        return CloudError.describe(error)
    }
}
