import Testing
@testable import SpeakCore

@MainActor
@Suite struct PlayerTests {
    let h = Harness()

    func samples(_ text: String) -> [Float] { h.voice.samples(for: text) }
    func start(_ texts: String..., for owner: String = "a") {
        h.player.start(texts.enumerated().map { Segment(id: "\($0.offset)", text: $0.element, start: 0, end: 0) }, for: owner)
    }
    var position: Player.Position? { h.player.position(of: "a") }
    var state: Player.State { h.player.state(of: "a") }
    func at(_ segment: Int, _ offset: Int = 0) -> Player.Position { .init(segment: segment, offset: offset) }

    @Test func threeSegmentsStartInOrderThenFinish() {
        start(first, second, third)
        h.run(8)
        #expect(h.started == [0, 1, 2])
        #expect(h.finished == ["a"])
        #expect(state == .idle)
        #expect(h.output.released)
        #expect(h.output.heard == samples(first) + samples(second) + samples(third))
        #expect(h.player.gaps.isEmpty)
    }

    @Test func pauseThenResumeContinuesFromTheSameSpot() throws {
        start(first, second)
        h.run(1.3)
        h.player.pause()
        let paused = try #require(position)
        h.run(1)
        #expect(state == .paused)
        #expect(position == paused)
        h.output.clearHeard()
        h.player.resume("a")
        h.run(0.1)
        let resumedAt = try #require(h.output.heard.first)
        #expect(abs(resumedAt - samples(first)[paused.offset]) <= Float(0.05 * fakeRate))
        #expect(paused.offset > 1000)
    }

    @Test func changingSpeedKeepsSegmentAndPosition() throws {
        start(first, second)
        h.run(1)
        let before = try #require(position)
        h.player.setRate(2)
        #expect(position == before)
        #expect(h.voice.texts.filter { $0 == first }.count == 1)
        h.run(0.25)
        #expect(position == at(0, before.offset + 500))
        h.run(3)
        #expect(h.output.heard == samples(first) + samples(second))
    }

    @Test func speedIsLimited() {
        h.player.setRate(9)
        #expect(h.player.rate == 3)
        h.player.setRate(0.1)
        #expect(h.player.rate == 0.5)
    }

    @Test func backInTheFirstSegmentRestartsIt() {
        start(first, second)
        h.run(1)
        h.output.clearHeard()
        h.player.back("a")
        #expect(position == at(0))
        h.run(0.1)
        #expect(h.output.heard.first == samples(first)[0])
        #expect(h.started == [0, 0])
    }

    @Test func backRestartsALongHeardSentenceAndOtherwiseGoesToThePreviousOne() {
        start(first, second, third)
        h.run(3.8)
        #expect(position?.segment == 1)
        h.player.back("a")
        #expect(position == at(1))
        h.run(0.5)
        h.player.back("a")
        #expect(position == at(0))
    }

    @Test func forwardMovesOneSentenceAndEndsTheReadingInTheLast() {
        start(first, second)
        h.run(0.5)
        h.player.forward("a")
        #expect(position == at(1))
        h.run(0.5)
        h.player.forward("a")
        #expect(state == .idle)
        #expect(h.finished == ["a"])
    }

    @Test func backToADroppedSegmentGeneratesItAgain() {
        start(first, second, third, "a fourth sentence.!")
        h.run(6.5)
        #expect(position?.segment == 3)
        #expect(h.voice.texts.filter { $0 == first }.count == 1)
        h.player.back("a")
        h.player.back("a")
        h.player.back("a")
        #expect(position == at(0))
        h.output.clearHeard()
        h.run(1)
        #expect(h.voice.texts.filter { $0 == first }.count == 2)
        #expect(h.output.heard.first == samples(first)[0])
    }

    @Test func replacingAWaitingSegmentSpeaksTheNewText() {
        start(first, second, third)
        h.run(0.5)
        // The third has not reached the output yet.
        #expect(h.player.replace("2", with: [Segment(id: "2", text: "rewritten third one.", start: 0, end: 0)], for: "a"))
        h.run(8)
        #expect(h.output.heard == samples(first) + samples(second) + samples("rewritten third one."))
    }

    @Test func replacingASegmentAlreadyQueuedRebuildsTheQueue() {
        start(first, second)
        h.run(1.5)
        // By now the start of the second is queued behind the first.
        #expect(h.player.replace("1", with: [Segment(id: "1", text: "rewritten second.", start: 0, end: 0)], for: "a"))
        h.run(5)
        #expect(h.output.heard == samples(first) + samples("rewritten second."))
    }

