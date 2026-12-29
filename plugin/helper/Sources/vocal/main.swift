import AppKit
import VocalCore

let usage = """
    Usage: vocal --start|--serve --dir <folder> [--idle-exit <seconds>] [--mute]
                    [--no-shortcuts] [--test-control] [--label]
           vocal --version
    """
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
    default:
        print(usage)
        exit(64)
    }
}
setvbuf(stdout, nil, _IOLBF, 0)

guard serve || start, let folder else {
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
guard let lockDescriptor = RunFolder.lock(folder) else {
    print("Already running")
    exit(0)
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
let macVoice = MacVoice()
// The program is `<data>/bin/vocal`, and Kokoro lives in `<data>/voice`.
let voiceFolder = URL(fileURLWithPath: executablePath())
    .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("voice").path
let installer = VoiceInstaller(folder: voiceFolder)
let kokoro = KokoroVoice(
    command: [voiceFolder + "/venv/bin/python", "-I", "-X", "utf8", voiceFolder + "/worker.py"],
    // Nothing of the user's Python setup gets in, and temporary files stay here.
    environment: ["HOME": NSHomeDirectory(), "PATH": "/usr/bin:/bin", "TMPDIR": voiceFolder + "/tmp"],
    errorLog: voiceFolder + "/worker.log",
    installed: { installer.state == .ready }
)
let voice = FallbackVoice(preferred: kokoro, backup: macVoice)

@MainActor func voiceStatus() -> VoiceStatus {
    let mac = macVoice.name
    return switch installer.state {
    case .ready where kokoro.gaveUp:
        VoiceStatus(name: mac, state: "failed", detail: "Kokoro kept stopping. It is tried again when the program restarts.")
    case .ready: VoiceStatus(name: kokoro.name, state: "ready")
    case let .installing(step): VoiceStatus(name: kokoro.name, state: "installing", detail: step)
    case let .failed(reason): VoiceStatus(name: mac, state: "failed", detail: reason)
    case .missing: VoiceStatus(name: mac, state: "missing")
    }
}

let player = Player(voice: voice, output: output)
// After a restart of Kokoro, what the Mac's voice made ahead is made again.
kokoro.onReady = { player.remake(notBy: kokoro.name) }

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

// Before the socket opens: the check waits in a way that would let a request in
// before its answer is known.
installer.start()

let systemShortcuts = takesKeys ? Shortcuts() : nil
var server: Server?
let service = Service(
    player: player,
    shortcuts: systemShortcuts ?? NoShortcuts(),
    voice: voiceStatus,
    activity: { kokoro.touch() },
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
    MainActor.assumeIsolated {
        service.tick()
        kokoro.tick()
    }
}
RunLoop.main.add(housekeeping, forMode: .common)
macVoice.warmUp { service.controls.activate() }
withExtendedLifetime((service, server, lockDescriptor)) { app.run() }
