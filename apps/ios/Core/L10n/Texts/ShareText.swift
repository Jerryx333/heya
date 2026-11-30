import Foundation

protocol ShareWords {
    static var sendToHeya: String { get }
    static var sentToHeya: String { get }
    static var closingSoon: String { get }
    static var notSent: String { get }
    static var notConnected: String { get }
    static var send: String { get }
    static var optionalMessage: String { get }
    static var undo: String { get }
    static var clear: String { get }
    static var annotationHint: String { get }
    static func skippedItems(_ count: Int, _ limit: Int) -> String
    static func imageNumber(_ number: Int) -> String
    static var imageUnreadable: String { get }
    static var imageTooLarge: String { get }
    static var imagePickAgain: String { get }
    static var sendFailed: String { get }
    static var offline: String { get }
    static var accountRemoved: String { get }
    static var keyChanged: String { get }
    static var timeout: String { get }
    static var unreachable: String { get }
    static var phoneRemoved: String { get }
}

enum ShareZh: ShareWords {
    static let sendToHeya = "发给 Heya"
    static let sentToHeya = "已发给 Heya"
    static let closingSoon = "马上自动收起"
    static let notSent = "没发出去"
    static let notConnected = "还没连上 Mac"
    static let send = "发送"
    static let optionalMessage = "想说点什么（可以不写）"
    static let undo = "撤销"
    static let clear = "清空"
    static let annotationHint = "要发的图，可以用手指画圈"
    static func skippedItems(_ count: Int, _ limit: Int) -> String { "有 \(count) 项没带上：一次最多 \(limit) 张图，视频和文件不支持。" }
    static func imageNumber(_ number: Int) -> String { "第 \(number) 张图" }
    static let imageUnreadable = "这张图读不出来，没有发送。"
    static let imageTooLarge = "这张图压不到 8 MB 以内，没有发送。"
    static let imagePickAgain = "图片读不出来，请重选。"
    static let sendFailed = "没发出去，可以再试一次。"
    static let offline = "网络断开了"
    static let accountRemoved = "这台手机已被移出 Heya 账号，打开 Heya 重新登录"
    static let keyChanged = "这台 Mac 的钥匙变了，没有连。打开 Heya 看看"
    static let timeout = "连你的 Mac 超时了"
    static let unreachable = "连不上你的 Mac，看看 Mac 上的 Heya 开着没有"
    static let phoneRemoved = "这台手机已被移出，打开 Heya 重新登录"
}

enum ShareEn: ShareWords {
    static let sendToHeya = "Send to Heya"
    static let sentToHeya = "Sent to Heya"
    static let closingSoon = "Closing automatically"
    static let notSent = "Not sent"
    static let notConnected = "Not connected to Mac"
    static let send = "Send"
    static let optionalMessage = "Add a message (optional)"
    static let undo = "Undo"
    static let clear = "Clear"
    static let annotationHint = "Image to send. Draw circles with your finger"
    static func skippedItems(_ count: Int, _ limit: Int) -> String { "\(count) \(count == 1 ? "item wasn’t" : "items weren’t") included. You can send up to \(limit) images at a time. Videos and files aren’t supported." }
    static func imageNumber(_ number: Int) -> String { "Image \(number)" }
    static let imageUnreadable = "This image couldn’t be read and wasn’t sent."
    static let imageTooLarge = "This image couldn’t be reduced to under 8 MB and wasn’t sent."
    static let imagePickAgain = "Couldn’t read the image. Choose it again."
    static let sendFailed = "Couldn’t send. You can try again."
    static let offline = "You’re offline"
    static let accountRemoved = "This phone was removed from your Heya account. Open Heya to sign in again"
    static let keyChanged = "This Mac’s key changed, so it wasn’t connected. Open Heya to check"
    static let timeout = "The connection to your Mac timed out"
    static let unreachable = "Can’t connect to your Mac. Check that Heya is open on it"
    static let phoneRemoved = "This phone was removed. Open Heya to sign in again"
}
