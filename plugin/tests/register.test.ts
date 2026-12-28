// What a session sends the program, and what it says when it cannot.

import { expect, test } from 'claude-code/testing'

import { PROGRAM } from '../hooks/helper'
import { withPending } from '../hooks/replacements'
import { toSegments } from '../hooks/segments'
import { START, answered, pause, typed, until, world } from './fake'

const REPLY = 'Done. I changed `MAX_RETRY_COUNT` in the config.\n\n```\na\nb\n```\n'

test('a finished reply is sent once with its segments', async ($, on) => {
  const { sent } = world(on)
  await $.session.start(START)
  await until(() => sent('/watch').length >= 1)
  await $.turn.complete(answered(REPLY))
  await until(() => sent('/reply').length === 1)
  await pause()
  expect(sent('/reply')).toHaveLength(1)
  expect(sent('/reply')[0]!.body.reply.segments).toEqual(withPending(toSegments(REPLY)))
  expect(sent('/reply')[0]!.socketPath).toBe('/Users/me/.claude-speak/speak.sock')
})

test("a subagent's finished reply is not sent", async ($, on) => {
  const { sent } = world(on)
  await $.session.start(START)
  await until(() => sent('/watch').length >= 1)
  await $.turn.complete(answered(REPLY, { agentId: 'agent-1' }))
  await pause()
  expect(sent('/reply')).toHaveLength(0)
})

test('an interrupted reply is sent when it has text and not when it has none', async ($, on) => {
  const { sent } = world(on)
  await $.session.start(START)
  await until(() => sent('/watch').length >= 1)
  await $.turn.complete(answered('', { reason: 'aborted', isAborted: true }))
  await pause()
  expect(sent('/reply')).toHaveLength(0)
  await $.turn.complete(answered('Half a sentence', { reason: 'aborted', isAborted: true }))
  await until(() => sent('/reply').length === 1)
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
})

test('setup run in another session is picked up without a restart', async ($, on) => {
  const { state, clock, sent } = world(on, { built: false })
  await $.session.start(START)
  await until(() => state.messages.length === 1)
  state.built = true
  await clock.advance(5000)
  await until(() => sent('/hello').length === 1)
})

test('after an update that needs a new program, one message says so and the old one is not used', async ($, on) => {
  const { state, clock } = world(on, { version: 0 })
  await $.session.start(START)
  await until(() => state.messages.length === 1)
  await clock.advance(30000)
  await pause()
  expect(state.messages).toEqual(['speak was updated. Run /speak-setup again to keep reading replies aloud.'])
  expect(state.requests).toHaveLength(0)
  expect(state.runs).toHaveLength(0)
})

test('after an update that needs no new program, reading works with no message', async ($, on) => {
  const { state, sent } = world(on)
  await $.session.start(START)
  await until(() => sent('/watch').length >= 1)
  expect(state.messages).toHaveLength(0)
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

test('setup builds into the data folder, installs, starts and says which key', async ($, on) => {
  const { state } = world(on, { built: false })
  state.running = 0
  const answer = await $.command.run(typed('speak-setup'))
  expect(answer.text).toBe('The reader is installed and running. Press Option+R to hear the last reply.')
  const build = state.runs.find(argv => argv.includes('build'))!
  expect(build).toContain('/data/build')
  expect(state.writes).toEqual([{ path: '/data/installed.json', content: `{"version":${PROGRAM}}` }])
  expect(state.runs.at(-1)).toEqual(['/data/bin/speak-helper', '--start', '--dir', '/Users/me/.claude-speak'])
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
})

test(
  'the settings go to the program and a problem with them is said once',
  { options: { voice: 'Daniel', speed: 1.5, key_toggle: 'f5', key_stop: 'banana' } },
  async ($, on) => {
    const { state, sent } = world(on)
    state.problems = ['"banana" is not a usable shortcut for Stop, so Option+X is used.']
    await $.session.start(START)
    await until(() => sent('/watch').length >= 1)
    expect(sent('/hello')[0]!.body.settings).toEqual({
      voice: 'Daniel',
      speed: 1.5,
      keys: { toggle: 'f5', stop: 'banana', back: '', forward: '', slower: '', faster: '' },
    })
    await $.command.run(typed('speak-check'))
    expect(state.messages).toEqual(state.problems)
  },
)
