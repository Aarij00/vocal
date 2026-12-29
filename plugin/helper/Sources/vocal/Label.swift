import AppKit
import VocalCore

/// A small floating label that says what a shortcut did, then fades away. It
/// never takes focus or clicks.
@MainActor
final class ShortcutLabel {
    static let fadeIn = 0.14
    static let hold = 0.9
    static let fadeOut = 0.35
    static let startScale = 0.95

    /// Nil until the first press. Kept, hidden, between presses.
    private(set) var panel: LabelPanel?
    private(set) var isShown = false
    private var pendingHide: DispatchWorkItem?
    /// Raised by every press, so that an earlier fade cannot hide a later label.
    private var showing = 0
    private let holdTime: Double
    /// Off for tests, which check everything without putting it on screen.
    private let onScreen: Bool

    init(hold: Double = ShortcutLabel.hold, onScreen: Bool = true) {
        holdTime = hold
        self.onScreen = onScreen
    }

    func show(_ content: LabelContent) {
        let panel = self.panel ?? LabelPanel()
        self.panel = panel
        showing += 1
        pendingHide?.cancel()

        // The same view for as long as it is on screen, so that nothing flickers.
        let display = DisplayOptions.current
        let view = (panel.contentView as? LabelView).flatMap { $0.display == display ? $0 : nil }
            ?? LabelView(display: display)
        view.show(content)
        if let screen = Self.workingScreen() {
            let origin = Self.origin(
                for: LabelView.capsule, screen: screen.frame, visible: screen.visibleFrame,
                safeTop: screen.safeAreaInsets.top
            )
            panel.setFrame(NSRect(origin: origin, size: LabelView.size), display: false)
        }
        if panel.contentView !== view { panel.contentView = view }

        let appearing = !isShown
        isShown = true
        if onScreen {
            if appearing {
                panel.alphaValue = 0
                if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion { view.grow() }
            }
            panel.orderFrontRegardless()
            // Also brings back a label that was fading out.
            NSAnimationContext.runAnimationGroup { context in
                context.duration = Self.fadeIn
                context.timingFunction = CAMediaTimingFunction(name: .easeOut)
                panel.animator().alphaValue = 1
            }
        }

        let hide = DispatchWorkItem { [weak self] in
            MainActor.assumeIsolated { self?.hide() }
        }
        pendingHide = hide
        DispatchQueue.main.asyncAfter(deadline: .now() + holdTime, execute: hide)
    }

    private func hide() {
        pendingHide = nil
        guard let panel else { return }
        guard onScreen else {
            isShown = false
            return
        }
        let fading = showing
        NSAnimationContext.runAnimationGroup { context in
            context.duration = Self.fadeOut
            context.timingFunction = CAMediaTimingFunction(name: .easeIn)
            panel.animator().alphaValue = 0
        } completionHandler: { [weak self] in
            MainActor.assumeIsolated {
                guard let self, self.showing == fading else { return }
                self.isShown = false
                panel.orderOut(nil)
            }
        }
    }

    // MARK: Position

    /// The space between the menu bar or notch and the label.
    static let gap: CGFloat = 10

    /// Where the window goes so that the capsule in it sits at the top center,
    /// below the menu bar and the notch.
    static func origin(for capsule: NSRect, screen: NSRect, visible: NSRect, safeTop: CGFloat) -> NSPoint {
        let top = min(visible.maxY, screen.maxY - safeTop) - gap
        return NSPoint(
            x: (screen.midX - capsule.width / 2).rounded() - capsule.minX,
            y: top - capsule.maxY
        )
    }

