import Testing
@testable import SpeakCore

/// A segment whose better words are still on their way.
@MainActor
@Suite struct RewriteWaitTests {
    let h = Harness()

    let plain = "the plain table text."
    let better = "the table says this."
    let more = "and then it says more."

    func samples(_ text: String) -> [Float] { h.voice.samples(for: text) }
    func piece(_ id: String, _ text: String, pending: Bool = false) -> Segment {
        Segment(id: id, text: text, start: 0, end: 1, pending: pending)
    }
    /// Segment 1 is pending.
    func start(_ owner: String = "a") {
        h.player.start([piece("0", first), piece("1", plain, pending: true), piece("2", third)], for: owner)
    }
    var position: Player.Position? { h.player.position(of: "a") }
    var state: Player.State { h.player.state(of: "a") }
    func at(_ segment: Int, _ offset: Int = 0) -> Player.Position { .init(segment: segment, offset: offset) }

    @Test func aRewriteThatArrivesBeforeTheSegmentIsSpokenInstead() {
        start()
        h.run(0.5)
        #expect(h.player.replace("1", with: [piece("1.0", better), piece("1.1", more)], for: "a"))
        h.run(9)
        #expect(h.output.heard == samples(first) + samples(better) + samples(more) + samples(third))
        #expect(!h.voice.texts.contains(plain))
        #expect(h.player.gaps.isEmpty)
        #expect(h.finished == ["a"])
    }

    @Test func playbackWaitsInSilenceAndARewriteStartsAtOnce() {
        start()
        h.run(3.5)
        #expect(position == at(1))
        #expect(state == .reading)
        h.output.clearHeard()
        #expect(h.player.replace("1", with: [piece("1.0", better)], for: "a"))
        h.run(0.2)
        #expect(h.output.heard.first == samples(better)[0])
        h.run(5)
        #expect(h.output.heard == samples(better) + samples(third))
        #expect(h.player.gaps.isEmpty)
    }

    @Test func afterThreeSecondsTheOriginalIsReadAndALateRewriteIgnored() {
        start()
        // The first segment lasts 2 s.
        h.run(4.9)
        #expect(position == at(1))
        #expect(!h.voice.texts.contains(plain))
        h.output.clearHeard()
        h.run(0.3)
        #expect(h.voice.texts.contains(plain))
        #expect(h.output.heard.first == samples(plain)[0])
        #expect(!h.player.replace("1", with: [piece("1.0", better)], for: "a"))
        h.run(5)
        #expect(!h.voice.texts.contains(better))
        #expect(h.output.heard == samples(plain) + samples(third))
        #expect(h.player.gaps.isEmpty)
        #expect(h.errors.isEmpty)
    }

    @Test func pausingDuringAWaitKeepsThePlaceAndWaitsAgain() {
        start()
        h.run(4)
        h.player.pause()
        h.run(10)
        #expect(state == .paused)
        #expect(position == at(1))
        #expect(!h.voice.texts.contains(plain))
        h.player.resume("a")
        h.run(2.5)
        #expect(!h.voice.texts.contains(plain))
        h.run(1)
        #expect(h.voice.texts.contains(plain))
    }

    @Test func forwardLeavesAPendingSegmentAtOnce() {
        start()
        h.run(3)
        h.output.clearHeard()
        h.player.forward("a")
        h.run(0.2)
        #expect(position?.segment == 2)
        #expect(h.output.heard.first == samples(third)[0])
    }

    @Test func aRunThatHasStartedIsLeftAlone() {
        h.player.start([piece("0", first), piece("1", second), piece("2", third)], for: "a")
        h.run(2.5)
        h.player.back("a")
        h.player.back("a")
        // The second has been heard, although the reading is before it again.
        #expect(!h.player.replace("1", through: "2", with: [piece("1.0", better)], for: "a"))
        #expect(!h.player.replace("0", through: "1", with: [piece("0.0", better)], for: "a"))
        #expect(!h.player.replace("2", through: "1", with: [piece("1.0", better)], for: "a"))
        #expect(!h.player.replace("2", through: "9", with: [piece("1.0", better)], for: "a"))
        h.run(9)
        #expect(!h.voice.texts.contains(better))
    }

    /// A reading whose words are still arriving: one pending segment that knows
    /// what to read without them.
    func streamed(_ fallback: [Segment]) -> Segment {
        Segment(id: "p0", text: "", start: 0, end: 1, pending: true, fallback: fallback)
    }

    @Test func wordsArriveASentenceAtATimeThroughReplace() {
        h.player.start([streamed([piece("s0", plain)])], for: "a")
        h.run(1)
        let next = Segment(id: "p1", text: "", start: 0, end: 1, pending: true, fallback: [piece("s0", plain)])
        #expect(h.player.replace("p0", with: [piece("h0", first), next], for: "a"))
        // Past the first sentence, standing at the next pending segment.
        h.run(3)
        #expect(h.player.replace("p1", with: [piece("h1", second)], for: "a"))
        h.run(5)
        #expect(h.output.heard == samples(first) + samples(second))
        #expect(h.finished == ["a"])
        #expect(h.player.gaps.isEmpty)
    }

    @Test func aStallContinuesWithTheOriginalFromWhereTheWordsStopped() {
        let rest = [piece("s1", second), piece("s2", third)]
        h.player.start([streamed([])], for: "a")
        h.run(0.5)
        let next = Segment(id: "p1", text: "", start: 0, end: 1, pending: true, fallback: rest)
        #expect(h.player.replace("p0", with: [piece("h0", first), next], for: "a"))
        h.run(5.5)
        #expect(!h.player.replace("p1", with: [piece("h1", better)], for: "a"))
        h.run(6)
        #expect(h.output.heard == samples(first) + samples(second) + samples(third))
    }
}
