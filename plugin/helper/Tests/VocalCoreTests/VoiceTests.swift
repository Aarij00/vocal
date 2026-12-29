import Foundation
import Testing
@testable import VocalCore

/// Stands in for Kokoro: the test decides what it delivers.
@MainActor
final class FakeNeural: NeuralVoice {
    let name = "neural"
    var isAvailable = true
    var texts: [String] = []
    var onSamples: (@MainActor ([Float], String) -> Void)?
    var onEnd: (@MainActor (Bool) -> Void)?

    func synthesize(
        _ text: String,
        onSamples: @escaping @MainActor ([Float], String) -> Void,
        onEnd: @escaping @MainActor (Bool) -> Void
    ) {
        texts.append(text)
        (self.onSamples, self.onEnd) = (onSamples, onEnd)
    }

    /// The callbacks stay, so a test can deliver late.
    func cancel() {}
}

@MainActor
@Suite struct FallbackVoiceTests {
    let neural = FakeNeural()
    let mac = FakeVoice()

    final class Heard {
        var samples: [Float] = []
        var finished = 0
    }
    let heard = Heard()

    func voice(patience: Double = 60) -> FallbackVoice {
        FallbackVoice(preferred: neural, backup: mac, patience: patience)
    }

    func speak(_ voice: FallbackVoice, _ text: String = "one two, three four.") {
        voice.synthesize(text, onSamples: { [heard] in heard.samples += $0 }, onFinish: { [heard] in heard.finished += 1 })
    }

    @Test func thePreferredVoiceReadsWhenItIsThereAndTheBackupWhenNot() {
        let voice = voice()
        speak(voice)
        neural.onSamples?([1, 2], "")
        neural.onEnd?(false)
        #expect(heard.samples == [1, 2])
        #expect(heard.finished == 1)
        #expect(voice.name == "neural")
        #expect(mac.texts.isEmpty)
        neural.isAvailable = false
        speak(voice)
        mac.deliver()
        #expect(mac.texts == ["one two, three four."])
        #expect(neural.texts.count == 1)
        #expect(heard.finished == 2)
        #expect(voice.name == "fake")
    }

    @Test(arguments: [(false, "one two, three four."), (true, "three four.")])
    func afterAFailureTheBackupReadsOnlyWhatWasNotHeard(halfWay: Bool, rest: String) {
        let voice = voice()
        speak(voice)
        if halfWay { neural.onSamples?([1, 2], "three four.") }
        neural.onEnd?(true)
        mac.deliver()
        #expect(mac.texts == [rest])
        #expect(heard.samples.starts(with: halfWay ? [1, 2] : []))
        #expect(heard.samples.count == (halfWay ? 2 : 0) + rest.count * 100)
        #expect(heard.finished == 1)
    }

    @Test(.timeLimit(.minutes(1)), arguments: [(false, "one two, three four."), (true, "three four.")])
    func afterTooLongASilenceTheBackupTakesOverAndLateAudioIsDropped(halfWay: Bool, rest: String) async throws {
        let voice = voice(patience: 0.05)
        speak(voice)
        if halfWay { neural.onSamples?([1, 2], "three four.") }
        try await Task.sleep(for: .seconds(0.3))
        #expect(mac.texts == [rest])
        neural.onSamples?([9], "")
        neural.onEnd?(false)
        #expect(!heard.samples.contains(9))
        #expect(heard.finished == 0)
        mac.deliver()
        #expect(heard.finished == 1)
    }

    @Test func nothingArrivesAfterACancel() {
        let voice = voice()
        speak(voice)
        voice.cancel()
        neural.onSamples?([1], "")
        neural.onEnd?(true)
        #expect(heard.samples.isEmpty)
        #expect(heard.finished == 0)
        #expect(mac.texts.isEmpty)
    }
}

/// The real process handling, with a shell script in place of worker.py.
@MainActor
@Suite struct KokoroVoiceTests {
    func kokoro(_ script: String, now: @escaping () -> Double = { 0 }) -> KokoroVoice {
        KokoroVoice(command: ["/bin/sh", "-c", script], installed: { true }, now: now, log: { _ in })
    }

    /// Whether it failed, and the samples it gave.
    func speak(_ voice: KokoroVoice) async -> (failed: Bool, samples: [Float]) {
        var samples: [Float] = []
        let failed = await withCheckedContinuation { done in
            voice.synthesize("words", onSamples: { new, _ in samples += new }, onEnd: { done.resume(returning: $0) })
        }
        return (failed, samples)
    }

    @Test(.timeLimit(.minutes(1))) func audioArrivesAndTheProcessEndsAfterTheIdleTime() async throws {
        let clock = Clock()
        // Eight bytes are two samples of 1.0.
        let voice = kokoro(#"""
            echo '{"ready": true}'; read line
            printf '{"id": 1, "samples": 2, "rest": ""}\n\000\000\200\077\000\000\200\077'
            echo '{"id": 1, "done": true}'; cat >/dev/null
            """#, now: { clock.time })
        var loaded = 0
        voice.onReady = { loaded += 1 }
        let result = await speak(voice)
        #expect(!result.failed)
        #expect(loaded == 1)
        #expect(result.samples == [1, 1])
        let process = try #require(voice.processID)
        clock.time += KokoroVoice.idleLimit - 1
        voice.tick()
        #expect(voice.processID == process)
        clock.time += 1
        voice.tick()
        #expect(voice.processID == nil)
        // Its input closed, so it leaves by itself.
        for _ in 0..<100 where kill(process, 0) == 0 { try await Task.sleep(for: .milliseconds(20)) }
        #expect(kill(process, 0) != 0)
    }

    @Test(.timeLimit(.minutes(1))) func aProcessThatKeepsDyingIsGivenUpOn() async {
        let voice = kokoro("exit 1")
        for _ in 0..<3 {
            #expect(voice.isAvailable)
            #expect(await speak(voice).failed)
        }
        #expect(voice.gaveUp)
        #expect(!voice.isAvailable)
        voice.touch()
        #expect(voice.processID == nil)
    }
}
