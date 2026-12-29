/// A shortcut as written in the settings, such as "option+r", "option+<" or "f5".
public struct KeyCombo: Equatable, Hashable, Sendable, CustomStringConvertible {
    public enum Modifier: String, CaseIterable, Sendable {
        case control = "Ctrl", option = "Option", shift = "Shift", command = "Cmd"
    }

    public var modifiers: Set<Modifier>
    /// The key's name in lower case, such as "r", "[", "space" or "f5".
    public var key: String

    private static let modifierNames: [String: Modifier] = [
        "ctrl": .control, "control": .control, "option": .option, "opt": .option, "alt": .option,
        "shift": .shift, "cmd": .command, "command": .command,
    ]

    private static let namedKeys: Set<String> = [
        "space", "return", "tab", "escape", "delete", "left", "right", "up", "down",
        "home", "end", "pageup", "pagedown",
    ]
    private static let aliases = ["enter": "return", "esc": "escape", "backspace": "delete"]
    private static let characters: Set<Character> = Set("abcdefghijklmnopqrstuvwxyz0123456789[]-=;',./\\`<>")
    private static let functionKeys = Set((1...20).map { "f\($0)" })

    /// Nil for text that names no shortcut. A key other than F1 to F20 needs
    /// Ctrl, Option or Cmd, because on its own it would be taken from typing.
    public init?(_ text: String) {
        var parts = text.lowercased()
            .split(separator: "+", omittingEmptySubsequences: false)
            .map { $0.trimmingCharacters(in: .whitespaces) }
        guard let last = parts.popLast() else { return nil }
        let name = Self.aliases[last] ?? last
        let isFunctionKey = Self.functionKeys.contains(name)
        guard isFunctionKey || Self.namedKeys.contains(name)
                || (name.count == 1 && Self.characters.contains(name.first!))
        else { return nil }
        var found: Set<Modifier> = []
        for part in parts {
            guard let modifier = Self.modifierNames[part] else { return nil }
            found.insert(modifier)
        }
        guard isFunctionKey || !found.subtracting([.shift]).isEmpty else { return nil }
        modifiers = found
        key = name
    }

    /// The keys that press it. "<" and ">" are on the comma and period keys, and
    /// people type them both with and without Shift.
    public var presses: Set<KeyCombo> {
        guard let plain = ["<": ",", ">": "."][key] else { return [self] }
        var unshifted = self
        unshifted.key = plain
        var shifted = unshifted
        shifted.modifiers.insert(.shift)
        return [unshifted, shifted]
    }

    public var description: String {
        let names = Modifier.allCases.filter(modifiers.contains).map(\.rawValue)
        return (names + [key.count == 1 ? key.uppercased() : key.capitalized]).joined(separator: "+")
    }
}
