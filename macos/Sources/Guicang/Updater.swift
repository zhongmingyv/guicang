import AppKit
import CryptoKit
import Foundation
import Security

// 自动升级：读取官网的 update-mac.json 和 update-mac.json.sig，用内置公钥验签（私钥只在发布者电脑上，
// 见 tools/sign-update.mjs），发现更高版本时下载 DMG、校验 SHA-256，替换当前的 归仓.app 并重新打开。
// 程序自己下载的文件不带隔离标记，所以没有 Developer ID 签名也能顺利替换。
struct UpdateInfo: Equatable {
    let version: String
    let url: URL
    let sha256: String
    let size: Int64
    let notes: String
}

enum UpdateCheck {
    static let manifest = URL(string: "https://echoshorts.win/guicang/update-mac.json")!
    // 升级包只接受官网或本项目 GitHub Release 上的 DMG。
    static let allowedPrefixes = ["https://echoshorts.win/guicang/", "https://github.com/zhongmingyv/guicang/releases/download/"]
    // RSA 公钥（PKCS#1 DER，Base64）。和 Windows 版 Updater.cs 里的是同一把。
    static let publicKey = "MIIBigKCAYEAmwhgiA0jQffIih2AhN5ZsmpRdqXLj8JByUG1rD7KiL5TUJ/998HyG994twc0hUU94c7IDCe3Fj0y4/kQhQms2d4yC274xcxwphznUv8DYZc+eWW/3P+zrr+6smx1N0lv/JBuCB7HNSA3jVsC5IL16w4QK0bHabZwg7exOl72mwN2uuh8jyBnlB6qnzWiqB2glP80PFDdZa5RSgd7Q/CjkskrELrosFdknG3LxPOYQoveDrAKM7TCPMFlNFdcYKVYjMWuYK3M4hNtxEGdpe5121o2mBCXIyI3W0NJSGKvGNHvt+UCe/ezD9tw2ejuZTVkxPegHII4NHb9Dy/wWf3gPdyho+rMueLZWhEkGZqevtSImOmmrQgslJgTgvb2bnl+mlv00Br07fmpbqmITvh795ej8Y0eTsoey8dk5pq8ME87mpFhr0swUyYWuooxflD4qRCmIiQUl9oCAAaWlnHbED3g1MkSD1umJNjpUZwe5noOe1e027frhSsE62znsLonAgMBAAE="

    static var current: String {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
    }

    static func newer(_ candidate: String, than current: String) -> Bool {
        let parts = candidate.split(separator: ".")
        let remote = parts.compactMap { Int($0) }
        let local = current.split(separator: ".").compactMap { Int($0) }
        guard !remote.isEmpty, remote.count == parts.count else { return false }
        for index in 0..<max(remote.count, local.count) {
            let a = index < remote.count ? remote[index] : 0
            let b = index < local.count ? local[index] : 0
            if a != b { return a > b }
        }
        return false
    }

    static func verify(_ data: Data, signature: String) -> Bool {
        guard let der = Data(base64Encoded: publicKey),
              let signed = Data(base64Encoded: signature.trimmingCharacters(in: .whitespacesAndNewlines)) else { return false }
        let attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeRSA,
            kSecAttrKeyClass as String: kSecAttrKeyClassPublic
        ]
        var error: Unmanaged<CFError>?
        guard let key = SecKeyCreateWithData(der as CFData, attributes as CFDictionary, &error) else { return false }
        return SecKeyVerifySignature(key, .rsaSignatureMessagePKCS1v15SHA256, data as CFData, signed as CFData, &error)
    }

    // 验签通过且版本更高时返回升级信息；版本不高返回 nil；签名或内容不对时抛错。
    static func parse(_ data: Data, signature: String, current: String) throws -> UpdateInfo? {
        guard verify(data, signature: signature) else { throw DesktopError("升级信息签名无效，已忽略这次升级。") }
        guard let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let version = json["version"] as? String else { throw DesktopError("升级信息格式不正确。") }
        guard newer(version, than: current) else { return nil }
        let address = json["url"] as? String ?? ""
        let sha256 = (json["sha256"] as? String ?? "").lowercased()
        guard let url = URL(string: address), address.hasSuffix(".dmg"),
              allowedPrefixes.contains(where: { address.hasPrefix($0) }) else { throw DesktopError("升级包地址不正确。") }
        guard sha256.count == 64, sha256.allSatisfy({ $0.isHexDigit }) else { throw DesktopError("升级信息缺少校验值。") }
        let size = (json["size"] as? NSNumber)?.int64Value ?? 0
        return UpdateInfo(version: version, url: url, sha256: sha256, size: size, notes: json["notes"] as? String ?? "")
    }

    static func check() async throws -> UpdateInfo? {
        let stamp = "?t=" + String(Int(Date().timeIntervalSince1970))
        let data = try await fetch(URL(string: manifest.absoluteString + stamp)!)
        let signature = String(decoding: try await fetch(URL(string: manifest.absoluteString + ".sig" + stamp)!), as: UTF8.self)
        return try parse(data, signature: signature, current: current)
    }

    private static func fetch(_ url: URL) async throws -> Data {
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
        request.setValue("Guicang/" + current, forHTTPHeaderField: "User-Agent")
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw DesktopError("没能读取升级信息。") }
        return data
    }

    static func sha256(of file: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        var hasher = SHA256()
        while let chunk = try handle.read(upToCount: 1 << 20), !chunk.isEmpty { hasher.update(data: chunk) }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    @discardableResult
    static func run(_ tool: String, _ arguments: [String]) throws -> String {
        let process = Process()
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: tool)
        process.arguments = arguments
        process.standardOutput = output
        process.standardError = output
        try process.run()
        let text = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            throw DesktopError((tool as NSString).lastPathComponent + " 失败：" + text.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        return text
    }

    // 下载、校验并把新版 归仓.app 放到当前应用旁边，返回放好的路径。在后台调用。
    static func stage(_ info: UpdateInfo, replacing target: URL) throws -> URL {
        let fm = FileManager.default
        let work = fm.temporaryDirectory.appendingPathComponent("guicang-update-" + UUID().uuidString)
        try fm.createDirectory(at: work, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: work) }
        let image = work.appendingPathComponent("Guicang.dmg")
        let semaphore = DispatchSemaphore(value: 0)
        var failure: Error?
        URLSession.shared.downloadTask(with: info.url) { file, response, error in
            if let file, (response as? HTTPURLResponse)?.statusCode == 200 {
                do { try fm.moveItem(at: file, to: image) } catch { failure = error }
            } else { failure = error ?? DesktopError("升级包下载失败。") }
            semaphore.signal()
        }.resume()
        semaphore.wait()
        if let failure { throw failure }
        guard try sha256(of: image) == info.sha256 else { throw DesktopError("升级包校验失败，可能下载不完整，请稍后重试。") }

        let mount = work.appendingPathComponent("mount")
        try fm.createDirectory(at: mount, withIntermediateDirectories: true)
        try run("/usr/bin/hdiutil", ["attach", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mount.path, image.path])
        defer { _ = try? run("/usr/bin/hdiutil", ["detach", mount.path, "-force"]) }
        guard let app = try fm.contentsOfDirectory(at: mount, includingPropertiesForKeys: nil).first(where: { $0.pathExtension == "app" }),
              Bundle(url: app)?.infoDictionary?["CFBundleShortVersionString"] as? String == info.version
        else { throw DesktopError("升级包里没有找到对应版本的归仓.app。") }
        try run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app.path])
        let staged = target.deletingLastPathComponent().appendingPathComponent(".归仓-" + info.version + ".app")
        if fm.fileExists(atPath: staged.path) { try fm.removeItem(at: staged) }
        try run("/usr/bin/ditto", [app.path, staged.path])
        return staged
    }
}

