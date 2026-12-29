/// A session's latest reply, ready to speak. Held in memory only.
public struct Reply: Equatable, Sendable {
    public var id: String
    /// When the reply finished, in milliseconds since 1970.
    public var finishedAt: Double
    public var segments: [Segment]

    public init(id: String, finishedAt: Double, segments: [Segment]) {
        self.id = id
        self.finishedAt = finishedAt
        self.segments = segments
    }
}

/// The open Claude Code sessions: each one's latest reply, which one is in
/// focus, and whether it is still connected.
@MainActor
public final class Sessions {
    private struct Session {
        var reply: Reply?
        var focused = false
        /// When the session last reported its focus. The latest report wins.
        var focusedAt = -1.0
        /// Requests the session is holding open.
        var connections = 0
        /// Since when it has held none.
        var alone: Double?
        /// The reply its reading was made from.
        var readingReply: String?
        /// Its place in the order the sessions connected.
        var order = 0
    }

    /// The session the read key is waiting on for a reply, and since when.
    private var asking: (id: Player.Owner, number: Int, since: Double)?
    private var asked = 0
    private var added = 0
    /// How long a reply asked for is still read on arrival.
    static let askTime = 10.0

    private let player: Player
    private let now: () -> Double
    /// How long a session may hold no request open before it counts as gone.
    public let grace: Double
    private var sessions: [Player.Owner: Session] = [:]

    public init(player: Player, grace: Double, now: @escaping () -> Double) {
        self.player = player
        self.grace = grace
        self.now = now
    }

    public var ids: [Player.Owner] { sessions.keys.sorted() }
    public var isEmpty: Bool { sessions.isEmpty }
    public func contains(_ id: Player.Owner) -> Bool { sessions[id] != nil }

    /// The session in focus: of those that say they have it, the latest to say so.
    public var focused: Player.Owner? {
        sessions.filter(\.value.focused).max { $0.value.focusedAt < $1.value.focusedAt }?.key
    }

    public func isFocused(_ id: Player.Owner) -> Bool { sessions[id]?.focused == true }

    /// What the read key acts on when no session is in focus: the reading last
    /// heard, or else the reply that finished most recently.
    public var unfocused: Player.Owner? {
        if let heard = player.lastHeard { return heard }
        let latest = sessions
            .filter { $0.value.reply?.segments.isEmpty == false }
            .max { $0.value.reply!.finishedAt < $1.value.reply!.finishedAt }
        // With none held, the session opened last may have one from before.
        return latest?.key ?? sessions.filter { $0.value.reply == nil }.max { $0.value.order < $1.value.order }?.key
    }

    /// Asks a session that has sent no reply for its latest one. False when it
    /// has one here, so there is nothing to ask for.
    public func ask(_ id: Player.Owner) -> Bool {
        guard let session = sessions[id], session.reply == nil else { return false }
        // Pressed again while waiting: one request is enough.
        if wanted(of: id) != nil { return true }
        asked += 1
        asking = (id, asked, now())
        return true
    }

    /// The number of the request a session has not answered yet.
    public func wanted(of id: Player.Owner) -> String? {
        guard let asking, asking.id == id, now() - asking.since < Self.askTime else { return nil }
        return String(asking.number)
    }

    /// The session answered. False when nobody is waiting for that any more.
    public func answered(_ number: String, by id: Player.Owner) -> Bool {
        guard wanted(of: id) == number else { return false }
        asking = nil
        return true
    }

    /// Adds a session, or updates one that says hello again.
    public func add(_ id: Player.Owner) {
        guard sessions[id] == nil else { return }
        added += 1
        sessions[id] = Session(alone: now(), order: added)
    }

    public func setReply(_ reply: Reply, for id: Player.Owner) {
        sessions[id]?.reply = reply
    }

    public func reply(of id: Player.Owner) -> Reply? { sessions[id]?.reply }

    /// The segments to start a reading from. Remembers which reply they are of.
    public func segmentsToRead(_ id: Player.Owner) -> [Segment] {
        guard let reply = sessions[id]?.reply else { return [] }
        sessions[id]?.readingReply = reply.id
        return reply.segments
    }

    public func readingReply(_ id: Player.Owner) -> String? { sessions[id]?.readingReply }

    /// A reply that need not be the latest is about to be read. Nothing else the
    /// session asked for may start over it.
    public func willRead(_ replyID: String, in id: Player.Owner) {
        sessions[id]?.readingReply = replyID
        if asking?.id == id { asking = nil }
    }

    public func setFocus(_ focused: Bool, at time: Double, for id: Player.Owner) {
        guard let session = sessions[id], time >= session.focusedAt else { return }
        sessions[id]?.focused = focused
        sessions[id]?.focusedAt = time
    }

    /// The user sent something in this session, so it is in focus. A new
    /// message also discards its paused reading.
    public func userSent(at time: Double, in id: Player.Owner, discard: Bool) {
        setFocus(true, at: time, for: id)
        if discard, asking?.id == id { asking = nil }
        if discard, player.state(of: id) == .paused { player.stop(id) }
    }

    /// The conversation was cleared: there is no last reply any more.
    public func forgetReply(of id: Player.Owner) {
        if asking?.id == id { asking = nil }
        sessions[id]?.reply = nil
        if player.state(of: id) == .paused { player.stop(id) }
    }

    /// Replaces a waiting segment, or a run of them, with one or more, in a
    /// reply and in the reading made from it.
    @discardableResult
    public func replace(
        _ segmentID: String, through lastID: String? = nil, with replacement: [Segment],
        inReply replyID: String, of id: Player.Owner
    ) -> Bool {
        guard let session = sessions[id], !replacement.isEmpty else { return false }
        var replaced = false
        if var reply = session.reply, reply.id == replyID,
           let range = reply.segments.range(from: segmentID, through: lastID) {
            reply.segments.replaceSubrange(range, with: replacement)
            sessions[id]?.reply = reply
            replaced = true
        }
        if session.readingReply == replyID, player.state(of: id) != .idle {
            replaced = player.replace(segmentID, through: lastID, with: replacement, for: id)
        }
        return replaced
    }

    public func remove(_ id: Player.Owner) {
        guard sessions.removeValue(forKey: id) != nil else { return }
        player.stop(id)
    }

    public func connectionOpened(_ id: Player.Owner) {
        sessions[id]?.connections += 1
        sessions[id]?.alone = nil
    }

    public func connectionClosed(_ id: Player.Owner) {
        guard let session = sessions[id] else { return }
        sessions[id]?.connections = max(0, session.connections - 1)
        if session.connections <= 1 { sessions[id]?.alone = now() }
    }

    /// Removes the sessions that have been unconnected for longer than the grace time.
    public func expire() {
        let time = now()
        for (id, session) in sessions {
            if let alone = session.alone, time - alone >= grace { remove(id) }
        }
    }
}
