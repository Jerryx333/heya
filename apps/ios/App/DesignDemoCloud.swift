#if DEBUG
import SwiftUI

/// The Heya account pages for the design demo (`-HeyaDesignDemo cloud-login | cloud-code | cloud-approval |
/// cloud-hosts | cloud-account | cloud-approve`): a signed-in model on a made-up node whose answers are `response(_:)`.
enum DemoCloud {
    static let hostKey = Data(repeating: 7, count: 32)
    static let hosts = [
        HostInfo(id: "d_mac", name: "Ann 的 MacBook Pro", hostKey: hostKey, online: true),
        HostInfo(id: "d_mini", name: "书房 Mac mini", hostKey: Data(repeating: 8, count: 32), online: false),
    ]

    @MainActor
    static func model(signedIn: Bool) -> CloudModel {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DesignDemoProtocol.self]
        var env = CloudEnvironment()
        env.secrets = MemorySecretStore()
        env.nodes = [CloudNode(id: "cn", api: "https://demo.invalid")!]
        env.session = URLSession(configuration: config)
        env.useSecureEnclave = false
        if signedIn {
            let session = CloudSession(account: "u_demo", device: "d_phone", name: "Ann 的 iPhone", who: "a***@qq.com", key: SoftwareDeviceKey().stored)
            try? CloudStore(secrets: env.secrets).saveSession(session)
        }
        return CloudModel(env: env)
    }

    @MainActor @ViewBuilder
    static func view(_ page: String) -> some View {
        let methods = LoginMethods(methods: ["email", "github", "google"], via: ["google": "intl"])
        switch page {
        case "cloud-code":
            let cloud = model(signedIn: false)
            let _ = cloud.showDemo(.login, methods: methods, flow: LoginFlow(node: CloudNode(id: "intl", api: "https://relay.example.com")!, id: "f_demo", kind: "email", to: "ann@qq.com"))
            CloudLoginView(cloud: cloud, onBack: {})
        case "cloud-approval":
            let cloud = model(signedIn: false)
            let _ = cloud.showDemo(.login, methods: methods, deviceCode: DeviceCodeFlow(node: CloudNode(id: "intl", api: "https://relay.example.com")!, deviceCode: "demo", userCode: "WXYZ-2345",
                                                                                       expires: Date().addingTimeInterval(600), interval: 3))
            CloudLoginView(cloud: cloud, onBack: nil)
        case "cloud-hosts":
            let cloud = model(signedIn: true)
            let _ = cloud.showDemo(.hosts, hosts: hosts.map { HostInfo(id: $0.id, name: $0.name, hostKey: $0.hostKey, online: false) },
                                   hostsError: "你的 Mac 都不在线。打开 Mac 上的 Heya，再点「重新连接」。")
            CloudHostsView(cloud: cloud)
        case "cloud-account":
            NavigationStack { CloudAccountView(cloud: model(signedIn: true)).navigationBarTitleDisplayMode(.inline) }
        case "cloud-approve":
            let asking = DeviceCodeAsking(device: "d_new", kind: "client", platform: "ios", name: "Ann 的新 iPhone")
            NavigationStack {
                CloudAccountView(cloud: model(signedIn: true), approving: DeviceApproval(asking: asking, node: CloudNode(id: "intl", api: "https://relay.example.com")!, code: "WXYZ-2345")).navigationBarTitleDisplayMode(.inline)
            }
        default:
            let cloud = model(signedIn: false)
            let _ = cloud.showDemo(.login, methods: methods)
            CloudLoginView(cloud: cloud, onBack: nil)
        }
    }

    static func response(_ path: String) -> Data {
        let body: [String: Any]
        switch path {
        case "/v1/auth/methods": body = ["node": "cn", "methods": ["email", "github", "google"], "via": ["google": "intl"]]
        case "/v1/devices":
            let now = Int64(Date().timeIntervalSince1970 * 1000)
            body = ["devices": [
                ["id": "d_phone", "kind": "client", "name": "Ann 的 iPhone", "added": now, "self": true],
                ["id": "d_mac", "kind": "host", "name": "Ann 的 MacBook Pro", "added": now - 86_400_000],
                ["id": "d_heya", "kind": "client", "name": "Ann 的 MacBook Pro", "added": now - 86_400_000],
                ["id": "d_mini", "kind": "host", "name": "书房 Mac mini", "added": now - 7 * 86_400_000],
            ]]
        case "/v1/hosts":
            body = ["hosts": hosts.map { ["id": $0.id, "name": $0.name, "hostKey": $0.hostKey.base64EncodedString(), "online": $0.online] }]
        default: body = ["error": "not-found"]
        }
        return (try? JSONSerialization.data(withJSONObject: body)) ?? Data()
    }
}
#endif
