// A reopened session: its latest reply is prepared only when the read key asks.

import { expect, test } from 'claude-code/testing'

import { START, pause, until, world } from './fake'

const OLD = 'The earlier reply.\n\n| a | b |\n|---|---|\n| 1 | 2 |'

const row = (role: 'user' | 'assistant', text: string, uuid: string) => ({ role, text, uuid, toolUses: [] as never[] })

async function resumed($: any, on: any, rows = [row('user', 'hi', 'u1'), row('assistant', OLD, 'a1')]) {
  const fake = world(on)
  fake.state.rows.push(...rows)
  on('config.list', () => ({ value: [] }))
  await $.session.start(START)
  await until(() => fake.sent('/watch').length >= 1)
  /** The program says the read key was pressed and it has nothing to read. */
  async function press(number: string) {
    fake.state.reading = { state: 'idle', wanted: number }
    await fake.clock.advance(25000)
  }
  return { ...fake, press }
}

test('opening an old session sends no reply and asks Haiku nothing', async ($, on) => {
  const t = await resumed($, on)
  await t.clock.advance(60000)
  await pause()
  expect(t.sent('/reply')).toHaveLength(0)
  expect(t.state.asked).toHaveLength(0)
  // It counts as the session in use, as one does when a message is sent.
  expect(t.sent('/hello')[0]!.body.focus).toBe('focused')
})

test('a session with no reply yet is not taken for the one in use', async ($, on) => {
  const t = await resumed($, on, [])
  expect(t.sent('/hello')[0]!.body.focus).toBe('unknown')
  await t.press('1')
  await until(() => t.sent('/reply').length === 1)
  expect(t.sent('/reply')[0]!.body.asked).toBe('1')
  expect(t.sent('/reply')[0]!.body.reply).toBeUndefined()
})

test('the read key gets the latest reply, once, with the words Haiku gives it', async ($, on) => {
  const t = await resumed($, on)
  t.state.model.text = '[2] A is one and B is two. [/]'
  await t.press('1')
  await until(() => t.sent('/replace').length >= 1)
  await pause()
  expect(t.sent('/reply')).toHaveLength(1)
  expect(t.sent('/reply')[0]!.body.asked).toBe('1')
  expect(t.sent('/reply')[0]!.body.reply.segments[0].text).toBe('The earlier reply.')
  expect(t.state.asked).toHaveLength(1)
  // The same request named again is not answered twice.
  await t.clock.advance(25000)
  await pause()
  expect(t.sent('/reply')).toHaveLength(1)
})

test('the version switched on is the one used', async ($, on) => {
  const t = await resumed($, on)
  t.state.model.text = 'The earlier reply. A is one and B is two.'
  await $.command.run({ command: 'speak-version', args: 'simple' } as any)
  expect(t.state.asked).toHaveLength(0)
  await t.press('1')
  await until(() => t.sent('/replace').length >= 1)
  expect(t.sent('/reply')[0]!.body.reply.segments.map((segment: any) => segment.id)).toEqual(['p0'])
})
