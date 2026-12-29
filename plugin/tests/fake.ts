// A stand-in for everything outside the plugin: the files, the processes and the
// Mac program at the other end of the socket.

import { mock } from 'claude-code/testing'

import { PROGRAM } from '../hooks/helper'

// The kit runs tests where timers exist; the mod's own types have none.
declare const setTimeout: (fn: () => void, ms: number) => unknown

export type Request = { route: string; body: any; socketPath: string }

export function world(on: any, options: { built?: boolean; version?: number; theirs?: number; tools?: boolean; home?: string; terminal?: string } = {}) {
  const state = {
    built: options.built ?? true,
    version: options.version ?? PROGRAM,
    /** The version of the program that is running, or 0 when none is. */
    running: options.theirs ?? PROGRAM,
    tools: options.tools ?? true,
    requests: [] as Request[],
    runs: [] as (readonly string[])[],
    /** Why the next build fails, when it does. */
    broken: '',
    commands: [] as { name: string; argumentHint?: string }[],
    messages: [] as string[],
    hookEnvCalls: 0,
    reading: { state: 'idle' } as Record<string, string>,
    problems: [] as string[],
    keys: { toggle: 'Option+R', stop: 'Option+X', back: 'Option+<', forward: 'Option+>', slower: 'Option+Down', faster: 'Option+Up' } as Record<string, string>,
    /** The requests made to Haiku, and what it says to the next one. */
    asked: [] as { model: string; system: string; prompt: string; effort?: string; maxTokens?: number }[],
    model: { fails: { reason: 'empty-reply' } } as { text?: string; fails?: Record<string, unknown>; hangs?: boolean },
    toasts: [] as string[],
    voice: { name: 'Samantha', state: 'installing', detail: '' },
    /** Whether the program still waits for its voice, and so reads nothing. */
    settingUp: false,
    /** What the program says to a replacement, and what it waits for before saying it. */
    taken: true,
    replacing: undefined as Promise<void> | undefined,
    /** The conversation's rows. */
    rows: [] as { role: 'user' | 'assistant'; text: string; uuid: string; toolUses: never[] }[],
    /** Requests that found no program, and what a look at the files then waits for. */
    refused: 0,
    hold: undefined as Promise<void> | undefined,
    held: 0,
  }
  const clock = mock.clock(on, { now: 1000 })
  mock.env(on, { HOME: options.home ?? '/Users/me', ...(options.terminal ? { TERM_PROGRAM: options.terminal } : {}) })
  const done = (value: unknown) => ({ value })
  const ran = (exitCode: number, stdout = '') => done({ exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })

  const usage = { input_tokens: 1, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  on('model.complete', async (_: any, e: any) => {
    state.asked.push(e)
    if (state.model.hangs) await clock.sleep(600000)
    if (state.model.fails) return done({ isAnswered: false, usage, ...state.model.fails })
    return done({ isAnswered: true, text: state.model.text, usage })
  })

  on('session.start', () => ({ cwd: '/work' }))
  on('session.end', () => ({ sessionId: 's' }))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('command.register', (_: any, e: any) => (state.commands.push(e), done(undefined)))
  on('session.id', () => done('session-1'))
  on('session.messages', () => done(state.rows))
  on('ui.log', (_: any, e: any) => (state.messages.push(e.text), done(undefined)))
  on('ui.toast', (_: any, e: any) => (state.toasts.push(e.text), done(undefined)))
  on('process.hookEnv', () => (state.hookEnvCalls++, done({ CLAUDE_PLUGIN_DATA: '/data' })))
  on('fs.exists', async () => {
    if (state.hold && state.refused) {
      state.held++
      await state.hold
    }
    return done(state.built)
  })
  on('fs.read', () => done(JSON.stringify({ version: state.version })))
  on('process.run', (_: any, e: any) => {
    const argv: string[] = e.argv
    state.runs.push(argv)
    if (argv[1]?.endsWith('/setup.sh')) {
      if (argv[2] === 'check') {
        return state.tools
          ? ran(0, 'This Mac has what Vocal needs.\n')
          : ran(1, "Apple's command line tools are needed and are not installed. Run `xcode-select --install`, then set up again.\n")
      }
      if (state.broken) return ran(1, `error: ${state.broken}\n`)
      state.built = true
      state.version = PROGRAM
      return ran(0)
    }
    if (argv[1] === '--start') {
      if (!state.running) state.running = PROGRAM
      return ran(0)
    }
    return ran(0)
  })
  on('http.fetch', async (_: any, e: any) => {
    const route = e.url.replace('http://vocal', '')
    const body = JSON.parse(e.init.body)
    if (!state.running) {
      state.refused++
      return { deny: 'connect ENOENT' }
    }
    state.requests.push({ route, body, socketPath: e.init.socketPath })
    const { keys } = state
    const answer = (status: number, value: unknown) => done({ status, ok: status === 200, headers: {}, text: JSON.stringify(value) })
    if (route === '/shutdown') {
      state.running = 0
      return answer(200, {})
    }
    if (body.version !== state.running) return answer(409, { version: state.running })
    if (route === '/hello' || route === '/status') {
      return answer(200, { version: PROGRAM, problems: state.problems, keys, voice: state.voice, speed: 1, sessions: 1 })
    }
    if (route === '/watch') {
      // Held, as the program holds it, until there is something else to say.
      const key = () => Object.values(state.reading).join('|')
      if (body.seen === key()) await clock.sleep(25000)
      return answer(200, { known: true, seen: key(), keys, ...state.reading })
    }
    if (route === '/replace') {
      await state.replacing
      return answer(200, { known: true, replaced: state.taken })
    }
    if (route === '/play') return answer(200, { known: true, installing: state.settingUp })
    return answer(200, { known: true })
  })

  const sent = (route: string) => state.requests.filter(request => request.route === route)
  return { state, clock, sent }
}

/** Waits for work the plugin does without anything waiting on it. */
export async function until(condition: () => boolean, what = 'the plugin') {
  for (let i = 0; i < 400; i++) {
    if (condition()) return
    await new Promise<void>(resolve => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${what}`)
}

export const pause = () => new Promise<void>(resolve => setTimeout(resolve, 80))

export const START = { cwd: '/work', surface: 'terminal', isInteractive: true } as const

export const answered = (answer: string, more: Record<string, unknown> = {}) =>
  ({ turnId: 't', reason: 'answer', answer, durationMs: 1, isAborted: false, ...more }) as any

/** A command as the person types it. */
export const typed = (command: string) => ({ command, args: '' }) as any
