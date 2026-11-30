import Foundation

/// Words many pages share: a button or a short status.
protocol CommonText {
    static var cancel: String { get }
    static var close: String { get }
    static var retry: String { get }
    static var delete: String { get }
    static var edit: String { get }
    static var open: String { get }
    static var remove: String { get }
    static var loading: String { get }
    static var `continue`: String { get }
    static var copied: String { get }
    static var copy: String { get }
    static var save: String { get }
    static var done: String { get }
    static var search: String { get }
    static var ok: String { get }
    static var back: String { get }
    static var add: String { get }
    static var unverified: String { get }
}

enum CommonZh: CommonText {
    static let cancel = "取消"
    static let close = "关闭"
    static let retry = "重试"
    static let delete = "删除"
    static let edit = "编辑"
    static let open = "打开"
    static let remove = "移除"
    static let loading = "读取中…"
    static let `continue` = "继续"
    static let copied = "已复制"
    static let copy = "复制"
    static let save = "保存"
    static let done = "完成"
    static let search = "搜索"
    static let ok = "好"
    static let back = "返回"
    static let add = "添加"
    static let unverified = "未核实"
}

enum CommonEn: CommonText {
    static let cancel = "Cancel"
    static let close = "Close"
    static let retry = "Retry"
    static let delete = "Delete"
    static let edit = "Edit"
    static let open = "Open"
    static let remove = "Remove"
    static let loading = "Loading…"
    static let `continue` = "Continue"
    static let copied = "Copied"
    static let copy = "Copy"
    static let save = "Save"
    static let done = "Done"
    static let search = "Search"
    static let ok = "OK"
    static let back = "Back"
    static let add = "Add"
    static let unverified = "Unverified"
}
