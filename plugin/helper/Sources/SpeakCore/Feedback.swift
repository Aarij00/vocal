/// What a shortcut did.
public enum Outcome: Equatable, Sendable {
    case reading, paused, stopped, back, forward, nothingToRead
    /// The speed now in use, which at a limit is the same as before.
    case speed(Float, faster: Bool)

    /// What the read key did, from the session's reading before and after it.
    /// Nil when nothing changed or the reading just ran out.
    public static func toggled(from before: Player.State, to after: Player.State) -> Outcome? {
        if after == .reading, before != .reading { return .reading }
        if after == .paused, before == .reading { return .paused }
        return nil
    }
}

/// What the on-screen label says about an outcome.
public struct LabelContent: Equatable, Sendable {
    /// The name of an SF Symbol.
    public let symbol: String
    public let text: String
    /// Set for a speed, whose text has to keep its width as it changes.
    public let isSpeed: Bool

    public init(_ outcome: Outcome) {
        var isSpeed = false
        switch outcome {
        case .reading: (symbol, text) = ("play.fill", "Reading")
        case .paused: (symbol, text) = ("pause.fill", "Paused")
        case .stopped: (symbol, text) = ("stop.fill", "Stopped")
        case .back: (symbol, text) = ("backward.fill", "Back")
        case .forward: (symbol, text) = ("forward.fill", "Forward")
        case .nothingToRead: (symbol, text) = ("speaker.slash.fill", "Nothing to read")
        case let .speed(rate, faster):
            // The symbols macOS uses for speaking rate.
            (symbol, text) = (faster ? "hare.fill" : "tortoise.fill", Self.speed(rate))
            isSpeed = true
        }
        self.isSpeed = isSpeed
    }

    /// "1×", "1.5×", "0.75×".
    public static func speed(_ rate: Float) -> String {
        let hundredths = Int((rate * 100).rounded())
        var digits = "\(hundredths / 100)"
        let rest = hundredths % 100
        if rest != 0 {
            digits += rest % 10 == 0 ? ".\(rest / 10)" : rest < 10 ? ".0\(rest)" : ".\(rest)"
        }
        return digits + "×"
    }
}
