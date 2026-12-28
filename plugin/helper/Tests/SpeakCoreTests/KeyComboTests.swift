import Testing
@testable import SpeakCore
@testable import speak_helper

@MainActor
@Suite struct KeyComboTests {
    @Test func acceptsTheWaysAShortcutIsWritten() {
        #expect(KeyCombo("option+r")?.description == "Option+R")
        #expect(KeyCombo("Ctrl + Option + Space")?.description == "Ctrl+Option+Space")
        #expect(KeyCombo("f5")?.description == "F5")
        #expect(KeyCombo("cmd+shift+]")?.description == "Shift+Cmd+]")
        #expect(KeyCombo("alt+-") == KeyCombo("option+-"))
    }

    @Test func refusesWhatIsNotAShortcut() {
        for text in ["", "r", "shift+r", "space", "option+", "hyper+r", "option+rr", "option+f21", "option+r+x"] {
            #expect(KeyCombo(text) == nil, "\(text)")
        }
    }

    @Test func everyKeyNameHasAKeyCode() {
        for name in Shortcuts.keyCodes.keys {
            #expect(KeyCombo("option+" + name)?.key == name)
        }
    }

    @Test func theDefaultsParse() {
        #expect(Command.allCases.map(\.defaultCombo.description) == [
            "Option+R", "Option+X", "Option+[", "Option+]", "Option+-", "Option+=",
        ])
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

    @Test func aRefusedKeyIsReportedAndTheRestWork() {
        let registry = FakeRegistry()
        let harness = Harness()
        let controls = controls(registry, harness)
        registry.refused = [.forward]
        let problems = controls.setKeys([:])
        #expect(problems == ["macOS refused Option+] for Forward one sentence: already in use."])
        controls.handle(.toggle, focused: "a")
        #expect(registry.active == Set(Command.allCases).subtracting([.forward]))
    }

    @Test func oneShortcutCannotDoTwoThings() {
        let registry = FakeRegistry()
        let harness = Harness()
        let controls = controls(registry, harness)
        let problems = controls.setKeys(["stop": "option+r"])
        #expect(problems == ["Option+R is already used for Read, pause, resume, so Stop has no shortcut."])
        #expect(controls.keys[.stop] == nil)
        #expect(registry.combos[.toggle] == "Option+R")
    }

    @Test func changingKeysDuringAReadingSwapsThem() {
        let registry = FakeRegistry()
        let harness = Harness()
        let controls = controls(registry, harness)
        controls.handle(.toggle, focused: "a")
        #expect(controls.setKeys(["stop": "f9"]).isEmpty)
        #expect(registry.active == Set(Command.allCases))
        #expect(registry.combos[.stop] == "F9")
    }

    @Test func aVoiceThatDoesNotExistIsRefused() {
        let voice = MacVoice()
        #expect(!voice.select("No Such Voice"))
        #expect(voice.select("Samantha"))
        #expect(voice.voiceName == "Samantha")
        #expect(voice.select(""))
    }
}
