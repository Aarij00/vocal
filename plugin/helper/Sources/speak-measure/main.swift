import AppKit
import AVFoundation
import CoreAudio
import SpeakCore

// Muted timing runs. The mixer volume is always zero; audio is measured before the mixer.
//
//   speak-measure pause <text file>
//   speak-measure latency <text file> [runs] [idle seconds between runs]
//   speak-measure reading <text file> [seconds] [speed]

let arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.count >= 2, ["pause", "latency", "reading"].contains(arguments[0]),
      let text = try? String(contentsOfFile: arguments[1], encoding: .utf8)
else {
    print("Usage: speak-measure pause|latency|reading <text file> [runs|seconds] [idle|speed]")
    exit(64)
}
setvbuf(stdout, nil, _IOLBF, 0)

func seconds(_ host: UInt64) -> Double { AVAudioTime.seconds(forHostTime: host) }

/// Watches the audio leaving the time-stretch unit.
final class Probe: @unchecked Sendable {
    let lock = NSLock()
    var armedAt: Double?
    var firstFrame: Double?
    var firstSound: Double?
    var silentRuns: [Double] = []
    var quiet = 0.0
    var frames = 0.0
    var heardSound = false
    var lastEnd: Double?
    var breaks: [Double] = []

    func arm() {
        lock.withLock {
            armedAt = seconds(mach_absolute_time())
            firstFrame = nil
            firstSound = nil
            lastEnd = nil
        }
    }

    func take(_ buffer: AVAudioPCMBuffer, _ time: AVAudioTime) {
        let rate = buffer.format.sampleRate
        let data = buffer.floatChannelData![0]
        let start = time.isHostTimeValid ? seconds(time.hostTime) : nil
        lock.withLock {
            frames += Double(buffer.frameLength) / rate
            if let start {
                // A jump in the render clock means audio was not delivered in time.
                if let lastEnd, start - lastEnd > 0.05 { breaks.append(start - lastEnd) }
                lastEnd = start + Double(buffer.frameLength) / rate
                if let armedAt, firstFrame == nil, start >= armedAt - 0.5 {
                    firstFrame = start - armedAt
                }
            }
            for index in 0..<Int(buffer.frameLength) {
                if abs(data[index]) > 0.001 {
                    if heardSound, quiet > 0.25 { silentRuns.append(quiet) }
                    quiet = 0
                    heardSound = true
                    if let start, let armedAt, firstSound == nil {
                        firstSound = start + Double(index) / rate - armedAt
                    }
                } else {
                    quiet += 1 / rate
                }
            }
        }
    }
}

/// Collects the audio itself, to check which part of a test signal was heard.
final class Recording: @unchecked Sendable {
    private let lock = NSLock()
    private var samples: [Float] = []

    func take(_ buffer: AVAudioPCMBuffer) {
        lock.withLock {
            samples += UnsafeBufferPointer(start: buffer.floatChannelData![0], count: Int(buffer.frameLength))
        }
    }

    var count: Int { lock.withLock { samples.count } }

    /// Loudness of 512 samples. Backwards: the last sound before `from`.
    /// Otherwise: `skipping` samples after the first sound at or after `from`.
    func level(at from: Int, backwards: Bool = false, skipping: Int = 0) -> Float? {
        lock.withLock {
            if backwards {
                guard let end = samples[..<from].lastIndex(where: { abs($0) > 0.02 }), end >= 512 else { return nil }
                return samples[(end - 511)...end].map(abs).max()
            }
            guard let sound = samples[from...].firstIndex(where: { abs($0) > 0.02 }) else { return nil }
            let start = sound + skipping
            guard start + 512 <= samples.count else { return nil }
            return samples[start..<start + 512].map(abs).max()
        }
    }

