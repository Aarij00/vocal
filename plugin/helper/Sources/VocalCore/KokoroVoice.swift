import Foundation

/// Kokoro, running in a child process (worker.py, whose header describes the
/// protocol). The process is started by activity and stopped after a while
/// without any, so an idle Mac holds no model in memory.
///
/// The child exits when its standard input closes, which happens however this
/// program ends.
@MainActor
public final class KokoroVoice: NeuralVoice {
    public static let idleLimit = 600.0
    /// A process that owes an answer and says nothing for this long is stuck.
    static let hangLimit = 30.0
    /// This many processes dying in a row, with nothing made in between, means
    /// that something is wrong that another one will not fix.
    static let maxDeaths = 3

    public let name = "Heart"
    /// Called each time a process has loaded and can speak.
    public var onReady: (@MainActor () -> Void)?

    private final class Worker {
        let process = Process()
        let input = Pipe()
        let output = Pipe()
        var source: DispatchSourceRead?
        var buffer = Data()
        var ready = false
        var unanswered: Set<Int> = []
        var heardAt = 0.0
    }

    private struct Message: Decodable {
        var ready: Bool?
        var id: Int?
        var samples: Int?
        var rest: String?
        var done: Bool?
        var error: String?
    }

    private struct Request {
        var id: Int
        var onSamples: @MainActor ([Float], String) -> Void
        var onEnd: @MainActor (Bool) -> Void
    }

    private let command: [String]
    private let environment: [String: String]
    private let errorLog: String?
    private let installed: () -> Bool
    private let idleLimit: Double
    private let now: () -> Double
    private let log: (String) -> Void

    private var worker: Worker?
    private var request: Request?
    private var requests = 0
    private var deaths = 0
    private var activeAt = 0.0

    public init(
        command: [String],
        environment: [String: String] = [:],
        errorLog: String? = nil,
        installed: @escaping () -> Bool,
        idleLimit: Double = KokoroVoice.idleLimit,
        now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime },
        log: @escaping (String) -> Void = { print($0) }
    ) {
        self.command = command
        self.environment = environment
        self.errorLog = errorLog
        self.installed = installed
        self.idleLimit = idleLimit
        self.now = now
        self.log = log
    }

    public var gaveUp: Bool { deaths >= Self.maxDeaths }
    public var isAvailable: Bool { installed() && !gaveUp }
    public var processID: Int32? { worker?.process.processIdentifier }

    /// Something is going on that may need the voice soon.
    public func touch() {
        activeAt = now()
        if worker == nil, isAvailable { launch() }
    }

    /// Call a few times a second.
    public func tick() {
        guard let worker else { return }
        if !worker.ready || !worker.unanswered.isEmpty, now() - worker.heardAt > Self.hangLimit {
            // The end of its output is then handled as any other death.
            kill(worker.process.processIdentifier, SIGKILL)
            worker.heardAt = now()
        } else if request == nil, now() - activeAt >= idleLimit {
            stop()
        }
    }

    public func stop() {
        guard let worker else { return }
        self.worker = nil
        worker.source?.cancel()
        try? worker.input.fileHandleForWriting.close()
    }

    public func synthesize(
        _ text: String,
        onSamples: @escaping @MainActor ([Float], String) -> Void,
        onEnd: @escaping @MainActor (Bool) -> Void
    ) {
        cancel()
        touch()
        guard let worker else {
            // Not from inside this call: the caller is still setting up.
            DispatchQueue.main.async { MainActor.assumeIsolated { onEnd(true) } }
            return
        }
        requests += 1
        request = Request(id: requests, onSamples: onSamples, onEnd: onEnd)
        if worker.ready, worker.unanswered.isEmpty { worker.heardAt = now() }
        worker.unanswered.insert(requests)
        send(["id": requests, "text": text], to: worker)
    }

    public func cancel() {
        guard let request else { return }
        self.request = nil
        if let worker { send(["cancel": request.id], to: worker) }
    }

    private func send(_ message: [String: Any], to worker: Worker) {
        guard var line = try? JSONSerialization.data(withJSONObject: message) else { return }
        line.append(0x0A)
        // A process that has gone is noticed where its output is read.
        try? worker.input.fileHandleForWriting.write(contentsOf: line)
    }

    private func launch() {
        let worker = Worker()
        worker.process.executableURL = URL(fileURLWithPath: command[0])
        worker.process.arguments = Array(command.dropFirst())
        worker.process.environment = environment
        worker.process.standardInput = worker.input
        worker.process.standardOutput = worker.output
        if let errorLog { FileManager.default.createFile(atPath: errorLog, contents: nil) }
        worker.process.standardError = errorLog.flatMap { FileHandle(forWritingAtPath: $0) } ?? .nullDevice
        do {
            try worker.process.run()
        } catch {
            deaths += 1
            log("Could not start Kokoro: \(error.localizedDescription)")
            return
        }
        // Writing to a process that has died must not end this one.
        _ = fcntl(worker.input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
        let descriptor = worker.output.fileHandleForReading.fileDescriptor
        _ = fcntl(descriptor, F_SETFL, O_NONBLOCK)
        let source = DispatchSource.makeReadSource(fileDescriptor: descriptor, queue: .main)
        source.setEventHandler { [weak self, weak worker] in
            MainActor.assumeIsolated {
                guard let self, let worker, self.worker === worker else { return }
                self.read(worker)
            }
        }
        // Keeps the pipe open for as long as it is watched.
        let output = worker.output
        source.setCancelHandler { try? output.fileHandleForReading.close() }
        worker.source = source
        worker.heardAt = now()
        self.worker = worker
        source.resume()
    }

    private func read(_ worker: Worker) {
        var chunk = [UInt8](repeating: 0, count: 1 << 18)
        let count = Darwin.read(worker.output.fileHandleForReading.fileDescriptor, &chunk, chunk.count)
        if count < 0, errno == EAGAIN || errno == EINTR { return }
        guard count > 0 else { return died(worker) }
        worker.heardAt = now()
        worker.buffer.append(contentsOf: chunk[0..<count])
        while self.worker === worker, let newline = worker.buffer.firstIndex(of: 0x0A) {
            let header = worker.buffer[worker.buffer.startIndex..<newline]
            guard let message = try? JSONDecoder().decode(Message.self, from: header) else {
                kill(worker.process.processIdentifier, SIGKILL)
                return died(worker)
            }
            let start = newline + 1
            let length = (message.samples ?? 0) * MemoryLayout<Float>.size
            guard worker.buffer.endIndex - start >= length else { return }
            var samples = [Float](repeating: 0, count: message.samples ?? 0)
            _ = samples.withUnsafeMutableBytes { worker.buffer.copyBytes(to: $0, from: start..<start + length) }
            worker.buffer = Data(worker.buffer[(start + length)...])
            handle(message, samples, from: worker)
        }
    }

    private func handle(_ message: Message, _ samples: [Float], from worker: Worker) {
        if message.ready == true {
            worker.ready = true
            onReady?()
        }
        guard let id = message.id else { return }
        if message.samples != nil {
            if request?.id == id { request?.onSamples(samples, message.rest ?? "") }
            return
        }
        worker.unanswered.remove(id)
        if let error = message.error {
            log("Kokoro: \(error)")
        } else {
            deaths = 0
        }
        guard let request, request.id == id else { return }
        self.request = nil
        request.onEnd(message.error != nil)
    }

    private func died(_ worker: Worker) {
        stop()
        deaths += 1
        log("Kokoro stopped unexpectedly (\(deaths) in a row)")
        guard let request else { return }
        self.request = nil
        request.onEnd(true)
    }
}
