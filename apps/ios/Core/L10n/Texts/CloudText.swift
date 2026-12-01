import Foundation

protocol CloudText {
    static func approvalRequest(_ p0: String, _ p1: String) -> String
    static var approve: String { get }
    static var deny: String { get }
    static func deniedDevice(_ p0: String) -> String
    static var newDeviceCode: String { get }
    static var show: String { get }
    static var approveDevice: String { get }
    static var approvalFooter: String { get }
    static func approvedDevice(_ p0: String) -> String
    static func connectingHost(_ p0: String) -> String
    static var signInTitle: String { get }
    static var signInDetail: String { get }
    static var verificationCode: String { get }
    static var sixDigits: String { get }
    static func codeSent(_ p0: String) -> String
    static var signIn: String { get }
    static var changeEmail: String { get }
    static var email: String { get }
    static var sendCode: String { get }
    static var or: String { get }
    static var githubLogin: String { get }
    static var googleLogin: String { get }
    static var approvalLogin: String { get }
    static var approvalInstructions: String { get }
    static var waitingApproval: String { get }
    static var requestingCode: String { get }
    static var connectTitle: String { get }
    static var connectDetail: String { get }
    static var findingMac: String { get }
    static var noMac: String { get }
    static var reconnect: String { get }
    static var accountTitle: String { get }
    static var signInMethod: String { get }
    static var thisPhone: String { get }
    static var hostDescription: String { get }
    static var clientDescription: String { get }
    static var rename: String { get }
    static var signOut: String { get }
    static func manageDevice(_ p0: String) -> String
    static var devices: String { get }
    static var removeFooter: String { get }
    static var signOutFooter: String { get }
    static var name: String { get }
    static func removePrompt(_ p0: String) -> String
    static var removeMessage: String { get }
    static var signOutPrompt: String { get }
    static var signOutMessage: String { get }
    static func thisDevice(_ p0: String) -> String
    static var macApproval: String { get }
    static var unreachable: String { get }
    static var unreadable: String { get }
    static var cancelled: String { get }
    static var connectionFailed: String { get }
    static var badCode: String { get }
    static var flowGone: String { get }
    static var rateLimited: String { get }
    static var revoked: String { get }
    static var starting: String { get }
    static var methodUnsupported: String { get }
    static var invalid: String { get }
    static var keyRevoked: String { get }
    static var inviteRequired: String { get }
    static var accountDisabled: String { get }
    static var providerFailed: String { get }
    static var hostKind: String { get }
    static var windowsKind: String { get }
    static var macKind: String { get }
    static var androidKind: String { get }
    static var approvalExpired: String { get }
    static var approvalForbidden: String { get }
    static var approvalChanged: String { get }
    static var approvalRateLimited: String { get }
    static var approvalUnreachable: String { get }
    static var china: String { get }
    static var international: String { get }
    static var signInFirst: String { get }
    static var connectFirst: String { get }
    static var invalidEmail: String { get }
    static var codeExpired: String { get }
    static var keyGenerationFailed: String { get }
    static var keyReplaced: String { get }
    static var sessionSaveFailed: String { get }
    static var macsOffline: String { get }
    static var hostSaveFailed: String { get }
    static var phoneRemoved: String { get }
    static var hostKeyChanged: String { get }
    static var macRefused: String { get }
    static var macRefusedUnknown: String { get }
    static func refused(_ status: Int) -> String
    static func namedHostKeyChanged(_ name: String) -> String
    //: ways to sign in, and two accounts made one
    static var loginsHeader: String { get }
    static var loginsFooter: String { get }
    static var phone: String { get }
    static var addGitHub: String { get }
    static var addGoogle: String { get }
    static var addEmail: String { get }
    static var linkAdd: String { get }
    static var linkAdded: String { get }
    static var linkTaken: String { get }
    static var mergeTitle: String { get }
    static func mergeMessage(_ identities: String) -> String
    static func mergeDevices(_ devices: String) -> String
    static var mergeDetail: String { get }
    static var mergeYes: String { get }
    static var mergeNo: String { get }
    static var merged: String { get }
    static var listSeparator: String { get }
    //  评审: a merge only GitHub's address brought takes a code mailed there; its address is only suggested
    static func mergeCodeNeeded(_ email: String) -> String
    static func mergeCodeSent(_ email: String) -> String
    static var mergeConfirm: String { get }
    static var resendCode: String { get }
    static var invalidCode: String { get }
    static func suggestEmail(_ email: String) -> String
    static var suggestEmailAdd: String { get }
    static var suggestEmailLater: String { get }
    //  复审: a new GitHub account still needs an invite; its address has an account
    static var useEmail: String { get }
}