    /// The screen showing the front window of the app in use, or else the one
    /// with the pointer.
    static func workingScreen() -> NSScreen? {
        if let front = frontWindow(), let primary = NSScreen.screens.first {
            // Window bounds count from the top of the primary screen.
            let frame = NSRect(x: front.minX, y: primary.frame.maxY - front.maxY, width: front.width, height: front.height)
            let area = { (screen: NSScreen) -> CGFloat in
                let shared = screen.frame.intersection(frame)
                return shared.isNull ? 0 : shared.width * shared.height
            }
            if let best = NSScreen.screens.max(by: { area($0) < area($1) }), area(best) > 0 { return best }
        }
        let pointer = NSEvent.mouseLocation
        return NSScreen.screens.first { NSMouseInRect(pointer, $0.frame, false) } ?? NSScreen.main
    }

    /// Reads only owners, layers and bounds, which need no permission. Window
    /// names would need Screen Recording, and are never read.
    private static func frontWindow() -> CGRect? {
        guard let app = NSWorkspace.shared.frontmostApplication,
              let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
                as? [[String: Any]]
        else { return nil }
        // Listed front to back.
        for window in windows
        where window[kCGWindowOwnerPID as String] as? pid_t == app.processIdentifier
            && window[kCGWindowLayer as String] as? Int == 0 {
            if let bounds = window[kCGWindowBounds as String] as? NSDictionary,
               let rect = CGRect(dictionaryRepresentation: bounds), rect.height > 50 {
                return rect
            }
        }
        return nil
    }
}

final class LabelPanel: NSPanel {
    init() {
        super.init(
            contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true
        )
        isFloatingPanel = true
        level = .statusBar
        // Every Space and over fullscreen apps, and left out of Mission Control
        // and window cycling.
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
        ignoresMouseEvents = true
        hidesOnDeactivate = false
        isExcludedFromWindowsMenu = true
        isOpaque = false
        backgroundColor = .clear
        // The view draws its own, which follows the capsule.
        hasShadow = false
        animationBehavior = .none
        isReleasedWhenClosed = false
        // Silent for VoiceOver, which would talk over the reading.
        setAccessibilityElement(false)
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

/// The accessibility display settings the label follows.
struct DisplayOptions: Equatable {
    var reduceTransparency = false
    var increaseContrast = false

    @MainActor static var current: DisplayOptions {
        DisplayOptions(
            reduceTransparency: NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency,
            increaseContrast: NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
        )
    }
}

/// The capsule, with room around it for its shadow. Every state is the same
/// size, so nothing moves between presses.
final class LabelView: NSView {
    /// Holds the widest speed, "0.75×".
    static let capsuleSize = NSSize(width: 60, height: 32)
    static let margin: CGFloat = 24
    /// Where the capsule is inside this view.
    static let capsule = NSRect(origin: NSPoint(x: margin, y: margin), size: capsuleSize)
    static let size = NSSize(width: capsuleSize.width + 2 * margin, height: capsuleSize.height + 2 * margin)

    static let symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 13, weight: .semibold)
    static let font = NSFont.monospacedDigitSystemFont(ofSize: 13, weight: .medium)

    let display: DisplayOptions
    /// The symbol or the speed, which the material holds.
    let inside = NSView(frame: NSRect(origin: .zero, size: LabelView.capsuleSize))
    let symbol = NSImageView()
    let text = NSTextField(labelWithString: "")

    init(display: DisplayOptions) {
        self.display = display
        super.init(frame: NSRect(origin: .zero, size: Self.size))
        wantsLayer = true
        setAccessibilityHidden(true)
        symbol.contentTintColor = .labelColor
        symbol.imageScaling = .scaleNone
        symbol.frame = inside.bounds
        text.font = Self.font
        text.textColor = .labelColor
        text.alignment = .center
        text.stringValue = "0"
        let line = text.intrinsicContentSize.height
        text.frame = NSRect(
            x: 0, y: ((Self.capsuleSize.height - line) / 2).rounded(), width: Self.capsuleSize.width, height: line
        )
        inside.addSubview(symbol)
        inside.addSubview(text)
        addSubview(ShadowView(frame: bounds))
        addSubview(Self.background(holding: inside, display: display))
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    func show(_ content: LabelContent) {
        var image: NSImage?
        var words = ""
        switch content {
        case let .symbol(name):
            image = NSImage(systemSymbolName: name, accessibilityDescription: nil)?
                .withSymbolConfiguration(Self.symbolConfiguration)
        case let .text(value):
            words = value
        }
        symbol.image = image
        symbol.isHidden = image == nil
        text.stringValue = words
        text.isHidden = words.isEmpty
    }

    /// The system's own material, or a solid fill when the user asks for less
    /// transparency or more contrast.
    private static func background(holding inside: NSView, display: DisplayOptions) -> NSView {
        let radius = capsuleSize.height / 2
        if display.reduceTransparency || display.increaseContrast {
            let solid = SolidCapsule(frame: capsule)
            solid.increaseContrast = display.increaseContrast
            solid.addSubview(inside)
            return solid
        }
        if #available(macOS 26.0, *) {
            let glass = NSGlassEffectView(frame: capsule)
            glass.cornerRadius = radius
            glass.contentView = inside
            return glass
        }
        let effect = NSVisualEffectView(frame: capsule)
        effect.material = .hudWindow
        effect.blendingMode = .behindWindow
        effect.state = .active
        // The capsule is one size, so the mask needs no stretching.
        effect.maskImage = NSImage(size: capsuleSize, flipped: false) { rect in
            NSColor.black.setFill()
            NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius).fill()
            return true
        }
        effect.addSubview(inside)
        return effect
    }

