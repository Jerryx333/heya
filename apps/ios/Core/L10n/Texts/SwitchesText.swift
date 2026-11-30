import Foundation
protocol SwitchesText {
    static var title: String { get }
    static var handsoff: String { get }
    static var handsoffNote: String { get }
    static var autopilotDefault: String { get }
    static var autopilotDefaultNote: String { get }
    static var privacy: String { get }
    static var privacyNote: String { get }
    static func machine(_ name: String) -> String
    static var failed: String { get }
}
enum SwitchesZh: SwitchesText {
    static let title = "派单"
    static let handsoff = "主导不动手"
    static let handsoffNote = "主导负责派单和验收；仅开启后新建的任务参加，无可用别家时自己做。"
    static let autopilotDefault = "新任务默认开自动驾驶"
    static let autopilotDefaultNote = "仅影响在这台电脑上新建、且符合自动驾驶条件的任务。"
    static let privacy = "隐私遮罩"
    static let privacyNote = "送出前遮住可识别的密钥；图片和未扫描附件仍可能包含隐私。"
    static func machine(_ name: String) -> String { "这台电脑：\(name)（仅影响当前连接的电脑）" }
    static let failed = "读取或保存失败，请重试。"
}
enum SwitchesEn: SwitchesText {
    static let title = "Delegation"
    static let handsoff = "Hands-off lead"
    static let handsoffNote = "The lead delegates and checks results. Applies to new tasks; works directly if no other provider is available."
    static let autopilotDefault = "Enable autopilot for new tasks by default"
    static let autopilotDefaultNote = "Applies to eligible new tasks that run on this computer."
    static let privacy = "Privacy mask"
    static let privacyNote = "Masks recognized secrets before sending. Images and unscanned attachments may still contain private data."
    static func machine(_ name: String) -> String { "This computer: \(name) (only the connected computer)" }
    static let failed = "Could not load or save. Please retry."
}
