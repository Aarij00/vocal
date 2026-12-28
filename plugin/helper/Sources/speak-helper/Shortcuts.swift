import AppKit
import Carbon.HIToolbox
import SpeakCore

/// System-wide shortcuts through Carbon, which needs no Accessibility permission.
/// Key events only arrive while an application event loop is running.
@MainActor
final class Shortcuts: ShortcutRegistry {
    static let signature: OSType = 0x53504B48 // "SPKH"

    var onPress: ((Command) -> Void)?
    private var references: [Command: EventHotKeyRef] = [:]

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

    func register(_ command: Command) -> String? {
        let index = Command.allCases.firstIndex(of: command)!
        var reference: EventHotKeyRef?
        let status = RegisterEventHotKey(
            UInt32(Self.keyCode(command)), UInt32(optionKey),
            EventHotKeyID(signature: Self.signature, id: UInt32(index)),
            GetApplicationEventTarget(), 0, &reference
        )
        guard status == noErr, let reference else {
            return status == OSStatus(eventHotKeyExistsErr) ? "already in use" : "error \(status)"
        }
        references[command] = reference
        return nil
    }

    func unregister(_ command: Command) {
        if let reference = references.removeValue(forKey: command) {
            UnregisterEventHotKey(reference)
        }
    }

    static func keyCode(_ command: Command) -> Int {
        switch command {
        case .toggle: kVK_ANSI_R
        case .stop: kVK_ANSI_X
        case .back: kVK_ANSI_LeftBracket
        case .forward: kVK_ANSI_RightBracket
        case .slower: kVK_ANSI_Minus
        case .faster: kVK_ANSI_Equal
        }
    }
}
