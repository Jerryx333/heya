import Foundation

enum SettingsSwitchKey: String {
    case handsoff, privacyMask, autopilotDefault
}

struct SettingsSwitches: Decodable {
    private var autopilotDefaultValue: Bool?
    var autopilotDefault: Bool { autopilotDefaultValue ?? false }

    private enum CodingKeys: String, CodingKey {
        case handsoff, privacyMask, shadow, machine
        case autopilotDefaultValue = "autopilotDefault"
    }

    var handsoff: Bool
    var privacyMask: Bool
    var shadow: Bool
    var machine: String
}
extension APIClient {
    func settingsSwitches() async throws -> SettingsSwitches {
        try Self.decode(SettingsSwitches.self, try await perform(try makeRequest(method: "GET", path: "/api/settings/switches", body: nil)))
    }
    func saveSettingsSwitch(_ key: SettingsSwitchKey, on: Bool) async throws -> SettingsSwitches {
        let body = try JSONSerialization.data(withJSONObject: [key.rawValue: on])
        return try Self.decode(SettingsSwitches.self, try await perform(try makeRequest(method: "POST", path: "/api/settings/switches", body: body)))
    }
}
