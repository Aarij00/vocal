import Foundation

/// The folder that holds the socket. Only its owner can open it, so no other
/// account can send or read anything.
enum RunFolder {
    struct Failure: Error, CustomStringConvertible { var description: String }

    static func prepare(_ path: String) throws {
        try FileManager.default.createDirectory(
            atPath: path, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]
        )
        var info = stat()
        guard lstat(path, &info) == 0, info.st_mode & S_IFMT == S_IFDIR, info.st_uid == getuid() else {
            throw Failure(description: "\(path) is not a folder of this user")
        }
        guard chmod(path, 0o700) == 0 else { throw Failure(description: "cannot close \(path) to others") }
    }

    static func socketPath(_ folder: String) -> String { folder + "/speak.sock" }

    /// Held for as long as the program runs, so that there is only ever one.
    /// Nil when another copy holds it.
    static func lock(_ folder: String) -> Int32? {
        let descriptor = open(folder + "/lock", O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
        guard descriptor >= 0 else { return nil }
        if flock(descriptor, LOCK_EX | LOCK_NB) != 0 {
            close(descriptor)
            return nil
        }
        return descriptor
    }
}

func socketAddress(_ path: String) -> sockaddr_un? {
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let bytes = Array(path.utf8)
    // The last byte stays zero.
    guard bytes.count < MemoryLayout.size(ofValue: address.sun_path) else { return nil }
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes) }
    address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
    return address
}

func canConnect(_ path: String) -> Bool {
    guard var address = socketAddress(path) else { return false }
    let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
    guard descriptor >= 0 else { return false }
    defer { close(descriptor) }
    return withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    } == 0
}

/// One request and its answer. The answer can come much later; if the other side
/// goes away first, `onDrop` is called.
@MainActor
final class Exchange {
    static let maximum = 8 * 1024 * 1024

    private(set) var method = ""
    private(set) var path = ""
    private(set) var body = Data()
    var onDrop: (() -> Void)?

    private let descriptor: Int32
    private var buffer = Data()
    private var source: DispatchSourceRead?
    private var received = false
    private var onRequest: ((Exchange) -> Void)?

    init(descriptor: Int32, onRequest: @escaping (Exchange) -> Void) {
        self.descriptor = descriptor
        self.onRequest = onRequest
        let source = DispatchSource.makeReadSource(fileDescriptor: descriptor, queue: .main)
        source.setEventHandler { MainActor.assumeIsolated { self.read() } }
        source.setCancelHandler { close(descriptor) }
        self.source = source
        source.resume()
    }

    private func read() {
        guard source != nil else { return }
        var chunk = [UInt8](repeating: 0, count: 65536)
        let count = recv(descriptor, &chunk, chunk.count, MSG_DONTWAIT)
        if count < 0, errno == EAGAIN || errno == EINTR { return }
        guard count > 0 else {
            let dropped = onDrop
            finish()
            dropped?()
            return
        }
        guard !received else { return }
        buffer.append(contentsOf: chunk[0..<count])
        if buffer.count > Self.maximum {
            finish()
        } else if parse() {
            received = true
            buffer = Data()
            let handler = onRequest
            onRequest = nil
            handler?(self)
        }
    }

    private func parse() -> Bool {
        guard let end = buffer.range(of: Data("\r\n\r\n".utf8)),
              let head = String(data: buffer[buffer.startIndex..<end.lowerBound], encoding: .utf8)
        else { return false }
        let lines = head.components(separatedBy: "\r\n")
        let first = lines[0].split(separator: " ")
        guard first.count >= 2 else { return false }
        var length = 0
        for line in lines.dropFirst() {
            let pair = line.split(separator: ":", maxSplits: 1)
            if pair.count == 2, pair[0].lowercased() == "content-length" {
                length = Int(pair[1].trimmingCharacters(in: .whitespaces)) ?? 0
            }
        }
        guard buffer.distance(from: end.upperBound, to: buffer.endIndex) >= length else { return false }
        method = String(first[0])
        path = String(first[1])
        body = Data(buffer[end.upperBound..<buffer.index(end.upperBound, offsetBy: length)])
        return true
    }

    func respond(_ status: Int = 200, _ json: Data) {
        guard source != nil else { return }
        var response = Data(
            "HTTP/1.1 \(status) \(status == 200 ? "OK" : "Error")\r\nContent-Type: application/json\r\nContent-Length: \(json.count)\r\nConnection: close\r\n\r\n".utf8
        )
        response.append(json)
        response.withUnsafeBytes { bytes in
            var sent = 0
            while sent < bytes.count {
                let count = send(descriptor, bytes.baseAddress! + sent, bytes.count - sent, 0)
                if count <= 0 { break }
                sent += count
            }
        }
        finish()
    }

    private func finish() {
        onDrop = nil
        onRequest = nil
        source?.cancel()
        source = nil
    }
}

/// HTTP over a Unix socket, handled on the main queue.
@MainActor
final class Server {
    private var source: DispatchSourceRead?
    private let path: String

    /// Call only while holding the folder's lock: a socket file left by an
    /// earlier copy is removed.
    init(path: String, onRequest: @escaping (Exchange) -> Void) throws {
        self.path = path
        guard var address = socketAddress(path) else {
            throw RunFolder.Failure(description: "the socket path is too long: \(path)")
        }
        unlink(path)
        let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
        let bound = descriptor >= 0 && withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        } == 0
        guard bound, listen(descriptor, 128) == 0 else {
            if descriptor >= 0 { close(descriptor) }
            throw RunFolder.Failure(description: "cannot listen on \(path): error \(errno)")
        }
        chmod(path, 0o600)
        _ = fcntl(descriptor, F_SETFL, O_NONBLOCK)
        let source = DispatchSource.makeReadSource(fileDescriptor: descriptor, queue: .main)
        source.setEventHandler {
            MainActor.assumeIsolated {
                while true {
                    let client = accept(descriptor, nil, nil)
                    if client < 0 { break }
                    // An accepted socket inherits non-blocking from the listener.
                    _ = fcntl(client, F_SETFL, 0)
                    var on: Int32 = 1
                    setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
                    var limit = timeval(tv_sec: 1, tv_usec: 0)
                    setsockopt(client, SOL_SOCKET, SO_SNDTIMEO, &limit, socklen_t(MemoryLayout<timeval>.size))
                    _ = Exchange(descriptor: client, onRequest: onRequest)
                }
            }
        }
        source.setCancelHandler { close(descriptor) }
        self.source = source
        source.resume()
    }

    func stop() {
        source?.cancel()
        source = nil
        unlink(path)
    }
}
