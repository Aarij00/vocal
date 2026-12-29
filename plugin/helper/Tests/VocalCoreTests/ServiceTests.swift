import Foundation
import VocalCore
import Testing
@testable import vocal

/// Sends one request on its own thread and keeps the socket, so a test can
/// drop it the way a killed program would.
final class Client: @unchecked Sendable {
    private let descriptor: Int32

    init(_ socketPath: String, _ path: String, _ body: [String: Any]) {
        var address = socketAddress(socketPath)!
        descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
        _ = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        let data = try! JSONSerialization.data(withJSONObject: body)
        var request = Data("POST \(path) HTTP/1.1\r\nHost: speak\r\nContent-Length: \(data.count)\r\n\r\n".utf8)
        request.append(data)
        _ = request.withUnsafeBytes { send(descriptor, $0.baseAddress!, $0.count, 0) }
    }

    /// Nil when nothing has been answered within `seconds`.
    func answer(within seconds: Double = 2) async -> (status: Int, body: [String: Any])? {
        var data = Data()
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            var chunk = [UInt8](repeating: 0, count: 65536)
            let count = recv(descriptor, &chunk, chunk.count, MSG_DONTWAIT)
            if count > 0 { data.append(contentsOf: chunk[0..<count]); continue }
            if count == 0 { break }
            try? await Task.sleep(for: .milliseconds(10))
        }
        guard let split = data.range(of: Data("\r\n\r\n".utf8)),
              let status = Int(String(decoding: data.prefix(12).suffix(3), as: UTF8.self))
        else { return nil }
        let body = try? JSONSerialization.jsonObject(with: data[split.upperBound...]) as? [String: Any]
        return (status, body ?? [:])
    }

    func drop() { close(descriptor) }
}

@MainActor
final class Fixture {
    let h = Harness()
    let registry = FakeRegistry()
    let clock = Clock()
    let folder = "/tmp/speak-test-\(UUID().uuidString.prefix(8))"
    var quits = 0
    var activity = 0
    var voiceState = "ready"
    var service: Service!
    var server: Server!

    var socketPath: String { RunFolder.socketPath(folder) }

    init(testControl: Bool = false) throws {
        try RunFolder.prepare(folder)
        service = Service(
            player: h.player, shortcuts: registry,
            voice: { [unowned self] in VoiceStatus(name: "test", state: voiceState) },
            activity: { [unowned self] in activity += 1 }, alert: {}, testControl: testControl,
            idleLimit: 1800, now: { [unowned self] in clock.time },
            quit: { [unowned self] in quits += 1 }
        )
        service.controls.activate()
        server = try Server(path: socketPath) { [unowned self] in service.handle($0) }
    }

    deinit { try? FileManager.default.removeItem(atPath: folder) }

    func post(_ path: String, _ body: [String: Any] = [:]) async -> (status: Int, body: [String: Any])? {
        var full = body
        if full["version"] == nil { full["version"] = programVersion }
        let client = Client(socketPath, path, full)
        defer { client.drop() }
        return await client.answer()
    }

    func reply(_ id: String, _ text: String) -> [String: Any] {
        ["id": id, "finishedAt": 1, "segments": [["id": "s0", "kind": "prose", "text": text, "start": 0, "end": 1, "needsRewrite": false]]]
    }

    func watch(_ session: String, seen: String) -> Client {
        Client(socketPath, "/watch", ["version": programVersion, "session": session, "seen": seen])
    }

    /// A watch that stays open, as that of a session with nothing new to hear.
    func heldWatch(_ session: String) async -> Client {
        let first = watch(session, seen: "")
        let seen = await first.answer()?.body["seen"] as! String
        first.drop()
        return watch(session, seen: seen)
    }

    /// Lets the server read what clients have sent.
    func settle() async { try? await Task.sleep(for: .milliseconds(60)) }
}

@MainActor
@Suite struct ServiceTests {
    @Test func onlyOneCopyCanHoldTheFolder() throws {
        let f = try Fixture()
        let held = RunFolder.lock(f.folder)
        #expect(held != nil)
        #expect(RunFolder.lock(f.folder) == nil)
        close(held!)
        let again = RunFolder.lock(f.folder)
        #expect(again != nil)
        close(again!)
    }

    @Test func aReplySentIsReadWhenTheShortcutIsPressed() async throws {
        let f = try Fixture()
        let hello = await f.post("/hello", ["session": "a", "focus": "focused", "at": 1, "reply": f.reply("r1", first)])
        #expect(hello?.body["version"] as? Int == programVersion)
        let voice = hello?.body["voice"] as? [String: String]
        #expect(voice == ["name": "test", "state": "ready", "detail": ""])
        f.service.press(.toggle)
        f.h.run(0.2)
        #expect(f.h.voice.texts == [first])
        #expect(f.h.player.state(of: "a") == .reading)
    }

