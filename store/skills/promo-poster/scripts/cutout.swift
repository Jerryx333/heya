// 离线抠图（macOS 14+ 自带 Vision，不联网）：把 AI 角色图的主体抠成透明 PNG。
// 用法：swift cutout.swift 输入.png 输出.png
// 提示：生成角色图时提示词写 "plain white background"，抠图最干净；抠完可用 magick 输出.png -trim +repage 去空边。
import Foundation
import Vision
import CoreImage

let a = CommandLine.arguments
guard a.count == 3 else { print("用法：swift cutout.swift 输入.png 输出.png"); exit(2) }
guard let ci = CIImage(contentsOf: URL(fileURLWithPath: a[1])) else { print("读不了图：\(a[1])"); exit(1) }
let req = VNGenerateForegroundInstanceMaskRequest()
let h = VNImageRequestHandler(ciImage: ci)
try h.perform([req])
guard let r = req.results?.first else { print("没找到前景主体"); exit(1) }
let buf = try r.generateMaskedImage(ofInstances: r.allInstances, from: h, croppedToInstancesExtent: false)
try CIContext().writePNGRepresentation(of: CIImage(cvPixelBuffer: buf), to: URL(fileURLWithPath: a[2]),
                                       format: .RGBA8, colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!)
print("ok \(a[2])")
