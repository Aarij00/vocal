import Carbon.HIToolbox
import Testing
@testable import SpeakCore
@testable import speak_helper

@MainActor
final class FakeRegistry: ShortcutRegistry {
    var active: Set<Command> = []
    var refused: Set<Command> = []

    var combos: [Command: String] = [:]

    func register(_ command: Command, keys: KeyCombo) -> String? {
        if refused.contains(command) { return "already in use" }
        combos[command] = keys.description
        active.insert(command)
        return nil
    }

    func unregister(_ command: Command) { active.remove(command) }
}

@MainActor
@Suite struct ControlsTests {
    let h = Harness()
    let registry = FakeRegistry()

    final class Record {
        var replies = ["a": segments(first, second), "b": segments(third)]
        var alerts = 0
        var log: [String] = []
    }
    let record = Record()

    func controls() -> Controls {
        let record = record
        let controls = Controls(
            player: h.player,
            shortcuts: registry,
            reply: { record.replies[$0] ?? [] },
            alert: { record.alerts += 1 },
            log: { record.log.append($0) }
        )
        controls.activate()
        return controls
    }

    func state(_ owner: String) -> Player.State { h.player.state(of: owner) }

    @Test func toggleStartsPausesAndResumes() {
        let controls = controls()
        controls.handle(.toggle, focused: "a")
        #expect(state("a") == .reading)
        h.run(0.5)
        controls.handle(.toggle, focused: "a")
        #expect(state("a") == .paused)
        controls.handle(.toggle, focused: "a")
        #expect(state("a") == .reading)
        h.run(5)
        #expect(state("a") == .idle)
    }

    @Test func toggleActsOnTheFocusedOwner() {
        let controls = controls()
        controls.handle(.toggle, focused: "a")
        h.run(0.5)
        controls.handle(.toggle, focused: "b")
        #expect(state("a") == .paused)
        #expect(state("b") == .reading)
        controls.handle(.toggle, focused: "a")
        #expect(state("a") == .reading)
        #expect(state("b") == .paused)
    }

    @Test func otherShortcutsActOnWhatIsBeingHeard() {
        let controls = controls()
        controls.handle(.toggle, focused: "b")
        controls.handle(.toggle, focused: "a")
        controls.handle(.forward, focused: "b")
        #expect(h.player.position(of: "a")?.segment == 1)
        controls.handle(.stop, focused: "b")
        #expect(state("a") == .idle)
        #expect(state("b") == .paused)
    }

    @Test func withNothingPlayingTheyActOnTheFocusedPausedReading() {
        let controls = controls()
        controls.handle(.toggle, focused: "a")
        controls.handle(.toggle, focused: "b")
        controls.handle(.toggle, focused: "b")
        controls.handle(.forward, focused: "a")
        #expect(h.player.position(of: "a")?.segment == 1)
        controls.handle(.stop, focused: "none")
        controls.handle(.faster, focused: "none")
        #expect(state("a") == .paused)
        #expect(state("b") == .paused)
        #expect(h.player.rate == 1)
        controls.handle(.stop, focused: "a")
        #expect(state("a") == .idle)
        #expect(state("b") == .paused)
    }

    @Test func anEmptyReplyDoesNotDisturbWhatIsPlaying() {
        let controls = controls()
        controls.handle(.toggle, focused: "a")
        controls.handle(.toggle, focused: "none")
        #expect(record.alerts == 1)
        #expect(state("a") == .reading)
    }

    @Test func extraShortcutsLastOnlyWhileThereIsAReading() {
        let controls = controls()
        #expect(registry.active == [.toggle])
        controls.handle(.toggle, focused: "a")
        #expect(registry.active == Set(Command.allCases))
        controls.handle(.toggle, focused: "a")
        #expect(registry.active == Set(Command.allCases))
        controls.handle(.stop, focused: "a")
        #expect(registry.active == [.toggle])
        controls.handle(.toggle, focused: "b")
        h.run(5)
        #expect(registry.active == [.toggle])
    }

    @Test func speedStepsByAQuarterAndStopsAtTheLimits() {
        let controls = controls()
        controls.handle(.toggle, focused: "a")
        controls.handle(.faster, focused: "a")
        #expect(h.player.rate == 1.25)
        for _ in 0..<20 { controls.handle(.faster, focused: "a") }
        #expect(h.player.rate == 3)
        for _ in 0..<20 { controls.handle(.slower, focused: "a") }
        #expect(h.player.rate == 0.5)
    }

    @Test func nothingToReadPlaysTheSoundAndStaysIdle() {
        controls().handle(.toggle, focused: "none")
        #expect(record.alerts == 1)
        #expect(!h.player.hasReadings)
        #expect(registry.active == [.toggle])
    }

    @Test func aRefusedShortcutIsReportedByName() {
        registry.refused = [.stop]
        let controls = controls()
        controls.handle(.toggle, focused: "a")
        #expect(record.log == ["Could not register Option+X (Stop): already in use"])
        controls.handle(.stop, focused: "a")
        #expect(registry.active == [.toggle])
    }

    @Test func aPlaybackFailurePlaysTheSound() {
        let controls = controls()
        h.voice.silent = true
        controls.handle(.toggle, focused: "a")
        h.run(9)
        #expect(record.alerts == 1)
        #expect(registry.active == [.toggle])
    }

    /// Hands the handler a hot key event made here. No key is pressed or registered.
    @Test func hotKeyEventsReachTheMatchingCommand() {
        let shortcuts = Shortcuts()
        var pressed: [Command] = []
        shortcuts.onPress = { pressed.append($0) }
        for index in Command.allCases.indices {
            var event: EventRef?
            CreateEvent(nil, OSType(kEventClassKeyboard), UInt32(kEventHotKeyPressed), 0, 0, &event)
            var id = EventHotKeyID(signature: Shortcuts.signature, id: UInt32(index))
            SetEventParameter(
                event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                MemoryLayout<EventHotKeyID>.size, &id
            )
            SendEventToEventTarget(event, GetApplicationEventTarget())
            ReleaseEvent(event)
        }
        #expect(pressed == Command.allCases)
        withExtendedLifetime(shortcuts) {}
    }
}

@Suite struct SentenceSplitterTests {
    @Test func splitsSentencesAndLinesWithMatchingPositions() {
        let text = "Done. I bumped it to v2.14.0 today.\n\n- First item\n- Second item\n"
        let result = SentenceSplitter.segments(in: text)
        #expect(result.map(\.text) == ["Done.", "I bumped it to v2.14.0 today.", "- First item", "- Second item"])
        for segment in result {
            let range = segment.start..<segment.end
            #expect(String(decoding: Array(text.utf16)[range], as: UTF16.self) == segment.text)
        }
    }

    @Test func anEmptyTextGivesNothing() {
        #expect(SentenceSplitter.segments(in: "  \n\n---\n").isEmpty)
    }
}