    @Test func nothingIsReadWhileTheVoiceIsBeingInstalled() async throws {
        let f = try Fixture(testControl: true)
        f.voiceState = "installing"
        var outcomes: [Outcome] = []
        f.service.controls.onOutcome = { outcomes.append($0) }
        _ = await f.post("/hello", ["session": "a", "focus": "focused", "at": 1, "reply": f.reply("r1", first)])
        f.service.press(.toggle)
        let played = await f.post("/play", ["session": "a", "reply": f.reply("r1", first)])
        #expect(played?.body["installing"] as? Bool == true)
        f.h.run(0.2)
        #expect(f.h.voice.texts.isEmpty)
        #expect(outcomes == [.settingUp, .settingUp])
        #expect(await f.post("/test/state")?.body["alerts"] as? Int == 0)
        f.voiceState = "ready"
        f.service.press(.toggle)
        f.h.run(0.2)
        #expect(f.h.voice.texts == [first])
    }

    @Test func playReadsAnyReplyAndTheReadKeyGoesBackToTheLatestOne() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a", "focus": "focused", "at": 1, "reply": f.reply("r2", second)])
        _ = await f.post("/play", ["session": "a", "reply": f.reply("r1", first)])
        f.h.run(0.5)
        #expect(f.h.voice.texts == [first])
        #expect(f.service.sessions.reply(of: "a")?.id == "r2")
        // The read key and another play of the same reply both pause and resume it.
        f.service.press(.toggle)
        #expect(f.h.player.state(of: "a") == .paused)
        _ = await f.post("/play", ["session": "a", "reply": f.reply("r1", first)])
        #expect(f.h.player.state(of: "a") == .reading)
        _ = await f.post("/play", ["session": "a", "reply": f.reply("r1", first)])
        #expect(f.h.player.state(of: "a") == .paused)
        f.service.press(.stop)
        f.service.press(.toggle)
        f.h.run(0.5)
        #expect(f.h.voice.texts == [first, second])
    }

    /// Sends a reply that is to be read by itself, as a session with autospeak does.
    private func speak(_ f: Fixture, _ session: String, _ id: String, _ text: String) async {
        _ = await f.post("/reply", ["session": session, "speak": true, "reply": f.reply(id, text)])
        f.h.run(0.5)
    }

    @Test func aReplyToBeSpokenTakesOverFromTheSameSessionsReading() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a", "reply": f.reply("r1", first)])
        _ = await f.post("/play", ["session": "a", "reply": f.reply("r1", first)])
        f.h.run(0.5)
        await speak(f, "a", "r2", second)
        #expect(f.h.voice.texts == [first, second])
        #expect(f.h.player.state(of: "a") == .reading)
        #expect(f.service.sessions.readingReply("a") == "r2")
        #expect(f.service.sessions.reply(of: "a")?.id == "r2")
        // A paused one gives way too.
        f.service.press(.toggle)
        await speak(f, "a", "r3", third)
        #expect(f.h.voice.texts == [first, second, third])
        #expect(f.h.player.state(of: "a") == .reading)
    }

    @Test func aReplyToBeSpokenDoesNotInterruptAnotherSession() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a"])
        _ = await f.post("/hello", ["session": "b"])
        await speak(f, "a", "r1", first)
        await speak(f, "b", "r2", second)
        #expect(f.h.voice.texts == [first])
        #expect(f.h.player.state(of: "a") == .reading)
        #expect(f.h.player.state(of: "b") == .idle)
        // It is still the latest one there, and can be played.
        #expect(f.service.sessions.reply(of: "b")?.id == "r2")
        _ = await f.post("/play", ["session": "b", "reply": f.reply("r2", second)])
        #expect(f.h.player.state(of: "b") == .reading)
    }

    @Test func aReadingPausedInAnotherSessionDoesNotBlockAReplyToBeSpoken() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a", "focus": "focused", "at": 1])
        _ = await f.post("/hello", ["session": "b"])
        await speak(f, "a", "r1", first)
        f.service.press(.toggle)
        #expect(f.h.player.state(of: "a") == .paused)
        // "b" is not in focus, which does not matter.
        await speak(f, "b", "r2", second)
        #expect(f.h.player.state(of: "b") == .reading)
        #expect(f.h.player.state(of: "a") == .paused)
    }

    @Test func aReplyToBeSpokenThatIsAlreadyBeingReadChangesNothing() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a", "focus": "focused", "at": 1])
        await speak(f, "a", "r1", first)
        await speak(f, "a", "r1", first)
        #expect(f.h.player.state(of: "a") == .reading)
        #expect(f.h.voice.texts == [first])
        f.service.press(.toggle)
        await speak(f, "a", "r1", first)
        #expect(f.h.player.state(of: "a") == .paused)
        #expect(f.h.voice.texts == [first])
    }

    @Test func aReplyToBeSpokenIsLeftSilentWhileTheVoiceIsBeingInstalled() async throws {
        let f = try Fixture()
        f.voiceState = "installing"
        var outcomes: [Outcome] = []
        f.service.controls.onOutcome = { outcomes.append($0) }
        _ = await f.post("/hello", ["session": "a"])
        await speak(f, "a", "r1", first)
        #expect(f.h.voice.texts.isEmpty)
        #expect(outcomes.isEmpty)
        #expect(f.service.sessions.reply(of: "a")?.id == "r1")
    }

    @Test func wordsStillToComeForAPlayedReplyCanBeReplaced() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a", "reply": f.reply("r2", second)])
        let waiting: [String: Any] = [
            "id": "r1", "finishedAt": 1,
            "segments": [["id": "p0", "text": "", "start": 0, "end": 9, "pending": true]],
        ]
        _ = await f.post("/play", ["session": "a", "reply": waiting])
        let answer = await f.post("/replace", [
            "session": "a", "replyId": "r1", "segmentId": "p0",
            "segments": [["id": "h0", "text": third, "start": 0, "end": 9]],
        ])
        #expect(answer?.body["replaced"] as? Bool == true)
        f.h.run(0.5)
        #expect(f.h.voice.texts == [third])
        #expect(f.service.sessions.reply(of: "a")?.segments.map(\.text) == [second])
    }

    @Test func messagesFromASessionCountAsActivityAndWatchingDoesNot() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a"])
        #expect(f.activity == 1)
        let client = await f.heldWatch("a")
        await f.settle()
        _ = await f.post("/status")
        #expect(f.activity == 1)
        f.service.press(.stop)
        #expect(f.activity == 2)
        client.drop()
    }

    @Test func anotherVersionIsRefusedAndCanStillStopTheProgram() async throws {
        let f = try Fixture()
        let hello = await f.post("/hello", ["version": programVersion + 1, "session": "a"])
        #expect(hello?.status == 409)
        #expect(hello?.body["version"] as? Int == programVersion)
        #expect(f.service.sessions.isEmpty)
        _ = await f.post("/shutdown", ["version": programVersion + 1])
        #expect(f.quits == 1)
    }

    @Test func aButtonDoesWhatItsShortcutDoesToItsOwnSessionAndAWatchHearsTheSpeed() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a", "reply": f.reply("r1", first)])
        _ = await f.post("/hello", ["session": "b", "focus": "focused", "at": 1, "reply": f.reply("r2", second)])
        _ = await f.post("/press", ["session": "a", "command": "toggle"])
        f.h.run(0.2)
        _ = await f.post("/press", ["session": "b", "command": "toggle"])
        f.h.run(0.2)
        // "a" is paused while "b" is heard, and a button in "a" still acts on "a".
        let watching = await f.watch("a", seen: "").answer()
        #expect(watching?.body["speed"] as? String == "1.0")
        #expect((watching?.body["keys"] as? [String: String])?["toggle"] == "Option+R")
        let held = f.watch("a", seen: watching?.body["seen"] as! String)
        _ = await f.post("/press", ["session": "a", "command": "faster"])
        #expect((await held.answer())?.body["speed"] as? String == "1.25")
        _ = await f.post("/press", ["session": "a", "command": "stop"])
        #expect(f.h.player.state(of: "a") == .idle)
        #expect(f.h.player.state(of: "b") == .reading)
        // An idle session is told of no speed, so a change of it does not wake it.
        let idle = await f.watch("a", seen: "").answer()
        #expect(idle?.body["speed"] == nil)
        let still = f.watch("a", seen: idle?.body["seen"] as! String)
        _ = await f.post("/press", ["session": "b", "command": "faster"])
        #expect(await still.answer(within: 0.2) == nil)
        held.drop(); still.drop()
    }

    @Test func aWatchIsHeldUntilTheReadingChanges() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a", "focus": "focused", "at": 1, "reply": f.reply("r1", first)])
        let now = f.watch("a", seen: "")
        let answer = await now.answer()
        let seen = answer?.body["seen"] as! String
        let held = f.watch("a", seen: seen)
        #expect(await held.answer(within: 0.2) == nil)
        f.service.press(.toggle)
        f.h.run(0.2)
        let changed = await held.answer()
        #expect(changed?.body["state"] as? String == "reading")
        #expect(changed?.body["replyId"] as? String == "r1")
        #expect(changed?.body["known"] as? Bool == true)
        // Which segment is playing comes with the next change.
        let next = f.watch("a", seen: changed?.body["seen"] as! String)
        let playing = await next.answer(within: 0.3)
        #expect((playing?.body ?? changed!.body)["segmentId"] as? String == "s0")
        now.drop(); held.drop(); next.drop()
    }

    /// What a session is told it is wanted for, if anything.
    private func wanted(_ f: Fixture, _ session: String) async -> String? {
        let client = f.watch(session, seen: "")
        defer { client.drop() }
        return await client.answer()?.body["wanted"] as? String
    }

    @Test func theReadKeyAsksASessionWithNoReplyForOneAndReadsIt() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a", "focus": "focused", "at": 1])
        #expect(await wanted(f, "a") == nil)
        f.service.press(.toggle)
        let number = try #require(await wanted(f, "a"))
        // A second press while waiting asks for nothing more.
        f.service.press(.toggle)
        #expect(await wanted(f, "a") == number)
        _ = await f.post("/reply", ["session": "a", "asked": number, "reply": f.reply("r1", first)])
        f.h.run(0.2)
        #expect(f.h.player.state(of: "a") == .reading)
        #expect(f.h.voice.texts == [first])
        #expect(await wanted(f, "a") == nil)
    }

    @Test func withNothingInTheConversationTheAnswerIsTheNothingToReadSound() async throws {
        let f = try Fixture(testControl: true)
        _ = await f.post("/hello", ["session": "a", "focus": "focused", "at": 1])
        f.service.press(.toggle)
        #expect(await f.post("/test/state")?.body["alerts"] as? Int == 0)
        let number = try #require(await wanted(f, "a"))
        _ = await f.post("/reply", ["session": "a", "asked": number])
        #expect(await f.post("/test/state")?.body["alerts"] as? Int == 1)
        #expect(f.h.player.state(of: "a") == .idle)
    }

    @Test func aDroppedConnectionEndsTheSession() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a", "focus": "focused", "at": 1, "reply": f.reply("r1", first)])
        let client = await f.heldWatch("a")
        await f.settle()
        f.service.press(.toggle)
        let second = f.watch("a", seen: "reading|r1||")
        await f.settle()
        client.drop()
        second.drop()
        await f.settle()
        f.clock.time += 5
        f.service.tick()
        #expect(f.service.sessions.isEmpty)
        #expect(f.h.player.state(of: "a") == .idle)
    }

    @Test func theProgramExitsAfterTheIdleTimeWithNoSession() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a"])
        let client = await f.heldWatch("a")
        await f.settle()
        f.clock.time += 20
        f.service.tick()
        #expect(f.quits == 0)
        _ = await f.post("/bye", ["session": "a"])
        f.service.tick()
        f.clock.time += 1799
        f.service.tick()
        #expect(f.quits == 0)
        f.clock.time += 1
        f.service.tick()
        #expect(f.quits == 1)
        client.drop()
    }

    @Test func settingsAreAppliedAndProblemsNamed() async throws {
        let f = try Fixture()
        let settings: [String: Any] = ["speed": 1.5, "keys": ["toggle": "f5", "stop": "zzz"]]
        let hello = await f.post("/hello", ["session": "a", "settings": settings])
        let problems = hello?.body["problems"] as! [String]
        #expect(problems.count == 1)
        #expect(problems[0].contains("zzz"))
        #expect((hello?.body["keys"] as! [String: String])["toggle"] == "F5")
        #expect(f.h.player.rate == 1.5)
        // The same settings again leave a speed set by shortcut alone.
        f.h.player.setRate(2)
        _ = await f.post("/hello", ["session": "b", "settings": settings])
        #expect(f.h.player.rate == 2)
    }
}

@Suite struct VersionTests {
    @Test func thePluginAndTheProgramAgreeOnTheVersion() throws {
        let plugin = URL(fileURLWithPath: #filePath)
            .appendingPathComponent("../../../../hooks/helper.ts").standardized
        let text = try String(contentsOf: plugin, encoding: .utf8)
        #expect(text.contains("export const PROGRAM = \(programVersion)\n"))
    }
}
