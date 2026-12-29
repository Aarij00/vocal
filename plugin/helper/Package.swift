// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "speak-it",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "SpeakCore"),
        .executableTarget(name: "speak-it", dependencies: ["SpeakCore"]),
        .testTarget(name: "SpeakCoreTests", dependencies: ["SpeakCore", "speak-it"]),
    ]
)
