import AVFoundation
import Testing
@testable import SpeakCore

/// The real audio engine, rendering offline: no audio device and no sound.
@MainActor
@Suite struct EngineOutputTests {
    let output: EngineOutput

    init() throws {
        output = try EngineOutput(muted: false, offline: true)
    }

    let rate = Int(voiceSampleRate)

    func tone(_ seconds: Double, level: Float) -> [Float] {
        (0..<Int(seconds * Double(rate))).map { level * sin(Float($0) * 0.1) }
    }

    /// The device change notification is delivered on a later turn of the main queue.
    func settle() async {
        await withCheckedContinuation { continuation in
            DispatchQueue.main.async { continuation.resume() }
        }
    }

    func changeDevice() async {
        // What the engine does when the output device changes.
        output.engine.stop()
        NotificationCenter.default.post(name: .AVAudioEngineConfigurationChange, object: output.engine)
        await settle()
    }

    @Test func positionFollowsRenderingAndHoldsThroughPause() async throws {
        output.schedule(tone(3, level: 0.5)) {}
        try output.play()
        _ = try output.render(frames: rate)
        let before = output.position
        #expect(abs(before - rate) <= 512)
        #expect(output.taken > before)
        output.pause()
        // Everything taken from the queue still plays out, so it counts.
        #expect(output.position == output.taken)
        _ = try output.render(frames: rate / 4)
        #expect(output.position == output.taken)
        // The engine is let go shortly afterwards, so the Mac can sleep.
        try await Task.sleep(for: .seconds(0.5))
        #expect(!output.engine.isRunning)
        // What is heard after resuming cannot be checked here: offline, the player
        // node starts its buffer again after a pause, which a real device does not.
        // `speak-measure pause` checks it on the real device, muted.
    }

    @Test func doubleSpeedMovesTwiceAsFast() throws {
        output.rate = 2
        output.schedule(tone(5, level: 0.5)) {}
        try output.play()
        _ = try output.render(frames: rate)
        #expect(abs(output.position - 2 * rate) <= 1024)
    }

    /// `position` has to match the audio coming out, not what the engine has taken in.
    @Test(arguments: [Float(0.5), 1, 2, 3])
    func positionMatchesTheAudioBeingHeard(speed: Float) throws {
        output.rate = speed
        output.schedule(tone(1, level: 0) + tone(5, level: 0.5)) {}
        try output.play()
        var heardAt: Int?
        while heardAt == nil {
            let samples = try output.render(frames: 512)
            if samples.contains(where: { abs($0) > 0.05 }) { heardAt = output.position }
        }
        #expect(abs(heardAt! - rate) <= 2048)
    }

    @Test func nothingFromBeforeAFlushIsPlayed() throws {
        output.schedule(tone(2, level: 0.9)) {}
        try output.play()
        _ = try output.render(frames: rate / 2)
        output.flush()
        output.schedule(tone(1, level: 0.1)) {}
        try output.play()
        #expect(output.position == 0)
        let after = try output.render(frames: rate / 2)
        #expect(after.map(abs).max()! < 0.3)
        #expect(after.map(abs).max()! > 0.05)
    }

    @Test func aConfigurationChangeKeepsThePosition() async throws {
        var interruptions = 0
        output.onInterruption = { interruptions += 1 }
        output.schedule(tone(3, level: 0.5)) {}
        try output.play()
        _ = try output.render(frames: rate)
        let before = output.position
        await changeDevice()
        #expect(interruptions == 1)
        #expect(output.position == before)
    }

    @Test func playerReadsOnAfterADeviceChange() async throws {
        let player = Player(voice: FakeToneVoice(), output: output)
        player.start(segments("one.", "two."), for: "a")
        _ = try output.render(frames: rate / 2)
        player.tick()
        let before = try #require(player.position(of: "a"))
        await changeDevice()
        let after = try #require(player.position(of: "a"))
        #expect(player.state(of: "a") == .reading)
        #expect(output.engine.isRunning)
        #expect(after.segment == before.segment)
        #expect(abs(after.offset - before.offset) <= 2048)
        let rest = try output.render(frames: rate / 4)
        #expect(rest.map(abs).max()! > 0.1)
    }
}

/// One second of tone for any text, delivered at once.
@MainActor
final class FakeToneVoice: Voice {
    let sampleRate = voiceSampleRate
    let name = "tone"

    func synthesize(
        _ text: String,
        onSamples: @escaping @MainActor ([Float]) -> Void,
        onFinish: @escaping @MainActor () -> Void
    ) {
        onSamples((0..<Int(sampleRate)).map { 0.5 * sin(Float($0) * 0.1) })
        onFinish()
    }

    func cancel() {}
}