    @Test func replacingAStartedSegmentDoesNothing() {
        start(first, second)
        h.run(2.5)
        let late = { (id: String) in Segment(id: id, text: "too late now.", start: 0, end: 0) }
        #expect(!h.player.replace("1", with: [late("1")], for: "a"))
        #expect(!h.player.replace("0", with: [late("0")], for: "a"))
        h.player.back("a")
        h.player.back("a")
        #expect(!h.player.replace("1", with: [late("1")], for: "a"))
        #expect(!h.voice.texts.contains("too late now."))
    }

    @Test func anEmptyListFinishesAtOnce() {
        h.player.start([], for: "a")
        #expect(state == .idle)
        #expect(h.finished == ["a"])
        #expect(h.errors.isEmpty)
    }

    @Test func lateAudioAfterASkipIsNeverPlayed() throws {
        h.voice.silent = true
        start(first, second, third)
        let stale = try #require(h.voice.requests.first)
        h.player.forward("a")
        h.voice.silent = false
        h.voice.deliver(stale)
        h.run(6)
        #expect(h.output.heard == samples(second) + samples(third))
    }

    @Test func lateAudioAfterStopIsNeverPlayed() throws {
        h.voice.silent = true
        start(first)
        let stale = try #require(h.voice.requests.first)
        h.player.stop("a")
        h.voice.deliver(stale)
        #expect(h.player.bufferedTotal == 0)
        start(second)
        h.voice.silent = false
        h.voice.deliver(stale)
        h.run(3)
        #expect(h.output.heard == samples(second))
    }

    @Test func skipAndSpeedWhilePausedStayPaused() {
        start(first, second, third)
        h.run(0.5)
        h.player.pause()
        h.output.clearHeard()
        h.player.forward("a")
        h.player.setRate(1.5)
        h.run(2)
        #expect(state == .paused)
        #expect(position == at(1))
        h.player.back("a")
        #expect(state == .paused)
        #expect(h.output.heard.isEmpty)
        h.player.resume("a")
        h.run(0.1)
        #expect(h.output.heard.first == samples(first)[0])
    }

    @Test func audioDeviceChangeCarriesOnFromTheSameSpot() throws {
        start(first, second)
        h.run(1.2)
        let before = try #require(position)
        h.output.clearHeard()
        h.output.onInterruption?()
        #expect(state == .reading)
        #expect(h.output.playing)
        #expect(position == before)
        h.run(6)
        #expect(h.output.heard == Array(samples(first)[before.offset...]) + samples(second))
    }

    @Test func audioDeviceChangeWhilePausedStaysPaused() {
        start(first)
        h.run(1)
        h.player.pause()
        let before = position
        h.output.onInterruption?()
        #expect(state == .paused)
        #expect(!h.output.playing)
        #expect(position == before)
    }

    @Test func aDeviceThatIsNotReadyIsRetried() {
        start(first)
        h.run(0.5)
        h.output.failsToPlay = true
        h.output.onInterruption?()
        h.run(0.2)
        h.output.failsToPlay = false
        h.run(3)
        #expect(h.errors.isEmpty)
        #expect(h.finished == ["a"])
    }

    @Test func aDeviceThatStaysUnavailablePausesAndReports() {
        start(first)
        h.run(0.5)
        h.output.failsToPlay = true
        h.output.onInterruption?()
        h.run(3)
        #expect(state == .paused)
        #expect(h.errors.count == 1)
    }

    /// Each text lasts 12 s.
    func longTexts(_ count: Int) -> [Segment] {
        (0..<count).map { index in
            let text = String(format: "%03d ", index) + String(repeating: "x", count: 116)
            return Segment(id: "\(index)", text: text, start: 0, end: 0)
        }
    }

    @Test func generationStaysWithinSixtySecondsOfAudio() {
        h.player.start(longTexts(15), for: "a")
        var most = 0.0, mostHeld = 0.0
        for _ in 0..<200 {
            h.run(1)
            most = max(most, h.player.bufferedAhead)
            mostHeld = max(mostHeld, h.player.bufferedTotal)
        }
        #expect(most > 40)
        #expect(most <= 60)
        #expect(mostHeld <= 84)
        #expect(h.voice.texts.count == 15)
        #expect(h.finished == ["a"])
    }

    @Test func runningOutOfAudioIsRecordedAsAGap() {
        start(first, second)
        h.voice.deliver()
        h.voice.silent = true
        h.run(3)
        h.voice.silent = false
        h.run(4)
        #expect(h.player.gaps.count == 1)
        #expect(abs((h.player.gaps.first ?? 0) - 1) < 0.1)
        #expect(h.finished == ["a"])
    }

