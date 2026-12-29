// The connection to the Mac program, which owns the voice and the shortcuts.
//
// Each session holds one request open to the program. That is how the program
// knows the session still exists, how the session learns what is being read, and
// how it notices that the program stopped. Reply text is kept in memory here and
// sent only over the socket.

import type { EngineInterface } from 'claude-code'

import { follow, forgetReplies, isClassic, moved } from './highlight'
import type { Segment } from './segments'

type $ = EngineInterface

/**
 * The program this plugin needs. Raise it, together with `programVersion` in
 * helper/Sources/vocal/Service.swift, whenever people have to run setup
 * again to get a change.
 */
export const PROGRAM = 8

/** The longest socket path macOS takes is 103 bytes. */
const SOCKET_LIMIT = 103

export type Reply = { id: string; finishedAt: number; segments: Segment[] }
export type Focus = 'focused' | 'blurred' | 'unknown'
export type Settings = { speed: number; keys: Record<string, string> }

/** What the program says about this session's reading, and about its shortcuts. */
export type Reading = {
  state: 'idle' | 'reading' | 'paused'
  replyId?: string
  segmentId?: string
  speed?: number
  keys?: Record<string, string>
}

export type Status = {
  version: number
  problems: string[]
  keys: Record<string, string>
  voice: { name: string; state: 'ready' | 'installing' | 'missing' | 'failed'; detail: string }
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

/** What to tell someone when the program cannot be used. */
export const NOT_READY: Record<Exclude<Installed, 'ready'>, string> = {
  missing: 'To have replies read aloud, run /vocal-setup once.',
  old: 'Vocal was updated. Run /vocal-setup again to keep reading replies aloud.',
  newer: 'Vocal was updated in another session. Restart this session to use it.',
}

let settings: Settings = { speed: 1, keys: {} }
let paths: Paths | undefined
let me = ''
/** Every reply prepared in this conversation, by id, kept current as its words arrive. */
const replies = new Map<string, Reply>()
/** The one a program that has just started is given. */
let latest: string | undefined
let focus: Focus = 'unknown'
let focusAt = 0
/** Whether the running program knows this session. */
let greeted = false
let running = false
let ended = false
/** Whether this session reads each new reply by itself. Never saved to disk. */
export let isAutoSpeak = false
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
  const test = await $.env.get('VOCAL_TEST_DIR')
  const home = (await $.env.get('HOME')) ?? ''
  if (!home) throw new Error('HOME is not set')
  let data = test ? `${test}/data` : ''
  if (!data) {
    try {
      data = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA ?? ''
    } catch {
      data = ''
    }
    data ||= `${home}/Library/Application Support/vocal`
  }
  const run = test ? `${test}/run` : `${home}/.vocal`
  const socket = `${run}/vocal.sock`
  if (new TextEncoder().encode(socket).length > SOCKET_LIMIT) {
    throw new Error(`the socket path is too long for macOS: ${socket}`)
  }
  paths = {
    data,
    run,
    socket,
    program: `${data}/bin/vocal`,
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
  const response = await $.http.fetch(`http://vocal${route}`, {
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

/** As the program last said them, in words. */
let shortcuts: Record<string, string> = {}

/**
 * Keeps the choice where /reload-plugins leaves it. /clear and /resume empty
 * that, so it is put there again after them.
 */
export async function keepAutoSpeak($: $) {
  const { value } = await $.state.get({ plugin: 'vocal', key: 'autospeak' })
  if ((value ?? false) !== isAutoSpeak) await $.state.set({ plugin: 'vocal', key: 'autospeak' }, isAutoSpeak)
}

/** Takes up the choice made before the plugin was loaded again. */
export async function recallAutoSpeak($: $) {
  isAutoSpeak = (await $.state.get({ plugin: 'vocal', key: 'autospeak' })).value === true
}

/** /vocal-autospeak: `on`, `off`, or nothing to switch. Says what holds now. */
export async function autoSpeak($: $, argument: string): Promise<string> {
  const word = argument.trim().toLowerCase()
  if (word && word !== 'on' && word !== 'off') return 'Use /vocal-autospeak on or /vocal-autospeak off.'
  const wanted = word ? word === 'on' : !isAutoSpeak
  if (wanted) {
    const state = await installed($)
    if (state !== 'ready') return isSettingUp ? WAIT : NOT_READY[state]
  }
  isAutoSpeak = wanted
  await keepAutoSpeak($)
  return wanted ? 'Autospeak is on: this session reads each new reply aloud.' : 'Autospeak is off.'
}

/** Puts the shortcuts where replies are drawn from. /clear and /resume empty that, so they are put again after them. */
export async function shareKeys($: $, keys = shortcuts) {
  shortcuts = keys
  const { value: shown } = await $.state.get({ plugin: 'vocal', key: 'keys' })
  // A write draws every reply again, so only a change is written.
  if (JSON.stringify(keys) !== JSON.stringify(shown ?? {})) await $.state.set({ plugin: 'vocal', key: 'keys' }, keys)
}

/** Introduces the session, with everything a program that just started needs. */
export async function hello($: $): Promise<Status> {
  const sent = latest ? replies.get(latest) : undefined
  const sentFocusAt = focusAt
  const answer = await post($, '/hello', { settings, focus, at: focusAt, reply: sent ?? null })
  if (answer.status === 409) {
    const theirs = Number(answer.body.version)
    if (theirs > PROGRAM) {
      say($, 'A newer version of Vocal is running. Restart this session to use it.')
      throw new Error('newer program')
    }
    // An older program is still running: replace it with the one built for this plugin.
    await stop($)
    throw new Error('older program stopped')
  }
  if (answer.status !== 200) throw new Error(`the program answered ${answer.status}`)
  greeted = true
  const status = answer.body as Status
  await shareKeys($, status.keys)
  for (const problem of status.problems) say($, problem)
  // What changed while the hello was on its way.
  const now = latest ? replies.get(latest) : undefined
  if (now && now !== sent) await tell($, '/reply', { reply: now })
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
        say($, NOT_READY[state])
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
        const { state: doing, replyId, segmentId, speed, keys } = answer.body
        reading = { state: doing, replyId, segmentId, keys, ...(speed ? { speed: Number(speed) } : {}) }
        await shareKeys($, keys)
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
      reading = { state: 'idle', keys: reading.keys }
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

/** A reply is prepared. */
export function keep(reply: Reply) {
  replies.set(reply.id, reply)
}

export function replyById(id: string): Reply | undefined {
  return replies.get(id)
}

/**
 * The session's latest reply. `asked` numbers the program's request that it
 * answers. With `speak` the program reads it, unless another session is heard.
 */
export async function finished($: $, reply: Reply, { asked, speak }: { asked?: string; speak?: boolean } = {}) {
  keep(reply)
  latest = reply.id
  await tell($, '/reply', { reply, ...(asked ? { asked } : {}), ...(speak ? { speak } : {}) })
}

/**
 * Has the program read a reply now, or pause or resume it if it is already the
 * reading. The latest reply stays what it was. Gives nothing when it could not
 * be told, and says `installing` when it reads nothing until the voice is there.
 */
export async function play($: $, reply: Reply) {
  keep(reply)
  return tell($, '/play', { reply })
}

/** A control under a reply does what its shortcut does. False when it could not be told. */
export async function pressKey($: $, command: string) {
  const answer = await tell($, '/press', { command })
  return answer !== undefined && answer.known !== false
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
  const reply = replies.get(replyId)
  const at = reply ? reply.segments.findIndex(segment => segment.id === first.id) : -1
  if (reply && at >= 0) {
    const rest = reply.segments.slice(at + originals.length)
    keep({ ...reply, segments: [...reply.segments.slice(0, at), ...segments, ...rest] })
  }
  const through = originals.length > 1 ? originals[originals.length - 1]!.id : undefined
  const answer = await tell($, '/replace', { replyId, segmentId: first.id, through, segments })
  return answer?.replaced as boolean | undefined
}

function drop() {
  replies.clear()
  latest = undefined
  forgetReplies()
}

/** The conversation was cleared or swapped: there is no last reply. */
export async function forget($: $) {
  drop()
  // Short, because a session that is ending waits only a moment for this.
  await tell($, '/forget', {}, 500)
}

export async function goodbye($: $) {
  ended = true
  drop()
  await tell($, '/bye', {}, 500)
}

/** What works and what is missing. */
export async function check($: $, wording: string): Promise<string> {
  const lines: string[] = []
  lines.push((await needs($)).text)
  const state = await installed($)
  lines.push(
    `Program: ${
      { missing: 'not built (run /vocal-setup)', old: 'out of date (run /vocal-setup)', ready: 'built', newer: 'newer than this session (restart it)' }[state]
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
    const { name, state: voiceState, detail } = running.voice
    lines.push(`Voice: ${name}, ${voiceState}${detail ? ` (${detail})` : ''}. Speed: ${running.speed}x`)
    for (const problem of running.problems) lines.push(`Problem: ${problem}`)
  } else {
    lines.push('Running: no')
  }
  lines.push(
    focus === 'unknown'
      ? 'Focus: this terminal has not reported focus yet (switch to another window and back; in tmux, turn on focus-events)'
      : `Focus: this terminal reports it (now ${focus})`,
  )
  lines.push(wording)
  lines.push(`Autospeak: ${isAutoSpeak ? 'on' : 'off'} (in this session)`)
  const { program, socket } = await locate($)
  lines.push(`Program file: ${program}`)
  lines.push(`Socket: ${socket}`)
  return lines.join('\n')
}

/** Runs setup.sh, which /vocal-setup shares with those who set Vocal up from a shell. */
function script($: $, args: string[], timeoutMs: number) {
  return $.process.run(['/bin/bash', `${$.plugin.root}/setup.sh`, ...args], { timeoutMs })
}

/** Whether this Mac has what Vocal needs, in words. Changes nothing. */
async function needs($: $): Promise<{ isMet: boolean; text: string }> {
  try {
    const { exitCode, stdout } = await script($, ['check'], 30000)
    if (stdout.trim()) return { isMet: exitCode === 0, text: stdout.trim() }
  } catch {
    // Said below.
  }
  return { isMet: false, text: 'This Mac could not be checked.' }
}

/** How long setup follows the voice before it stops waiting. */
const VOICE_WAIT = 600000
/** What to tell someone who wants to hear a reply before setup is done. */
export const WAIT = "Vocal is still being set up. Speak works as soon as it is ready."
const CLASSIC = 'The Vocal row and the highlighting need fullscreen mode (/tui fullscreen). The shortcuts work without it.'
/** Whether this session is setting the program up. */
export let isSettingUp = false

/** One line by the prompt that setup keeps up to date; no text takes it away. A line may stay a minute. */
function progress($: $, text?: string) {
  $.ui.toast(text && `Vocal: ${text}`, { place: 'bar', key: 'setup', timeoutMs: 60000 })
}

/** What setup says about how it ended. */
function outcome({ state, detail }: Status['voice'], keys: Status['keys']) {
  const press = `press ${keys.toggle} to hear the last reply.`
  if (state === 'ready') return `Vocal is ready: ${press}`
  if (state === 'installing') return WAIT
  const works = `Vocal works with your Mac's own voice: ${press}`
  return `${works} The better voice could not be set up: ${detail.replace(/\.$/, '')}. Run /vocal-setup again to retry.`
}

/** Shows the steps of the voice until it is ready or has failed. */
async function followVoice($: $, voice: Status['voice']) {
  const enough = (await $.clock.now()) + VOICE_WAIT
  while (!ended && voice.state === 'installing' && (await $.clock.now()) < enough) {
    progress($, voice.detail)
    await $.clock.sleep(2000)
    // A program that stopped is started again by the connection, and asked again.
    voice = await post($, '/status').then(answer => (answer.body as Status).voice, () => voice)
  }
  progress($)
  return voice
}

/**
 * Starts setting up and answers at once. The work is not part of the command: a
 * command holds back what is typed meanwhile, and sending that anyway, or Esc,
 * would cancel it half way.
 */
export async function setup($: $): Promise<string> {
  if (isSettingUp) return WAIT
  const { isMet, text } = await needs($)
  if (!isMet) return `${text}\nNothing was changed.`
  isSettingUp = true
  void install($)
    .catch((error: unknown) => `Vocal was not set up: ${error instanceof Error ? error.message : error}. Run /vocal-setup again to retry.`)
    .then(text => {
      isSettingUp = false
      if (!ended) void $.ui.log(text)
    })
  return 'Setting up Vocal, which takes about two minutes. Keep working: a message here says when it is ready.'
}

/** Builds, installs and starts the program, and waits for its voice. Says how it ended. */
async function install($: $): Promise<string> {
  const { data } = await locate($)
  progress($, 'Building. This takes about a minute.')
  const built = await script($, ['program', data], 600000)
  progress($)
  if (built.exitCode !== 0) {
    const why = built.stdout.split('\n').find(line => line.startsWith('error: '))
    return why?.slice(7) ?? 'Vocal did not build.'
  }
  // Stopped only now, so that a session that restarts it gets the new one.
  await stop($)
  greeted = false
  told.clear()
  await start($)
  try {
    const { keys, voice } = await status($)
    const said = outcome(await followVoice($, voice), keys)
    return isClassic ? `${said} ${CLASSIC}` : said
  } catch {
    return 'Vocal is installed but the program is not answering. Run /vocal-check to see why.'
  }
}
