import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// An image ready to upload: JPEG bytes and their size in pixels.
struct PreparedImage: Equatable {
    let data: Data
    let mime: String
    let width: Int
    let height: Int
}

enum ImagePrepError: Error, Equatable, LocalizedError {
    /// Not an image the system can read.
    case unreadable
    /// Could not be brought under the size limit.
    case tooLarge

    var errorDescription: String? {
        switch self {
        case .unreadable: return L.share.imageUnreadable
        case .tooLarge: return L.share.imageTooLarge
        }
    }
}

/// What the phone does to a picked image before it goes anywhere (design: 图片和视频). Whatever the system can read
/// (HEIC / HEIF from the camera, JPEG, PNG, the first frame of a GIF, WebP…) becomes a JPEG with the long edge at
/// most 4096 pixels (2048 until: a phone screenshot sent kept 942×2048 and read soft on the Mac),
/// quality about 0.8, at most 8 MiB: past that the quality goes down, then the size, until it
/// fits. Rotation from the camera is applied; location and camera metadata are left behind; transparency turns
/// white.
enum ImagePrep {
    /// The long edge a picture goes up at, at most.
    static let uploadEdge = 4096
    /// The long edge the share extension reads pictures at, within its memory.
    static let maxEdge = 2048
    static let quality = 0.8
    /// The server's limit for one attachment.
    static let maxBytes = 8 * 1024 * 1024
    /// Images per message: as many as the server lets one device hold unused.
    static let maxCount = 20
    static let mime = "image/jpeg"

    static func prepare(_ data: Data, maxBytes: Int = maxBytes) throws -> PreparedImage {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              CGImageSourceGetCount(source) > 0 else {
            throw ImagePrepError.unreadable
        }
        var edge = uploadEdge
        while edge >= 256 {
            guard let image = scaled(source, maxEdge: edge), let flat = opaque(image) else { throw ImagePrepError.unreadable }
            for q in [quality, 0.65, 0.5] {
                if let jpeg = jpeg(flat, quality: q), jpeg.count <= maxBytes {
                    return PreparedImage(data: jpeg, mime: mime, width: flat.width, height: flat.height)
                }
            }
            edge = edge * 3 / 4
        }
        throw ImagePrepError.tooLarge
    }

    /// The pixel size of an image's bytes, read from its header (orientation applied), without decoding it.
    static func pixelSize(_ data: Data) -> CGSize? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
              let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
              width > 0, height > 0 else {
            return nil
        }
        let orientation = (properties[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
        // EXIF orientations 5–8 turn the picture a quarter.
        return orientation >= 5 && orientation <= 8 ? CGSize(width: height, height: width) : CGSize(width: width, height: height)
    }

    /// The long edge to decode a picture of `size` at so that its shorter side keeps `shortEdge` pixels, and all of
    /// it at most `maxPixels`; never more than it has. A tile crops the picture to fill it, so a tall or wide one
    /// fitted by its long edge kept too few pixels across and showed blurred.
    static func longEdge(for size: CGSize, shortEdge: Int, maxPixels: Int) -> Int {
        let short = min(size.width, size.height), long = max(size.width, size.height)
        guard short > 0 else { return maxEdge }
        let scale = min(1, CGFloat(shortEdge) / short, (CGFloat(maxPixels) / (size.width * size.height)).squareRoot())
        return max(1, Int((long * scale).rounded(.down)))
    }

    /// A smaller copy for showing: long edge at most `maxEdge` pixels, rotation applied. Never larger than the image.
    static func thumbnail(_ data: Data, maxEdge: Int) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else {
            return nil
        }
        return scaled(source, maxEdge: maxEdge)
    }

    private static func scaled(_ source: CGImageSource, maxEdge: Int) -> CGImage? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxEdge,
            kCGImageSourceShouldCacheImmediately: true,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    /// 8-bit sRGB without alpha, drawn on white: what a JPEG holds, whatever the source was (16-bit, CMYK, gray…).
    private static func opaque(_ image: CGImage) -> CGImage? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else {
            return nil
        }
        let rect = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        context.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
        context.fill(rect)
        context.interpolationQuality = .high
        context.draw(image, in: rect)
        return context.makeImage()
    }

    private static func jpeg(_ image: CGImage, quality: Double) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return data as Data
    }
}