    @Test func aVoiceThatProducesNothingIsReported() {
        h.voice.silent = true
        start(first)
        h.run(9)
        #expect(state == .idle)
        #expect(h.errors == ["The voice produced no audio"])
    }

    // MARK: Several owners

    @Test func startingAnotherOwnerPausesTheFirstWhereItWas() throws {
        start(first, second)
        h.run(1.3)
        let before = try #require(position)
        h.output.clearHeard()
        start(third, for: "b")
        #expect(state == .paused)
        #expect(h.player.playing == "b")
        h.run(3)
        #expect(h.output.heard == samples(third))
        #expect(h.finished == ["b"])
        #expect(position == before)
        h.output.clearHeard()
        h.player.resume("a")
        h.run(5)
        #expect(h.output.heard == Array(samples(first)[before.offset...]) + samples(second))
    }

    @Test func resumingAnOwnerPausesTheOneBeingHeard() throws {
        start(first)
        h.run(0.5)
        start(second, for: "b")
        h.run(0.5)
        let b = h.player.position(of: "b")
        h.output.clearHeard()
        h.player.resume("a")
        h.run(0.1)
        #expect(h.player.state(of: "b") == .paused)
        #expect(h.player.position(of: "b") == b)
        #expect(h.output.heard.first == samples(first)[500])
    }

    @Test func switchingDuringGenerationStillResumesAtTheSameSpot() throws {
        let long = String(repeating: "y", count: 100)
        h.voice.silent = true
        start(long)
        let request = try #require(h.voice.requests.first)
        // Half the sentence has been generated when the other owner takes over.
        request.onSamples(Array(samples(long)[0..<5000]))
        h.output.advance(2)
        h.player.tick()
        let before = try #require(position)
        #expect(before.offset > 0)
        h.voice.silent = false
        start(first, for: "b")
        h.run(3)
        h.output.clearHeard()
        h.player.resume("a")
        h.run(9)
        #expect(h.output.heard == Array(samples(long)[before.offset...]))
    }

    @Test func stoppingOneOwnerLeavesTheOtherPaused() {
        start(first)
        h.run(0.5)
        start(second, for: "b")
        h.run(0.5)
        h.player.stop("b")
        #expect(h.player.state(of: "b") == .idle)
        #expect(state == .paused)
        #expect(position == at(0, 500))
        #expect(h.player.playing == nil)
        #expect(h.output.released)
    }

    @Test func removingThePlayingOwnerSilencesIt() {
        start(first, second)
        h.run(0.5)
        h.player.stop("a")
        h.output.clearHeard()
        h.run(2)
        #expect(h.output.heard.isEmpty)
        #expect(h.player.playing == nil)
        #expect(!h.player.hasReadings)
        #expect(h.player.bufferedTotal == 0)
    }

    @Test func fivePausedReadingsKeepOnlyTheirCurrentSegment() {
        for owner in ["a", "b", "c", "d", "e"] {
            h.player.start(longTexts(10), for: owner)
            h.run(14)
        }
        h.player.pause()
        start(first, for: "f")
        // Five paused readings of one 12 s segment each, and the 2 s being heard.
        #expect(h.player.bufferedTotal <= 62)
        h.run(3)
        #expect(h.player.bufferedTotal <= 60)
        h.player.resume("c")
        h.run(10)
        #expect(h.player.position(of: "c")?.segment == 2)
    }

    @Test func skipOnAPausedOwnerDoesNotMoveTheOneBeingHeard() {
        start(first, second, third)
        h.run(0.5)
        start(first, second, third, for: "b")
        h.run(0.5)
        h.player.forward("a")
        h.player.forward("a")
        #expect(position == at(2))
        #expect(h.player.position(of: "b") == at(0, 500))
        #expect(h.player.playing == "b")
        h.player.forward("b")
        #expect(position == at(2))
        h.player.back("a")
        #expect(position == at(1))
        h.output.clearHeard()
        h.player.resume("a")
        h.run(0.1)
        #expect(h.output.heard.first == samples(second)[0])
    }

    @Test func replacingASegmentOfAPausedOwnerKeepsItsPosition() {
        start(first, second)
        h.run(0.5)
        start(third, for: "b")
        #expect(h.player.replace("1", with: [Segment(id: "1", text: "rewritten second.", start: 0, end: 0)], for: "a"))
        h.run(3)
        h.output.clearHeard()
        h.player.resume("a")
        h.run(5)
        #expect(h.output.heard == Array(samples(first)[500...]) + samples("rewritten second."))
    }
}
