/// What each shortcut does.
public enum Command: CaseIterable, Sendable {
    case toggle, stop, back, forward, slower, faster

    public var keys: String {
        switch self {
        case .toggle: "Option+R"
        case .stop: "Option+X"
        case .back: "Option+["
        case .forward: "Option+]"
        case .slower: "Option+-"
        case .faster: "Option+="
        }
    }

    public var title: String {
        switch self {
        case .toggle: "Read, pause, resume"
        case .stop: "Stop"
        case .back: "Back one sentence"
        case .forward: "Forward one sentence"
        case .slower: "Slower"
        case .faster: "Faster"
        }
    }
}

/// Registers system-wide shortcuts.
@MainActor
public protocol ShortcutRegistry: AnyObject {
    /// Returns nil on success, or why the system refused.
    func register(_ command: Command) -> String?
    func unregister(_ command: Command)
}

/// Which reading each shortcut acts on.
///
/// Option+R acts on the session in focus. The others act on the reading being
/// heard, or, when nothing is playing, on the focused session's paused reading.
@MainActor
public final class Controls {
    public static let speedStep: Float = 0.25

    private let player: Player
    private let shortcuts: ShortcutRegistry
    private let reply: (Player.Owner) -> [Segment]
    private let alert: () -> Void
    private let log: (String) -> Void
    private var registered: Set<Command> = []

    /// Called when a reading starts, pauses, resumes or goes away.
    public var onChange: (@MainActor () -> Void)?

    public init(
        player: Player,
        shortcuts: ShortcutRegistry,
        reply: @escaping (Player.Owner) -> [Segment],
        alert: @escaping () -> Void,
        log: @escaping (String) -> Void
    ) {
        self.player = player
        self.shortcuts = shortcuts
        self.reply = reply
        self.alert = alert
        self.log = log
        player.onChange = { [weak self] in
            self?.updateShortcuts()
            self?.onChange?()
        }
        player.onError = { [weak self] message in
            log(message)
            self?.alert()
        }
    }

    /// Registers the shortcut that is always active.
    public func activate() {
        register(.toggle)
    }

    public func handle(_ command: Command, focused: Player.Owner) {
        if command == .toggle {
            toggle(focused)
            return
        }
        guard let target = player.playing ?? (player.state(of: focused) == .paused ? focused : nil) else { return }
        switch command {
        case .toggle: break
        case .stop: player.stop(target)
        case .back: player.back(target)
        case .forward: player.forward(target)
        case .slower: changeSpeed(by: -Self.speedStep)
        case .faster: changeSpeed(by: Self.speedStep)
        }
    }

    private func toggle(_ owner: Player.Owner) {
        switch player.state(of: owner) {
        case .reading: player.pause()
        case .paused: player.resume(owner)
        case .idle:
            let segments = reply(owner)
            if segments.isEmpty {
                alert()
            } else {
                player.start(segments, for: owner)
            }
        }
    }

    private func changeSpeed(by step: Float) {
        player.setRate(player.rate + step)
        log("Speed \(player.rate)x")
    }

    /// The five other shortcuts are held while any reading exists.
    private func updateShortcuts() {
        let extras = Command.allCases.filter { $0 != .toggle }
        if player.hasReadings {
            for command in extras where !registered.contains(command) {
                register(command)
            }
        } else {
            for command in extras where registered.contains(command) {
                shortcuts.unregister(command)
                registered.remove(command)
            }
        }
    }

    private func register(_ command: Command) {
        if let reason = shortcuts.register(command) {
            log("Could not register \(command.keys) (\(command.title)): \(reason)")
        } else {
            registered.insert(command)
        }
    }
}
