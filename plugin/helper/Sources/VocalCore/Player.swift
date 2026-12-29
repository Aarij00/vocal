import Foundation

/// Speaks readings: generates audio a little ahead, queues it, and tracks the
/// current segment and position from the output's clock.
///
/// Each owner (a Claude Code session) keeps its own reading. One reading at a
/// time is loaded into the output, where it is playing or paused. The others are
/// paused and hold only their segments, their position and at most the audio of
/// the segment they stopped in.
@MainActor
public final class Player {
    public typealias Owner = String

    public enum State: Equatable, Sendable { case idle, reading, paused }

    public struct Position: Equatable, Sendable {
        public var segment: Int
        /// Samples into the segment, at the voice's rate.
        public var offset: Int
    }

    public static let rateRange: ClosedRange<Float> = 0.5...3

    /// Audio generated but not yet played is limited to this many seconds.
    static let maxAhead = 60.0
    /// Audio handed to the output ahead of the clock. Kept short so that a
    /// waiting segment can still be replaced.
    static let lead = 3.0
    static let chunk = 0.2
    /// Back restarts the current segment once this much of it has been heard,
    /// and goes to the previous one before that.
    static let restartThreshold = 1.5
    /// A voice that produces nothing for this long has failed.
    static let voiceTimeout = 8.0
    /// How long playback stands in silence at a segment still waiting for its
    /// words before the ones it has are read.
    static let rewriteWait = 3.0

    /// One speed for all readings.
    public var rate: Float { output.rate }

    /// Called when a reading starts, pauses, resumes or goes away, and when the
    /// speed changes.
    public var onChange: (@MainActor () -> Void)?
    public var onSegmentStart: (@MainActor (Owner, Int, Segment) -> Void)?
    public var onFinish: (@MainActor (Owner) -> Void)?
    public var onError: (@MainActor (String) -> Void)?

    /// Times playback ran out of audio before the next piece was ready, in
    /// seconds of listening time.
    public private(set) var gaps: [Double] = []

    private struct Audio {
        var samples: [Float] = []
        var complete = false
        /// The voice that made it.
        var voice: String?
    }

    private final class Reading {
        var segments: [Segment]
        var audio: [Int: Audio] = [:]
        /// Length in seconds of segments generated before, kept after their audio is dropped.
        var durations: [Int: Double] = [:]
        /// Segments that have been heard, which can no longer be replaced.
        var started: Set<Int> = []
        var announced: Int?
        /// The voice that made the latest audio.
        var voice: String?
        /// Where to continue from. Only current while the reading is not loaded.
        var saved = Position(segment: 0, offset: 0)

        init(_ segments: [Segment]) { self.segments = segments }
    }

    private struct Slice {
        var segment: Int
        var offset: Int
        var count: Int
        /// Where the slice starts on the output clock.
        var start: Int
        var end: Int { start + count }
    }

    private let voice: Voice
    private let output: AudioOutput
    private let now: () -> Double

    private var readings: [Owner: Reading] = [:]
    /// Owners with a reading that has been heard, the latest one last.
    private var heard: [Owner] = []
    /// The owner whose reading is loaded into the output.
    private var loaded: Owner?
    private var running = false

    // State of the loaded reading's queue.
    private var generating: (segment: Int, request: Int)?
    private var request = 0
    private var lastProgress = 0.0
    private var slices: [Slice] = []
    private var queuedEnd = 0
    private var next = Position(segment: 0, offset: 0)
    private var queue = 0
    /// How long the voice takes per character, from the last segment generated.
    private var secondsPerCharacter = 1.0 / 14
    private var playRetries = 0
    private var pumping = false
    /// Set while playback stands at a pending segment.
    private var waiting: (segment: Int, since: Double)?

