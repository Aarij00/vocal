import AppKit
import Carbon.HIToolbox
import VocalCore

/// System-wide shortcuts through Carbon, which needs no Accessibility permission.
/// Key events only arrive while an application event loop is running.
@MainActor
final class Shortcuts: ShortcutRegistry {
    static let signature: OSType = 0x53504B48 // "SPKH"

    var onPress: ((Command) -> Void)?
    private var references: [Command: [EventHotKeyRef]] = [:]

    init() {
        var type = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(
            GetApplicationEventTarget(),
            { _, event, context in
                var id = EventHotKeyID()
                let status = GetEventParameter(
                    event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                    nil, MemoryLayout<EventHotKeyID>.size, nil, &id
                )
                guard status == noErr, id.signature == Shortcuts.signature, let context else {
                    return OSStatus(eventNotHandledErr)
                }
                let shortcuts = Unmanaged<Shortcuts>.fromOpaque(context).takeUnretainedValue()
                let index = Int(id.id)
                MainActor.assumeIsolated {
                    if Command.allCases.indices.contains(index) { shortcuts.onPress?(Command.allCases[index]) }
                }
                return noErr
            },
            1, &type, Unmanaged.passUnretained(self).toOpaque(), nil
        )
    }

    func register(_ command: Command, keys: KeyCombo) -> String? {
        let index = Command.allCases.firstIndex(of: command)!
        for press in keys.presses {
            guard let code = Self.keyCode(press.key) else { return "unknown key" }
            var reference: EventHotKeyRef?
            let status = RegisterEventHotKey(
                UInt32(code), Self.modifierFlags(press.modifiers),
                EventHotKeyID(signature: Self.signature, id: UInt32(index)),
                GetApplicationEventTarget(), 0, &reference
            )
            guard status == noErr, let reference else {
                unregister(command)
                return status == OSStatus(eventHotKeyExistsErr) ? "already in use" : "error \(status)"
            }
            references[command, default: []].append(reference)
        }
        return nil
    }

    func unregister(_ command: Command) {
        for reference in references.removeValue(forKey: command) ?? [] {
            UnregisterEventHotKey(reference)
        }
    }

    static func keyCode(_ key: String) -> Int? {
        keyCodes[key]
    }

    static func modifierFlags(_ modifiers: Set<KeyCombo.Modifier>) -> UInt32 {
        var flags = 0
        if modifiers.contains(.control) { flags |= controlKey }
        if modifiers.contains(.option) { flags |= optionKey }
        if modifiers.contains(.shift) { flags |= shiftKey }
        if modifiers.contains(.command) { flags |= cmdKey }
        return UInt32(flags)
    }

    static let keyCodes: [String: Int] = [
        "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E,
        "f": kVK_ANSI_F, "g": kVK_ANSI_G, "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J,
        "k": kVK_ANSI_K, "l": kVK_ANSI_L, "m": kVK_ANSI_M, "n": kVK_ANSI_N, "o": kVK_ANSI_O,
        "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R, "s": kVK_ANSI_S, "t": kVK_ANSI_T,
        "u": kVK_ANSI_U, "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X, "y": kVK_ANSI_Y,
        "z": kVK_ANSI_Z,
        "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3, "4": kVK_ANSI_4,
        "5": kVK_ANSI_5, "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
        "[": kVK_ANSI_LeftBracket, "]": kVK_ANSI_RightBracket, "-": kVK_ANSI_Minus,
        "=": kVK_ANSI_Equal, ";": kVK_ANSI_Semicolon, "'": kVK_ANSI_Quote, ",": kVK_ANSI_Comma,
        ".": kVK_ANSI_Period, "/": kVK_ANSI_Slash, "\\": kVK_ANSI_Backslash, "`": kVK_ANSI_Grave,
        "space": kVK_Space, "return": kVK_Return, "tab": kVK_Tab, "escape": kVK_Escape,
        "delete": kVK_Delete, "left": kVK_LeftArrow, "right": kVK_RightArrow, "up": kVK_UpArrow,
        "down": kVK_DownArrow, "home": kVK_Home, "end": kVK_End, "pageup": kVK_PageUp,
        "pagedown": kVK_PageDown,
        "f1": kVK_F1, "f2": kVK_F2, "f3": kVK_F3, "f4": kVK_F4, "f5": kVK_F5, "f6": kVK_F6,
        "f7": kVK_F7, "f8": kVK_F8, "f9": kVK_F9, "f10": kVK_F10, "f11": kVK_F11, "f12": kVK_F12,
        "f13": kVK_F13, "f14": kVK_F14, "f15": kVK_F15, "f16": kVK_F16, "f17": kVK_F17,
        "f18": kVK_F18, "f19": kVK_F19, "f20": kVK_F20,
    ]
}

/// Takes no keys from the system, for automated runs.
@MainActor
final class NoShortcuts: ShortcutRegistry {
    func register(_ command: Command, keys: KeyCombo) -> String? { nil }
    func unregister(_ command: Command) {}
}
