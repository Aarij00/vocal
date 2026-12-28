/// One piece of a reply that is spoken as a unit.
public struct Segment: Equatable, Sendable {
    public var id: String
    /// The words to speak.
    public var text: String
    /// Start and end of this piece in the original reply, in UTF-16 units.
    public var start: Int
    public var end: Int
    /// Better words are on their way: `text` is what to read if they do not come.
    public var pending: Bool

    public init(id: String, text: String, start: Int, end: Int, pending: Bool = false) {
        self.id = id
        self.text = text
        self.start = start
        self.end = end
        self.pending = pending
    }
}

/// Turns text into mono audio samples.
@MainActor
public protocol Voice: AnyObject {
    var sampleRate: Double { get }

    /// Starting a synthesis ends any earlier one. `onSamples` is called as audio
    /// is produced, then `onFinish` once. A caller that has moved on must ignore
    /// callbacks from the earlier request.
    func synthesize(
        _ text: String,
        onSamples: @escaping @MainActor ([Float]) -> Void,
        onFinish: @escaping @MainActor () -> Void
    )

    func cancel()
}
