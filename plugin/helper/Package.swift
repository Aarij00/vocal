// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "vocal",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "VocalCore"),
        .executableTarget(name: "vocal", dependencies: ["VocalCore"]),
        .testTarget(name: "VocalCoreTests", dependencies: ["VocalCore", "vocal"]),
    ]
)
