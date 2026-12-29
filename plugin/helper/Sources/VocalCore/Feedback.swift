/// What a shortcut did.
public enum Outcome: Equatable, Sendable {
    case reading, paused, stopped, back, forward, nothingToRead
    /// Nothing is read yet: the voice is still being installed.
    case settingUp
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

/// What the on-screen label shows for an outcome: a symbol, or a speed.
public enum LabelContent: Equatable, Sendable {
    /// The name of an SF Symbol.
    case symbol(String)
    case text(String)

    public init(_ outcome: Outcome) {
        switch outcome {
        case .reading: self = .symbol("play.fill")
        case .paused: self = .symbol("pause.fill")
        case .stopped: self = .symbol("stop.fill")
        case .back: self = .symbol("backward.fill")
        case .forward: self = .symbol("forward.fill")
        case .nothingToRead: self = .symbol("text.badge.xmark")
        case .settingUp: self = .symbol("arrow.down.circle")
        case let .speed(rate, faster): self = .text(Self.speed(rate, faster: faster))
        }
    }

    /// "1×", "1.5×", "0.75×". `faster` says which way the speed just went, for
    /// a sign in front if one is wanted.
    public static func speed(_ rate: Float, faster: Bool) -> String {
        let hundredths = Int((rate * 100).rounded())
        var digits = "\(hundredths / 100)"
        let rest = hundredths % 100
        if rest != 0 {
            digits += rest % 10 == 0 ? ".\(rest / 10)" : rest < 10 ? ".0\(rest)" : ".\(rest)"
        }
        return digits + "×"
    }
}
