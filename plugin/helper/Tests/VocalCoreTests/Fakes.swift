import VocalCore

let fakeRate = 1000.0

/// Produces 0.1 s of audio per character. Each sample holds `voice number *
/// 100 000 + index`, so tests can tell exactly which audio was played.
@MainActor
final class FakeVoice: Voice {
    struct Request {
        var text: String
        var onSamples: @MainActor ([Float]) -> Void
        var onFinish: @MainActor () -> Void
    }

    let sampleRate = fakeRate
    let name = "fake"
    var requests: [Request] = []
    var pending: Request?
    var silent = false
    private var numbers: [String: Int] = [:]

    var texts: [String] { requests.map(\.text) }

    func samples(for text: String) -> [Float] {
        if numbers[text] == nil { numbers[text] = numbers.count + 1 }
        let base = numbers[text]! * 100_000
        return (0..<text.count * 100).map { Float(base + $0) }
    }

    func synthesize(
        _ text: String,
        onSamples: @escaping @MainActor ([Float]) -> Void,
        onFinish: @escaping @MainActor () -> Void
    ) {
        let request = Request(text: text, onSamples: onSamples, onFinish: onFinish)
        requests.append(request)
        pending = request
    }

    func cancel() { pending = nil }

    func deliver() {
        guard !silent, let request = pending else { return }
        pending = nil
        deliver(request)
    }

    /// Delivers a request whether or not it is still wanted.
    func deliver(_ request: Request) {
        let samples = samples(for: request.text)
        var start = 0
        while start < samples.count {
            let end = min(start + 100, samples.count)
            request.onSamples(Array(samples[start..<end]))
            start = end
        }
        request.onFinish()
    }
}

@MainActor
final class FakeOutput: AudioOutput {
    private struct Buffer {
        var start: Int
        var samples: [Float]
        var consumed: @MainActor () -> Void
        var reported = false
        var end: Int { start + samples.count }
    }

    var rate: Float = 1
    var onInterruption: (@MainActor () -> Void)?
    var failsToPlay = false
    private(set) var playing = false
    private(set) var released = true
    /// Every sample the clock has passed over.
    private(set) var heard: [Float] = []
    private var buffers: [Buffer] = []
    private var clock = 0

    var position: Int { clock }
    var taken: Int { clock }

    func schedule(_ samples: [Float], consumed: @escaping @MainActor () -> Void) {
        let start = max(buffers.last?.end ?? 0, clock)
        buffers.append(Buffer(start: start, samples: samples, consumed: consumed))
    }

    struct Refused: Error {}

    func play() throws {
        if failsToPlay { throw Refused() }
        playing = true
        released = false
    }

    func pause() { playing = false }

    func flush() {
        playing = false
        buffers = []
        clock = 0
    }

    func release() {
        playing = false
        released = true
    }

    func advance(_ seconds: Double) {
        guard playing else { return }
        let old = clock
        clock += Int((seconds * fakeRate * Double(rate)).rounded())
        for buffer in buffers where buffer.end > old && buffer.start < clock {
            let from = max(old, buffer.start) - buffer.start
            let to = min(clock, buffer.end) - buffer.start
            heard += buffer.samples[from..<to]
        }
        for index in buffers.indices where !buffers[index].reported && buffers[index].end <= clock {
            buffers[index].reported = true
            buffers[index].consumed()
        }
    }

    func clearHeard() { heard = [] }
}

@MainActor
final class Harness {
    let voice = FakeVoice()
    let output = FakeOutput()
    var time = 0.0
    var started: [Int] = []
    var finished: [String] = []
    var errors: [String] = []
    private(set) lazy var player: Player = {
        let player = Player(voice: voice, output: output, now: { [unowned self] in time })
        player.onSegmentStart = { [unowned self] _, index, _ in started.append(index) }
        player.onFinish = { [unowned self] in finished.append($0) }
        player.onError = { [unowned self] in errors.append($0) }
        return player
    }()

    /// Lets the voice and the output run for this much listening time.
    func run(_ seconds: Double) {
        for _ in 0..<Int((seconds / 0.05).rounded()) {
            voice.deliver()
            player.tick()
            output.advance(0.05)
            time += 0.05
            player.tick()
        }
    }
}

/// Segments named by their text. A text of 20 characters lasts 2 s at 1x.
func segments(_ texts: String...) -> [Segment] {
    texts.enumerated().map { Segment(id: "\($0.offset)", text: $0.element, start: $0.offset, end: $0.offset + 1) }
}

let first = "first sentence here."
let second = "second sentence now."
let third = "third and final one."
