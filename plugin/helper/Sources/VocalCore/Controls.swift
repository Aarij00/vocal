/// What each shortcut does.
public enum Command: CaseIterable, Sendable {
    case toggle, stop, back, forward, slower, faster

    public init?(name: String?) {
        guard let command = Self.allCases.first(where: { $0.name == name }) else { return nil }
        self = command
    }

    /// The shortcut used unless the settings give another. The only place the
    /// defaults are written.
    public var defaultKeys: String {
        switch self {
        case .toggle: "option+r"
        case .stop: "option+x"
        case .back: "option+<"
        case .forward: "option+>"
        case .slower: "option+down"
        case .faster: "option+up"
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
    private let ask: (Player.Owner) -> Bool
    private let log: (String) -> Void
    private let isSettingUp: () -> Bool
    private var registered: Set<Command> = []
    private let unfocused: () -> Player.Owner?
    /// The shortcut of each command.
    public private(set) var keys = Dictionary(uniqueKeysWithValues: Command.allCases.map { ($0, $0.defaultCombo) })

    /// Called when a reading starts, pauses, resumes or goes away, and when the
    /// speed changes.
    public var onChange: (@MainActor () -> Void)?

    /// Called once a shortcut has done its work, with what it did. Not called
    /// for one that did nothing.
    public var onOutcome: (@MainActor (Outcome) -> Void)?

    public init(
        player: Player,
        shortcuts: ShortcutRegistry,
        reply: @escaping (Player.Owner) -> [Segment],
        alert: @escaping () -> Void,
        log: @escaping (String) -> Void,
        unfocused: @escaping () -> Player.Owner? = { nil },
        ask: @escaping (Player.Owner) -> Bool = { _ in false },
        isSettingUp: @escaping () -> Bool = { false }
    ) {
        self.isSettingUp = isSettingUp
        self.ask = ask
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
            if let other = chosen.first(where: { !$0.value.presses.isDisjoint(with: combo.presses) })?.key {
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
        if let outcome = perform(command, focused: focused) { onOutcome?(outcome) }
    }

    /// A button in one session: what the shortcut does, but to that session's
    /// reading even while another one is heard.
    public func press(_ command: Command, in owner: Player.Owner) {
        if let outcome = perform(command, focused: owner, isButton: true) { onOutcome?(outcome) }
    }

    private func perform(_ command: Command, focused: Player.Owner?, isButton: Bool = false) -> Outcome? {
        if command == .toggle {
            // Nothing starts in a stand-in voice while the good one is on its way:
            // audio is made ahead, so it would stay after the good one arrived.
            if isSettingUp() { return .settingUp }
            guard let owner = focused ?? unfocused() else {
                alert()
                return .nothingToRead
            }
            return toggle(owner)
        }
        let own = focused.flatMap { owner in
            let state = player.state(of: owner)
            return state == .paused || (isButton && state == .reading) ? owner : nil
        }
        guard let target = isButton ? own : player.playing ?? own else { return nil }
        switch command {
        case .toggle: return nil
        case .stop:
            player.stop(target)
            return .stopped
        case .back:
            player.back(target)
            return .back
        case .forward:
            player.forward(target)
            return .forward
        case .slower:
            changeSpeed(by: -Self.speedStep)
            return .speed(player.rate, faster: false)
        case .faster:
            changeSpeed(by: Self.speedStep)
            return .speed(player.rate, faster: true)
        }
    }

    /// Reads `segments` for `owner` now, in place of whatever it was reading.
    public func play(_ segments: [Segment], for owner: Player.Owner) {
        if isSettingUp() {
            onOutcome?(.settingUp)
            return
        }
        guard !segments.isEmpty else { return nothingToRead() }
        player.start(segments, for: owner)
        if player.state(of: owner) == .reading { onOutcome?(.reading) }
    }

    /// Says that the read key found nothing, when that is only known later.
    public func nothingToRead() {
        alert()
        onOutcome?(.nothingToRead)
    }

    private func toggle(_ owner: Player.Owner) -> Outcome? {
        let before = player.state(of: owner)
        switch before {
        case .reading: player.pause()
        case .paused: player.resume(owner)
        case .idle:
            let segments = reply(owner)
            if segments.isEmpty {
                // Its session may still have one to give, which starts when it arrives.
                if ask(owner) { return nil }
                alert()
                return .nothingToRead
            }
            player.start(segments, for: owner)
        }
        return .toggled(from: before, to: player.state(of: owner))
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
