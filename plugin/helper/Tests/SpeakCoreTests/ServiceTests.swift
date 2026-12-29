import Foundation
import SpeakCore
import Testing
@testable import speak_helper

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
    var voices: [String] = []
    var service: Service!
    var server: Server!

    var socketPath: String { RunFolder.socketPath(folder) }

    init(testControl: Bool = false) throws {
        try RunFolder.prepare(folder)
        service = Service(
            player: h.player, shortcuts: registry,
            selectVoice: { [unowned self] in voices.append($0); return $0 != "nope" },
            voiceName: { "test" }, alert: {}, testControl: testControl,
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

    /// Lets the server read what clients have sent.
    func settle() async { try? await Task.sleep(for: .milliseconds(60)) }
}

@MainActor
@Suite struct ServiceTests {
    @Test func theFolderCanBeOpenedOnlyByItsOwner() throws {
        let f = try Fixture()
        let mode = try FileManager.default.attributesOfItem(atPath: f.folder)[.posixPermissions] as! NSNumber
        #expect(mode.intValue == 0o700)
        // One that was open to others is closed.
        chmod(f.folder, 0o755)
        try RunFolder.prepare(f.folder)
        #expect(try FileManager.default.attributesOfItem(atPath: f.folder)[.posixPermissions] as! NSNumber == 0o700)
    }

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
        f.service.press(.toggle)
        f.h.run(0.2)
        #expect(f.h.voice.texts == [first])
        #expect(f.h.player.state(of: "a") == .reading)
    }

    @Test func oneSegmentIsReplacedByTwo() async throws {
        let f = try Fixture(testControl: true)
        let table: [String: Any] = [
            "id": "r1", "finishedAt": 1,
            "segments": [["id": "s0", "text": "a plain table.", "start": 0, "end": 9, "pending": true]],
        ]
        _ = await f.post("/hello", ["session": "a", "focus": "focused", "at": 1, "reply": table])
        f.service.press(.toggle)
        f.h.run(0.5)
        #expect(f.h.voice.texts.isEmpty)
        let answer = await f.post("/replace", [
            "session": "a", "replyId": "r1", "segmentId": "s0",
            "segments": [
                ["id": "s0.0", "text": "One sentence.", "start": 0, "end": 9],
                ["id": "s0.1", "text": "Another one.", "start": 0, "end": 9],
            ],
        ])
        #expect(answer?.body["replaced"] as? Bool == true)
        #expect(f.service.sessions.reply(of: "a")?.segments.map(\.id) == ["s0.0", "s0.1"])
        f.h.run(4)
        #expect(f.h.voice.texts == ["One sentence.", "Another one."])
    }

    @Test func aRunOfSegmentsIsReplacedByOne() async throws {
        let f = try Fixture()
        let lines: [String: Any] = [
            "id": "r1", "finishedAt": 1,
            "segments": ["s0", "s1", "s2"].map { ["id": $0, "text": "line \($0)", "start": 0, "end": 9] },
        ]
        _ = await f.post("/hello", ["session": "a", "focus": "focused", "at": 1, "reply": lines])
        let answer = await f.post("/replace", [
            "session": "a", "replyId": "r1", "segmentId": "s0", "through": "s1",
            "segments": [["id": "s0.0", "text": "One sentence.", "start": 0, "end": 9]],
        ])
        #expect(answer?.body["replaced"] as? Bool == true)
        #expect(f.service.sessions.reply(of: "a")?.segments.map(\.id) == ["s0.0", "s2"])
    }

    @Test func aPendingSegmentSentWithAFallbackReadsItWhenNothingComes() async throws {
        let f = try Fixture()
        let waiting: [String: Any] = [
            "id": "r1", "finishedAt": 1,
            "segments": [[
                "id": "p0", "text": "", "start": 0, "end": 9, "pending": true,
                "fallback": [["id": "s0", "text": "The original.", "start": 0, "end": 9]],
            ]],
        ]
        _ = await f.post("/hello", ["session": "a", "focus": "focused", "at": 1, "reply": waiting])
        f.service.press(.toggle)
        f.h.run(4)
        #expect(f.h.voice.texts == ["The original."])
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

    @Test func aNewReadingDoesNotNameTheSegmentTheLastOneEndedOn() async throws {
        let f = try Fixture(testControl: true)
        let pieces = ["s0", "s1"].map { ["id": $0, "text": first, "start": 0, "end": 1] as [String: Any] }
        let reply: [String: Any] = ["id": "r1", "finishedAt": 1, "segments": pieces]
        _ = await f.post("/hello", ["session": "a", "focus": "focused", "at": 1, "reply": reply])
        func segmentId() async -> String? {
            let sessions = await f.post("/test/state")?.body["sessions"] as? [[String: Any]]
            return sessions?.first?["segmentId"] as? String
        }
        f.service.press(.toggle)
        f.h.run(2.5)
        #expect(await segmentId() == "s1")
        f.service.press(.stop)
        f.service.press(.toggle)
        #expect(await segmentId() == nil)
        f.h.run(0.2)
        #expect(await segmentId() == "s0")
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

    @Test func aReplyNobodyIsWaitingForDoesNotStartByItself() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a", "focus": "focused", "at": 1])
        f.service.press(.toggle)
        let number = try #require(await wanted(f, "a"))
        f.clock.time += 11
        _ = await f.post("/reply", ["session": "a", "asked": number, "reply": f.reply("r1", first)])
        #expect(f.h.player.state(of: "a") == .idle)
        // It is held like any other, and read on the next press.
        f.service.press(.toggle)
        #expect(f.h.player.state(of: "a") == .reading)
    }

    @Test func aNewMessageEndsTheWait() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a", "focus": "focused", "at": 1])
        f.service.press(.toggle)
        let number = try #require(await wanted(f, "a"))
        _ = await f.post("/prompt", ["session": "a", "at": 2, "discard": true])
        _ = await f.post("/reply", ["session": "a", "asked": number, "reply": f.reply("r1", first)])
        #expect(f.h.player.state(of: "a") == .idle)
    }

    @Test func withNoSessionInFocusAndNoReplyHeldTheNewestSessionIsAsked() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "b"])
        _ = await f.post("/hello", ["session": "a"])
        f.service.press(.toggle)
        #expect(await wanted(f, "a") != nil)
        #expect(await wanted(f, "b") == nil)
    }

    @Test func aWatchHeldLongEnoughIsAnsweredAndTheSessionStays() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a"])
        let client = f.watch("a", seen: "idle|||")
        await f.settle()
        f.clock.time += 26
        f.service.tick()
        #expect(await client.answer()?.body["known"] as? Bool == true)
        f.clock.time += 4
        f.service.tick()
        #expect(f.service.sessions.ids == ["a"])
        client.drop()
    }

    @Test func aDroppedConnectionEndsTheSession() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a", "focus": "focused", "at": 1, "reply": f.reply("r1", first)])
        let client = f.watch("a", seen: "idle|||")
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

    @Test func sayingGoodbyeEndsTheSessionAtOnce() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a"])
        _ = await f.post("/bye", ["session": "a"])
        #expect(f.service.sessions.isEmpty)
        #expect(await f.post("/focus", ["session": "a", "focus": "focused"])?.body["known"] as? Bool == false)
    }

    @Test func theProgramExitsAfterTheIdleTimeWithNoSession() async throws {
        let f = try Fixture()
        _ = await f.post("/hello", ["session": "a"])
        let client = f.watch("a", seen: "idle|||")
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
        let settings: [String: Any] = ["voice": "nope", "speed": 1.5, "keys": ["toggle": "f5", "stop": "zzz"]]
        let hello = await f.post("/hello", ["session": "a", "settings": settings])
        let problems = hello?.body["problems"] as! [String]
        #expect(problems.count == 2)
        #expect(problems[0].contains("zzz") && problems[1].contains("nope"))
        #expect((hello?.body["keys"] as! [String: String])["toggle"] == "F5")
        #expect(f.h.player.rate == 1.5)
        // The same settings again leave a speed set by shortcut alone.
        f.h.player.setRate(2)
        _ = await f.post("/hello", ["session": "b", "settings": settings])
        #expect(f.h.player.rate == 2)
    }

    @Test func testRoutesAreOffUnlessAskedFor() async throws {
        let off = try Fixture()
        #expect(await off.post("/test/state")?.status != 200)
        #expect(await off.post("/test/press", ["command": "toggle"])?.status != 200)
        let on = try Fixture(testControl: true)
        _ = await on.post("/hello", ["session": "a", "focus": "focused", "at": 1, "reply": on.reply("r1", first)])
        let state = await on.post("/test/press", ["command": "toggle"])
        #expect(state?.body["playing"] as? String == "a")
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
