import Testing
@testable import VocalCore
@testable import vocal

@MainActor
@Suite struct KeyComboTests {
    @Test func readsTheWaysAShortcutIsWrittenAndRefusesTheRest() {
        #expect(KeyCombo("option+r")?.description == "Option+R")
        #expect(KeyCombo("Ctrl + Option + Space")?.description == "Ctrl+Option+Space")
        #expect(KeyCombo("f5")?.description == "F5")
        #expect(KeyCombo("cmd+shift+]")?.description == "Shift+Cmd+]")
        #expect(KeyCombo("alt+-") == KeyCombo("option+-"))
        #expect(KeyCombo("option+down")?.description == "Option+Down")
        // "<" and ">" are read with and without Shift; "," means just that.
        #expect(KeyCombo("option+<")?.description == "Option+<")
        #expect(KeyCombo("option+<")?.presses == [KeyCombo("option+,")!, KeyCombo("shift+option+,")!])
        #expect(KeyCombo("option+>")?.presses == [KeyCombo("option+.")!, KeyCombo("shift+option+.")!])
        #expect(KeyCombo("option+,")?.presses == [KeyCombo("option+,")!])
        for text in ["", "r", "shift+r", "space", "option+", "hyper+r", "option+rr", "option+f21", "option+r+x"] {
            #expect(KeyCombo(text) == nil, "\(text)")
        }
    }

    func controls(_ registry: FakeRegistry, _ harness: Harness) -> Controls {
        let controls = Controls(
            player: harness.player, shortcuts: registry, reply: { _ in segments(first) }, alert: {}, log: { _ in }
        )
        controls.activate()
        return controls
    }

    @Test func aBadKeyIsReportedByNameAndTheRestWork() {
        let registry = FakeRegistry()
        let harness = Harness()
        let controls = controls(registry, harness)
        let problems = controls.setKeys(["toggle": "f5", "stop": "banana", "back": "ctrl+option+b"])
        #expect(problems == ["\"banana\" is not a usable shortcut for Stop, so Option+X is used."])
        #expect(registry.active == [.toggle])
        #expect(registry.combos[.toggle] == "F5")
        controls.handle(.toggle, focused: "a")
        #expect(registry.active == Set(Command.allCases))
        #expect(registry.combos[.back] == "Ctrl+Option+B")
        #expect(registry.combos[.stop] == "Option+X")
    }

    @Test func oneShortcutCannotDoTwoThings() {
        let registry = FakeRegistry()
        let harness = Harness()
        let controls = controls(registry, harness)
        // Option+, is also one of the two ways to press Option+<, the default for Back.
        let problems = controls.setKeys(["stop": "option+r", "forward": "option+,"])
        #expect(problems == [
            "Option+R is already used for Read, pause, resume, so Stop has no shortcut.",
            "Option+, is already used for Back one sentence, so Forward one sentence has no shortcut.",
        ])
        #expect(controls.keys[.stop] == nil)
        #expect(registry.combos[.toggle] == "Option+R")
    }
}
