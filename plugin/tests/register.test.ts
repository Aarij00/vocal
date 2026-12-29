// What a session sends the program, and what it says when it cannot.

import { expect, test } from 'claude-code/testing'

import { PROGRAM } from '../hooks/helper'
import { toSegments } from '../hooks/segments'
import { START, answered, pause, typed, until, world } from './fake'

const REPLY = 'Done. I changed `MAX_RETRY_COUNT` in the config.\n\n```\na\nb\n```\n'

test('a finished reply is sent once, waiting for its words', async ($, on) => {
  const { sent } = world(on)
  await $.session.start(START)
  await until(() => sent('/watch').length >= 1)
  await $.turn.complete(answered(REPLY))
  await until(() => sent('/reply').length === 1)
  await pause()
  expect(sent('/reply')).toHaveLength(1)
  const { segments } = sent('/reply')[0]!.body.reply
  expect(segments).toHaveLength(1)
  expect(segments[0].pending).toBe(true)
  expect(segments[0].fallback).toEqual(toSegments(REPLY))
  expect(sent('/reply')[0]!.socketPath).toBe('/Users/me/.speak-it/speak.sock')
})

test("a subagent's reply and an empty one are not sent", async ($, on) => {
  const { sent } = world(on)
  await $.session.start(START)
  await until(() => sent('/watch').length >= 1)
  await $.turn.complete(answered(REPLY, { agentId: 'agent-1' }))
  await $.turn.complete(answered('', { reason: 'aborted', isAborted: true }))
  await pause()
  expect(sent('/reply')).toHaveLength(0)
})

test('with the program not built, the session works and one message says to run setup', async ($, on) => {
  const { state, clock } = world(on, { built: false })
  await $.session.start(START)
  await until(() => state.messages.length === 1)
  await $.turn.complete(answered(REPLY))
  await clock.advance(30000)
  await pause()
  expect(state.messages).toEqual(['To have replies read aloud, run /speak-setup once.'])
  expect(state.requests).toHaveLength(0)
  expect(state.runs).toHaveLength(0)
  // Setup run in another session is picked up without a restart.
  state.built = true
  await clock.advance(5000)
  await until(() => state.requests.some(request => request.route === '/hello'))
})

test('after an update that needs a new program, one message says so and the old one is not used', async ($, on) => {
  const { state, clock } = world(on, { version: 0 })
  await $.session.start(START)
  await until(() => state.messages.length === 1)
  await clock.advance(30000)
  await pause()
  expect(state.messages).toEqual(['Speak It was updated. Run /speak-setup again to keep reading replies aloud.'])
  expect(state.requests).toHaveLength(0)
  expect(state.runs).toHaveLength(0)
})

test('setup without the developer tools says how to get them and changes nothing', async ($, on) => {
  const { state } = world(on, { built: false, tools: false })
  const answer = await $.command.run(typed('speak-setup'))
  expect(answer.text).toContain('xcode-select --install')
  expect(answer.text).toContain('Nothing was changed')
  expect(state.runs).toEqual([['/usr/bin/xcode-select', '--print-path']])
  expect(state.writes).toHaveLength(0)
  expect(state.hookEnvCalls).toBe(0)
})

test('setup builds, installs the program and the voice files, starts and says which key', async ($, on) => {
  const { state } = world(on, { built: false })
  state.running = 0
  const answer = await $.command.run(typed('speak-setup'))
  expect(answer.text).toBe(
    'Speak It works now: press Option+R to hear the last reply. A better voice is downloading (about 220 MB) and will be used once it is there.',
  )
  const build = state.runs.find(argv => argv.includes('build'))!
  expect(build).toContain('/data/build')
  expect(build).toContain('speak-it')
  const install = state.runs.find(argv => argv[0] === '/bin/sh')!
  for (const file of ['install.sh', 'worker.py', 'requirements.txt']) expect(install[2]).toContain(file)
  expect(install[4]).toBe('/data')
  expect(install[6]).toContain('/kokoro')
  expect(state.writes).toEqual([{ path: '/data/installed.json', content: `{"version":${PROGRAM}}` }])
  expect(state.runs.at(-1)).toEqual(['/data/bin/speak-it', '--start', '--dir', '/Users/me/.speak-it'])
})

test('the check says what works and what is missing', async ($, on) => {
  const { state } = world(on, { built: false, tools: false })
  const missing = await $.command.run(typed('speak-check'))
  expect(missing.text).toContain('Apple developer tools: missing')
  expect(missing.text).toContain('Program: not built')
  expect(missing.text).toContain('Running: no')
  state.built = state.tools = true
  state.problems = ['"banana" is not a usable shortcut for Stop, so Option+X is used.']
  const working = await $.command.run(typed('speak-check'))
  expect(working.text).toContain('Program: built')
  expect(working.text).toContain('read/pause Option+R')
  expect(working.text).toContain('Problem: "banana"')
  expect(working.text).toContain('Voice: Samantha, installing')
})

test(
  'the settings go to the program and a problem with them is said once',
  { options: { speed: 1.5, key_toggle: 'f5', key_stop: 'banana' } },
  async ($, on) => {
    const { state, sent } = world(on)
    state.problems = ['"banana" is not a usable shortcut for Stop, so Option+X is used.']
    await $.session.start(START)
    await until(() => sent('/watch').length >= 1)
    expect(sent('/hello')[0]!.body.settings).toEqual({
      speed: 1.5,
      keys: { toggle: 'f5', stop: 'banana', back: '', forward: '', slower: '', faster: '' },
    })
    await $.command.run(typed('speak-check'))
    expect(state.messages).toEqual(state.problems)
  },
)
