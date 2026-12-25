import SwiftUI
import AppKit

@MainActor
final class Desktop: ObservableObject {
    let paths: PlatformPaths
    let workers: Workers
    @Published private(set) var prefs = Preferences()
    @Published var panel: Panel?
    @Published var status = "先选择一个本地笔记库，再连接机器人或打开平台。"
    @Published var recent = ""
    @Published var recentFile: URL?
    @Published var online: [String: String] = [:]
    @Published var bound = Set<String>()
    @Published var pairing: String?
    @Published var pairCommand = ""
    @Published var qr: NSImage?
    @Published var needsPIN = false
    @Published var scanning = false
    @Published var login = LoginItem.enabled
    @Published var ready = false
    private var pending: Credentials?
    private var expiry: Task<Void, Never>?

    init(paths: PlatformPaths = PlatformPaths()) {
        self.paths = paths
        self.workers = Workers(paths: paths)
        workers.onMessage = { [weak self] in self?.receive($0, $1) }
        workers.onExit = { [weak self] in self?.exited($0, $1) }
    }

    func start() {
        guard !ready else { return }
        do {
            try paths.prepare()
            prefs = try Preferences.load(paths.settings)
            if !FileManager.default.fileExists(atPath: paths.settings.path) {
                prefs.Browser = browsers.first(where: { paths.browser($0.id) != nil })?.id ?? "chrome"
                try prefs.store(paths.settings)
            }
        } catch {
            status = "无法安全载入归仓。请检查应用组件和设置，未启动后台服务。"
            return
        }
        ready = true
        if !prefs.Vault.isEmpty { status = "已打开本地笔记库。" }
        for bot in channels { restore(bot.id) }
        if prefs.AutoOcr { ocr("resume") }
        if prefs.AutoCollectFavorites && hasVault { openPlatform(nil, background: true, startup: true) }
    }

    var hasVault: Bool {
        var isDir: ObjCBool = false
        return !prefs.Vault.isEmpty && FileManager.default.fileExists(atPath: prefs.Vault, isDirectory: &isDir) && isDir.boolValue
    }

    @discardableResult
    func change(_ edit: (inout Preferences) throws -> Void) -> Bool {
        guard ready else { return false }
        var updated = prefs
        do {
            try edit(&updated)
            try updated.store(paths.settings)
            prefs = updated
            status = "设置已保存。"
            return true
        } catch { status = error.localizedDescription; return false }
    }

    func pickFolder(protect: Bool = false) {
        let dialog = NSOpenPanel()
        dialog.canChooseDirectories = true
        dialog.canChooseFiles = false
        dialog.canCreateDirectories = !protect
        dialog.prompt = protect ? "加入保护列表" : "选择笔记库"
        if hasVault { dialog.directoryURL = URL(fileURLWithPath: prefs.Vault) }
        guard dialog.runModal() == .OK, let folder = dialog.url else { return }
        if protect { change { try $0.protect(folder) }; return }
        if change({ $0.Vault = folder.standardizedFileURL.resolvingSymlinksInPath().path }) {
            recent = ""
            recentFile = nil
            status = "笔记和附件将按来源保存到所选文件夹。"
        }
    }

    func showLog() {
        if !FileManager.default.fileExists(atPath: paths.log.path) { status = "暂无对话记录。"; return }
        NSWorkspace.shared.open(paths.log)
    }

    func setLogin(_ enabled: Bool) {
        do { try LoginItem.set(enabled) }
        catch { status = "请在系统设置的登录项中检查归仓。"; login = LoginItem.enabled; return }
        login = LoginItem.enabled
        status = enabled && !login ? "请在系统设置中允许归仓登录时打开。" : "登录项已更新。"
    }

