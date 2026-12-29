import Foundation

/// A voice that sounds better and can fail: not installed, slow, or broken.
@MainActor
public protocol NeuralVoice: AnyObject {
    var name: String { get }
    var isAvailable: Bool { get }

    /// Starting a synthesis ends any earlier one. `rest` is the part of `text`
    /// that the audio so far does not cover. `onEnd` is called once.
    func synthesize(
        _ text: String,
        onSamples: @escaping @MainActor (_ samples: [Float], _ rest: String) -> Void,
        onEnd: @escaping @MainActor (_ failed: Bool) -> Void
    )

    func cancel()
}

/// Speaks with the preferred voice, and with the backup for whatever it cannot
/// deliver. The backup only reads what has not been heard from the preferred one.
@MainActor
public final class FallbackVoice: Voice {
    /// The longest silence allowed from the preferred voice. Long enough for it
    /// to load, and well under the time after which the player gives up.
    public static let patience = 4.0

    public let sampleRate = voiceSampleRate
    public private(set) var name: String

    private let preferred: NeuralVoice
    private let backup: Voice
    private let patience: Double
    private var request = 0
    private var timer: DispatchWorkItem?
    private var usingBackup = false

    public init(preferred: NeuralVoice, backup: Voice, patience: Double = FallbackVoice.patience) {
        self.preferred = preferred
        self.backup = backup
        self.patience = patience
        name = backup.name
    }

    public func synthesize(
        _ text: String,
        onSamples: @escaping @MainActor ([Float]) -> Void,
        onFinish: @escaping @MainActor () -> Void
    ) {
        cancel()
        guard preferred.isAvailable else { return read(text, onSamples, onFinish) }
        let id = request
        var rest = text
        let giveUp: @MainActor () -> Void = { [weak self] in
            guard let self, request == id else { return }
            cancel()
            if rest.isEmpty { onFinish() } else { read(rest, onSamples, onFinish) }
        }
        wait(then: giveUp)
        preferred.synthesize(
            text,
            onSamples: { [weak self] samples, left in
                guard let self, request == id else { return }
                rest = left
                name = preferred.name
                wait(then: giveUp)
                onSamples(samples)
            },
            onEnd: { [weak self] failed in
                guard let self, request == id else { return }
                if failed { return giveUp() }
                timer?.cancel()
                onFinish()
            }
        )
    }

    public func cancel() {
        request += 1
        timer?.cancel()
        preferred.cancel()
        if usingBackup { backup.cancel() }
        usingBackup = false
    }

    private func wait(then giveUp: @escaping @MainActor () -> Void) {
        timer?.cancel()
        let work = DispatchWorkItem { MainActor.assumeIsolated { giveUp() } }
        timer = work
        DispatchQueue.main.asyncAfter(deadline: .now() + patience, execute: work)
    }

    private func read(
        _ text: String,
        _ onSamples: @escaping @MainActor ([Float]) -> Void,
        _ onFinish: @escaping @MainActor () -> Void
    ) {
        let id = request
        usingBackup = true
        backup.synthesize(
            text,
            onSamples: { [weak self] samples in
                guard let self, request == id else { return }
                name = backup.name
                onSamples(samples)
            },
            onFinish: { [weak self] in
                guard self?.request == id else { return }
                onFinish()
            }
        )
    }
}
