// A session that reads each new reply by itself.

import { expect, test } from 'claude-code/testing'

import { NOT_READY } from '../hooks/helper'
import { START, answered, pause, until, world } from './fake'

const autospeak = (args = '') => ({ command: 'vocal-autospeak', args }) as any
const ON = 'Autospeak is on: this session reads each new reply aloud.'
const OFF = 'Autospeak is off.'

/** A session that is connected, and what each reply it has sent asked for. */
async function session($: any, on: any) {
  const made = world(on)
  await $.session.start(START)
  await until(() => made.sent('/watch').length >= 1)
  const reply = async (text: string, more: Record<string, unknown> = {}) => {
    const before = made.sent('/reply').length
    await $.turn.complete(answered(text, more))
    await until(() => made.sent('/reply').length > before)
    return made.sent('/reply').at(-1)!.body.speak
  }
  return { ...made, reply }
}

test('each new reply is to be read while autospeak is on, and none otherwise', async ($, on) => {
  const { state, reply } = await session($, on)
  expect(state.commands.find(command => command.name === 'vocal-autospeak')!.argumentHint).toBe('[on|off]')
  expect(await reply('The first reply.')).toBeUndefined()
  expect((await $.command.run(autospeak('on'))).text).toBe(ON)
  expect((await $.command.run(autospeak('on'))).text).toBe(ON)
  expect(await reply('The second reply.')).toBe(true)
  expect((await $.command.run({ command: 'vocal-check', args: '' } as any)).text).toContain('Autospeak: on')
  expect((await $.command.run(autospeak('off'))).text).toBe(OFF)
  expect(await reply('The third reply.')).toBeUndefined()
  expect((await $.command.run({ command: 'vocal-check', args: '' } as any)).text).toContain('Autospeak: off')
})

test('without a word it switches, and any other word changes nothing', async ($, on) => {
  const { reply } = await session($, on)
  expect((await $.command.run(autospeak())).text).toBe(ON)
  expect((await $.command.run(autospeak('loud'))).text).toBe('Use /vocal-autospeak on or /vocal-autospeak off.')
  expect(await reply('Still to be read.')).toBe(true)
  expect((await $.command.run(autospeak())).text).toBe(OFF)
})

test('a subagent and an interrupted turn start no talking', async ($, on) => {
  const { sent, reply } = await session($, on)
  await $.command.run(autospeak('on'))
  await $.turn.complete(answered('From a subagent.', { agentId: 'a1' }))
  await pause()
  expect(sent('/reply')).toHaveLength(0)
  expect(await reply('Half of a reply.', { reason: 'aborted', isAborted: true })).toBeUndefined()
  expect(await reply('An error.', { reason: 'error' })).toBeUndefined()
  expect(await reply('A whole reply.')).toBe(true)
})

const KEPT = { plugin: 'vocal', key: 'autospeak' } as const

test('it stays on after /clear, and is put back where loading again finds it', async ($, on) => {
  const writes: unknown[] = []
  let isEmptied = false
  on('state.get', KEPT, ($: any, e: any, next: any) => (isEmptied ? { value: { value: undefined, version: 0 } } : next(e)))
  on('state.set', KEPT, ($: any, e: any, next: any) => (writes.push(e.value), next(e)))
  const { clock, reply } = await session($, on)
  await $.command.run(autospeak('on'))
  // /clear empties what a session keeps.
  isEmptied = true
  await $.session.end({ reason: 'clear', sessionId: 's' } as any)
  await clock.advance(5000)
  await until(() => writes.length >= 2)
  expect(writes.every(value => value === true)).toBe(true)
  expect(await reply('After clearing.')).toBe(true)
})

test('it stays on when the plugin is loaded again in the same session', async ($, on) => {
  on('state.get', KEPT, () => ({ value: { value: true, version: 1 } }))
  const { reply } = await session($, on)
  expect(await reply('After loading again.')).toBe(true)
})

test('with the program not set up, turning it on says so and leaves it off', async ($, on) => {
  const { state } = world(on, { built: false })
  expect((await $.command.run(autospeak('on'))).text).toBe(NOT_READY.missing)
  expect((await $.command.run(autospeak())).text).toBe(NOT_READY.missing)
  expect((await $.command.run(autospeak('off'))).text).toBe(OFF)
  expect(state.toasts).toEqual([])
})