    func openPlatform(_ key: String?, background: Bool = false, startup: Bool = false) {
        guard ready else { return }
        do {
            if key == "bookmarks" {
                guard hasVault else { status = "请先选择笔记库。"; return }
                try workers.send(.bookmarks, ["vault": prefs.Vault])
                status = "正在同步本机 Chrome 和 Edge 书签…"
                return
            }
            let selected = prefs.Browser
            guard let binary = paths.browser(selected) else {
                let name = browsers.first(where: { $0.id == selected })?.name ?? selected
                status = "未找到 \(name)，请放入「应用程序」目录或改选已安装的浏览器。"
                return
            }
            var packet: [String: Any] = ["browser": selected, "binary": binary.path, "background": background,
                                         "startupFavorites": startup, "version": ""]
            if let key { packet["platform"] = key }
            if !background {
                let primaryTop = NSScreen.screens.first?.frame.maxY ?? 0
                let current = NSApp.keyWindow?.screen ?? NSScreen.main
                let ordered = NSScreen.screens.sorted { $0 === current && $1 !== current }
                packet["workAreas"] = ordered.map {
                    let rect = $0.visibleFrame
                    return ["left": Int(rect.minX), "top": Int(primaryTop - rect.maxY),
                            "width": Int(rect.width), "height": Int(rect.height)]
                }
            }
            try workers.send(.browser, packet)
            status = startup ? "正在检查已登录平台的收藏…" : "正在打开浏览器…"
        } catch { status = "无法启动浏览器后台服务。" }
    }

    func ocr(_ type: String, file: String? = nil) {
        do {
            var data = ["type": type, "vault": prefs.Vault]
            if let file { data["file"] = file }
            try workers.send(.ocr, data)
            if type == "history" { scanning = true; status = "正在检查历史图片…" }
            if type == "cancel" { status = "正在停止补识别…" }
        } catch { scanning = false; status = "无法启动本机 OCR 服务。" }
    }

    private func saved(_ label: String, _ file: String?) {
        recent = label
        recentFile = nil
        guard let file, !file.isEmpty else { return }
        let url = URL(fileURLWithPath: file).standardizedFileURL
        guard hasVault, url.pathComponents.starts(with: URL(fileURLWithPath: prefs.Vault).pathComponents) else { return }
        recentFile = url
        if prefs.AutoOcr { ocr("saved", file: file) }
    }

    private func connect(_ id: String, _ credentials: Credentials, code: String? = nil) throws {
        var data = ["appId": credentials.appId, "appSecret": credentials.appSecret,
                    "robotCode": credentials.robotCode, "inboxKey": try Secrets.inboxKey()]
        if let code { data["pairCode"] = code }
        else if let user = credentials.userId, !user.isEmpty { data["userId"] = user }
        else { throw DesktopError("绑定记录不完整。") }
        try workers.send(.bot(id), data)
    }

    private func startClaw() throws {
        try workers.send(.clawbot, ["cmd": "init", "value": try Secrets.inboxKey()])
    }

    func restore(_ id: String) {
        workers.stop(.channel(id))
        do {
            if id == "clawbot" {
                guard FileManager.default.fileExists(atPath: paths.account.path) else { return }
                bound.insert(id)
                try startClaw()
            } else {
                guard let data = try Secrets.read(id) else { return }
                bound.insert(id)
                try connect(id, JSONDecoder().decode(Credentials.self, from: data))
            }
            online[id] = "连接中"
        } catch {
            online[id] = "未连接"
            status = "无法恢复机器人，请检查钥匙串和绑定信息。"
        }
    }

    func pair(_ bot: Entry, appID: String, secret: String, robot: String) {
        guard ready, hasVault else { status = "请先选择笔记库。"; return }
        guard pairing == nil && !bound.contains(bot.id) else { return }
        pairing = bot.id
        online[bot.id] = "连接中"
        do {
            if bot.id == "clawbot" {
                try startClaw()
                try workers.send(.clawbot, ["cmd": "bind"])
                status = "正在获取微信二维码…"
            } else {
                let clean = { (s: String) in s.trimmingCharacters(in: .whitespacesAndNewlines) }
                let id = clean(appID), key = clean(secret)
                guard !id.isEmpty, !key.isEmpty else { throw DesktopError("请填写应用 ID 和密钥。") }
                let info = Credentials(appId: id, appSecret: key, robotCode: clean(robot).isEmpty ? id : clean(robot))
                let code = String(UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(10)).uppercased()
                pending = info
                try connect(bot.id, info, code: code)
                pairCommand = "绑定 " + code
                status = "连接成功后，请在 10 分钟内私聊机器人发送配对指令。"
                expiry = Task { [weak self] in
                    try? await Task.sleep(nanoseconds: 600_000_000_000)
                    guard !Task.isCancelled, let self, self.pairing == bot.id else { return }
                    self.cancelPair()
                    self.status = "配对指令已过期，请重新连接。"
                }
            }
        } catch { cancelPair(); status = (error as? DesktopError)?.message ?? "连接失败，请检查应用组件。" }
    }

