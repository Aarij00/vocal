import Testing
@testable import SpeakCore

/// The built-in voice writes into memory, so these make no sound.
@MainActor
@Suite(.serialized) struct MacVoiceTests {
    let voice = MacVoice()

    func length(of text: String) async -> Int {
        var count = 0
        await withCheckedContinuation { continuation in
            voice.synthesize(text, onSamples: { count += $0.count }, onFinish: { continuation.resume() })
        }
        return count
    }

    @Test(.timeLimit(.minutes(1))) func producesAudioThenFinishes() async {
        let count = await length(of: "This is a test.")
        #expect(count > Int(voice.sampleRate / 2))
    }

    @Test(.timeLimit(.minutes(1))) func aNewRequestGetsAllOfItsOwnAudio() async {
        let alone = await length(of: "A short sentence.")
        let long = String(repeating: "this clause goes on with more words, ", count: 30)
        var interrupted = 0
        await withCheckedContinuation { continuation in
            var replaced = false
            voice.synthesize(long, onSamples: { [voice] _ in
                guard !replaced else { return }
                replaced = true
                voice.cancel()
                voice.synthesize(
                    "A short sentence.",
                    onSamples: { interrupted += $0.count },
                    onFinish: { continuation.resume() }
                )
            }, onFinish: {})
        }
        #expect(abs(interrupted - alone) < alone / 10)
    }
}
