/// What each shortcut does.
public enum Command: CaseIterable, Sendable {
    case toggle, stop, back, forward, slower, faster

    /// The shortcut used unless the settings give another. The only place the
    /// defaults are written.
    public var defaultKeys: String {
        switch self {
        case .toggle: "option+r"
        case .stop: "option+x"
        case .back: "option+["
        case .forward: "option+]"
        case .slower: "option+-"
        case .faster: "option+="
        }
    }

    public var defaultCombo: KeyCombo { KeyCombo(defaultKeys)! }

    /// The name of the setting that changes this shortcut.
    public var name: String {
        switch self {
        case .toggle: "toggle"
        case .stop: "stop"
        case .back: "back"
        case .forward: "forward"
        case .slower: "slower"
        case .faster: "faster"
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
    func register(_ command: Command, keys: KeyCombo) -> String?
    func unregister(_ command: Command)
}

/// Which reading each shortcut acts on.
///
/// The read key acts on the session in focus, or, with none in focus, on what
/// `unfocused` names. The others act on the reading being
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
    private let unfocused: () -> Player.Owner?
    /// The shortcut of each command.
    public private(set) var keys = Dictionary(uniqueKeysWithValues: Command.allCases.map { ($0, $0.defaultCombo) })

    /// Called when a reading starts, pauses, resumes or goes away.
    public var onChange: (@MainActor () -> Void)?

    public init(
        player: Player,
        shortcuts: ShortcutRegistry,
        reply: @escaping (Player.Owner) -> [Segment],
        alert: @escaping () -> Void,
        log: @escaping (String) -> Void,
        unfocused: @escaping () -> Player.Owner? = { nil }
    ) {
        self.unfocused = unfocused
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

    /// Changes the shortcuts. `settings` holds the text of each one the user
    /// set, by command name. Returns a sentence for every one that cannot be
    /// used; the rest work.
    public func setKeys(_ settings: [String: String]) -> [String] {
        var problems: [String] = []
        for command in registered { shortcuts.unregister(command) }
        registered = []
        var chosen: [Command: KeyCombo] = [:]
        for command in Command.allCases {
            let text = (settings[command.name] ?? "").trimmingCharacters(in: .whitespaces)
            var combo = command.defaultCombo
            if !text.isEmpty {
                if let parsed = KeyCombo(text) {
                    combo = parsed
                } else {
                    problems.append("\"\(text)\" is not a usable shortcut for \(command.title), so \(combo) is used.")
                }
            }
            if let other = chosen.first(where: { $0.value == combo })?.key {
                problems.append("\(combo) is already used for \(other.title), so \(command.title) has no shortcut.")
                continue
            }
            chosen[command] = combo
        }
        keys = chosen
        // Try each one now, so that a refusal is known before the first reading.
        for command in Command.allCases {
            guard let combo = keys[command] else { continue }
            if let reason = shortcuts.register(command, keys: combo) {
                problems.append("macOS refused \(combo) for \(command.title): \(reason).")
                keys[command] = nil
            } else {
                shortcuts.unregister(command)
            }
        }
        activate()
        updateShortcuts()
        return problems
    }

    public func handle(_ command: Command, focused: Player.Owner?) {
        if command == .toggle {
            guard let owner = focused ?? unfocused() else {
                alert()
                return
            }
            toggle(owner)
            return
        }
        let paused = focused.flatMap { player.state(of: $0) == .paused ? $0 : nil }
        guard let target = player.playing ?? paused else { return }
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
        guard let combo = keys[command], !registered.contains(command) else { return }
        if let reason = shortcuts.register(command, keys: combo) {
            log("Could not register \(combo) (\(command.title)): \(reason)")
        } else {
            registered.insert(command)
        }
    }
}