@MainActor
final class AppUpdater: ObservableObject {
    @Published private(set) var available: UpdateInfo?
    @Published private(set) var working = false
    @Published private(set) var message = ""
    private var timer: Timer?

    // 应用包所在位置可写时才能自动替换；从 DMG 里直接运行、或放在没有写权限的目录时改为打开下载页。
    private var target: URL { Bundle.main.bundleURL }
    private var replaceable: Bool {
        target.pathExtension == "app" && !target.path.hasPrefix("/Volumes/") &&
            FileManager.default.isWritableFile(atPath: target.deletingLastPathComponent().path)
    }

    func start() {
        guard Bundle.main.bundleURL.pathExtension == "app" else { return } // swift run 等开发运行不检查
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak self] in self?.check(quiet: true) }
        timer = Timer.scheduledTimer(withTimeInterval: 24 * 3600, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.check(quiet: true) }
        }
    }

    func check(quiet: Bool = false) {
        guard !working else { return }
        working = true
        if !quiet { message = "正在检查更新…" }
        Task {
            defer { working = false }
            do {
                available = try await UpdateCheck.check()
                if let info = available { message = "发现新版本 " + info.version + "，点击更新" }
                else if !quiet { message = "已是最新版本（" + UpdateCheck.current + "）。" }
            } catch {
                if !quiet { message = "检查更新失败：" + error.localizedDescription }
            }
        }
    }

    func install() {
        guard let info = available, !working else { return }
        let alert = NSAlert()
        alert.messageText = "更新到归仓 " + info.version + "？"
        alert.informativeText = (info.notes.isEmpty ? "" : info.notes + "\n\n") + "下载完成后归仓会退出、替换为新版本并重新打开。设置、机器人绑定和笔记都不受影响。"
        alert.addButton(withTitle: "更新")
        alert.addButton(withTitle: "以后再说")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        guard replaceable else {
            message = "归仓所在的位置不能自动替换，已打开下载页，请手动安装新版本。"
            NSWorkspace.shared.open(info.url)
            return
        }
        working = true
        message = "正在下载归仓 " + info.version + "…"
        let target = self.target
        Task.detached {
            do {
                let staged = try UpdateCheck.stage(info, replacing: target)
                await MainActor.run { self.relaunch(staged: staged, target: target) }
            } catch {
                await MainActor.run {
                    self.working = false
                    self.message = "更新失败：" + error.localizedDescription
                }
            }
        }
    }

    // 退出后由一个小脚本等待本进程结束，再换上新版本并打开；替换失败时恢复旧版本。
    private func relaunch(staged: URL, target: URL) {
        let script = """
        while kill -0 "$1" 2>/dev/null; do sleep 0.3; done
        rm -rf "$2.old"
        if mv "$2" "$2.old" && mv "$3" "$2"; then rm -rf "$2.old"; else rm -rf "$2"; mv "$2.old" "$2"; fi
        open "$2"
        """
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        process.arguments = ["-c", script, "guicang-update", String(ProcessInfo.processInfo.processIdentifier), target.path, staged.path]
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        do {
            try process.run()
            message = "正在重新打开归仓…"
            NSApp.terminate(nil)
        } catch {
            working = false
            message = "更新失败：" + error.localizedDescription
            try? FileManager.default.removeItem(at: staged)
        }
    }
}
