import Foundation

enum Worker: Hashable {
    case browser, ocr, bookmarks, clawbot, bot(String)

    static func channel(_ id: String) -> Worker { id == "clawbot" ? .clawbot : .bot(id) }

    var arguments: [String] {
        switch self {
        case .browser: return ["edge.mjs", "--desktop"]
        case .ocr: return ["ocr-worker.mjs", "--desktop"]
        case .bookmarks: return ["mac-bookmarks.mjs"]
        case .clawbot: return ["clawbot.mjs", "--desktop"]
        case .bot(let id): return ["bot-worker.mjs", id]
        }
    }

    func encode(_ message: [String: Any]) throws -> Data {
        var data = try JSONSerialization.data(withJSONObject: message)
        if self == .browser || self == .ocr { data = data.base64EncodedData() }
        data.append(10)
        return data
    }
}

struct LineBuffer {
    private var bytes = Data()

    mutating func append(_ chunk: Data, consume: (Data) -> Void) throws {
        bytes.append(chunk)
        while let end = bytes.firstIndex(of: 10) {
            let line = Data(bytes[..<end])
            bytes.removeSubrange(...end)
            if !line.isEmpty { consume(line) }
        }
        if bytes.count > 4 * 1024 * 1024 { throw DesktopError("后台返回内容过长。") }
    }
}

@MainActor
final class Workers {
    private struct Child {
        let process: Process
        let input: FileHandle
    }
    private let paths: PlatformPaths
    private var children: [Worker: Child] = [:]
    var onMessage: ((Worker, [String: Any]) -> Void)?
    var onExit: ((Worker, Int32) -> Void)?

    init(paths: PlatformPaths) { self.paths = paths }

    func isRunning(_ key: Worker) -> Bool { children[key]?.process.isRunning == true }

    func send(_ key: Worker, _ message: [String: Any]) throws {
        let packet = try key.encode(message)
        if !isRunning(key) { try start(key) }
        guard let child = children[key] else { throw DesktopError("后台进程不可用。") }
        do { try child.input.write(contentsOf: packet) }
        catch { stop(key); throw DesktopError("后台进程已退出，请重新连接。") }
    }

    private func start(_ key: Worker) throws {
        let process = Process()
        let input = Pipe(), output = Pipe()
        process.executableURL = paths.node
        process.arguments = key.arguments
        process.currentDirectoryURL = paths.runtime
        process.environment = ["HOME": paths.home.path, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin",
                               "LANG": "en_US.UTF-8", "TMPDIR": NSTemporaryDirectory()]
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        children[key] = Child(process: process, input: input.fileHandleForWriting)
        // stdout 是逐行 JSON。先收完最后一行再分发退出事件，旧进程不能修改重连后的状态。
        DispatchQueue.global(qos: .utility).async { [weak self] in
            var buffer = LineBuffer()
            let reader = output.fileHandleForReading
            do {
                while true {
                    let chunk = reader.availableData
                    if chunk.isEmpty { break }
                    try buffer.append(chunk) { line in
                        DispatchQueue.main.async { [weak self] in
                            guard let self, self.children[key]?.process === process,
                                  let object = try? JSONSerialization.jsonObject(with: line),
                                  let data = object as? [String: Any] else { return }
                            self.onMessage?(key, data)
                        }
                    }
                }
            } catch {
                if process.isRunning { process.terminate() }
            }
            process.waitUntilExit()
            DispatchQueue.main.async { [weak self] in
                guard let self, self.children[key]?.process === process else { return }
                self.children.removeValue(forKey: key)
                self.onExit?(key, process.terminationStatus)
            }
        }
    }

    func stop(_ key: Worker) {
        guard let old = children.removeValue(forKey: key) else { return }
        try? old.input.close()
        DispatchQueue.global().asyncAfter(deadline: .now() + 2) {
            if old.process.isRunning { old.process.terminate() }
        }
    }

    func shutdown() {
        let active = Array(children.values)
        children.removeAll()
        for child in active { try? child.input.close() }
        // 应用退出时主事件循环即将结束，给队列和机器人一次收尾机会。
        let limit = Date().addingTimeInterval(1.5)
        while active.contains(where: { $0.process.isRunning }) && Date() < limit {
            Thread.sleep(forTimeInterval: 0.03)
        }
        for child in active where child.process.isRunning { child.process.terminate() }
    }
}
