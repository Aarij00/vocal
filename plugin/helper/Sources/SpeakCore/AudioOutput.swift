/// Plays queued mono samples and reports how far it has got.
@MainActor
public protocol AudioOutput: AnyObject {
    /// Playback speed. 2 plays twice as fast without changing the pitch.
    var rate: Float { get set }

    /// Samples of the queue heard since the last `flush()`, counted at the
    /// samples' own rate, so it does not depend on `rate`. It stands still while
    /// paused and keeps moving while the queue is empty.
    var position: Int { get }

    /// Samples taken from the queue since the last `flush()`. Ahead of
    /// `position` by whatever the output holds, and where samples queued on an
    /// empty queue start.
    var taken: Int { get }

    /// Queues samples after those already queued. `consumed` is called when the
    /// output has taken them.
    func schedule(_ samples: [Float], consumed: @escaping @MainActor () -> Void)

    func play() throws
    /// Stops the clock and keeps the queue.
    func pause()
    /// Empties the queue and sets `position` back to zero.
    func flush()
    /// Lets go of the audio device until the next `play()`.
    func release()

    /// Called when the audio device changed and the queue has to be rebuilt.
    var onInterruption: (@MainActor () -> Void)? { get set }
}