    public init(voice: Voice, output: AudioOutput, now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime }) {
        self.voice = voice
        self.output = output
        self.now = now
        output.onInterruption = { [weak self] in self?.interrupted() }
    }

    // MARK: State

    /// The owner being heard, if any.
    public var playing: Owner? { running ? loaded : nil }

    public var hasReadings: Bool { !readings.isEmpty }

    /// The owner of the reading last heard that still exists.
    public var lastHeard: Owner? { heard.last }

    private func markHeard(_ owner: Owner) {
        heard.removeAll { $0 == owner }
        heard.append(owner)
    }

    public func state(of owner: Owner) -> State {
        guard readings[owner] != nil else { return .idle }
        return playing == owner ? .reading : .paused
    }

    public func position(of owner: Owner) -> Position? {
        if owner == loaded { return loadedPosition }
        return readings[owner]?.saved
    }

    // MARK: Controls

    /// Reads `segments` for `owner`, replacing its earlier reading. A reading
    /// that another owner is hearing is paused.
    public func start(_ segments: [Segment], for owner: Owner) {
        if owner == loaded { unload() }
        readings[owner] = nil
        heard.removeAll { $0 == owner }
        guard !segments.isEmpty else {
            onChange?()
            onFinish?(owner)
            return
        }
        suspend()
        gaps = []
        let reading = Reading(segments)
        readings[owner] = reading
        markHeard(owner)
        loaded = owner
        running = true
        restart(at: reading.saved)
        onChange?()
    }

    /// Pauses whatever is being heard.
    public func pause() {
        guard running else { return }
        tick()
        guard running else { return }
        output.pause()
        running = false
        waiting = nil
        onChange?()
    }

    /// Continues the owner's reading from where it stopped.
    public func resume(_ owner: Owner) {
        guard let reading = readings[owner], playing != owner else { return }
        playRetries = 0
        lastProgress = now()
        markHeard(owner)
        if owner == loaded {
            running = true
            do {
                try output.play()
            } catch {
                running = false
                onError?("Could not start audio: \(error.localizedDescription)")
                return
            }
            pump()
        } else {
            suspend()
            loaded = owner
            running = true
            restart(at: reading.saved)
        }
        onChange?()
    }

    /// Discards the owner's reading. Also what to call when its tab closes.
    public func stop(_ owner: Owner) {
        guard readings[owner] != nil else { return }
        if owner == loaded { unload() }
        readings[owner] = nil
        heard.removeAll { $0 == owner }
        onChange?()
    }

    public func back(_ owner: Owner) {
        guard let current = position(of: owner) else { return }
        let heard = Double(current.offset) / voice.sampleRate / Double(output.rate)
        let target = heard > Self.restartThreshold ? current.segment : max(0, current.segment - 1)
        move(owner, to: target)
    }

    public func forward(_ owner: Owner) {
        guard let reading = readings[owner], let current = position(of: owner) else { return }
        if current.segment + 1 >= reading.segments.count {
            // A last segment that waits for words still to come is not the end.
            let segment = reading.segments[current.segment]
            if segment.pending, segment.fallback != nil { return }
            finish(owner)
        } else {
            move(owner, to: current.segment + 1)
        }
    }

    public func setRate(_ rate: Float) {
        let before = output.rate
        output.rate = min(max(rate, Self.rateRange.lowerBound), Self.rateRange.upperBound)
        pump()
        if output.rate != before { onChange?() }
    }

    /// Replaces a segment, or the run of segments from it to `last`, with one or
    /// more. Returns false, and changes nothing, when any of them has started.
    @discardableResult
    public func replace(
        _ id: String, through last: String? = nil, with replacement: [Segment], for owner: Owner
    ) -> Bool {
        if owner == loaded { tick() }
        guard !replacement.isEmpty,
              let reading = readings[owner],
              let range = reading.segments.range(from: id, through: last),
              let current = position(of: owner),
              case let index = range.lowerBound,
              !range.contains(where: reading.started.contains),
              index > current.segment || (index == current.segment && current.offset == 0)
        else { return false }
        // A synthesis at or after this place is for an index that is about to move.
        if owner == loaded, let generating, generating.segment >= index { cancelGeneration() }
        splice(reading, range, with: replacement)
        guard owner == loaded else { return true }
        if next.segment > index || slices.contains(where: { $0.segment >= index }) {
            restart(at: current)
        } else {
            if next.segment == index { next.offset = 0 }
            pump()
        }
        return true
    }

    /// Makes again what another voice than `name` made and has not started, for
    /// when that one can speak again.
    public func remake(notBy name: String) {
        if loaded != nil { tick() }
        for (owner, reading) in readings {
            let others = reading.audio.filter { $0.value.voice != nil && $0.value.voice != name }
            let stale = Set(others.keys).subtracting(reading.started)
            guard !stale.isEmpty else { continue }
            guard owner == loaded else {
                for index in stale { reading.audio[index] = nil }
                continue
            }
            let current = loadedPosition
            if let generating, stale.contains(generating.segment) { cancelGeneration() }
            for index in stale { reading.audio[index] = nil }
            if slices.contains(where: { stale.contains($0.segment) }) { restart(at: current) } else { pump() }
        }
    }

    /// Puts `replacement` where the segments in `range` are, and moves what is
    /// kept by index to match.
    private func splice(_ reading: Reading, _ range: Range<Int>, with replacement: [Segment]) {
        reading.segments.replaceSubrange(range, with: replacement)
        let shift = replacement.count - range.count
        func moved<Value>(_ values: [Int: Value]) -> [Int: Value] {
            Dictionary(uniqueKeysWithValues: values.compactMap { key, value in
                range.contains(key) ? nil : (key >= range.upperBound ? key + shift : key, value)
            })
        }
        reading.audio = moved(reading.audio)
        reading.durations = moved(reading.durations)
        reading.started = Set(reading.started.map { $0 >= range.upperBound ? $0 + shift : $0 })
    }

    // MARK: Position

    private var loadedPosition: Position {
        let clock = output.position
        for slice in slices where clock < slice.end {
            return Position(segment: slice.segment, offset: slice.offset + max(0, clock - slice.start))
        }
        return next
    }

    /// The segment the owner's reading is at.
    public func segment(of owner: Owner) -> Segment? {
        guard let reading = readings[owner], let index = position(of: owner)?.segment,
              reading.segments.indices.contains(index)
        else { return nil }
        return reading.segments[index]
    }

    public func voiceName(of owner: Owner) -> String? { readings[owner]?.voice }

    /// Seconds of the loaded reading's audio that has been generated and not played.
    public var bufferedAhead: Double {
        guard let loaded, let reading = readings[loaded] else { return 0 }
        let current = loadedPosition
        var samples = 0
        for (index, item) in reading.audio where index >= current.segment {
            samples += item.samples.count - (index == current.segment ? min(current.offset, item.samples.count) : 0)
        }
        return Double(samples) / voice.sampleRate
    }

    /// Seconds of audio held in memory for all readings, played or not.
    public var bufferedTotal: Double {
        let samples = readings.values.flatMap(\.audio.values).reduce(0) { $0 + $1.samples.count }
        return Double(samples) / voice.sampleRate
    }

    /// Reads the clock and does whatever is due. Call it often while reading.
    public func tick() {
        pump()
        if running, generating != nil, slices.isEmpty, now() - lastProgress > Self.voiceTimeout {
            onError?("The voice produced no audio")
            if let loaded { stop(loaded) }
        }
    }

    // MARK: Internals

    /// Empties the output and forgets the queue of the loaded reading.
    private func unload() {
        cancelGeneration()
        queue += 1
        running = false
        waiting = nil
        loaded = nil
        output.flush()
        output.release()
        slices = []
        queuedEnd = 0
        next = Position(segment: 0, offset: 0)
        playRetries = 0
    }

    /// Takes the loaded reading out of the output and keeps as little as will
    /// let it continue from the same spot.
    private func suspend() {
        if running { tick() }
        guard let loaded, let reading = readings[loaded] else { return }
        let current = loadedPosition
        unload()
        reading.saved = current
        reading.announced = nil
        reading.audio = reading.audio.filter { $0.key == current.segment }
    }

    private func move(_ owner: Owner, to segment: Int) {
        guard let reading = readings[owner] else { return }
        let target = Position(segment: segment, offset: 0)
        if owner == loaded {
            restart(at: target)
        } else {
            reading.saved = target
            reading.announced = nil
            reading.audio = reading.audio.filter { $0.key == segment }
        }
    }

    private func finish(_ owner: Owner) {
        stop(owner)
        onFinish?(owner)
    }

    /// Empties the output and queues again from `target`.
    private func restart(at target: Position) {
        queue += 1
        output.flush()
        slices = []
        queuedEnd = 0
        waiting = nil
        next = target
        if let loaded, let reading = readings[loaded], reading.announced != target.segment || target.offset == 0 {
            reading.announced = nil
        }
        lastProgress = now()
        if running {
            do {
                try output.play()
                playRetries = 0
            } catch {
                // A device can take a moment to become ready.
                playRetries += 1
                if playRetries > 20 { giveUp(error.localizedDescription) }
            }
        }
        pump()
    }

    private func interrupted() {
        guard loaded != nil else { return }
        restart(at: loadedPosition)
    }

    private func giveUp(_ reason: String) {
        running = false
        playRetries = 0
        onError?("Could not start audio: \(reason)")
        onChange?()
    }

    private func pump() {
        guard let loaded, let reading = readings[loaded], !pumping else { return }
        if playRetries > 0, running {
            do {
                try output.play()
                playRetries = 0
            } catch {
                playRetries += 1
                if playRetries > 20 { giveUp(error.localizedDescription) }
                return
            }
        }
        pumping = true

        let clock = output.position
        announce(loaded, reading, at: clock)
        slices.removeAll { $0.end <= clock }
        fillQueue(reading)
        discardPlayed(reading)
        waitForWords(reading)
        generate(reading)

        pumping = false
        if next.segment >= reading.segments.count, slices.isEmpty {
            finish(loaded)
        }
    }

    private func announce(_ owner: Owner, _ reading: Reading, at clock: Int) {
        guard running else { return }
        // Every segment reached since the last call, including ones shorter than the interval.
        for slice in slices where slice.start <= clock && slice.segment != reading.announced {
            reading.announced = slice.segment
            reading.started.insert(slice.segment)
            onSegmentStart?(owner, slice.segment, reading.segments[slice.segment])
        }
    }

    /// Counts the silence at a pending segment, and after `rewriteWait` settles
    /// on the words it already has.
    private func waitForWords(_ reading: Reading) {
        let index = next.segment
        guard running, slices.isEmpty, index < reading.segments.count, reading.segments[index].pending else {
            waiting = nil
            return
        }
        guard let waiting, waiting.segment == index else {
            waiting = (index, now())
            // The silence is wanted, so it is not counted as a gap.
            queuedEnd = 0
            return
        }
        guard now() - waiting.since >= Self.rewriteWait else { return }
        self.waiting = nil
        if let fallback = reading.segments[index].fallback {
            splice(reading, index..<index + 1, with: fallback)
            next.offset = 0
        } else {
            reading.segments[index].pending = false
        }
        // What is about to be read can no longer be replaced.
        if index < reading.segments.count { reading.started.insert(index) }
    }

    private func fillQueue(_ reading: Reading) {
        let rate = voice.sampleRate
        while next.segment < reading.segments.count {
            let clock = output.taken
            let ahead = Double(queuedEnd - clock) / rate
            if ahead >= Self.lead { break }
            guard let item = reading.audio[next.segment] else { break }
            let available = item.samples.count - next.offset
            if available <= 0 {
                guard item.complete else { break }
                next = Position(segment: next.segment + 1, offset: 0)
                continue
            }
            let size = Int(Self.chunk * rate)
            // Small pieces are only worth queuing when the output is about to run dry.
            if available < size, !item.complete, ahead > Self.chunk { break }
            let count = min(available, size)
            let start = max(queuedEnd, clock)
            if queuedEnd > 0, start > queuedEnd {
                gaps.append(Double(start - queuedEnd) / rate / Double(output.rate))
            }
            slices.append(Slice(segment: next.segment, offset: next.offset, count: count, start: start))
            queuedEnd = start + count
            let generation = queue
            output.schedule(Array(item.samples[next.offset..<next.offset + count])) { [weak self] in
                guard let self, self.queue == generation else { return }
                self.pump()
            }
            next.offset += count
        }
    }

    /// Keeps the current segment and the one before it. Older audio is dropped
    /// and generated again if the user goes back to it.
    private func discardPlayed(_ reading: Reading) {
        let current = loadedPosition.segment
        for index in reading.audio.keys where index < current - 1 {
            reading.audio[index] = nil
        }
        // Going back brings earlier audio with it, so trim the far end.
        while bufferedAhead > Self.maxAhead,
              let last = reading.audio.keys.max(), last > next.segment, last != generating?.segment {
            reading.audio[last] = nil
        }
    }

    private func generate(_ reading: Reading) {
        var wanted = next.segment
        // No audio is made for a pending segment: its words are expected to change.
        while wanted < reading.segments.count,
              reading.segments[wanted].pending || reading.audio[wanted]?.complete == true {
            wanted += 1
        }
        guard wanted < reading.segments.count else { return }
        if let generating {
            // Only interrupt for audio that playback is waiting on.
            guard wanted == next.segment, generating.segment != wanted else { return }
            cancelGeneration()
        }
        // Speaking time, guessed from the length for a segment never generated.
        let characters = Double(reading.segments[wanted].text.utf16.count)
        let estimate = reading.durations[wanted] ?? characters * secondsPerCharacter
        if wanted != next.segment, bufferedAhead + estimate > Self.maxAhead { return }

        request += 1
        let id = request
        generating = (wanted, id)
        reading.audio[wanted] = Audio()
        lastProgress = now()
        voice.synthesize(
            reading.segments[wanted].text,
            onSamples: { [weak self, weak reading] samples in
                guard let self, self.generating?.request == id else { return }
                reading?.audio[wanted]?.samples += samples
                reading?.audio[wanted]?.voice = self.voice.name
                reading?.voice = self.voice.name
                self.lastProgress = self.now()
                self.pump()
            },
            onFinish: { [weak self, weak reading] in
                guard let self, let reading, self.generating?.request == id else { return }
                reading.audio[wanted]?.complete = true
                let duration = Double(reading.audio[wanted]?.samples.count ?? 0) / self.voice.sampleRate
                reading.durations[wanted] = duration
                let length = reading.segments[wanted].text.utf16.count
                if length > 0, duration > 0 {
                    self.secondsPerCharacter = max(1.0 / 14, duration / Double(length))
                }
                self.generating = nil
                self.pump()
            }
        )
    }

    private func cancelGeneration() {
        guard let generating else { return }
        self.generating = nil
        if let loaded { readings[loaded]?.audio[generating.segment] = nil }
        voice.cancel()
    }
}
