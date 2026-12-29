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
    /// For a pending segment: what is read, in its place, if the words do not
    /// come. Nil reads `text`, and an empty list reads nothing.
    public var fallback: [Segment]?

    public init(
        id: String, text: String, start: Int, end: Int, pending: Bool = false, fallback: [Segment]? = nil
    ) {
        self.id = id
        self.text = text
        self.start = start
        self.end = end
        self.pending = pending
        self.fallback = fallback
    }
}

extension [Segment] {
    /// Where the segment `id` is, or the run from it to `last`. Nil when either
    /// is missing or they are the wrong way round.
    func range(from id: String, through last: String?) -> Range<Int>? {
        guard let start = firstIndex(where: { $0.id == id }),
              let end = last.map({ last in firstIndex(where: { $0.id == last }) }) ?? start,
              end >= start
        else { return nil }
        return start..<end + 1
    }
}

/// The rate of all audio in the program: Kokoro's own.
public let voiceSampleRate: Double = 24_000

/// Turns text into mono audio samples.
@MainActor
public protocol Voice: AnyObject {
    var sampleRate: Double { get }
    /// The voice that made the latest samples.
    var name: String { get }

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
