// The connection to the Mac program, which owns the voice and the shortcuts.
//
// Each session holds one request open to the program. That is how the program
// knows the session still exists, how the session learns what is being read, and
// how it notices that the program stopped. Reply text is kept in memory here and
// sent only over the socket.

import type { EngineInterface } from 'claude-code'

import { follow, forgetReplies, moved } from './highlight'
import { rewriteReport } from './replacements'
import type { Segment } from './segments'

type $ = EngineInterface

/**
 * The program this plugin needs. Raise it, together with `programVersion` in
 * helper/Sources/speak-helper/Service.swift, whenever people have to run setup
 * again to get a change.
 */
export const PROGRAM = 4

/** The longest socket path macOS takes is 103 bytes. */
const SOCKET_LIMIT = 103

export type Reply = { id: string; finishedAt: number; segments: Segment[] }
export type Focus = 'focused' | 'blurred' | 'unknown'
export type Settings = { voice: string; speed: number; keys: Record<string, string> }

/** What the program says about this session's reading. */
export type Reading = { state: 'idle' | 'reading' | 'paused'; replyId?: string; segmentId?: string }

export type Status = {
  version: number
  problems: string[]
  keys: Record<string, string>
  voice: string
  speed: number
  sessions: number
}

type Paths = {
  /** Where the built program lives. Survives plugin updates. */
  data: string
  /** Holds the socket. Only its owner can open it. */
  run: string
  socket: string
  program: string
  /** Options the program is started with. */
  options: string[]
}

export type Installed = 'missing' | 'old' | 'ready' | 'newer'

let settings: Settings = { voice: '', speed: 1, keys: {} }
let paths: Paths | undefined
let me = ''
let latest: Reply | null = null
let focus: Focus = 'unknown'
let focusAt = 0
/** Whether the running program knows this session. */
let greeted = false
let running = false
let ended = false
/** What the program last said about this session's reading. */
export let reading: Reading = { state: 'idle' }
const told = new Set<string>()

export function configure(values: Settings) {
  settings = values
}

/** Says something in the transcript, once for each session. Claude does not read it. */
function say($: $, text: string) {
  if (told.has(text)) return
  told.add(text)
  void $.ui.log(text)
}

export async function locate($: $): Promise<Paths> {
  if (paths) return paths
  // Set only by automated runs, which must not touch the real program, play
  // sound or take shortcuts.
  const test = await $.env.get('CLAUDE_SPEAK_TEST_DIR')
  const home = (await $.env.get('HOME')) ?? ''
  if (!home) throw new Error('HOME is not set')
  let data = test ? `${test}/data` : ''
  if (!data) {
    try {
      data = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA ?? ''
    } catch {
      data = ''
    }
    data ||= `${home}/Library/Application Support/claude-speak`
  }
  const run = test ? `${test}/run` : `${home}/.claude-speak`
  const socket = `${run}/speak.sock`
  if (new TextEncoder().encode(socket).length > SOCKET_LIMIT) {
    throw new Error(`the socket path is too long for macOS: ${socket}`)
  }
  paths = {
    data,
    run,
    socket,
    program: `${data}/bin/speak-helper`,
    options: test ? ['--mute', '--no-shortcuts', '--test-control'] : [],
  }
  return paths
}

export async function installed($: $): Promise<Installed> {
  const { data, program } = await locate($)
  if (!(await $.fs.exists(program))) return 'missing'
  let version = 0
  try {
    version = Number(JSON.parse(await $.fs.read(`${data}/installed.json`)).version)
  } catch {
    return 'old'
  }
  return version === PROGRAM ? 'ready' : version > PROGRAM ? 'newer' : 'old'
}

