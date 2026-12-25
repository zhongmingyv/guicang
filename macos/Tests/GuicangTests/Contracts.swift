import Foundation
import XCTest
@testable import Guicang

final class Contracts: XCTestCase {
    func testWorkersUseExistingProtocol() throws {
        let message = ["title": "归仓\n测试", "type": "saved"]
        for key in [Worker.browser, .ocr, .bookmarks, .clawbot, .bot("qqbot")] {
            let line = try key.encode(message)
            XCTAssertEqual(line.last, 10)
            XCTAssertEqual(line.filter { $0 == 10 }.count, 1)
            let payload = Data(line.dropLast())
            let bytes: Data
            if key == .browser || key == .ocr { bytes = try XCTUnwrap(Data(base64Encoded: payload)) }
            else { bytes = payload }
            XCTAssertEqual(try JSONDecoder().decode([String: String].self, from: bytes), message)
        }
        XCTAssertEqual(Worker.channel("clawbot").arguments, ["clawbot.mjs", "--desktop"])
        XCTAssertEqual(Worker.channel("feishu").arguments, ["bot-worker.mjs", "feishu"])
    }

    func testFragmentedOutput() throws {
        var lines: [String] = []
        var buffer = LineBuffer()
        for byte in "第一行\n第二行\n".utf8 {
            try buffer.append(Data([byte])) { lines.append(String(decoding: $0, as: UTF8.self)) }
        }
        XCTAssertEqual(lines, ["第一行", "第二行"])
    }

    func testVaultRulesAndPaths() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let paths = PlatformPaths(contents: root.appendingPathComponent("归仓.app/Contents"), home: root)
        let folder = root.appendingPathComponent("笔记库/私人")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        XCTAssertTrue(paths.runtime.path.hasSuffix("/Contents/Resources/runtime"))
        XCTAssertTrue(paths.settings.path.hasSuffix("/Library/Application Support/Guicang/state/settings.json"))
        let file = root.appendingPathComponent("preferences.json")
        var prefs = try Preferences.load(file)
        XCTAssertFalse(prefs.AutoOcr)
        XCTAssertFalse(prefs.AutoCollectFavorites)
        let vault = folder.deletingLastPathComponent()
        prefs.Vault = vault.path
        try prefs.protect(folder)
        try prefs.protect(folder)
        XCTAssertThrowsError(try prefs.protect(root))
        XCTAssertThrowsError(try prefs.protect(vault))
        try prefs.store(file)
        XCTAssertEqual(try Preferences.load(file).protected, ["私人"])
        let raw = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any]
        XCTAssertEqual(raw?["Vault"] as? String, vault.path)
        XCTAssertNotNil(raw?["ClawBotSearch"])
        prefs.Vault = root.path
        XCTAssertTrue(prefs.protected.isEmpty)
        try Data("{}".utf8).write(to: file)
        XCTAssertThrowsError(try Preferences.load(file))
    }
}
