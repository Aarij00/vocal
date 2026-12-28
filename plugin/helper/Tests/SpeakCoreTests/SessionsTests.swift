import Testing
@testable import SpeakCore

@MainActor
final class Clock {
    var time = 100.0
}

@MainActor
@Suite struct SessionsTests {
    let h = Harness()
    let clock = Clock()
    let registry = FakeRegistry()
    let sessions: Sessions
    let controls: Controls

    init() {
        let clock = clock
        let sessions = Sessions(player: h.player, grace: 5, now: { clock.time })
        self.sessions = sessions
        controls = Controls(
            player: h.player, shortcuts: registry,
            reply: { sessions.segmentsToRead($0) }, alert: {}, log: { _ in },
            unfocused: { sessions.unfocused }
        )
        controls.activate()
    }

    func open(_ id: String, _ text: String? = nil, at: Double = 0) {
        sessions.add(id)
        sessions.connectionOpened(id)
        if let text { sessions.setReply(Reply(id: "\(id)-1", finishedAt: at, segments: segments(text)), for: id) }
    }

    func press(_ command: Command = .toggle) {
        controls.handle(command, focused: sessions.focused)
    }

    func state(_ id: String) -> Player.State { h.player.state(of: id) }

    @Test func theSessionThatLastReportedFocusIsRead() {
        open("a", first)
        open("b", second)
        open("c", third)
        sessions.setFocus(true, at: 1, for: "a")
        sessions.setFocus(false, at: 2, for: "a")
        sessions.setFocus(true, at: 2, for: "b")
        press()
        #expect(state("b") == .reading)
        #expect(state("a") == .idle && state("c") == .idle)
    }

    @Test func withNoFocusTheReplyThatFinishedLastIsRead() {
        open("a", first, at: 50)
        open("b", second, at: 90)
        open("c", third, at: 70)
        press()
        #expect(state("b") == .reading)
    }

    @Test func withNoFocusTheReadingLastHeardIsPausedAndResumed() {
        open("a", first, at: 50)
        open("b", second, at: 90)
        sessions.setFocus(true, at: 1, for: "a")
        press()
        h.run(0.5)
        sessions.setFocus(false, at: 2, for: "a")
        press()
        #expect(state("a") == .paused)
        press()
        #expect(state("a") == .reading)
    }

    @Test func aStoppedReadingIsNoLongerTheOneLastHeard() {
        open("a", first, at: 50)
        open("b", second, at: 90)
        sessions.setFocus(true, at: 1, for: "a")
        press()
        sessions.setFocus(false, at: 2, for: "a")
        sessions.setFocus(true, at: 2, for: "b")
        press()
        press(.stop)
        sessions.setFocus(false, at: 3, for: "b")
        press()
        #expect(state("a") == .reading)
    }

    @Test func theLaterFocusReportWins() {
        open("a", first)
        open("b", second)
        sessions.setFocus(true, at: 10, for: "a")
        sessions.setFocus(true, at: 10.2, for: "b")
        #expect(sessions.focused == "b")
        sessions.setFocus(false, at: 10.4, for: "a")
        #expect(sessions.focused == "b")
        // A report that arrives out of order is older than what is known.
        sessions.setFocus(false, at: 9, for: "b")
        #expect(sessions.focused == "b")
    }

    @Test func sendingAMessageBringsASessionIntoFocus() {
        open("a", first)
        open("b", second)
        sessions.setFocus(true, at: 1, for: "a")
        sessions.userSent(at: 2, in: "b", discard: true)
        #expect(sessions.focused == "b")
    }

    @Test func aNewMessageDiscardsThePausedReadingOnly() {
        open("a", first)
        sessions.setFocus(true, at: 1, for: "a")
        press()
        sessions.userSent(at: 2, in: "a", discard: true)
        #expect(state("a") == .reading)
        press()
        sessions.userSent(at: 3, in: "a", discard: false)
        #expect(state("a") == .paused)
        sessions.userSent(at: 4, in: "a", discard: true)
        #expect(state("a") == .idle)
        #expect(sessions.reply(of: "a") != nil)
    }

    @Test func aNewReplyLeavesAReadingAsItIs() {
        open("a", first)
        sessions.setFocus(true, at: 1, for: "a")
        press()
        h.run(0.5)
        let position = h.player.position(of: "a")
        sessions.setReply(Reply(id: "a-2", finishedAt: 5, segments: segments(second)), for: "a")
        #expect(state("a") == .reading)
        #expect(h.player.position(of: "a") == position)
        h.run(5)
        #expect(h.voice.texts == [first])
        press()
        h.run(0.2)
        #expect(h.voice.texts == [first, second])
    }

    @Test func aSessionWithNoRequestOpenGoesAfterTheGraceTime() {
        open("a", first)
        sessions.setFocus(true, at: 1, for: "a")
        press()
        sessions.connectionClosed("a")
        clock.time += 4.9
        sessions.expire()
        // Renewed in time, so it is the same session.
        sessions.connectionOpened("a")
        clock.time += 60
        sessions.expire()
        #expect(state("a") == .reading)
        sessions.connectionClosed("a")
        clock.time += 5
        sessions.expire()
        #expect(sessions.isEmpty)
        #expect(state("a") == .idle)
        #expect(sessions.focused == nil)
    }

    @Test func aWaitingSegmentCanBeReplacedByItsReply() {
        open("a")
        sessions.setReply(Reply(id: "r1", finishedAt: 1, segments: segments(first, second)), for: "a")
        sessions.setFocus(true, at: 1, for: "a")
        var changed = segments(first, second)[1]
        changed.text = third
        press()
        h.run(0.2)
        sessions.setReply(Reply(id: "r2", finishedAt: 2, segments: segments(first, second)), for: "a")
        // Aimed at the reply being read, which is no longer the latest.
        #expect(sessions.replace("1", with: [changed], inReply: "r1", of: "a"))
        #expect(sessions.reply(of: "a")?.segments[1].text == second)
        h.run(6)
        #expect(h.voice.texts.contains(third))
    }

    @Test func aSegmentReplacedByTwoIsReplacedInTheReplyAndTheReading() {
        open("a")
        sessions.setReply(Reply(id: "r1", finishedAt: 1, segments: segments(first, second)), for: "a")
        sessions.setFocus(true, at: 1, for: "a")
        let two = [
            Segment(id: "1.0", text: third, start: 1, end: 2),
            Segment(id: "1.1", text: "and a fourth line.", start: 1, end: 2),
        ]
        press()
        h.run(0.2)
        #expect(sessions.replace("1", with: two, inReply: "r1", of: "a"))
        #expect(sessions.reply(of: "a")?.segments.map(\.id) == ["0", "1.0", "1.1"])
        #expect(!sessions.replace("1", with: two, inReply: "r1", of: "a"))
        h.run(10)
        #expect(h.output.heard.count == (first + third + "and a fourth line.").count * 100)
    }

    @Test func clearingTheConversationForgetsTheReply() {
        open("a", first)
        sessions.setFocus(true, at: 1, for: "a")
        press()
        press()
        sessions.forgetReply(of: "a")
        #expect(state("a") == .idle)
        press()
        #expect(state("a") == .idle)
    }
}
