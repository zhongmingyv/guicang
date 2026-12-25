import AppKit
import Foundation
import Security
import ServiceManagement

struct DesktopError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

struct PlatformPaths {
    let contents: URL
    let home: URL

    init(contents: URL = Bundle.main.bundleURL.appendingPathComponent("Contents"),
         home: URL = FileManager.default.homeDirectoryForCurrentUser) {
        self.contents = contents
        self.home = home
    }

    var runtime: URL { contents.appendingPathComponent("Resources/runtime") }
    var node: URL { contents.appendingPathComponent("Helpers/node") }
    var state: URL { home.appendingPathComponent("Library/Application Support/Guicang/state") }
    var settings: URL { state.appendingPathComponent("settings.json") }
    var account: URL { state.appendingPathComponent("clawbot/account.json") }
    var log: URL { state.appendingPathComponent("clawbot/chat.log") }

    func prepare() throws {
        let fm = FileManager.default
        try fm.createDirectory(at: state, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: state.path)
        guard fm.isExecutableFile(atPath: node.path),
              fm.fileExists(atPath: runtime.appendingPathComponent("desktop-platform.mjs").path)
        else { throw DesktopError("缺少随应用提供的后台组件，请使用完整的归仓.app。") }
    }

    func browser(_ key: String) -> URL? {
        let apps: [String: [String]] = [
            "chrome": ["Google Chrome for Testing"],
            "edge": ["Microsoft Edge"],
            "firefox": ["Firefox"],
            "qq": ["QQBrowser", "QQ浏览器"]
        ]
        for folder in [home.appendingPathComponent("Applications"), URL(fileURLWithPath: "/Applications")] {
            for name in apps[key] ?? [] {
                let url = folder.appendingPathComponent(name + ".app")
                if let binary = Bundle(url: url)?.executableURL,
                   FileManager.default.isExecutableFile(atPath: binary.path) { return binary }
            }
        }
        return nil
    }
}

struct VaultAccess: Codable {
    var ProtectedFolders: [String] = []
}

struct Preferences: Codable {
    var Vault = ""
    var Browser = "chrome"
    var AutoCollectFavorites = false
    var AutoOcr = false
    var ClawBotSearch: [String: VaultAccess] = [:]

    var protected: [String] { ClawBotSearch[Vault]?.ProtectedFolders ?? [] }

    mutating func protect(_ selected: URL) throws {
        let base = URL(fileURLWithPath: Vault).standardizedFileURL.resolvingSymlinksInPath().pathComponents
        let parts = selected.standardizedFileURL.resolvingSymlinksInPath().pathComponents
        guard !Vault.isEmpty, parts.count > base.count, parts.starts(with: base),
              !parts.dropFirst(base.count).contains(where: { $0.contains("\\") })
        else { throw DesktopError("请选择当前笔记库内的子文件夹。") }
        let folder = parts.dropFirst(base.count).joined(separator: "/")
        if !protected.contains(folder) { ClawBotSearch[Vault, default: VaultAccess()].ProtectedFolders.append(folder) }
    }

    static func load(_ file: URL) throws -> Preferences {
        if !FileManager.default.fileExists(atPath: file.path) { return Preferences() }
        let prefs = try JSONDecoder().decode(Preferences.self, from: Data(contentsOf: file))
        guard (prefs.Vault.isEmpty || prefs.Vault.hasPrefix("/")), browsers.contains(where: { $0.id == prefs.Browser })
        else { throw DesktopError("笔记库或浏览器设置无效。") }
        return prefs
    }

    func store(_ file: URL) throws {
        try JSONEncoder().encode(self).write(to: file, options: .atomic)
    }
}

// 应用机器人凭据和收件箱密钥不写入设置，不经参数或环境变量传给子进程。
enum Secrets {
    private static func query(_ name: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "win.echoshorts.guicang.mac",
         kSecAttrAccount as String: name]
    }

    static func read(_ name: String) throws -> Data? {
        var request = query(name)
        request[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let bytes = item as? Data else {
            throw DesktopError("无法读取钥匙串，请先解锁。")
        }
        return bytes
    }

    static func write(_ name: String, _ bytes: Data, replace: Bool = true) throws {
        var item = query(name)
        item[kSecValueData as String] = bytes
        var status = SecItemAdd(item as CFDictionary, nil)
        if status == errSecDuplicateItem && replace {
            status = SecItemUpdate(query(name) as CFDictionary, [kSecValueData as String: bytes] as CFDictionary)
        }
        guard status == errSecSuccess else { throw DesktopError("未能保存到钥匙串。") }
    }

    static func remove(_ name: String) throws {
        let status = SecItemDelete(query(name) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw DesktopError("未能移除本机绑定。") }
    }

    static func inboxKey() throws -> String {
        if let existing = try read("inbox-key") {
            guard existing.count == 32 else { throw DesktopError("收件箱密钥无效，已保留原记录。") }
            return existing.base64EncodedString()
        }
        var key = [UInt8](repeating: 0, count: 32)
        let result = key.withUnsafeMutableBytes { buffer in
            SecRandomCopyBytes(kSecRandomDefault, buffer.count, buffer.baseAddress!)
        }
        guard result == errSecSuccess else {
            throw DesktopError("无法创建收件箱密钥。")
        }
        try write("inbox-key", Data(key), replace: false)
        return Data(key).base64EncodedString()
    }
}

enum LoginItem {
    static var enabled: Bool { SMAppService.mainApp.status == .enabled }
    static func set(_ enabled: Bool) throws {
        let service = SMAppService.mainApp
        if enabled {
            if service.status != .requiresApproval { try service.register() }
            if service.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
        } else {
            try service.unregister()
        }
    }
}