/** Sends one request. Rejects when the program cannot be reached. */
async function post($: $, route: string, body: Record<string, unknown> = {}, timeoutMs = 5000) {
  const { socket } = await locate($)
  const response = await $.http.fetch(`http://speak${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: PROGRAM, session: me, ...body }),
    socketPath: socket,
    timeoutMs,
  })
  return { status: response.status, body: JSON.parse(response.text) }
}

/**
 * Tells the program something about this session. Never fails. Gives the
 * program's answer, or nothing when it could not be told.
 */
export async function tell($: $, route: string, body: Record<string, unknown> = {}, timeoutMs = 5000) {
  if (!greeted) return
  try {
    const answer = await post($, route, body, timeoutMs)
    if (answer.body.known === false) greeted = false
    return answer.body as Record<string, unknown>
  } catch {
    // The open request notices a program that stopped, and everything is sent again.
    greeted = false
  }
}

/** Starts the program. Any number of sessions can ask at once; one copy results. */
export async function start($: $) {
  const { run, program, options } = await locate($)
  if (ended) return
  await $.process.run([program, '--start', '--dir', run, ...options], { timeoutMs: 20000 })
}

/** Stops the running program, whatever its version. */
export async function stop($: $) {
  try {
    await post($, '/shutdown')
  } catch {
    // None was running.
  }
}

/** Introduces the session, with everything a program that just started needs. */
export async function hello($: $): Promise<Status> {
  const sent = latest
  const sentFocusAt = focusAt
  const answer = await post($, '/hello', { settings, focus, at: focusAt, reply: sent })
  if (answer.status === 409) {
    const theirs = Number(answer.body.version)
    if (theirs > PROGRAM) {
      say($, 'A newer version of speak is running. Restart this session to use it.')
      throw new Error('newer program')
    }
    // An older program is still running: replace it with the one built for this plugin.
    await stop($)
    throw new Error('older program stopped')
  }
  if (answer.status !== 200) throw new Error(`the program answered ${answer.status}`)
  greeted = true
  const status = answer.body as Status
  for (const problem of status.problems) say($, problem)
  // What changed while the hello was on its way.
  if (latest && latest !== sent) await tell($, '/reply', { reply: latest })
  if (focusAt !== sentFocusAt && focus !== 'unknown') await tell($, '/focus', { focus, at: focusAt })
  return status
}

/** The program's state. A session that is connected also gets its settings applied. */
async function status($: $): Promise<Status> {
  if (me) return hello($)
  const answer = await post($, '/status')
  return answer.body as Status
}

/**
 * Keeps the session connected for as long as it is open. Runs in the
 * background: nothing waits for it.
 */
export async function connect($: $, wanted: (asked: string) => void) {
  if (running) return
  running = true
  if (!me) me = `${await $.session.id()}-${await $.clock.now()}-${Math.floor(Math.random() * 1e9)}`
  let seen = ''
  let failures = 0
  let lastAsked = ''
  while (!ended) {
    try {
      const state = await installed($)
      if (state !== 'ready') {
        greeted = false
        say(
          $,
          state === 'missing'
            ? 'To have replies read aloud, run /speak-setup once.'
            : state === 'old'
              ? 'speak was updated. Run /speak-setup again to keep reading replies aloud.'
              : 'speak was updated in another session. Restart this session to use it.',
        )
        await $.clock.sleep(5000)
        continue
      }
      if (!greeted) {
        await hello($)
        seen = ''
        // A program that just started numbers its requests from the beginning.
        lastAsked = ''
      }
      const answer = await post($, '/watch', { seen }, 40000)
      if (answer.status !== 200 || answer.body.known === false) {
        greeted = false
      } else {
        seen = answer.body.seen
        reading = { state: answer.body.state, replyId: answer.body.replyId, segmentId: answer.body.segmentId }
        await follow($, reading)
        // The read key was pressed here and the program has no reply to read.
        const asked = answer.body.wanted as string | undefined
        if (asked && asked !== lastAsked) {
          lastAsked = asked
          wanted(asked)
        }
      }
      failures = 0
    } catch {
      if (ended) break
      greeted = false
      reading = { state: 'idle' }
      await follow($, reading)
      failures += 1
      try {
        // The session can end during any of these waits, and one that is ending
        // must not leave a program running.
        if ((await installed($)) === 'ready' && !ended) await start($)
      } catch {
        // Tried again after the wait.
      }
      await $.clock.sleep(Math.min(60000, 250 * 2 ** Math.min(failures - 1, 8)))
    }
  }
  running = false
}

export async function focusChanged($: $, value: Focus, at: number) {
  focus = value
  focusAt = at
  if (value !== 'unknown') await tell($, '/focus', { focus: value, at })
}

/** The user sent something, so this is the session in use. */
export async function userSent($: $, at: number, discard: boolean) {
  focus = 'focused'
  focusAt = at
  await tell($, '/prompt', { at, discard })
}

/** Replies the program asked for, which it starts reading as they arrive. */
const asks = new Map<string, string>()

export function answers(replyId: string, asked: string) {
  asks.set(replyId, asked)
}

export async function finished($: $, reply: Reply) {
  latest = reply
  const asked = asks.get(reply.id)
  asks.delete(reply.id)
  await tell($, '/reply', { reply, ...(asked ? { asked } : {}) })
}

/** The conversation holds no reply to give. */
export async function nothingToRead($: $, asked: string) {
  await tell($, '/reply', { asked })
}

/** Whether anyone could hear a reply from this session. */
export async function listening($: $): Promise<boolean> {
  return running && !ended && (await installed($)) === 'ready'
}

/**
 * Puts `replacement` where a segment, or a run of them, was: here and in the
 * program. An empty one says that nothing is coming for the one segment given,
 * so it is read without waiting. False when the program left them as they are,
 * because one had started.
 */
export async function replaceSegment($: $, replyId: string, originals: Segment[], replacement: Segment[]) {
  const first = originals[0]!
  const segments = replacement.length ? replacement : [{ ...first, pending: false }]
  // Before the program has them, so that it never names a segment not yet known.
  moved(replyId, segments)
  // Kept current, for a program that has to be given the reply again.
  if (latest?.id === replyId) {
    const at = latest.segments.findIndex(segment => segment.id === first.id)
    if (at >= 0) {
      const rest = latest.segments.slice(at + originals.length)
      latest = { ...latest, segments: [...latest.segments.slice(0, at), ...segments, ...rest] }
    }
  }
  const through = originals.length > 1 ? originals[originals.length - 1]!.id : undefined
  const answer = await tell($, '/replace', { replyId, segmentId: first.id, through, segments })
  return answer?.replaced as boolean | undefined
}

/** The conversation was cleared or swapped: there is no last reply. */
export async function forget($: $) {
  latest = null
  forgetReplies()
  // Short, because a session that is ending waits only a moment for this.
  await tell($, '/forget', {}, 500)
}

export async function goodbye($: $) {
  ended = true
  await tell($, '/bye', {}, 500)
}

/** What works and what is missing. */
export async function check($: $): Promise<string> {
  const lines: string[] = []
  const tools = await hasTools($)
  lines.push(`Apple developer tools: ${tools ? 'installed' : 'missing (run: xcode-select --install)'}`)
  const state = await installed($)
  lines.push(
    `Program: ${
      { missing: 'not built (run /speak-setup)', old: 'out of date (run /speak-setup)', ready: 'built', newer: 'newer than this session (restart it)' }[state]
    }`,
  )
  let running: Status | undefined
  if (state === 'ready') {
    try {
      running = await status($)
    } catch {
      running = undefined
    }
  }
  if (running) {
    const keys = running.keys
    lines.push(`Running: yes, with ${running.sessions} session${running.sessions === 1 ? '' : 's'} connected`)
    lines.push(
      `Shortcuts: read/pause ${keys.toggle}, stop ${keys.stop}, back ${keys.back}, forward ${keys.forward}, slower ${keys.slower}, faster ${keys.faster}`,
    )
    lines.push(`Voice: ${running.voice}. Speed: ${running.speed}x`)
    for (const problem of running.problems) lines.push(`Problem: ${problem}`)
  } else {
    lines.push('Running: no')
  }
  lines.push(
    focus === 'unknown'
      ? 'Focus: this terminal has not reported focus yet (switch to another window and back; in tmux, turn on focus-events)'
      : `Focus: this terminal reports it (now ${focus})`,
  )
  lines.push(rewriteReport())
  const { program, socket } = await locate($)
  lines.push(`Program file: ${program}`)
  lines.push(`Socket: ${socket}`)
  return lines.join('\n')
}

async function hasTools($: $) {
  try {
    // Asked in this order: without the tools, xcrun opens an install window.
    if ((await $.process.run(['/usr/bin/xcode-select', '--print-path'])).exitCode !== 0) return false
    return (await $.process.run(['/usr/bin/xcrun', '--find', 'swift'])).exitCode === 0
  } catch {
    return false
  }
}

/** Builds, installs and starts the program. Answers in a sentence or two. */
export async function setup($: $): Promise<string> {
  if (!(await hasTools($))) {
    return "Apple's developer tools are needed and are not installed. Run `xcode-select --install` in a terminal, then run /speak-setup again. Nothing was changed."
  }
  const { data, program } = await locate($)
  const build = [
    '/usr/bin/xcrun', 'swift', 'build', '--configuration', 'release', '--product', 'speak-helper',
    '--package-path', `${$.plugin.root}/helper`, '--scratch-path', `${data}/build`,
  ]
  void $.ui.toast('Building the reader. This takes about a minute.', { timeoutMs: 60000 })
  const built = await $.process.run(build, { timeoutMs: 600000 })
  if (built.exitCode !== 0) {
    const errors = `${built.stdout}\n${built.stderr}`.split('\n').filter(line => line.includes('error:'))
    return `The reader did not build. ${errors[0]?.slice(0, 300) ?? 'Run `swift build` in the plugin\'s helper folder to see why.'}`
  }
  const where = await $.process.run([...build, '--show-bin-path'], { timeoutMs: 60000 })
  // Moved into place, because writing over a program that ran stops macOS from running it again.
  const install = await $.process.run([
    '/bin/sh', '-c',
    'mkdir -p "$1/bin" && cp "$2/speak-helper" "$1/bin/speak-helper.new" && mv -f "$1/bin/speak-helper.new" "$1/bin/speak-helper"',
    'sh', data, where.stdout.trim(),
  ])
  if (install.exitCode !== 0) return `The reader was built but could not be copied to ${program}.`
  await $.fs.write(`${data}/installed.json`, JSON.stringify({ version: PROGRAM }))
  // Stopped only now, so that a session that restarts it gets the new one.
  await stop($)
  // The build folder is large and only needed again after an update.
  await $.process.run(['/bin/rm', '-rf', `${data}/build`])
  greeted = false
  told.clear()
  await start($)
  try {
    const { keys } = await status($)
    return `The reader is installed and running. Press ${keys.toggle} to hear the last reply.`
  } catch {
    return 'The reader is installed but did not start. Run /speak-check to see why.'
  }
}
