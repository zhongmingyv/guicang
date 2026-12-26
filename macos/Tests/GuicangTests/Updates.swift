import Foundation
import XCTest
@testable import Guicang

// 升级验签：测试数据由发布者私钥（tools/sign-update.mjs）签名，验证内置公钥和 Security 框架的调用方式。
final class Updates: XCTestCase {
    private let manifest = Data("{\"version\":\"9.9.9\",\"url\":\"https://echoshorts.win/guicang/guicang-mac-9.9.9.dmg\",\"sha256\":\"0000000000000000000000000000000000000000000000000000000000000000\",\"size\":1,\"notes\":\"测试\"}".utf8)
    private let signature = "XuaSoVBQnAhsCGevcbhFEAcbYaBM9GJq8w/lBzBDxXV2TWL8wDPhjTq41m/JUXH4OEEF0iAKxUlsP7ttJ0d1hrbAMCBZV1gqWY+4vhpD3fHAoZNdPyjvMvhQv83QDy2ZMEx2GXvYmnvx3AZ+2qtD+M4BTSfoBk0LaZsx2G4sPMZdgZZHKFoPeeiHVBKFlQ8KDSc4pfhB9+wJxJ1xv8M9oCVtzFPfTQo5JTJFeiObllntjzjKKtWxP8BILSjxy2RzeQil1PTvs4tFKoOFKpIOQnJWwPcTUaz5OFKbvSirZKriKfyt1AXSW44bTJa6z5QBkJLxAW3dQR54yQCHj1Os0bhsMTjyiakWZOfNJ/nVOviz60Fr3dBD2wJIoxqvs4rX50oFPvJnmy054F3DhlmWW2VOhoAFMgtdgsGtv/4htqVW364hGGkvmJ0HUuXbbivWPuEhVYxTtZl8yZB5bq64PJB8KYiLmrJbw1DoVhdcPDlgzban6Z/t7HQaftGFfewP"

    func testSignedManifestIsAccepted() throws {
        XCTAssertTrue(UpdateCheck.verify(manifest, signature: signature))
        let info = try XCTUnwrap(UpdateCheck.parse(manifest, signature: signature, current: "1.0.6"))
        XCTAssertEqual(info.version, "9.9.9")
        XCTAssertEqual(info.url.absoluteString, "https://echoshorts.win/guicang/guicang-mac-9.9.9.dmg")
        XCTAssertNil(try UpdateCheck.parse(manifest, signature: signature, current: "9.9.9"))
    }

    func testTamperedManifestIsRejected() {
        let tampered = Data(String(decoding: manifest, as: UTF8.self).replacingOccurrences(of: "9.9.9", with: "9.9.8").utf8)
        XCTAssertFalse(UpdateCheck.verify(tampered, signature: signature))
        XCTAssertThrowsError(try UpdateCheck.parse(tampered, signature: signature, current: "1.0.0"))
        XCTAssertFalse(UpdateCheck.verify(manifest, signature: "不是签名"))
    }

    func testVersionOrder() {
        XCTAssertTrue(UpdateCheck.newer("1.0.10", than: "1.0.9"))
        XCTAssertTrue(UpdateCheck.newer("1.1", than: "1.0.9"))
        XCTAssertFalse(UpdateCheck.newer("1.0.6", than: "1.0.6"))
        XCTAssertFalse(UpdateCheck.newer("1.0.6-beta", than: "1.0.0"))
        XCTAssertFalse(UpdateCheck.newer("0.9", than: "1.0"))
    }
}
