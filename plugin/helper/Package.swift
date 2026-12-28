// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "speak-helper",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "SpeakCore"),
        .executableTarget(name: "speak-helper", dependencies: ["SpeakCore"]),
        .executableTarget(name: "speak-measure", dependencies: ["SpeakCore"]),
        .testTarget(name: "SpeakCoreTests", dependencies: ["SpeakCore", "speak-helper"]),
    ]
)