    /// Positions in seconds of the test signal, one per 10 ms; "-" is silence.
    func envelope(_ from: Int, _ to: Int) -> String {
        lock.withLock {
            stride(from: max(0, from), to: min(to, samples.count), by: 220).map { start in
                let peak = samples[start..<min(start + 220, samples.count)].map(abs).max()!
                return peak < 0.02 ? "-" : String(format: "%.2f", Double((peak - 0.05) / 0.9) * 10)
            }.joined(separator: " ")
        }
    }
}

/// A tone whose loudness rises with its position, so the level gives the position away.
let rampLength = 220_500
func ramp(_ range: Range<Int>) -> [Float] {
    range.map { (0.05 + 0.9 * Float($0) / Float(rampLength)) * sin(Float($0) * 0.6) }
}
func rampPosition(_ level: Float?) -> Double {
    guard let level else { return -1 }
    return Double((level - 0.05) / 0.9) * Double(rampLength) / 22050
}

@MainActor func checkPause(speed: Float) async {
    let output = try! EngineOutput(muted: true)
    let recording = Recording()
    output.timePitch.installTap(onBus: 0, bufferSize: 1024, format: nil) { @Sendable buffer, _ in recording.take(buffer) }
    output.rate = speed
    func queue(from: Int) {
        for start in stride(from: from, to: rampLength, by: 4410) {
            output.schedule(ramp(start..<min(start + 4410, rampLength))) {}
        }
    }
    queue(from: 0)
    try! output.play()
    await pause(1.5)
    output.pause()
    await pause(0.6)
    let held = Double(output.position) / 22050
    let mark = recording.count
    let stopped = rampPosition(recording.level(at: mark, backwards: true))
    try! output.play()
    await pause(0.6)
    // Read 100 ms after the sound returns, past its fade in, and count those 100 ms back.
    let resumed = rampPosition(recording.level(at: mark, skipping: 2205)) - 0.1 * Double(speed)
    print(String(format: "%.1fx pause and resume: stopped at %.3f s of the signal, resumed at %.3f s; position while paused %.3f s",
                 speed, stopped, resumed, held))
    print("    before the pause:", recording.envelope(mark - 30000, mark).split(separator: " ").filter { $0 != "-" }.suffix(14).joined(separator: " "))
    print("    after resuming:  ", recording.envelope(mark, mark + 8800).split(separator: " ").filter { $0 != "-" }.prefix(14).joined(separator: " "))

    // What a skip does: empty the queue and start somewhere else.
    output.flush()
    let skip = recording.count
    queue(from: 6 * 22050)
    try! output.play()
    let immediately = Double(output.position) / 22050
    await pause(0.7)
    print(String(format: "%.1fx skip to 6 s: position right after %.3f s, 0.7 s later %.3f s", speed, immediately,
                 Double(output.position) / 22050))
    print("    audio after the skip, one value per 10 ms:", recording.envelope(skip, skip + 6600))
    output.flush()
    output.release()
}

final class NoShortcuts: ShortcutRegistry {
    func register(_ command: Command, keys: KeyCombo) -> String? { nil }
    func unregister(_ command: Command) {}
}

final class Counter: @unchecked Sendable { var overloads = 0 }

func defaultOutputDevice() -> AudioDeviceID {
    var device = AudioDeviceID(0)
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDefaultOutputDevice,
        mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &device)
    return device
}

func deviceValue(_ device: AudioDeviceID, _ selector: AudioObjectPropertySelector) -> UInt32 {
    var value = UInt32(0)
    var size = UInt32(MemoryLayout<UInt32>.size)
    var address = AudioObjectPropertyAddress(
        mSelector: selector, mScope: kAudioObjectPropertyScopeOutput, mElement: kAudioObjectPropertyElementMain)
    AudioObjectGetPropertyData(device, &address, 0, nil, &size, &value)
    return value
}

