import AppKit
import Testing
@testable import SpeakCore
@testable import speak_helper

@MainActor
@Suite struct LabelOutcomeTests {
    let h = Harness()
    let registry = FakeRegistry()

    final class Record {
        var outcomes: [Outcome] = []
        var alerts = 0
    }
    let record = Record()

    func controls() -> Controls {
        let record = record
        let controls = Controls(
            player: h.player,
            shortcuts: registry,
            reply: { $0 == "a" ? segments(first, second) : [] },
            alert: { record.alerts += 1 },
            log: { _ in }
        )
        controls.onOutcome = { record.outcomes.append($0) }
        controls.activate()
        return controls
    }

    @Test func theReadKeyReportsTheStateItLeft() {
        let controls = controls()
        controls.handle(.toggle, focused: "a")
        h.run(0.5)
        controls.handle(.toggle, focused: "a")
        controls.handle(.toggle, focused: "a")
        #expect(record.outcomes == [.reading, .paused, .reading])
    }

    @Test func theOtherShortcutsReportWhatTheyDid() {
        let controls = controls()
        controls.handle(.toggle, focused: "a")
        controls.handle(.forward, focused: "a")
        controls.handle(.back, focused: "a")
        controls.handle(.faster, focused: "a")
        controls.handle(.faster, focused: "a")
        controls.handle(.slower, focused: "a")
        controls.handle(.stop, focused: "a")
        #expect(record.outcomes == [
            .reading, .forward, .back, .speed(1.25, faster: true), .speed(1.5, faster: true),
            .speed(1.25, faster: false), .stopped,
        ])
    }

    @Test func aSpeedAtItsLimitIsStillReported() {
        let controls = controls()
        controls.handle(.toggle, focused: "a")
        for _ in 0..<12 { controls.handle(.faster, focused: "a") }
        #expect(record.outcomes.suffix(3) == Array(repeating: .speed(3, faster: true), count: 3)[...])
        for _ in 0..<12 { controls.handle(.slower, focused: "a") }
        #expect(record.outcomes.last == .speed(0.5, faster: false))
    }

    @Test func aShortcutThatDoesNothingReportsNothing() {
        let controls = controls()
        for command in Command.allCases where command != .toggle { controls.handle(command, focused: "a") }
        #expect(record.outcomes.isEmpty)
    }

    @Test func nothingToReadIsReportedWhereTheSoundPlays() {
        let controls = controls()
        controls.handle(.toggle, focused: "empty")
        controls.handle(.toggle, focused: nil)
        #expect(record.outcomes == [.nothingToRead, .nothingToRead])
        #expect(record.alerts == 2)
    }

    @Test func aResumeThatFailsDoesNotClaimToBeReading() {
        let controls = controls()
        controls.handle(.toggle, focused: "a")
        h.run(0.5)
        controls.handle(.toggle, focused: "a")
        h.output.failsToPlay = true
        controls.handle(.toggle, focused: "a")
        #expect(record.outcomes == [.reading, .paused])
        #expect(record.alerts == 1)
    }

    @Test func eachOutcomeHasItsWordsAndASymbolTheSystemHas() {
        let cases: [(Outcome, String)] = [
            (.reading, "Reading"), (.paused, "Paused"), (.stopped, "Stopped"), (.back, "Back"),
            (.forward, "Forward"), (.nothingToRead, "Nothing to read"),
            (.speed(1.5, faster: true), "1.5×"), (.speed(0.75, faster: false), "0.75×"),
        ]
        for (outcome, words) in cases {
            let content = LabelContent(outcome)
            #expect(content.text == words)
            #expect(NSImage(systemSymbolName: content.symbol, accessibilityDescription: nil) != nil)
        }
        #expect([0.5, 1, 1.25, 2, 3].map { LabelContent.speed($0) } == ["0.5×", "1×", "1.25×", "2×", "3×"])
    }
}