enum CloudZh: CloudText {
    static func approvalRequest(_ p0: String, _ p1: String) -> String { "「\(p0)」（\(p1)）想登录你的 Heya 账号。批准后它马上能用你账号里的 Mac。" }
    static let approve = "批准"
    static let deny = "不批准"
    static func deniedDevice(_ p0: String) -> String { "没批准「\(p0)」，它登录不了。" }
    static let newDeviceCode = "新设备上显示的码"
    static let show = "查看"
    static let approveDevice = "批准新设备"
    static let approvalFooter = "新设备的登录页点「用已登录的 Mac 批准」会显示一个码，在这里输入。"
    static func approvedDevice(_ p0: String) -> String { "已批准「\(p0)」，它马上就能用了。" }
    static func connectingHost(_ p0: String) -> String { "正在连「\(p0)」…" }
    static let signInTitle = "登录 Heya 账号"
    static let signInDetail = "和 Mac 上的 Heya 登录同一个账号，手机就能经 Heya 的服务器连上它。你和 Mac 之间说的话是加密的，服务器看不到。"
    static let verificationCode = "验证码"
    static let sixDigits = "6 位数字"
    static func codeSent(_ p0: String) -> String { "已发到 \(p0)，几分钟内有效。" }
    static let signIn = "登录"
    static let changeEmail = "换个邮箱"
    static let email = "邮箱"
    static let sendCode = "发验证码"
    static let or = "或者"
    static let githubLogin = "用 GitHub 登录"
    static let googleLogin = "用 Google 登录"
    static let approvalLogin = "用已登录的 Mac 批准"
    static let approvalInstructions = "在已登录 Heya 的 Mac 上打开设置 → Heya 账号 → 批准新设备，输入这个码："
    static let waitingApproval = "等 Mac 批准…（10 分钟内有效）"
    static let requestingCode = "正在要一个码…"
    static let connectTitle = "连接你的 Mac"
    static let connectDetail = "这台手机会自动连上账号里开着的那台 Mac。"
    static let findingMac = "正在找你的 Mac…"
    static let noMac = "账号里还没有 Mac。在 Mac 上打开 Heya，登录同一个账号，再点「重新连接」。"
    static let reconnect = "重新连接"
    static let accountTitle = "Heya 账号"
    static let signInMethod = "登录方式"
    static let thisPhone = "这台手机"
    static let hostDescription = "Mac（手机可以连）"
    static let clientDescription = "Heya（手机或 Mac）"
    static let rename = "改名"
    static let signOut = "退出登录"
    static func manageDevice(_ p0: String) -> String { "管理 \(p0)" }
    static let devices = "设备"
    static let removeFooter = "移除一台设备，它马上断开、不能再用你的 Mac。"
    static let signOutFooter = "退出后这台手机在账号里的钥匙作废，以后再登录算一台新设备。"
    static let name = "名字"
    static func removePrompt(_ p0: String) -> String { "移除「\(p0)」？" }
    static let removeMessage = "移除后它马上断开，不能再用你的 Mac。它要回来得重新登录。"
    static let signOutPrompt = "退出这台手机的 Heya 账号？"
    static let signOutMessage = "退出后这台手机在账号里的钥匙就作废了，以后再登录算一台新设备。"
    static func thisDevice(_ p0: String) -> String { "\(p0)（这台）" }
    static let macApproval = "Mac 批准"
    static let unreachable = "两个服务器都没连上。看看网络，再试一次。"
    static let unreadable = "服务器的回答看不懂，过一会儿再试。"
    static let cancelled = "已取消"
    static let connectionFailed = "没连上服务器，再试一次。"
    static let badCode = "验证码不对，再看一眼邮件。"
    static let flowGone = "这次登录过期了，重新来一次。"
    static let rateLimited = "试得太频繁了，过一会儿再来。"
    static let revoked = "这台手机已经不在账号里了，重新登录一下。"
    static let starting = "服务器刚重启，一分钟后再试。"
    static let methodUnsupported = "服务器还不支持这种登录方式。"
    static let invalid = "填的内容不对，检查一下再试。"
    static let keyRevoked = "这台手机的旧钥匙已经被移出账号，换新钥匙再登录。"
    static let inviteRequired = "这个登录方式还没有 Heya 账号。先在 Mac 上注册 Heya 账号，再在手机上用同一个邮箱、GitHub 或 Google 登录。官方云中转可免费试用，注册时激活码可选，试用结束后需用免费的激活码激活。"
    static let accountDisabled = "这个账号已被停用，用不了 Heya 了。"
    static let providerFailed = "GitHub 或 Google 那边没登录成功，再试一次。"
    static let hostKind = "Mac 的后台"
    static let androidKind = "Android"
    static let windowsKind = "Windows"
    static let macKind = "Mac 上的 Heya"
    static let approvalExpired = "这个码不对，或者过期了（10 分钟内有效）。在新设备上重新拿一个码。"
    static let approvalForbidden = "这台设备不能批准别的设备。"
    static let approvalChanged = "这个码换了设备，没有批准。在新设备上重新拿一个码。"
    static let approvalRateLimited = "试得太多了，过 10 分钟再试。"
    static let approvalUnreachable = "有服务器没连上，这个码可能就在它那里。看看网络，过一会儿再试。"
    static let china = "国内"
    static let international = "海外"
    static let signInFirst = "先打开 Heya 登录 Heya 账号。"
    static let connectFirst = "先打开 Heya，连上你的 Mac 一次。"
    static let invalidEmail = "邮箱地址不对，检查一下。"
    static let codeExpired = "码过期了（10 分钟内有效）。再点一次「用已登录的 Mac 批准」。"
    static let keyGenerationFailed = "没能生成这台手机的钥匙。"
    static let keyReplaced = "这把钥匙已经被移出账号，已换一把新的，再登录一次。"
    static let sessionSaveFailed = "没能把登录存进钥匙串。"
    static let macsOffline = "你的 Mac 都不在线。打开 Mac 上的 Heya，再点「重新连接」。"
    static let hostSaveFailed = "没能把这台 Mac 存进钥匙串。"
    static let phoneRemoved = "这台手机已被移出 Heya 账号。重新登录就能再用。"
    static let hostKeyChanged = "这台 Mac 的钥匙变了，没有连。可能有人冒充，先在 Mac 上看看。"
    static let macRefused = "那台 Mac 不让这台手机用了（在 Mac 上被移除了）。要用的话重新登录。"
    static let macRefusedUnknown = "那台 Mac 不让这台手机用了，现在连不上 Heya 确认原因。过一会儿再选它试试。"
    static func refused(_ status: Int) -> String { "服务器拒绝了（\(status)），过一会儿再试。" }
    static func namedHostKeyChanged(_ name: String) -> String { "「\(name)」的钥匙变了，没有连。可能有人冒充，先在 Mac 上看看。" }
    static let loginsHeader = "登录方式"
    static let loginsFooter = "用其中任何一种登录，进的都是这个账号，看到的是同一批设备。"
    static let phone = "手机号"
    static let addGitHub = "添加 GitHub"
    static let addGoogle = "添加 Google"
    static let addEmail = "添加邮箱"
    static let linkAdd = "添加"
    static let linkAdded = "已添加，以后用它登录也进这个账号。"
    static let linkTaken = "它已经是另一个 Heya 账号的登录方式了。"
    static let mergeTitle = "合并成一个账号？"
    static func mergeMessage(_ identities: String) -> String { "你刚证明了的登录方式属于另一个 Heya 账号（\(identities)）。看来两个账号都是你的。" }
    static func mergeDevices(_ devices: String) -> String { "那个账号里的设备：\(devices)。" }
    static let mergeDetail = "合并后两个账号成一个：两边的登录方式都能进来，两边的设备都在一起，手机能用所有 Mac。合并不能撤销；不合并就各用各的。"
    static let mergeYes = "合并"
    static let mergeNo = "不合并"
    static let merged = "两个账号已合并，设备都在这里了。"
    static let listSeparator = "、"
    static func mergeCodeNeeded(_ email: String) -> String { "合并前还要确认 \(email) 现在是你的：点「合并」会往这个邮箱发一个验证码。" }
    static func mergeCodeSent(_ email: String) -> String { "验证码已发到 \(email)，输入它就合并。" }
    static let mergeConfirm = "确认合并"
    static let resendCode = "重发验证码"
    static let invalidCode = "验证码是 6 位数字。"
    static func suggestEmail(_ email: String) -> String { "GitHub 说你的主邮箱是 \(email)。添加它以后，用邮箱验证码登录也进这个账号。" }
    static let suggestEmailAdd = "添加这个邮箱"
    static let suggestEmailLater = "先不用"
    static let useEmail = "这个 GitHub 的主邮箱已经有 Heya 账号了：先用这个邮箱登录，再到账号页添加 GitHub。"
}

