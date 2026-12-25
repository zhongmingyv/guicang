// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "GuicangMac",
    platforms: [.macOS(.v13)],
    targets: [
        .executableTarget(name: "Guicang"),
        .executableTarget(name: "GuicangOCR"),
        .testTarget(name: "GuicangTests", dependencies: ["Guicang"])
    ]
)