/// Nothing here is put on screen.
@MainActor
@Suite struct ShortcutLabelTests {
    func view(of label: ShortcutLabel) -> LabelView? { label.panel?.contentView as? LabelView }

    @Test func nothingExistsUntilTheFirstPress() {
        let label = ShortcutLabel(onScreen: false)
        #expect(label.panel == nil)
        #expect(!label.isShown)
    }

    @Test func thePanelNeverTakesFocusOrClicks() throws {
        let label = ShortcutLabel(onScreen: false)
        label.show(LabelContent(.reading))
        let panel = try #require(label.panel)
        #expect(!panel.canBecomeKey)
        #expect(!panel.canBecomeMain)
        #expect(panel.styleMask.contains(.nonactivatingPanel))
        #expect(panel.ignoresMouseEvents)
        #expect(!panel.hidesOnDeactivate)
        #expect(panel.level == .statusBar)
        #expect(panel.collectionBehavior == [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle])
        #expect(panel.isExcludedFromWindowsMenu)
        #expect(!panel.isAccessibilityElement())
        #expect(view(of: label)?.isAccessibilityHidden() == true)
        #expect(!panel.isVisible)
    }

    @Test func repeatedPressesUpdateTheSameLabel() throws {
        let label = ShortcutLabel(onScreen: false)
        label.show(LabelContent(.reading))
        let panel = try #require(label.panel)
        let shown = try #require(view(of: label))
        label.show(LabelContent(.paused))
        #expect(label.panel === panel)
        #expect(view(of: label) === shown)
        #expect(shown.text.stringValue == "Paused")
    }

    @Test func aPressRestartsTheHoldAndThenItGoes() async throws {
        let label = ShortcutLabel(hold: 0.4, onScreen: false)
        label.show(LabelContent(.reading))
        try await Task.sleep(for: .seconds(0.25))
        label.show(LabelContent(.paused))
        try await Task.sleep(for: .seconds(0.25))
        // Past the first press's hold, inside the second's.
        #expect(label.isShown)
        try await Task.sleep(for: .seconds(0.5))
        #expect(!label.isShown)
    }

    @Test func theCapsuleAndSymbolHoldStillAsTheSpeedChanges() {
        let view = LabelView(display: DisplayOptions())
        let places = [0.5, 0.75, 1, 1.25, 2.5, 3].map { (rate: Float) -> [NSRect] in
            view.show(LabelContent(.speed(rate, faster: true)))
            return [view.capsule, view.symbol.frame, view.text.frame]
        }
        #expect(places.allSatisfy { $0 == places[0] })
        view.show(LabelContent(.speed(0.5, faster: false)))
        #expect(view.capsule == places[0][0])
    }

    @Test func theWordsFitInTheCapsule() {
        let view = LabelView(display: DisplayOptions())
        view.show(LabelContent(.nothingToRead))
        #expect(view.text.frame.width >= view.text.intrinsicContentSize.width)
        #expect(view.text.frame.maxX <= view.capsule.width - LabelView.padding)
        #expect(view.capsule.width > LabelView.minimumWidth)
    }

    @Test func itSitsAtTheTopCenterBelowTheMenuBarOrNotch() {
        let capsule = NSRect(x: 32, y: 32, width: 128, height: 40)
        let screen = NSRect(x: 100, y: 0, width: 1400, height: 900)
        let menuBar = ShortcutLabel.origin(
            for: capsule, screen: screen, visible: NSRect(x: 100, y: 0, width: 1400, height: 875), safeTop: 0
        )
        #expect(menuBar.x + capsule.midX == screen.midX)
        #expect(menuBar.y + capsule.maxY == 875 - ShortcutLabel.gap)
        // A fullscreen app has no menu bar, but the notch is still there.
        let notch = ShortcutLabel.origin(for: capsule, screen: screen, visible: screen, safeTop: 32)
        #expect(notch.y + capsule.maxY == 900 - 32 - ShortcutLabel.gap)
    }
}
