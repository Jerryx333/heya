import Foundation

protocol PictureText {
    static var attach: String { get }
    static func maxImages(_ count: Int) -> String
    static func selectedImages(_ count: Int) -> String
    static var image: String { get }
    static var loadRetry: String { get }
    static var openFull: String { get }
    static var preparing: String { get }
    static var toSend: String { get }
    static var removeImage: String { get }
    static var savePhotos: String { get }
    static var sharePreview: String { get }
    static var share: String { get }
    static var loadFailed: String { get }
    static var photosDenied: String { get }
    static var saved: String { get }
    static var saveFailed: String { get }
    static func imagePosition(_ index: Int, _ count: Int) -> String
    static func unavailable(_ label: String) -> String
    // Heya's own photo picker.
    static var pickTitle: String { get }
    static var pickEmpty: String { get }
    static var pickManage: String { get }
    static var pickDenied: String { get }
    static var pickOpenSettings: String { get }
    static var pickPreview: String { get }
    static var pickChoose: String { get }
    static var pickUnchoose: String { get }
    static var pickDone: String { get }
    static func pickDoneCount(_ count: Int, _ limit: Int) -> String
    static func pickChosen(_ number: Int) -> String
    static var pickSystem: String { get }
}

enum PictureZh: PictureText {
    static let attach = "添加图片"
    static func maxImages(_ count: Int) -> String { "最多 \(count) 张" }
    static func selectedImages(_ count: Int) -> String { "已经选了 \(count) 张" }
    static let image = "图片"
    static let loadRetry = "没取到，点一下重试"
    static let openFull = "打开大图"
    static let preparing = "正在处理的图片"
    static let toSend = "要发的图片"
    static let removeImage = "去掉这张图"
    static let savePhotos = "存到相册"
    static let sharePreview = "Heya 的图片"
    static let share = "分享"
    static let loadFailed = "这张图没取到。"
    static let photosDenied = "没有存到相册的权限，可以在系统设置里打开。"
    static let saved = "已存到相册"
    static let saveFailed = "没存进相册，请再试一次。"
    static func imagePosition(_ index: Int, _ count: Int) -> String { "图片 \(index)/\(count)" }
    static func unavailable(_ label: String) -> String { "\(label)，没取到" }
    static let pickTitle = "选择图片"
    static let pickEmpty = "相册里没有能选的照片。"
    static let pickManage = "管理可访问的照片"
    static let pickDenied = "Heya 没有读取相册的权限。到系统设置里给 Heya 打开「照片」，就能在这里选图。"
    static let pickOpenSettings = "去设置"
    static let pickSystem = "不给权限，用系统的选图"
    static let pickPreview = "预览"
    static let pickChoose = "选中这张"
    static let pickUnchoose = "取消选中"
    static let pickDone = "完成"
    static func pickDoneCount(_ count: Int, _ limit: Int) -> String { "完成（\(count)/\(limit)）" }
    static func pickChosen(_ number: Int) -> String { "图片，已选第 \(number) 张" }
}

enum PictureEn: PictureText {
    static let attach = "Attach images"
    static func maxImages(_ count: Int) -> String { "Up to \(count) images" }
    static func selectedImages(_ count: Int) -> String { "\(count) images already selected" }
    static let image = "Image"
    static let loadRetry = "Couldn’t load. Tap to retry"
    static let openFull = "Open full image"
    static let preparing = "Image being prepared"
    static let toSend = "Image to send"
    static let removeImage = "Remove this image"
    static let savePhotos = "Save to Photos"
    static let sharePreview = "Image from Heya"
    static let share = "Share"
    static let loadFailed = "Couldn’t load this image."
    static let photosDenied = "Allow access to save photos in Settings."
    static let saved = "Saved to Photos"
    static let saveFailed = "Couldn’t save to Photos. Try again."
    static func imagePosition(_ index: Int, _ count: Int) -> String { "Image \(index)/\(count)" }
    static func unavailable(_ label: String) -> String { "\(label), unavailable" }
    static let pickTitle = "Choose images"
    static let pickEmpty = "No photos to choose from."
    static let pickManage = "Manage access"
    static let pickDenied = "Heya can’t read your photos. Turn on Photos for Heya in Settings to choose images here."
    static let pickOpenSettings = "Open Settings"
    static let pickSystem = "Use the system picker instead"
    static let pickPreview = "Preview"
    static let pickChoose = "Choose this image"
    static let pickUnchoose = "Unchoose"
    static let pickDone = "Done"
    static func pickDoneCount(_ count: Int, _ limit: Int) -> String { "Done (\(count)/\(limit))" }
    static func pickChosen(_ number: Int) -> String { "Image, chosen \(number)" }
}
