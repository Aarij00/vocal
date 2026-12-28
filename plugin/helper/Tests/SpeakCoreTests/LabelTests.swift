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

    @Test func eachOutcomeShowsASymbolOrTheSpeed() {
        let symbols: [Outcome] = [.reading, .paused, .stopped, .back, .forward, .nothingToRead]
        var names: Set<String> = []
        for outcome in symbols {
            guard case let .symbol(name) = LabelContent(outcome) else {
                Issue.record("\(outcome) shows words")
                continue
            }
            names.insert(name)
            #expect(NSImage(systemSymbolName: name, accessibilityDescription: nil) != nil)
        }
        #expect(names.count == symbols.count)
        #expect(LabelContent(.speed(1.5, faster: true)) == .text("1.5×"))
        #expect([0.5, 0.75, 1, 1.25, 3].map { LabelContent.speed($0, faster: false) }
            == ["0.5×", "0.75×", "1×", "1.25×", "3×"])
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
        #expect(shown.symbol.image != nil)
        label.show(LabelContent(.speed(1.25, faster: true)))
        #expect(shown.text.stringValue == "1.25×")
        #expect(!shown.text.isHidden)
        #expect(shown.symbol.isHidden)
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

    @Test func everyStateIsTheSameSizeAndTheWidestSpeedFits() {
        let view = LabelView(display: DisplayOptions())
        let outcomes: [Outcome] = [.reading, .back, .nothingToRead, .speed(0.75, faster: false), .speed(3, faster: true)]
        for outcome in outcomes {
            view.show(LabelContent(outcome))
            #expect(view.frame.size == LabelView.size)
            #expect(view.inside.frame.size == LabelView.capsuleSize)
            if let image = view.symbol.image { #expect(image.size.width <= LabelView.capsuleSize.width - 16) }
        }
        view.show(LabelContent(.speed(0.75, faster: false)))
        #expect(view.text.intrinsicContentSize.width <= LabelView.capsuleSize.width - 12)
    }

    @Test func itSitsAtTheTopCenterBelowTheMenuBarOrNotch() {
        let capsule = LabelView.capsule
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
