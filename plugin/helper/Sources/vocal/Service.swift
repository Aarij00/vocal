import Foundation
import VocalCore

/// Raised whenever the plugin and the program can no longer talk to each other,
/// or the program changed in a way users need. `PROGRAM` in hooks/helper.ts has
/// to be the same number.
let programVersion = 8

/// What the plugin sends. Fields a route does not use are left out.
struct Message: Decodable {
    struct Piece: Decodable {
        var id: String
        var text: String
        var start: Int
        var end: Int
        var pending: Bool?
        var fallback: [Piece]?

        var segment: Segment {
            Segment(
                id: id, text: text, start: start, end: end,
                pending: pending ?? false, fallback: fallback?.map(\.segment)
            )
        }
    }

    struct Answer: Decodable {
        var id: String
        var finishedAt: Double
        var segments: [Piece]

        var reply: Reply { Reply(id: id, finishedAt: finishedAt, segments: segments.map(\.segment)) }
    }

    var version: Int?
    var session: String?
    var focus: String?
    var at: Double?
    var discard: Bool?
    var reply: Answer?
    /// The number of the request for a reply that this one answers.
    var asked: String?
    /// The reply is to be read without anyone asking for it.
    var speak: Bool?
    var replyId: String?
    var segmentId: String?
    var through: String?
    var segments: [Piece]?
    var settings: Settings?
    var seen: String?
    var command: String?
}

struct Settings: Decodable, Equatable {
    var speed: Double?
    var keys: [String: String]?
}

/// The voice that reads, and where Kokoro stands.
struct VoiceStatus {
    var name: String
    /// "ready", "installing", "missing" or "failed".
    var state: String
    /// In plain words: what is being downloaded, or why it failed.
    var detail = ""
}

/// Answers the plugin's requests.
@MainActor
final class Service {
    private let player: Player
    let sessions: Sessions
    private(set) var controls: Controls!
    private let voice: () -> VoiceStatus
    private let activity: () -> Void
    private let testControl: Bool
    private let watchHold: Double
    private let idleLimit: Double
    private let now: () -> Double
    private let quit: () -> Void
    private let instance = UUID().uuidString

    private var applied: Settings?
    private var problems: [String] = []
    private var alerts = 0
    private var idleSince: Double?
    /// The segment last heard of each reading.
    private var heard: [Player.Owner: String] = [:]

    private final class Watcher {
        let exchange: Exchange
        let session: Player.Owner
        let seen: String
        let until: Double
        init(_ exchange: Exchange, _ session: Player.Owner, _ seen: String, _ until: Double) {
            (self.exchange, self.session, self.seen, self.until) = (exchange, session, seen, until)
        }
    }

    private var watchers: [Watcher] = []

    var onChange: (@MainActor () -> Void)?