    func sendPIN(_ value: String) {
        guard pairing == "clawbot", !value.isEmpty else { return }
        do { try workers.send(.clawbot, ["cmd": "pin", "value": value]); needsPIN = false }
        catch { status = "验证码发送失败。" }
    }

    private func resetPair() {
        expiry?.cancel()
        expiry = nil
        pending = nil
        pairing = nil
        pairCommand = ""
        qr = nil
        needsPIN = false
    }

    func cancelPair() {
        guard let id = pairing else { return }
        workers.stop(.channel(id))
        online[id] = nil
        resetPair()
    }

    func unbind(_ id: String) {
        do {
            if id == "clawbot" {
                if !workers.isRunning(.clawbot) { try startClaw() }
                try workers.send(.clawbot, ["cmd": "unbind"])
                return
            }
            try Secrets.remove(id)
            workers.stop(.channel(id))
            online[id] = nil
            bound.remove(id)
            status = "已移除本机绑定，笔记保留。"
        } catch { status = "未能解除本机绑定，请重试。" }
    }

    private func exited(_ worker: Worker, _ code: Int32) {
        switch worker {
        case .clawbot: offline("clawbot")
        case .bot(let id): offline(id)
        case .ocr: scanning = false; status = "OCR 服务已退出。"
        case .bookmarks: if code != 0 { status = "书签同步失败。" }
        case .browser: if code != 0 { status = "浏览器服务已退出。" }
        }
    }

    private func offline(_ id: String) {
        if pairing == id { resetPair() }
        online[id] = bound.contains(id) ? "未连接" : nil
    }

    private func receive(_ key: Worker, _ data: [String: Any]) {
        func field(_ k: String) -> String { data[k] as? String ?? "" }
        if key == .ocr || key == .bookmarks || key == .browser {
            let type = field("type")
            if type == "archive" { saved(field("message"), data["file"] as? String) }
            else if !field("message").isEmpty { status = field("message") }
            if key == .ocr && ["done", "error"].contains(type) { scanning = false }
            return
        }
        let id = key == .clawbot ? "clawbot" : field("channel")
        guard key == Worker.channel(id) else { return }
        switch field("event") {
        case "qr":
            guard pairing == "clawbot" else { return }
            qr = NSImage(contentsOf: paths.state.appendingPathComponent("clawbot/qr.png"))
        case "pin": needsPIN = true
        case "bound", "connected":
            bound.insert(id)
            online[id] = "已连接"
            if pairing == id { resetPair(); panel = nil }
        case "bindFailed":
            cancelPair()
            status = "微信绑定未完成，请重试。"
        case "unbound":
            bound.remove(id)
            if pairing != id { workers.stop(key); online[id] = nil }
            if !field("text").isEmpty { status = field("text") }
        case "paired":
            guard id == pairing, var info = pending, !field("userId").isEmpty else { return }
            info.userId = field("userId")
            do {
                try Secrets.write(id, JSONEncoder().encode(info))
                bound.insert(id)
                online[id] = "已连接"
                resetPair()
                panel = nil
                status = "已验证私聊身份并保存绑定。"
            } catch { cancelPair(); status = "钥匙串保存失败，已停止对应机器人。" }
        case "transport":
            online[id] = field("level") == "success" ? (pairing == id ? "待配对" : "已连接") : "未连接"
            status = field("text")
        case "saved": saved(field("source") + " · " + field("title"), data["file"] as? String)
        case "clip", "login": openPlatform(field("plugin"), background: true)
        case "status": status = field("text")
        default: break
        }
    }
}
