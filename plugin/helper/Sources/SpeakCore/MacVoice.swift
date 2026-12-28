@preconcurrency import AVFoundation

/// The built-in Mac voice.
@MainActor
public final class MacVoice: Voice {
    public static let defaultSampleRate: Double = 22050

    public let sampleRate = MacVoice.defaultSampleRate
    private let synthesizer = AVSpeechSynthesizer()

    /// The voice the user picked. Nil speaks with the system's voice.
    private var chosen: AVSpeechSynthesisVoice?

    public init() {}

    public var voiceName: String {
        chosen?.name
            ?? AVSpeechSynthesisVoice(language: AVSpeechSynthesisVoice.currentLanguageCode())?.identifier
            ?? "system default"
    }

    /// Picks a voice by name or identifier. An empty string means the system's
    /// voice. Returns false, and uses the system's voice, when there is no such
    /// voice.
    public func select(_ name: String) -> Bool {
        let wanted = name.trimmingCharacters(in: .whitespaces)
        guard !wanted.isEmpty else {
            chosen = nil
            return true
        }
        let language = AVSpeechSynthesisVoice.currentLanguageCode().prefix(2)
        let matches = AVSpeechSynthesisVoice.speechVoices().filter {
            $0.identifier == wanted || $0.name.compare(wanted, options: .caseInsensitive) == .orderedSame
        }
        chosen = matches.first { $0.language.hasPrefix(language) } ?? matches.first
        return chosen != nil
    }

    /// Loads the voice by generating a word that is thrown away. Nothing is played.
    public func warmUp(then done: @escaping @MainActor () -> Void = {}) {
        synthesize("Ready.", onSamples: { _ in }, onFinish: done)
    }

    public func synthesize(
        _ text: String,
        onSamples: @escaping @MainActor ([Float]) -> Void,
        onFinish: @escaping @MainActor () -> Void
    ) {
        let converter = SampleConverter(sampleRate: sampleRate)
        let utterance = AVSpeechUtterance(string: text)
        if let chosen { utterance.voice = chosen }
        synthesizer.write(utterance) { @Sendable buffer in
            guard let pcm = buffer as? AVAudioPCMBuffer else { return }
            // An empty buffer marks the end of the utterance.
            if pcm.frameLength == 0 {
                guard !converter.finished else { return }
                converter.finished = true
                DispatchQueue.main.async { MainActor.assumeIsolated { onFinish() } }
                return
            }
            let samples = converter.convert(pcm)
            guard !samples.isEmpty else { return }
            DispatchQueue.main.async { MainActor.assumeIsolated { onSamples(samples) } }
        }
    }

    public func cancel() {
        synthesizer.stopSpeaking(at: .immediate)
    }
}

/// Converts the voice's buffers to mono float samples at one fixed rate.
private final class SampleConverter: @unchecked Sendable {
    var finished = false
    private let target: AVAudioFormat
    private var converter: AVAudioConverter?

    init(sampleRate: Double) {
        target = AVAudioFormat(
            commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false
        )!
    }

    func convert(_ input: AVAudioPCMBuffer) -> [Float] {
        if input.format == target, let data = input.floatChannelData {
            return Array(UnsafeBufferPointer(start: data[0], count: Int(input.frameLength)))
        }
        if converter?.inputFormat != input.format {
            converter = AVAudioConverter(from: input.format, to: target)
        }
        let ratio = target.sampleRate / input.format.sampleRate
        let capacity = AVAudioFrameCount(Double(input.frameLength) * ratio) + 64
        guard let converter, let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else {
            return []
        }
        nonisolated(unsafe) var used = false
        var error: NSError?
        converter.convert(to: output, error: &error) { _, status in
            if used {
                status.pointee = .noDataNow
                return nil
            }
            used = true
            status.pointee = .haveData
            return input
        }
        guard error == nil, let data = output.floatChannelData else { return [] }
        return Array(UnsafeBufferPointer(start: data[0], count: Int(output.frameLength)))
    }
}
