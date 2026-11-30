import Foundation

/// How the widget and the share extension reach the Mac: through Heya's relay to the
/// Mac the app used last (pinned by the app, no account call needed), signed in to the Heya account. The app
/// itself goes through `CloudModel`; this is the short-lived version for an extension's process.
struct MacLink {
    let client: APIClient
    private let transport: RelayTransport
    private let baseURL: URL

    enum Missing: Error, Equatable {
        /// Not signed in to the Heya account.
        case signedOut
        /// Signed in, but the app has not connected to a Mac yet: there is none to use.
        case noMac

        /// What the share sheet says to do.
        var advice: String {
            switch self {
            case .signedOut: L.cloud.signInFirst
            case .noMac: L.cloud.connectFirst
            }
        }
    }

    struct Environment {
        var secrets: SecretStore = KeychainStore()
        var nodes: [CloudNode] = CloudNodes.builtin
        var region: String = CloudNodes.region()
        var relaySocket: RelaySocketFactory = URLSessionRelaySocket.factory
        var firstWait: TimeInterval = 4
        var patientWait: TimeInterval = 12
    }

    /// The link to the Mac the app used last. Nothing goes on the network until the client sends.
    static func open(_ env: Environment = Environment()) -> Result<MacLink, Missing> {
        let cloud = CloudStore(secrets: env.secrets)
        if let (session, key) = cloud.loadSession() {
            let saved = cloud.loadHosts()
            guard let host = saved.selected, let pin = saved.pins[host] else { return .failure(.noMac) }
            let dialer = V2Dialer(order: NodeOrder(nodes: env.nodes, region: env.region), device: session.device, key: key,
                                  host: host, hostKey: pin.hostKey, firstWait: env.firstWait, patientWait: env.patientWait)
            // Out of the account, or the Mac's key changed: the request fails and says so; the app sorts it out.
            let transport = RelayTransport(dialer: dialer, makeSocket: env.relaySocket)
            // An address of its own: the transports are looked up by address, and a second link to the same Mac
            // (the share sheet opened twice) must not take or drop this one's (codex-sol 第四轮).
            let baseURL = URL(string: "https://l\(UUID().uuidString.lowercased().filter { $0.isLetter || $0.isNumber }).cloud.heya.invalid")!
            RelayURLProtocol.register(transport, for: baseURL)
            func make(_ idle: TimeInterval) -> URLSession {
                let config = APIClient.configuration(idleTimeout: idle)
                config.protocolClasses = [RelayURLProtocol.self]
                return URLSession(configuration: config)
            }
            let client = APIClient(baseURL: baseURL, signer: RequestSigner(key: key), deviceId: session.device,
                                   session: make(30), streamSession: make(70))
            return .success(MacLink(client: client, transport: transport, baseURL: baseURL))
        }
        return .failure(.signedOut)
    }

    /// This phone is out: of the account (the relay turned the hello away), or the Mac turned it away (heya's 403).
    /// The widget then shows 「还没连上 Mac」 instead of old tasks (codex-sol 第四轮).
    static func isOut(_ error: Error) -> Bool {
        guard let error = error as? APIError else { return false }
        if case .transport(.userAuthenticationRequired) = error { return true }
        return error.isRevoked
    }

    /// Done with it: the relay session closes (the dial holds the device key).
    func close() async {
        RelayURLProtocol.unregister(baseURL)
        await transport.shutDown()
    }
}
