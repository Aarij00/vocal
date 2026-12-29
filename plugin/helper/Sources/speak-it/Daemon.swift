import Foundation

/// Where this program is, with any links followed.
func executablePath() -> String {
    var size = UInt32(0)
    _NSGetExecutablePath(nil, &size)
    var buffer = [CChar](repeating: 0, count: Int(size))
    _NSGetExecutablePath(&buffer, &size)
    let path = String(decoding: buffer.prefix { $0 != 0 }.map(UInt8.init(bitPattern:)), as: UTF8.self)
    return URL(fileURLWithPath: path).resolvingSymlinksInPath().path
}

/// Starts the program in the background, unless a copy is already answering.
/// Any number of these can run at once: the copies they start share one lock,
/// and all but one exit.
func startInBackground(folder: String, options: [String]) -> Int32 {
    do {
        try RunFolder.prepare(folder)
    } catch {
        print("\(error)")
        return 1
    }
    let path = RunFolder.socketPath(folder)
    let arguments = [executablePath(), "--serve", "--dir", folder] + options

    var children: [pid_t] = []
    for attempt in 0..<100 {
        if canConnect(path) { return 0 }
        // A copy that is just exiting may still hold the lock, so try again.
        if attempt % 20 == 0, let child = spawnDetached(arguments) { children.append(child) }
        usleep(100_000)
    }
    print("The program did not start")
    return 1
}

/// A process in its own session, with nothing attached to it, so that closing
/// the terminal or ending the command that started it leaves it running.
private func spawnDetached(_ arguments: [String]) -> pid_t? {
    var actions: posix_spawn_file_actions_t?
    posix_spawn_file_actions_init(&actions)
    defer { posix_spawn_file_actions_destroy(&actions) }
    posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0)
    posix_spawn_file_actions_addopen(&actions, 1, "/dev/null", O_WRONLY, 0)
    posix_spawn_file_actions_addopen(&actions, 2, "/dev/null", O_WRONLY, 0)
    var attributes: posix_spawnattr_t?
    posix_spawnattr_init(&attributes)
    defer { posix_spawnattr_destroy(&attributes) }
    posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETSID | POSIX_SPAWN_CLOEXEC_DEFAULT))
    let pointers: [UnsafeMutablePointer<CChar>?] = arguments.map { strdup($0) } + [nil]
    defer { pointers.forEach { free($0) } }
    var child = pid_t()
    let status = posix_spawn(&child, arguments[0], &actions, &attributes, pointers, environ)
    return status == 0 ? child : nil
}