    init(
        player: Player,
        shortcuts: ShortcutRegistry,
        voice: @escaping () -> VoiceStatus,
        activity: @escaping () -> Void = {},
        alert: @escaping () -> Void,
        testControl: Bool,
        grace: Double = 5,
        watchHold: Double = 25,
        idleLimit: Double = 1800,
        now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime },
        quit: @escaping () -> Void
    ) {
        self.player = player
        self.voice = voice
        self.activity = activity
        self.testControl = testControl
        self.watchHold = watchHold
        self.idleLimit = idleLimit
        self.now = now
        self.quit = quit
        sessions = Sessions(player: player, grace: grace, now: now)
        idleSince = now()
        controls = Controls(
            player: player,
            shortcuts: shortcuts,
            reply: { [unowned self] in
                // A new reading has not started a segment, whatever the last one ended on.
                heard[$0] = nil
                return sessions.segmentsToRead($0)
            },
            alert: { [unowned self] in
                alerts += 1
                alert()
            },
            log: { print($0) },
            unfocused: { [unowned self] in sessions.unfocused },
            ask: { [unowned self] in
                guard sessions.ask($0) else { return false }
                changed()
                return true
            },
            isSettingUp: { [unowned self] in isSettingUp }
        )
        controls.onChange = { [weak self] in
            self?.onChange?()
            self?.changed()
        }
        player.onSegmentStart = { [weak self] owner, _, segment in
            self?.heard[owner] = segment.id
            self?.changed()
        }
    }

    private var isSettingUp: Bool { voice().state == "installing" }

    /// A shortcut was pressed.
    func press(_ command: Command) {
        activity()
        controls.handle(command, focused: sessions.focused)
    }

    /// Call a few times a second: drops sessions that went away, answers
    /// watches that have been held long enough, and exits when idle.
    func tick() {
        sessions.expire()
        if player.playing != nil { activity() }
        let time = now()
        for watcher in watchers where time >= watcher.until { answer(watcher) }
        if !sessions.isEmpty {
            idleSince = nil
        } else if let idleSince {
            if time - idleSince >= idleLimit { quit() }
        } else {
            idleSince = time
        }
    }

    // MARK: Watching

    private func snapshot(_ id: Player.Owner) -> [String: String] {
        let state = player.state(of: id)
        var result = ["state": "\(state)"]
        if state != .idle {
            result["replyId"] = sessions.readingReply(id)
            result["segmentId"] = heard[id]
        }
        // Only shown beside a reading, so an idle session does not hear of it.
        if state != .idle { result["speed"] = "\(player.rate)" }
        result["wanted"] = sessions.wanted(of: id)
        return result
    }

    private func key(_ snapshot: [String: String]) -> String {
        let fields = ["state", "replyId", "segmentId", "speed", "wanted"].map { snapshot[$0] ?? "" }
        return (fields + Command.allCases.map { shortcutNames[$0.name]! }).joined(separator: "|")
    }

    private var shortcutNames: [String: String] {
        Dictionary(uniqueKeysWithValues: Command.allCases.map { ($0.name, controls.keys[$0]?.description ?? "none") })
    }

    private var notifying = false

    /// Answers the watches of sessions whose reading changed. Deferred, so that
    /// the player has finished what it is doing.
    private func changed() {
        guard !notifying else { return }
        notifying = true
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                self.notifying = false
                for watcher in self.watchers where self.key(self.snapshot(watcher.session)) != watcher.seen {
                    self.answer(watcher)
                }
            }
        }
    }

    private func answer(_ watcher: Watcher) {
        guard watchers.contains(where: { $0 === watcher }) else { return }
        watchers.removeAll { $0 === watcher }
        var result: [String: Any] = snapshot(watcher.session)
        result["seen"] = key(snapshot(watcher.session))
        result["keys"] = shortcutNames
        result["known"] = sessions.contains(watcher.session)
        sessions.connectionClosed(watcher.session)
        watcher.exchange.respond(200, encode(result))
    }

    // MARK: Requests

    private func encode(_ object: [String: Any]) -> Data {
        (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data("{}".utf8)
    }

    private var status: [String: Any] {
        let voice = voice()
        return [
            "version": programVersion,
            "instance": instance,
            "problems": problems,
            "keys": shortcutNames,
            "voice": ["name": voice.name, "state": voice.state, "detail": voice.detail],
            "speed": Double(player.rate),
            "sessions": sessions.ids.count,
        ]
    }

    private func apply(_ settings: Settings) {
        guard settings != applied else { return }
        let found = controls.setKeys(settings.keys ?? [:])
        // Only a changed setting moves the speed, so one set by shortcut stays.
        if let speed = settings.speed, speed != applied?.speed { player.setRate(Float(speed)) }
        applied = settings
        problems = found
        changed()
    }

    func handle(_ exchange: Exchange) {
        let message = exchange.body.isEmpty
            ? nil
            : try? JSONDecoder().decode(Message.self, from: exchange.body)
        let ok = { (object: [String: Any]) in exchange.respond(200, self.encode(object)) }
        switch exchange.path {
        case "/status":
            ok(status)
            return
        case "/shutdown":
            ok([:])
            quit()
            return
        case "/test/state" where testControl:
            ok(testState())
            return
        case "/test/press" where testControl:
            guard let command = Command(name: message?.command) else { break }
            press(command)
            ok(testState())
            return
        default:
            break
        }
        guard let message, let id = message.session else {
            exchange.respond(400, encode(["error": "bad request"]))
            return
        }
        guard message.version == programVersion else {
            exchange.respond(409, encode(["version": programVersion]))
            return
        }
        if exchange.path != "/watch" { activity() }
        if exchange.path == "/hello" {
            sessions.add(id)
            if let settings = message.settings { apply(settings) }
            if let focus = message.focus, focus != "unknown" {
                sessions.setFocus(focus == "focused", at: message.at ?? 0, for: id)
            }
            if let answer = message.reply { sessions.setReply(answer.reply, for: id) }
            ok(status)
            return
        }
        // The session was dropped, or this program started after it did.
        guard sessions.contains(id) else {
            ok(["known": false])
            return
        }
        switch exchange.path {
        case "/watch":
            watch(exchange, id, seen: message.seen ?? "")
            return
        case "/focus":
            if let focus = message.focus { sessions.setFocus(focus == "focused", at: message.at ?? 0, for: id) }
        case "/prompt":
            sessions.userSent(at: message.at ?? 0, in: id, discard: message.discard ?? false)
        case "/reply":
            let reply = message.reply?.reply
            if let reply {
                sessions.setReply(reply, for: id)
                if message.speak == true { speak(reply, in: id) }
            }
            // The one the read key asked for is read as soon as it is here.
            if let asked = message.asked, sessions.answered(asked, by: id) {
                if reply?.segments.isEmpty == false {
                    controls.handle(.toggle, focused: id)
                } else {
                    controls.nothingToRead()
                }
            }
        case "/replace":
            guard let segmentId = message.segmentId, let pieces = message.segments,
                  let replyId = message.replyId
            else { break }
            let replaced = sessions.replace(
                segmentId, through: message.through, with: pieces.map(\.segment), inReply: replyId, of: id
            )
            ok(["known": true, "replaced": replaced])
            return
        case "/play":
            guard let reply = message.reply?.reply else { break }
            if player.state(of: id) != .idle, sessions.readingReply(id) == reply.id {
                controls.handle(.toggle, focused: id)
            } else {
                heard[id] = nil
                sessions.willRead(reply.id, in: id)
                controls.play(reply.segments, for: id)
            }
            // The session says why nothing is heard.
            ok(["known": true, "installing": isSettingUp])
            return
        case "/press":
            if let command = Command(name: message.command) { controls.press(command, in: id) }
        case "/forget":
            sessions.forgetReply(of: id)
        case "/bye":
            sessions.remove(id)
            heard[id] = nil
        default:
            exchange.respond(404, encode(["error": "no such route"]))
            return
        }
        ok(["known": true])
    }

    /// Reads a reply that nobody pressed anything for. It takes over from this
    /// session's earlier reading, but never pauses or resumes one: another
    /// session that is being heard goes on, and so does this reply's own.
    private func speak(_ reply: Reply, in id: Player.Owner) {
        // Nothing to say about a voice still on its way, every time.
        guard !reply.segments.isEmpty, !isSettingUp, (player.playing ?? id) == id else { return }
        if player.state(of: id) != .idle, sessions.readingReply(id) == reply.id { return }
        heard[id] = nil
        sessions.willRead(reply.id, in: id)
        controls.play(reply.segments, for: id)
    }

    /// Holds the request open until the session's reading changes. That it stays
    /// open is also how the program knows the session is still there.
    private func watch(_ exchange: Exchange, _ id: Player.Owner, seen: String) {
        let watcher = Watcher(exchange, id, seen, now() + watchHold)
        watchers.append(watcher)
        sessions.connectionOpened(id)
        exchange.onDrop = { [weak self] in
            guard let self else { return }
            watchers.removeAll { $0 === watcher }
            sessions.connectionClosed(id)
        }
        if key(snapshot(id)) != seen { answer(watcher) }
    }

    /// For automated runs only: says what would be heard.
    private func testState() -> [String: Any] {
        var all: [[String: Any]] = []
        for id in sessions.ids {
            var entry: [String: Any] = snapshot(id)
            entry["id"] = id
            entry["focused"] = sessions.isFocused(id)
            entry["reply"] = sessions.reply(of: id)?.segments.map(\.text).joined(separator: " ") ?? ""
            if let position = player.position(of: id) {
                entry["segment"] = position.segment
                entry["offset"] = position.offset
            }
            entry["text"] = player.segment(of: id)?.text
            entry["voice"] = player.voiceName(of: id)
            all.append(entry)
        }
        return [
            "focused": sessions.focused ?? "",
            "playing": player.playing ?? "",
            "alerts": alerts,
            "speed": Double(player.rate),
            "gaps": player.gaps,
            "sessions": all,
        ]
    }
}
