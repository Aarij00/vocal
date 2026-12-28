// Staying connected to the program, and telling it what happens in the session.

import { expect, test } from 'claude-code/testing'

import { PROGRAM } from '../hooks/helper'
import { START, answered, pause, typed, until, world } from './fake'

const COMPOSER = { origin: { kind: 'composer' }, wait: false } as any

test('sending a message marks the session in focus and discards its paused reading', async ($, on) => {
  const { sent } = world(on)
  await $.session.start(START)
  await until(() => sent('/watch').length >= 1)
  await $.prompt.submit({ text: 'go on', ...COMPOSER })
  await until(() => sent('/prompt').length === 1)
  expect(sent('/prompt')[0]!.body.discard).toBe(true)
  expect(sent('/prompt')[0]!.body.at).toBe(1000)
})

test('a command discards only once it starts a turn', async ($, on) => {
  const { sent } = world(on)
  await $.session.start(START)
  await until(() => sent('/watch').length >= 1)
  await $.prompt.submit({ text: '/config', command: { name: 'config', args: '' }, ...COMPOSER })
  await until(() => sent('/prompt').length === 1)
  expect(sent('/prompt')[0]!.body.discard).toBe(false)
  await $.turn.start({ turnId: 't' } as any)
  await until(() => sent('/prompt').length === 2)
  expect(sent('/prompt')[1]!.body.discard).toBe(true)
})

test('a message the user did not send changes nothing', async ($, on) => {
  const { sent } = world(on)
  await $.session.start(START)
  await until(() => sent('/watch').length >= 1)
  await $.prompt.submit({ text: 'done', origin: { kind: 'task-notification' }, wait: false } as any)
  await pause()
  expect(sent('/prompt')).toHaveLength(0)
})

test('clearing forgets the reply and leaving says goodbye', async ($, on) => {
  const { sent } = world(on)
  await $.session.start(START)
  await until(() => sent('/watch').length >= 1)
  await $.session.end({ reason: 'clear', sessionId: 's' } as any)
  await until(() => sent('/forget').length === 1)
  expect(sent('/bye')).toHaveLength(0)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's' } as any)
  expect(sent('/bye')).toHaveLength(1)
})

test('a program that stopped is started once and given the latest reply again', async ($, on) => {
  const { state, clock, sent } = world(on)
  await $.session.start(START)
  await until(() => sent('/watch').length >= 1)
  await $.turn.complete(answered('The first reply.'))
  await $.turn.complete(answered('The latest reply.'))
  await until(() => sent('/reply').length === 2)
  state.running = 0
  state.requests = []
  // The held request ends, and the next one finds nothing listening.
  await clock.advance(25000)
  await until(() => state.runs.some(argv => argv[1] === '--start'))
  await clock.advance(1000)
  await until(() => sent('/hello').length === 1)
  expect(sent('/hello')[0]!.body.reply.segments[0].text).toBe('The latest reply.')
  expect(state.runs.filter(argv => argv[1] === '--start')).toHaveLength(1)
})

test('an older program still running is stopped and the built one started', async ($, on) => {
  const { state, clock, sent } = world(on)
  state.running = PROGRAM - 0.5
  await $.session.start(START)
  await until(() => state.runs.some(argv => argv[1] === '--start'))
  expect(sent('/shutdown')).toHaveLength(1)
  await clock.advance(1000)
  await until(() => sent('/watch').length >= 1)
})

test('a newer program is left running and the user is told to restart', async ($, on) => {
  const { state, clock, sent } = world(on)
  state.running = PROGRAM + 1
  await $.session.start(START)
  await until(() => state.messages.length === 1)
  await clock.advance(2000)
  await pause()
  expect(state.messages).toEqual(['A newer version of speak is running. Restart this session to use it.'])
  expect(sent('/shutdown')).toHaveLength(0)
})

test('a socket path too long for macOS is refused', async ($, on) => {
  world(on, { home: `/Users/${'a'.repeat(100)}` })
  const answer = await $.command.run(typed('speak-check'))
  expect(answer.text).toContain('socket path is too long')
})

test('ending a session while the program is being stopped starts nothing', async ($, on) => {
  const { state, clock, sent } = world(on)
  await $.session.start(START)
  await until(() => sent('/watch').length >= 1)
  let release = () => {}
  state.hold = new Promise<void>(resolve => (release = resolve))
  state.running = 0
  await clock.advance(25000)
  // The session has found nothing listening and is about to start the program.
  await until(() => state.held === 1)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's' } as any)
  release()
  await pause()
  await clock.advance(60000)
  await pause()
  expect(state.runs.filter(argv => argv[1] === '--start')).toHaveLength(0)
})
