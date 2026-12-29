@preconcurrency import AVFoundation

/// `AudioOutput` on an `AVAudioEngine` that stays loaded for the life of the program.
///
/// The engine is paused whenever nothing is playing, because a running engine
/// stops the Mac from going to sleep.
@MainActor
public final class EngineOutput: AudioOutput {
    public let engine = AVAudioEngine()
    public let player = AVAudioPlayerNode()
    public let timePitch = AVAudioUnitTimePitch()
    public let format: AVAudioFormat
    public var onInterruption: (@MainActor () -> Void)?

    private static let drain = 0.3

    private let muted: Bool
    private let offline: Bool
    private var playing = false
    private var lastPosition = 0
    private var lastTaken = 0
    /// Render time when `play()` was last called. Until the engine has rendered
    /// past it, the node can report a time left over from before.
    private var playedAt: AVAudioFramePosition?
    private var observer: NSObjectProtocol?

    /// - Parameters:
    ///   - muted: set the mixer volume to zero.
    ///   - offline: render on request through `render(frames:)` with no audio device.
    public init(sampleRate: Double = voiceSampleRate, muted: Bool, offline: Bool = false) throws {
        self.muted = muted
        self.offline = offline
        format = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 1)!
        if offline {
            try engine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: 4096)
        }
        engine.attach(player)
        engine.attach(timePitch)
        engine.connect(player, to: timePitch, format: format)
        engine.connect(timePitch, to: engine.mainMixerNode, format: format)
        applyMute()
        engine.prepare()
        observer = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil
        ) { @Sendable [weak self] _ in
            DispatchQueue.main.async { MainActor.assumeIsolated { self?.configurationChanged() } }
        }
    }

    public var rate: Float {
        get { timePitch.rate }
        set { timePitch.rate = newValue }
    }

    public var position: Int {
        readClock()
        return lastPosition
    }

    public var taken: Int {
        readClock()
        return lastTaken
    }

    /// The time-stretch unit takes this many samples more than have been heard.
    /// Measured on macOS 27 at 22 050 and 24 000 Hz, and checked by a test.
    private var held: Int { 1024 + Int(768 * timePitch.rate) }

    private func readClock() {
        // The node has no readable clock while paused or after the engine stopped,
        // so the last values read are kept.
        guard playing, engine.isRunning,
              let node = player.lastRenderTime, node.isSampleTimeValid,
              node.sampleTime != playedAt,
              let time = player.playerTime(forNodeTime: node)
        else { return }
        playedAt = nil
        lastTaken = max(lastTaken, Int(time.sampleTime))
        lastPosition = max(lastPosition, Int(time.sampleTime) - held)
    }

    public func schedule(_ samples: [Float], consumed: @escaping @MainActor () -> Void) {
        guard !samples.isEmpty,
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count))
        else { return }
        buffer.frameLength = buffer.frameCapacity
        samples.withUnsafeBufferPointer { source in
            buffer.floatChannelData![0].update(from: source.baseAddress!, count: samples.count)
        }
        player.scheduleBuffer(buffer, completionCallbackType: .dataConsumed) { @Sendable _ in
            DispatchQueue.main.async { MainActor.assumeIsolated { consumed() } }
        }
    }

    public func play() throws {
        if !engine.isRunning {
            applyMute()
            try engine.start()
        }
        playedAt = player.lastRenderTime.flatMap { $0.isSampleTimeValid ? $0.sampleTime : nil }
        player.play()
        playing = true
    }

    public func pause() {
        readClock()
        playing = false
        player.pause()
        // What the time-stretch unit already holds still plays out, so it counts as
        // heard. Pausing the engine at once would cut it off and lose those words.
        lastPosition = lastTaken
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.drain) { [weak self] in
            MainActor.assumeIsolated {
                if self?.playing == false { self?.engine.pause() }
            }
        }
    }

    public func flush() {
        playing = false
        player.stop()
        // The time-stretch unit holds a little audio of its own.
        timePitch.reset()
        lastPosition = 0
        lastTaken = 0
    }

    public func release() {
        playing = false
        engine.pause()
    }

    /// Renders the next frames when offline.
    public func render(frames: Int) throws -> [Float] {
        guard offline, engine.isRunning else { return [] }
        var samples: [Float] = []
        let buffer = AVAudioPCMBuffer(pcmFormat: engine.manualRenderingFormat, frameCapacity: 4096)!
        while samples.count < frames {
            let count = AVAudioFrameCount(min(512, frames - samples.count))
            guard try engine.renderOffline(count, to: buffer) == .success else { break }
            samples += UnsafeBufferPointer(start: buffer.floatChannelData![0], count: Int(buffer.frameLength))
        }
        return samples
    }

    private func applyMute() {
        if muted { engine.mainMixerNode.outputVolume = 0 }
    }

    private func configurationChanged() {
        // The engine has stopped itself. `position` still holds the last value read.
        playing = false
        // The new device may use another format, so let the engine reconnect to it.
        if !offline {
            engine.disconnectNodeOutput(engine.mainMixerNode)
            engine.connect(engine.mainMixerNode, to: engine.outputNode, format: nil)
        }
        onInterruption?()
    }
}
