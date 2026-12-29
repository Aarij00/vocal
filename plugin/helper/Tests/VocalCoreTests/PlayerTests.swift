import Testing
@testable import VocalCore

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

    @Test func whatAStandInVoiceMadeAheadIsMadeAgainOnceTheOtherIsBack() {
        start(first, second, third)
        h.run(0.5)
        #expect(h.voice.texts == [first, second, third])
        h.voice.name = "back"
        h.player.remake(notBy: "back")
        h.run(8)
        // The sentence being heard is left as it is.
        #expect(h.voice.texts == [first, second, third, second, third])
        #expect(h.output.heard == samples(first) + samples(second) + samples(third))
        #expect(h.finished == ["a"])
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
        h.player.setRate(9)
        #expect(h.player.rate == 3)
        h.player.setRate(0.1)
        #expect(h.player.rate == 0.5)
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

    @Test func replacingASegmentAlreadyQueuedRebuildsTheQueue() {
        start(first, second)
        h.run(1.5)
        // By now the start of the second is queued behind the first.
        #expect(h.player.replace("1", with: [Segment(id: "1", text: "rewritten second.", start: 0, end: 0)], for: "a"))
        h.run(5)
        #expect(h.output.heard == samples(first) + samples("rewritten second."))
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

    @Test func aDeviceThatStaysUnavailablePausesAndReports() {
        start(first)
        h.run(0.5)
        h.output.failsToPlay = true
        h.output.onInterruption?()
        h.run(3)
        #expect(state == .paused)
        #expect(h.errors.count == 1)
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
}
