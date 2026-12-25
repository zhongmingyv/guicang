import Foundation
import ImageIO
import Vision

// 与 ocr-engine.mjs 共用协议。进程只接收图片字节，不知道库路径或机器人身份。
@main
enum GuicangOCR {
    enum Failure: Error { case image, unavailable }

    static func read(_ count: Int) throws -> Data? {
        var bytes = Data()
        while bytes.count < count {
            guard let part = try FileHandle.standardInput.read(upToCount: count - bytes.count), !part.isEmpty else { return nil }
            bytes.append(part)
        }
        return bytes
    }

    static func reply(_ object: [String: String]) throws {
        var data = try JSONEncoder().encode(object)
        data.append(10)
        try FileHandle.standardOutput.write(contentsOf: data)
    }

    static func recognize(_ bytes: Data, languages: [String]) throws -> String {
        guard let source = CGImageSourceCreateWithData(bytes as CFData, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = props[kCGImagePropertyPixelWidth] as? Int,
              let height = props[kCGImagePropertyPixelHeight] as? Int,
              width > 0, height > 0, width <= 150_000_000 / height else { throw Failure.image }
        if min(width, height) < 16 || max(width, height) < 64 { return "" }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: max(width, height)
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { throw Failure.image }
        var lines: [String] = []
        let step = 3904
        for start in stride(from: 0, to: image.height, by: step) {
            try autoreleasepool {
                let top = max(0, start - 96), end = min(image.height, start + step + 96)
                let bounds = CGRect(x: 0, y: CGFloat(top), width: CGFloat(image.width), height: CGFloat(end - top))
                guard let slice = image.cropping(to: bounds) else { throw Failure.image }
                let request = VNRecognizeTextRequest()
                request.recognitionLevel = .accurate
                request.recognitionLanguages = languages
                request.usesLanguageCorrection = true
                try VNImageRequestHandler(cgImage: slice, options: [:]).perform([request])
                for observation in request.results ?? [] {
                    // Vision 的归一化坐标由底部开始，交叠区域按行中心只保留一次。
                    let center = CGFloat(top) + (1 - observation.boundingBox.midY) * CGFloat(slice.height)
                    if center >= CGFloat(start), center < CGFloat(start + step),
                       let line = observation.topCandidates(1).first?.string {
                        lines.append(line)
                    }
                }
            }
        }
        return lines.joined(separator: "\n")
    }

    static func main() {
        do {
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            let supported = try request.supportedRecognitionLanguages()
            let languages = ["zh-Hans", "zh-Hant", "en-US"].filter { supported.contains($0) }
            guard !languages.isEmpty else { throw Failure.unavailable }
            while let header = try read(4) {
                let length = header.reversed().reduce(0) { ($0 << 8) | Int($1) }
                guard length <= 32 * 1024 * 1024, let image = try read(length) else { return }
                do {
                    let text = length == 0 ? "" : try recognize(image, languages: languages)
                    try reply(["language": languages.joined(separator: ", "), "text": text])
                } catch { try reply(["error": "image"]) }
            }
        } catch { try? reply(["error": "unavailable"]) }
    }
}
