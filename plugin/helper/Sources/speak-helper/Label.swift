import AppKit
import SpeakCore

/// A small floating label that says what a shortcut did, then fades away. It
/// never takes focus or clicks.
@MainActor
final class ShortcutLabel {
    static let fadeIn = 0.14
    static let hold = 1.1
    static let fadeOut = 0.35
    static let startScale = 0.92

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
        let size = view.show(content)
        if let screen = Self.workingScreen() {
            let origin = Self.origin(
                for: view.capsule, screen: screen.frame, visible: screen.visibleFrame,
                safeTop: screen.safeAreaInsets.top
            )
            panel.setFrame(NSRect(origin: origin, size: size), display: false)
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

/// The capsule, with room around it for its shadow.
final class LabelView: NSView {
    static let height: CGFloat = 40
    static let minimumWidth: CGFloat = 128
    static let padding: CGFloat = 18
    static let spacing: CGFloat = 7
    /// Room for either speed symbol, so that the number stays put.
    static let speedSymbolWidth: CGFloat = 24
    static let margin: CGFloat = 32

    static let font = NSFont.monospacedDigitSystemFont(ofSize: 14, weight: .medium)

    let display: DisplayOptions
    /// Where the capsule is inside this view.
    private(set) var capsule = NSRect.zero
    /// The symbol and the words, which the material holds.
    let inside = NSView()
    let symbol = NSImageView()
    let text = NSTextField(labelWithString: "")
    private let shadowView = ShadowView()
    private var background = NSView()

    init(display: DisplayOptions) {
        self.display = display
        super.init(frame: .zero)
        wantsLayer = true
        setAccessibilityHidden(true)
        symbol.contentTintColor = .labelColor
        symbol.imageScaling = .scaleNone
        text.font = Self.font
        text.textColor = .labelColor
        text.alignment = .center
        inside.addSubview(symbol)
        inside.addSubview(text)
        background = Self.background(holding: inside, height: Self.height, display: display)
        addSubview(shadowView)
        addSubview(background)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    /// Puts `content` in the capsule, and returns the size this view now needs.
    @discardableResult
    func show(_ content: LabelContent) -> NSSize {
        var textWidth: CGFloat = 0
        // Room for the widest speed, so that nothing moves as it changes.
        if content.isSpeed {
            text.stringValue = "0.00×"
            textWidth = text.intrinsicContentSize.width
        }
        text.stringValue = content.text
        let textSize = text.intrinsicContentSize
        textWidth = max(textWidth, textSize.width).rounded(.up)

        symbol.image = NSImage(systemSymbolName: content.symbol, accessibilityDescription: nil)?
            .withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 14, weight: .semibold))
        // Words sit right beside their symbol.
        let symbolWidth = content.isSpeed ? Self.speedSymbolWidth : (symbol.image?.size.width ?? 0).rounded(.up)

        let row = symbolWidth + Self.spacing + textWidth
        // An even width keeps the capsule on whole points when centered.
        let width = max(Self.minimumWidth, ((row + 2 * Self.padding) / 2).rounded(.up) * 2)
        capsule = NSRect(x: Self.margin, y: Self.margin, width: width, height: Self.height)
        let size = NSSize(width: width + 2 * Self.margin, height: Self.height + 2 * Self.margin)

        frame.size = size
        shadowView.frame = NSRect(origin: .zero, size: size)
        shadowView.needsDisplay = true
        background.frame = capsule
        inside.frame = NSRect(origin: .zero, size: capsule.size)
        let x = ((width - row) / 2).rounded()
        symbol.frame = NSRect(x: x, y: 0, width: symbolWidth, height: Self.height)
        text.frame = NSRect(
            x: x + symbolWidth + Self.spacing, y: ((Self.height - textSize.height) / 2).rounded(),
            width: textWidth, height: textSize.height
        )
        return size
    }

    /// The system's own material, or a solid fill when the user asks for less
    /// transparency or more contrast.
    private static func background(holding inside: NSView, height: CGFloat, display: DisplayOptions) -> NSView {
        let radius = height / 2
        let frame = NSRect(x: 0, y: 0, width: minimumWidth, height: height)
        if display.reduceTransparency || display.increaseContrast {
            let box = NSBox(frame: frame)
            box.boxType = .custom
            box.titlePosition = .noTitle
            box.contentViewMargins = .zero
            box.cornerRadius = radius
            box.fillColor = .windowBackgroundColor
            box.borderWidth = display.increaseContrast ? 1.5 : 0.5
            box.borderColor = display.increaseContrast ? .labelColor : .separatorColor
            box.contentView = inside
            return box
        }
        if #available(macOS 26.0, *) {
            let glass = NSGlassEffectView(frame: frame)
            glass.cornerRadius = radius
            glass.contentView = inside
            return glass
        }
        let effect = NSVisualEffectView(frame: frame)
        effect.material = .hudWindow
        effect.blendingMode = .behindWindow
        effect.state = .active
        effect.maskImage = capsuleMask(height: height)
        effect.addSubview(inside)
        return effect
    }

    private static func capsuleMask(height: CGFloat) -> NSImage {
        let radius = height / 2
        let image = NSImage(size: NSSize(width: height + 1, height: height), flipped: false) { rect in
            NSColor.black.setFill()
            NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius).fill()
            return true
        }
        image.capInsets = NSEdgeInsets(top: 0, left: radius, bottom: 0, right: radius)
        image.resizingMode = .stretch
        return image
    }

    /// Scales up from slightly small, around the middle of the capsule.
    func grow() {
        let scale = ShortcutLabel.startScale
        let small = CATransform3DScale(
            CATransform3DMakeTranslation(capsule.midX * (1 - scale), capsule.midY * (1 - scale), 0),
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

/// A soft shadow around the capsule, drawn only outside it so that it does not
/// darken the material.
private final class ShadowView: NSView {
    override func draw(_ dirtyRect: NSRect) {
        let inner = bounds.insetBy(dx: LabelView.margin, dy: LabelView.margin)
        let path = NSBezierPath(roundedRect: inner, xRadius: inner.height / 2, yRadius: inner.height / 2)
        let outside = NSBezierPath(rect: bounds)
        outside.append(path)
        outside.windingRule = .evenOdd
        outside.addClip()
        let shadow = NSShadow()
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.18)
        shadow.shadowBlurRadius = 16
        shadow.shadowOffset = NSSize(width: 0, height: -5)
        shadow.set()
        NSColor.black.setFill()
        path.fill()
    }
}
