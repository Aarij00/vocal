import AppKit
import Testing
@testable import VocalCore
@testable import vocal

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

    @Test func eachOutcomeShowsASymbolOrTheSpeed() {
        let symbols: [Outcome] = [.reading, .paused, .stopped, .back, .forward, .nothingToRead, .settingUp]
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
}
