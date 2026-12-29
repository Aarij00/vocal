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
  expect(sent('/reply')[0]!.socketPath).toBe('/Users/me/.vocal/vocal.sock')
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
  expect(state.messages).toEqual(['To have replies read aloud, run /vocal-setup once.'])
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
  expect(state.messages).toEqual(['Vocal was updated. Run /vocal-setup again to keep reading replies aloud.'])
  expect(state.requests).toHaveLength(0)
  expect(state.runs).toHaveLength(0)
})

test('setup without the developer tools says how to get them and changes nothing', async ($, on) => {
  const { state } = world(on, { built: false, tools: false })
  const answer = await $.command.run(typed('vocal-setup'))
  expect(answer.text).toContain('xcode-select --install')
  expect(answer.text).toContain('Nothing was changed')
  expect(state.runs.map(argv => argv.slice(2))).toEqual([['check']])
  expect(state.hookEnvCalls).toBe(0)
})

test('setup builds, installs, starts, and says it is ready only once the voice is', async ($, on) => {
  const { state, clock } = world(on, { built: false })
  state.running = 0
  state.voice.detail = 'Setting up the voice'
  const answer = await $.command.run(typed('vocal-setup'))
  // The command ends at once, so that nothing typed is held back or cancels it.
  expect(answer.text).toContain('Keep working')
  expect((await $.command.run(typed('vocal-setup'))).text).toContain('still being set up')
  await until(() => state.toasts.includes('Vocal: Setting up the voice'))
  expect(state.runs.filter(argv => argv[2] === 'program')).toHaveLength(1)
  state.voice = { ...state.voice, detail: 'Downloading Python' }
  await clock.advance(2000)
  await pause()
  expect(state.messages.filter(message => message.startsWith('Vocal is ready'))).toEqual([])
  state.voice = { name: 'Kokoro', state: 'ready', detail: '' }
  await clock.advance(2000)
  await until(() => state.messages.includes('Vocal is ready: press Option+R to hear the last reply.'))
  // One line, kept up to date and then taken away.
  expect(state.toasts).toEqual([
    'Vocal: Building. This takes about a minute.',
    '',
    'Vocal: Setting up the voice',
    'Vocal: Downloading Python',
    '',
  ])
  const build = state.runs.find(argv => argv[2] === 'program')!
  expect(build[0]).toBe('/bin/bash')
  expect(build[1]).toContain('/setup.sh')
  expect(build[3]).toBe('/data')
  expect(state.runs).toContainEqual(['/data/bin/vocal', '--start', '--dir', '/Users/me/.vocal'])
})

test('a build that fails says why, and leaves the running program alone', async ($, on) => {
  const { state, sent } = world(on, { built: false })
  state.broken = "Vocal did not build. main.swift:1:1: error: cannot find 'x' in scope"
  await $.command.run(typed('vocal-setup'))
  await until(() => state.messages.includes(state.broken))
  expect(sent('/shutdown')).toHaveLength(0)
  expect(state.runs.filter(argv => argv[1] === '--start')).toHaveLength(0)
  // Nothing is left that would stop another try.
  state.broken = ''
  expect((await $.command.run(typed('vocal-setup'))).text).toContain('Keep working')
})

for (const isFullscreen of [true, false]) {
  test(`setup in ${isFullscreen ? 'fullscreen says nothing about' : 'classic mode says what needs'} fullscreen`, async ($, on) => {
    const { state } = world(on, { built: false })
    state.voice = { name: 'Kokoro', state: 'ready', detail: '' }
    await $.command.run({ ...typed('vocal-setup'), presentation: { isFullscreen, columns: 80 } })
    await until(() => state.messages.some(message => message.startsWith('Vocal is ready')))
    const said = state.messages.find(message => message.startsWith('Vocal is ready'))!
    expect(said.includes('/tui fullscreen')).toBe(!isFullscreen)
    expect(said.includes('The shortcuts work without it.')).toBe(!isFullscreen)
  })
}

test('setup says why a voice failed, and does not follow a slow one for ever', async ($, on) => {
  const { state, clock } = world(on, { built: false })
  state.voice = { name: 'Samantha', state: 'failed', detail: 'Could not download the voices (curl error 6)' }
  await $.command.run(typed('vocal-setup'))
  await until(() => state.messages.some(message => message.includes('could not be set up')))
  expect(state.messages).toContain(
    "Vocal works with your Mac's own voice: press Option+R to hear the last reply. " +
      'The better voice could not be set up: Could not download the voices (curl error 6). Run /vocal-setup again to retry.',
  )
  state.voice = { name: 'Samantha', state: 'installing', detail: 'Downloading Python' }
  await $.command.run(typed('vocal-setup'))
  await pause()
  for (let i = 0; i < 300; i++) await clock.advance(2000)
  await until(() => state.messages.some(message => message.includes('still being set up. Speak works as soon as it is ready')))
})

test('the check says what works and what is missing', async ($, on) => {
  const { state } = world(on, { built: false, tools: false })
  const missing = await $.command.run(typed('vocal-check'))
  expect(missing.text).toContain('command line tools are needed and are not installed')
  expect(missing.text).toContain('Program: not built')
  expect(missing.text).toContain('Running: no')
  state.built = state.tools = true
  state.problems = ['"banana" is not a usable shortcut for Stop, so Option+X is used.']
  const working = await $.command.run(typed('vocal-check'))
  expect(working.text).toContain('This Mac has what Vocal needs.')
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
    await $.command.run(typed('vocal-check'))
    expect(state.messages).toEqual(state.problems)
  },
)
