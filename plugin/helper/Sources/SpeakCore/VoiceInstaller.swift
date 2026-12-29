import Foundation

/// Installs Kokoro with the install.sh in the voice folder, and says how far it
/// has got. The script stops when its standard input closes, so it never
/// outlives this program.
@MainActor
public final class VoiceInstaller {
    public enum State: Equatable, Sendable {
        /// There is no voice folder: only the Mac voice is wanted.
        case missing
        case installing(String)
        case ready
        case failed(String)
    }

    public private(set) var state = State.missing
    private let script: String
    private let input = Pipe()

    public init(folder: String) {
        script = folder + "/install.sh"
    }

    /// Looks at what is installed, and installs in the background if need be.
    public func start() {
        guard FileManager.default.fileExists(atPath: script) else { return }
        let check = Process()
        check.executableURL = URL(fileURLWithPath: "/bin/bash")
        check.arguments = [script, "check"]
        if (try? check.run()) != nil {
            check.waitUntilExit()
            if check.terminationStatus == 0 {
                state = .ready
                return
            }
        }
        install()
    }

    private func install() {
        let process = Process()
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/bin/bash")
        process.arguments = [script, "install"]
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        do {
            try process.run()
        } catch {
            state = .failed("Could not run the installer: \(error.localizedDescription)")
            return
        }
        state = .installing("Setting up the voice")
        let child = process
        let handle = output.fileHandleForReading
        DispatchQueue.global().async { [weak self] in
            var text = Data()
            var failure: String?
            while true {
                let data = handle.availableData
                if data.isEmpty { break }
                text.append(data)
                while let newline = text.firstIndex(of: 0x0A) {
                    let line = String(decoding: text[text.startIndex..<newline], as: UTF8.self)
                    text = Data(text[(newline + 1)...])
                    if line.hasPrefix("error: ") {
                        failure = String(line.dropFirst(7))
                    } else {
                        DispatchQueue.main.async { MainActor.assumeIsolated { self?.state = .installing(line) } }
                    }
                }
            }
            child.waitUntilExit()
            let status = child.terminationStatus
            let end = status == 0
                ? State.ready
                : State.failed(failure ?? "The installer stopped with status \(status)")
            DispatchQueue.main.async { MainActor.assumeIsolated { self?.state = end } }
        }
    }
}
