// The simple version: the reply as it is goes to Haiku, and its words are read.

import { expect, test } from 'claude-code/testing'

import { SIMPLE_PROMPT, matching, transcript } from '../hooks/simple'
import { toSegments } from '../hooks/segments'
import { START, answered, pause, typed, until, world } from './fake'

const REPLY = 'I fixed the upload.\n\n| Plan | Time |\n|---|---|\n| Old | 2,500 ms |\n| New | 26 ms |\n\nNothing was pushed.'
const SAID = 'I fixed the upload. The old plan took 2,500 ms. The new plan took 26 ms. Nothing was pushed.'

test('a sentence is found in the part of the original it repeats', async () => {
  const original = toSegments(REPLY)
  expect(matching('I fixed the upload.', original, -1)?.index).toBe(0)
  expect(matching('The old plan took 2,500 ms.', original, 0)?.index).toBe(1)
  expect(matching('Nothing was pushed.', original, 1)?.index).toBe(2)
  expect(matching('Something else entirely.', original, -1)).toBe(null)
  // Never backwards.
  expect(matching('I fixed the upload.', original, 1)).toBe(null)
})

test('each sentence gets the place of what it repeats, and the pending rest moves on', async () => {
  const original = toSegments(REPLY)
  const script = transcript(REPLY, original)
  expect(script.held.fallback).toEqual(original)
  const first = script.add(['I fixed the upload.'], false)
  expect([first.tail[0]!.start, first.tail[0]!.end]).toEqual([original[0]!.start, original[0]!.end])
  expect(first.tail[1]!.fallback).toEqual(original.slice(1))
  const second = script.add(['The old plan took 2,500 ms.'], false)
  expect([second.tail[0]!.start, second.tail[0]!.end, second.tail[0]!.kind]).toEqual([original[1]!.start, original[1]!.end, 'table'])
  // A table is taken up again from its start until something after it is matched.
  expect(script.held.fallback).toEqual(original.slice(1))
  script.add(['Nothing was pushed.'], false)
  expect(script.held.fallback).toEqual([])
})

test('a sentence that repeats nothing gets the range between its neighbours', async () => {
  const md = 'Here is the first part.\n\n```\nx = 1\ny = 2\n```\n\nHere is the last part.'
  const original = toSegments(md)
  const script = transcript(md, original)
  script.add(['Here is the first part.'], false)
  const unknown = script.add(['It assigns two values.'], false)
  expect(unknown.placed).toEqual([])
  const last = script.add(['Here is the last part.'], true)
  expect(last.placed.map(segment => segment.text)).toEqual(['It assigns two values.'])
  expect([last.placed[0]!.start, last.placed[0]!.end]).toEqual([original[0]!.end, original[2]!.start])
  expect(last.tail.map(segment => segment.text)).toEqual(['Here is the last part.'])
})

async function session($: any, on: any) {
  const made = world(on)
  await $.session.start(START)
  await until(() => made.sent('/watch').length >= 1)
  return made
}

const simple = async ($: any) => $.command.run({ command: 'speak-version', args: 'simple' } as any)

test('the numbered version is the default, and the command says which is on', async ($, on) => {
  const { sent } = await session($, on)
  const ask = async (args: string) => (await $.command.run({ command: 'speak-version', args } as any)).text
  expect(await ask('')).toBe('This session uses the numbered version.')
  expect(await ask('simple')).toBe('This session now uses the simple version.')
  expect(await ask('')).toBe('This session uses the simple version.')
  expect(await ask('loud')).toContain('Say /speak-version')
  await pause()
  expect(sent('/reply')).toHaveLength(0)
})

test('the reply goes to Haiku as it is, and its sentences take the place of one pending segment', async ($, on) => {
  const { state, sent } = await session($, on)
  await simple($)
  state.model.text = SAID
  await $.turn.complete(answered(REPLY))
  await until(() => sent('/replace').length >= 1)
  await pause()
  expect(state.asked[0]!.system).toBe(SIMPLE_PROMPT)
  expect(state.asked[0]!.prompt).toBe(`<reply>\n${REPLY}\n</reply>`)
  const reply = sent('/reply')[0]!.body.reply.segments
  expect(reply).toHaveLength(1)
  expect([reply[0].id, reply[0].pending, reply[0].fallback.length]).toEqual(['p0', true, 3])
  // The fake gives the answer in one piece: all but the last, then the last.
  const replaced = sent('/replace').map(request => request.body.segments.map((segment: any) => segment.text))
  expect(replaced).toEqual([
    ['I fixed the upload.', 'The old plan took 2,500 ms.', 'The new plan took 26 ms.', ''],
    ['Nothing was pushed.'],
  ])
  expect((await $.command.run(typed('speak-check'))).text).toContain('Rewrites: the last one worked')
})

test('every non-empty reply is sent, plain prose too', async ($, on) => {
  const { state, sent } = await session($, on)
  await simple($)
  state.model.text = 'All good.'
  await $.turn.complete(answered('All good.'))
  await until(() => sent('/replace').length === 1)
  expect(state.asked).toHaveLength(1)
})

test('a failed request puts the original in place of the pending segment at once', async ($, on) => {
  const { state, sent } = await session($, on)
  await simple($)
  state.model.fails = { reason: 'api-error', status: 429, error: 'rate_limit' }
  await $.turn.complete(answered(REPLY))
  await until(() => sent('/replace').length === 1)
  expect(sent('/replace')[0]!.body.segmentId).toBe('p0')
  expect(sent('/replace')[0]!.body.segments).toEqual(toSegments(REPLY))
  expect((await $.command.run(typed('speak-check'))).text).toContain('the Claude usage limit was reached')
})

test('switching prepares the latest reply again with the other version', async ($, on) => {
  const { state, sent } = await session($, on)
  state.model.text = 'NONE'
  await $.turn.complete(answered(REPLY))
  await until(() => sent('/reply').length === 1)
  state.model.text = SAID
  await simple($)
  await until(() => sent('/reply').length === 2)
  expect(sent('/reply')[1]!.body.reply.segments[0].id).toBe('p0')
  expect(sent('/prompt').at(-1)!.body.discard).toBe(true)
  await $.command.run({ command: 'speak-version', args: 'numbered' } as any)
  await until(() => sent('/reply').length === 3)
  expect(sent('/reply')[2]!.body.reply.segments.map((segment: any) => segment.id)).toEqual(['s0', 's1', 's2'])
})
