import Foundation

protocol PlacesText {
    static var home: String { get }
    static var office: String { get }
    static var locationOff: String { get }
    static func inaccurate(_ p0: Int) -> String
    static var locationFailed: String { get }
    static func monitorFailed(_ p0: String) -> String
    static var configured: String { get }
    static var notSet: String { get }
    static var resetHere: String { get }
    static var setHere: String { get }
    static var clear: String { get }
    static var footer: String { get }
    static var openSettings: String { get }
    static var title: String { get }
    static var whileUsing: String { get }
    static var permissionOff: String { get }
}

enum PlacesZh: PlacesText {
    static let home = "家"
    static let office = "办公室"
    static let locationOff = "Heya 的定位关着，到 iOS 设置 → Heya → 位置 里打开。"
    static func inaccurate(_ p0: Int) -> String { "位置太粗（±\(p0) 米），到窗边或室外再试。" }
    static let locationFailed = "没拿到位置，过一会儿再试。"
    static func monitorFailed(_ p0: String) -> String { "iOS 没法盯这个地点：\(p0)" }
    static let configured = "已设好 · 方圆 150 米"
    static let notSet = "没设"
    static let resetHere = "改成这里"
    static let setHere = "设成这里"
    static let clear = "清除"
    static let footer = "人在那个地方时点「设成这里」。之后你到了或离开，Heya 关着也会知道；只发「到了 / 离开」，不发你的位置。"
    static let openSettings = "打开 iOS 设置"
    static let title = "地点"
    static let whileUsing = "定位设的是「使用 App 期间」：只有开着 Heya 时，到了才会告诉 Mac。到 iOS 设置 → Heya → 位置 里选「始终」。"
    static let permissionOff = "Heya 的定位关着，到了也不知道。到 iOS 设置 → Heya → 位置 里打开（选「始终」）。"
}

enum PlacesEn: PlacesText {
    static let home = "Home"
    static let office = "Office"
    static let locationOff = "Location is off for Heya. Turn it on in iOS Settings → Heya → Location."
    static func inaccurate(_ p0: Int) -> String { "Location is too imprecise (±\(p0) m). Try again near a window or outdoors." }
    static let locationFailed = "Couldn’t get your location. Try again later."
    static func monitorFailed(_ p0: String) -> String { "iOS can’t monitor this place: \(p0)" }
    static let configured = "Set · 150 m radius"
    static let notSet = "Not set"
    static let resetHere = "Reset to here"
    static let setHere = "Set to here"
    static let clear = "Clear"
    static let footer = "Tap “Set to here” when you’re there. Heya can then tell when you arrive or leave, even while closed. Only arrivals and departures are sent, never your location."
    static let openSettings = "Open iOS Settings"
    static let title = "Places"
    static let whileUsing = "Location is set to “While Using the App”: your Mac only hears about arrivals while Heya is open. Choose “Always” in iOS Settings → Heya → Location."
    static let permissionOff = "Location is off for Heya, so arrivals can’t be detected. Turn it on in iOS Settings → Heya → Location and choose “Always”."
}