func memory() -> (now: Double, peak: Double, resident: Double) {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
    _ = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
            task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
        }
    }
    var usage = rusage()
    getrusage(RUSAGE_SELF, &usage)
    return (Double(info.phys_footprint) / 1_048_576, Double(info.ledger_phys_footprint_peak) / 1_048_576,
            Double(usage.ru_maxrss) / 1_048_576)
}

func pause(_ duration: Double) async {
    try? await Task.sleep(for: .seconds(duration))
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

_ = Task<Void, Never> { @MainActor in
    if arguments[0] == "pause" {
        for speed: Float in [1, 2, 3] { await checkPause(speed: speed) }
        exit(0)
    }
    let output = try! EngineOutput(muted: true)
    precondition(output.engine.mainMixerNode.outputVolume == 0)
    let voice = MacVoice()
    let player = Player(voice: voice, output: output)
    let probe = Probe()
    output.timePitch.installTap(onBus: 0, bufferSize: 1024, format: nil) { @Sendable buffer, time in probe.take(buffer, time) }
    let ticker = Timer(timeInterval: 0.05, repeats: true) { _ in MainActor.assumeIsolated { player.tick() } }
    RunLoop.main.add(ticker, forMode: .common)

    let controls = Controls(
        player: player, shortcuts: NoShortcuts(), reply: { _ in
            SentenceSplitter.segments(in: (try? String(contentsOfFile: arguments[1], encoding: .utf8)) ?? "")
        },
        alert: { print("ALERT") }, log: { print($0) })

    await withCheckedContinuation { done in voice.warmUp { done.resume() } }

    let device = defaultOutputDevice()
    print(String(format: "Voice %@. Output %.0f Hz, device buffer %u frames, device latency %u, safety offset %u, node presentation latency %.1f ms",
                 voice.voiceName, output.engine.outputNode.outputFormat(forBus: 0).sampleRate,
                 deviceValue(device, kAudioDevicePropertyBufferFrameSize),
                 deviceValue(device, kAudioDevicePropertyLatency),
                 deviceValue(device, kAudioDevicePropertySafetyOffset),
                 output.engine.outputNode.presentationLatency * 1000))

    if arguments[0] == "latency" {
        let runs = arguments.count > 2 ? Int(arguments[2])! : 10
        let idle = arguments.count > 3 ? Double(arguments[3])! : 2
        var frames: [Double] = [], sounds: [Double] = []
        for run in 0...runs {
            await pause(idle)
            probe.arm()
            controls.handle(.toggle, focused: "a")
            var waited = 0.0
            while probe.lock.withLock({ probe.firstSound }) == nil, waited < 5 {
                await pause(0.02)
                waited += 0.02
            }
            let (frame, sound) = probe.lock.withLock { (probe.firstFrame, probe.firstSound) }
            controls.handle(.stop, focused: "a")
            guard let sound else {
                print("run \(run): no sound within 5 s")
                exit(1)
            }
            let frameText = frame.map { String(format: "%.0f ms", $0 * 1000) } ?? "?"
            print(String(format: "run %d: first frame %@, first non-silent sample %.0f ms%@", run, frameText, sound * 1000,
                         run == 0 ? " (first after launch, not counted)" : ""))
            if run > 0 {
                sounds.append(sound)
                if let frame { frames.append(frame) }
            }
        }
        for (name, values) in [("first frame", frames), ("first non-silent sample", sounds)] {
            let sorted = values.sorted()
            guard !sorted.isEmpty else { continue }
            let median = (sorted[(sorted.count - 1) / 2] + sorted[sorted.count / 2]) / 2
            print(String(format: "%@: %d runs, median %.0f ms, worst %.0f ms", name, sorted.count, median * 1000, sorted.last! * 1000))
        }

        // Pause and resume on the real output device.
        controls.handle(.toggle, focused: "a")
        await pause(1.5)
        controls.handle(.toggle, focused: "a")
        let before = player.position(of: "a")!
        await pause(1)
        let held = player.position(of: "a")!
        controls.handle(.toggle, focused: "a")
        await pause(0.5)
        let after = player.position(of: "a")!
        print(String(format: "pause: paused at segment %d +%.3f s, 1 s later +%.3f s, 0.5 s after resume segment %d +%.3f s",
                     before.segment, Double(before.offset) / voice.sampleRate, Double(held.offset) / voice.sampleRate,
                     after.segment, Double(after.offset) / voice.sampleRate))
        controls.handle(.stop, focused: "a")
    } else {
        let duration = arguments.count > 2 ? Double(arguments[2])! : 600
        let speed = arguments.count > 3 ? Float(arguments[3])! : 2
        // Repeat the text until it is longer than the run.
        let base = SentenceSplitter.segments(in: text)
        let words = text.split(whereSeparator: \.isWhitespace).count
        let copies = max(1, Int((duration * Double(speed) * 3.5 / Double(words)).rounded(.up)) + 1)
        let reply = (0..<copies).flatMap { copy in
            base.map { Segment(id: "\(copy)-\($0.id)", text: $0.text, start: $0.start, end: $0.end) }
        }

        let counter = Counter()
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioDeviceProcessorOverload,
            mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        AudioObjectAddPropertyListenerBlock(device, &address, DispatchQueue.global()) { @Sendable _, _ in counter.overloads += 1 }

        var startedSegments = 0, finished = false
        var mostAhead = 0.0, mostHeld = 0.0, mostFootprint = 0.0
        player.onSegmentStart = { _, _, _ in startedSegments += 1 }
        player.onFinish = { _ in finished = true }
        player.setRate(speed)
        print("Reading \(reply.count) segments at \(speed)x for \(Int(duration)) s")
        let start = seconds(mach_absolute_time())
        player.start(reply, for: "a")
        var nextReport = 60.0
        while seconds(mach_absolute_time()) - start < duration, !finished {
            await pause(0.25)
            mostAhead = max(mostAhead, player.bufferedAhead)
            mostHeld = max(mostHeld, player.bufferedTotal)
            mostFootprint = max(mostFootprint, memory().now)
            if seconds(mach_absolute_time()) - start >= nextReport {
                print(String(format: "  %.0f s: segment %d, %d gaps, footprint %.1f MB",
                             nextReport, player.position(of: "a")?.segment ?? -1, player.gaps.count, memory().now))
                nextReport += 60
            }
        }
        let wall = seconds(mach_absolute_time()) - start
        let gaps = player.gaps
        let position = player.position(of: "a")
        let (rendered, runs, breaks) = probe.lock.withLock { (probe.frames, probe.silentRuns, probe.breaks) }
        player.stop("a")
        print(String(format: "Ran %.1f s, rendered %.1f s of output, reached segment %d, %d segments started",
                     wall, rendered, position?.segment ?? -1, startedSegments))
        print(String(format: "Out-of-audio gaps: %d, longest %.3f s", gaps.count, gaps.max() ?? 0))
        print("  all gaps (s):", gaps.map { String(format: "%.3f", $0) }.joined(separator: " "))
        let long = runs.filter { $0 > 0.5 }
        print(String(format: "Silent stretches in the output over 0.25 s: %d, longest %.3f s, over 0.5 s: %d",
                     runs.count, runs.max() ?? 0, long.count))
        print("  over 0.5 s:", long.map { String(format: "%.3f", $0) }.joined(separator: " "))
        print("Render clock jumps over 50 ms: \(breaks.count) \(breaks.map { String(format: "%.3f", $0) }.joined(separator: " "))")
        print("Device overloads reported: \(counter.overloads)")
        print(String(format: "Most audio ahead %.1f s, most held %.1f s", mostAhead, mostHeld))
        let used = memory()
        print(String(format: "Memory: peak footprint %.1f MB (highest sampled %.1f MB), peak resident %.1f MB",
                     used.peak, mostFootprint, used.resident))
    }
    exit(0)
}
app.run()