    /// Scales up from slightly small, around the middle of the capsule.
    func grow() {
        let scale = ShortcutLabel.startScale
        let small = CATransform3DScale(
            CATransform3DMakeTranslation(Self.capsule.midX * (1 - scale), Self.capsule.midY * (1 - scale), 0),
            scale, scale, 1
        )
        let animation = CABasicAnimation(keyPath: "transform")
        animation.fromValue = small
        animation.toValue = CATransform3DIdentity
        animation.duration = ShortcutLabel.fadeIn
        animation.timingFunction = CAMediaTimingFunction(name: .easeOut)
        layer?.add(animation, forKey: "grow")
    }
}

/// A capsule with round ends, pulled in by `inset` on every side.
private func capsulePath(_ rect: NSRect, inset: CGFloat = 0) -> NSBezierPath {
    let inner = rect.insetBy(dx: inset, dy: inset)
    return NSBezierPath(roundedRect: inner, xRadius: inner.height / 2, yRadius: inner.height / 2)
}

/// The opaque background. NSBox is not used: its border and fill round their
/// corners differently, which leaves specks of fill outside the border.
private final class SolidCapsule: NSView {
    var increaseContrast = false

    override func draw(_ dirtyRect: NSRect) {
        if increaseContrast {
            // The border color fills the whole shape and the background goes
            // inside it, so no background shows at the outer edge.
            NSColor.labelColor.withAlphaComponent(1).setFill()
            capsulePath(bounds).fill()
            NSColor.windowBackgroundColor.setFill()
            capsulePath(bounds, inset: 1.5).fill()
        } else {
            NSColor.windowBackgroundColor.setFill()
            capsulePath(bounds).fill()
            NSColor.separatorColor.setStroke()
            let border = capsulePath(bounds, inset: 0.25)
            border.lineWidth = 0.5
            border.stroke()
        }
    }
}

/// A faint shadow around the capsule, drawn only outside it so that it does not
/// darken the material.
private final class ShadowView: NSView {
    override func draw(_ dirtyRect: NSRect) {
        let path = capsulePath(LabelView.capsule)
        let outside = NSBezierPath(rect: bounds)
        outside.append(path)
        outside.windingRule = .evenOdd
        outside.addClip()
        let shadow = NSShadow()
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.12)
        shadow.shadowBlurRadius = 10
        shadow.shadowOffset = NSSize(width: 0, height: -3)
        shadow.set()
        NSColor.black.setFill()
        path.fill()
    }
}