enum CloudEn: CloudText {
    static func approvalRequest(_ p0: String, _ p1: String) -> String { "“\(p0)” (\(p1)) wants to sign in to your Heya account. Once approved, it can use the Macs on your account right away." }
    static let approve = "Approve"
    static let deny = "Deny"
    static func deniedDevice(_ p0: String) -> String { "“\(p0)” wasn’t approved and can’t sign in." }
    static let newDeviceCode = "Code shown on the new device"
    static let show = "View"
    static let approveDevice = "Approve new device"
    static let approvalFooter = "On the new device’s sign-in page, choose “Approve with a signed-in Mac” to get a code, then enter it here."
    static func approvedDevice(_ p0: String) -> String { "“\(p0)” is approved and ready to use." }
    static func connectingHost(_ p0: String) -> String { "Connecting to “\(p0)”…" }
    static let signInTitle = "Sign in to Heya"
    static let signInDetail = "Sign in to the same Heya account as your Mac to connect through Heya’s servers. Messages between you and your Mac are encrypted, so the servers can’t read them."
    static let verificationCode = "Verification code"
    static let sixDigits = "6 digits"
    static func codeSent(_ p0: String) -> String { "Sent to \(p0). Valid for a few minutes." }
    static let signIn = "Sign in"
    static let changeEmail = "Use another email"
    static let email = "Email"
    static let sendCode = "Send code"
    static let or = "or"
    static let githubLogin = "Sign in with GitHub"
    static let googleLogin = "Sign in with Google"
    static let approvalLogin = "Approve with a signed-in Mac"
    static let approvalInstructions = "On a Mac signed in to Heya, open Settings → Devices → Heya account → Approve new device and enter this code:"
    static let waitingApproval = "Waiting for Mac approval… (valid for 10 minutes)"
    static let requestingCode = "Getting a code…"
    static let connectTitle = "Connect to your Mac"
    static let connectDetail = "This phone automatically connects to the Mac that’s on in your account."
    static let findingMac = "Finding your Mac…"
    static let noMac = "There’s no Mac on your account yet. Open Heya on your Mac, sign in to the same account, then choose “Reconnect”."
    static let reconnect = "Reconnect"
    static let accountTitle = "Heya account"
    static let signInMethod = "Sign-in method"
    static let thisPhone = "This iPhone"
    static let hostDescription = "Mac (available to connect)"
    static let clientDescription = "Heya (iPhone or Mac)"
    static let rename = "Rename"
    static let signOut = "Sign out"
    static func manageDevice(_ p0: String) -> String { "Manage \(p0)" }
    static let devices = "Devices"
    static let removeFooter = "Removing a device disconnects it immediately and stops it from using your Mac."
    static let signOutFooter = "Signing out invalidates this phone’s account key. Signing in again adds it as a new device."
    static let name = "Name"
    static func removePrompt(_ p0: String) -> String { "Remove “\(p0)”?" }
    static let removeMessage = "It will disconnect immediately and won’t be able to use your Mac. It must sign in again to return."
    static let signOutPrompt = "Sign out of Heya on this iPhone?"
    static let signOutMessage = "This phone’s account key will be invalidated. Signing in again adds it as a new device."
    static func thisDevice(_ p0: String) -> String { "\(p0) (this device)" }
    static let macApproval = "Mac approval"
    static let unreachable = "Couldn’t reach either server. Check your connection and try again."
    static let unreadable = "Couldn’t read the server’s response. Try again later."
    static let cancelled = "Canceled"
    static let connectionFailed = "Couldn’t connect to the server. Try again."
    static let badCode = "That code isn’t right. Check your email again."
    static let flowGone = "This sign-in expired. Start again."
    static let rateLimited = "Too many attempts. Try again later."
    static let revoked = "This phone is no longer on your account. Sign in again."
    static let starting = "The server just restarted. Try again in a minute."
    static let methodUnsupported = "The server doesn’t support this sign-in method yet."
    static let invalid = "Check the details you entered and try again."
    static let keyRevoked = "This phone’s old key was removed from the account. Use a new key to sign in again."
    static let inviteRequired = "There is no Heya account for this sign-in yet. Create one in Heya on your Mac first, then sign in here with the same email, GitHub, or Google account. The official cloud relay offers a free trial. An activation code is optional at registration. After the trial, activate with a free code."
    static let accountDisabled = "This account has been switched off and can no longer use Heya."
    static let providerFailed = "Sign-in with GitHub or Google failed. Try again."
    static let hostKind = "Mac background service"
    static let androidKind = "Android"
    static let windowsKind = "Windows"
    static let macKind = "Heya on Mac"
    static let approvalExpired = "This code is incorrect or expired. Codes last 10 minutes. Get a new one on the new device."
    static let approvalForbidden = "This device can’t approve other devices."
    static let approvalChanged = "This code now belongs to a different device, so it wasn’t approved. Get a new code on the new device."
    static let approvalRateLimited = "Too many attempts. Try again in 10 minutes."
    static let approvalUnreachable = "A server couldn’t be reached, and it may have this code. Check your connection and try again later."
    static let china = "Mainland China"
    static let international = "International"
    static let signInFirst = "Open Heya and sign in to your Heya account first."
    static let connectFirst = "Open Heya and connect to your Mac first."
    static let invalidEmail = "Check your email address."
    static let codeExpired = "The code expired after 10 minutes. Choose “Approve with a signed-in Mac” again."
    static let keyGenerationFailed = "Couldn’t create a key for this phone."
    static let keyReplaced = "This key was removed from the account. It’s been replaced; sign in again."
    static let sessionSaveFailed = "Couldn’t save your sign-in to Keychain."
    static let macsOffline = "None of your Macs are online. Open Heya on your Mac, then choose “Reconnect”."
    static let hostSaveFailed = "Couldn’t save this Mac to Keychain."
    static let phoneRemoved = "This phone was removed from your Heya account. Sign in again to use it."
    static let hostKeyChanged = "This Mac’s key changed, so it wasn’t connected. It may be an impersonator. Check your Mac first."
    static let macRefused = "That Mac removed this phone. Sign in again to reconnect."
    static let macRefusedUnknown = "That Mac refused this phone, and Heya can’t be reached to check why. Try selecting it again later."
    static func refused(_ status: Int) -> String { "The server refused the request (\(status)). Try again later." }
    static func namedHostKeyChanged(_ name: String) -> String { "The key for “\(name)” changed, so it wasn’t connected. It may be an impersonator. Check your Mac first." }
    static let loginsHeader = "Ways to sign in"
    static let loginsFooter = "Any of these signs in to this same account, with the same devices."
    static let phone = "Phone"
    static let addGitHub = "Add GitHub"
    static let addGoogle = "Add Google"
    static let addEmail = "Add Email"
    static let linkAdd = "Add"
    static let linkAdded = "Added. Signing in with it now opens this account too."
    static let linkTaken = "It already signs in to another Heya account."
    static let mergeTitle = "Merge into one account?"
    static func mergeMessage(_ identities: String) -> String { "The sign-in you just proved belongs to another Heya account (\(identities)). Both accounts look like yours." }
    static func mergeDevices(_ devices: String) -> String { "Devices in that account: \(devices)." }
    static let mergeDetail = "After merging there is one account: every sign-in from both opens it, and all devices from both are together, so your phone can use all your Macs. A merge can’t be undone. If you don’t merge, the two stay separate."
    static let mergeYes = "Merge"
    static let mergeNo = "Don’t Merge"
    static let merged = "The two accounts are merged; all devices are here now."
    static let listSeparator = ", "
    static func mergeCodeNeeded(_ email: String) -> String { "To merge, first confirm \(email) is yours now: Merge sends a verification code to it." }
    static func mergeCodeSent(_ email: String) -> String { "A verification code was sent to \(email). Enter it to merge." }
    static let mergeConfirm = "Confirm Merge"
    static let resendCode = "Resend Code"
    static let invalidCode = "The verification code is 6 digits."
    static func suggestEmail(_ email: String) -> String { "GitHub says your primary email is \(email). Add it, and signing in with an email code opens this account too." }
    static let suggestEmailAdd = "Add This Email"
    static let suggestEmailLater = "Not Now"
    static let useEmail = "This GitHub’s primary email already has a Heya account. Sign in with that email first, then add GitHub on the account page."
}
