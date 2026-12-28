import AppKit
import SpeakCore

let usage = """
    Usage: speak-helper [--file <text file> [<second text file>]] [--mute]
           speak-helper --start|--serve --dir <folder> [--idle-exit <seconds>] [--mute]
                        [--no-shortcuts] [--test-control] [--label]
           speak-helper --version
    """
var files: [URL] = []
var muted = false
var serve = false
var start = false
var folder: String?
var idleLimit = 1800.0
var takesKeys = true
var testControl = false
var forceLabel = false
/// The options a background copy is started with.
var passedOn: [String] = []
var arguments = Array(CommandLine.arguments.dropFirst())
while !arguments.isEmpty {
    switch arguments.removeFirst() {
    case "--version":
        print(programVersion)
        exit(0)
    case "--serve": serve = true
    case "--start": start = true
    case "--dir" where !arguments.isEmpty: folder = arguments.removeFirst()
    case "--idle-exit" where Double(arguments.first ?? "") != nil:
        passedOn += ["--idle-exit", arguments[0]]
        idleLimit = Double(arguments.removeFirst())!
    case "--no-shortcuts":
        passedOn.append("--no-shortcuts")
        takesKeys = false
    case "--test-control":
        passedOn.append("--test-control")
        testControl = true
    case "--label":
        passedOn.append("--label")
        forceLabel = true
    case "--mute":
        passedOn.append("--mute")
        muted = true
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

var lockDescriptor: Int32 = -1
if serve || start {
    guard let folder else {
        print(usage)
        exit(64)
    }
    if start { exit(startInBackground(folder: folder, options: passedOn)) }
    do {
        try RunFolder.prepare(folder)
    } catch {
        print("\(error)")
        exit(1)
    }
    guard let descriptor = RunFolder.lock(folder) else {
        print("Already running")
        exit(0)
    }
    lockDescriptor = descriptor
}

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

@MainActor func playAlert() {
    if !muted { NSSound(named: "Funk")?.play() }
}

// The label goes with the real shortcuts. Automated runs show it only when asked.
let label = forceLabel || (takesKeys && !testControl) ? ShortcutLabel() : nil

/// The clock is only sampled while reading.
var ticker: Timer?
@MainActor func sampleClockWhileReading() {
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
}

if serve, let folder {
    let systemShortcuts = takesKeys ? Shortcuts() : nil
    var server: Server?
    let service = Service(
        player: player,
        shortcuts: systemShortcuts ?? NoShortcuts(),
        selectVoice: {
            let found = voice.select($0)
            // Loaded now, so that the first reading does not wait for it.
            if !$0.isEmpty, !player.hasReadings { voice.warmUp() }
            return found
        },
        voiceName: { voice.voiceName },
        alert: playAlert,
        testControl: testControl,
        idleLimit: idleLimit,
        quit: {
            server?.stop()
            exit(0)
        }
    )
    systemShortcuts?.onPress = { service.press($0) }
    service.onChange = sampleClockWhileReading
    service.controls.onOutcome = { label?.show(LabelContent($0)) }
    do {
        server = try Server(path: RunFolder.socketPath(folder)) { service.handle($0) }
    } catch {
        print("\(error)")
        exit(1)
    }
    let housekeeping = Timer(timeInterval: 0.25, repeats: true) { _ in
        MainActor.assumeIsolated { service.tick() }
    }
    RunLoop.main.add(housekeeping, forMode: .common)
    voice.warmUp { service.controls.activate() }
    withExtendedLifetime((service, server, lockDescriptor)) { app.run() }
    exit(0)
}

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
        playAlert()
        print("Nothing to read, or something failed")
    },
    log: { print($0) }
)
shortcuts.onPress = { controls.handle($0, focused: focused) }
controls.onOutcome = { label?.show(LabelContent($0)) }

controls.onChange = {
    sampleClockWhileReading()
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
