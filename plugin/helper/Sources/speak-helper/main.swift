import AppKit
import SpeakCore

let usage = "Usage: speak-helper [--file <text file> [<second text file>]] [--mute]"
var files: [URL] = []
var muted = false
var arguments = Array(CommandLine.arguments.dropFirst())
while !arguments.isEmpty {
    switch arguments.removeFirst() {
    case "--mute": muted = true
    case "--file" where !arguments.isEmpty:
        while let next = arguments.first, !next.hasPrefix("--"), files.count < 2 {
            files.append(URL(fileURLWithPath: arguments.removeFirst()))
        }
    default:
        print(usage)
        exit(64)
    }
}
for file in files where !FileManager.default.isReadableFile(atPath: file.path) {
    print("Cannot read \(file.path)")
    exit(66)
}

setvbuf(stdout, nil, _IOLBF, 0)

// No Dock icon and no window.
let app = NSApplication.shared
app.setActivationPolicy(.accessory)

let output: EngineOutput
do {
    output = try EngineOutput(muted: muted)
} catch {
    print("Could not set up audio: \(error.localizedDescription)")
    exit(1)
}
let voice = MacVoice()
let player = Player(voice: voice, output: output)
let shortcuts = Shortcuts()
// Stands in for the session in focus: the number of the file typed last.
var focused = "1"
let controls = Controls(
    player: player,
    shortcuts: shortcuts,
    reply: { owner in
        guard let number = Int(owner), files.indices.contains(number - 1),
              let text = try? String(contentsOf: files[number - 1], encoding: .utf8)
        else { return [] }
        return SentenceSplitter.segments(in: text)
    },
    alert: {
        if !muted { NSSound(named: "Funk")?.play() }
        print("Nothing to read, or something failed")
    },
    log: { print($0) }
)
shortcuts.onPress = { controls.handle($0, focused: focused) }

// The clock is only sampled while reading.
var ticker: Timer?
controls.onChange = {
    if player.playing == nil {
        ticker?.invalidate()
        ticker = nil
    } else if ticker == nil {
        let timer = Timer(timeInterval: 0.05, repeats: true) { _ in
            MainActor.assumeIsolated { player.tick() }
        }
        RunLoop.main.add(timer, forMode: .common)
        ticker = timer
    }
    print(files.indices.map { "[\($0 + 1)] \(player.state(of: String($0 + 1)))" }.joined(separator: "  "))
}

@MainActor func focus(_ line: String) {
    guard let number = Int(line.trimmingCharacters(in: .whitespaces)), files.indices.contains(number - 1) else {
        return
    }
    focused = String(number)
    print("Focused: [\(number)] \(files[number - 1].lastPathComponent)")
}

if files.count > 1 {
    let input = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)
    input.setEventHandler {
        MainActor.assumeIsolated {
            if let line = readLine() { focus(line) } else { input.cancel() }
        }
    }
    input.resume()
}

voice.warmUp {
    controls.activate()
    print("Ready. Voice: \(voice.voiceName)\(muted ? " (muted)" : "")")
    if files.isEmpty { print("No file: start with --file <text file>") }
    for (index, file) in files.enumerated() { print("[\(index + 1)] \(file.path)") }
    print("Option+R reads the focused file. Ctrl+C quits.")
    if files.count > 1 { print("Type 1 or 2 and Return to change which file is focused. Focused: [1]") }
}
app.run()
