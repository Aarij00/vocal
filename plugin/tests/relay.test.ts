// The reply goes to Haiku as it is, and what it says is put in place as it comes.

import { expect, test } from 'claude-code/testing'

import { matching, transcript } from '../hooks/place'
import { PROMPT } from '../hooks/prompt'
import { toSegments } from '../hooks/segments'
import { START, answered, pause, typed, until, world } from './fake'

const REPLY = 'I fixed the upload.\n\n| Plan | Time |\n|---|---|\n| Old | 2,500 ms |\n| New | 26 ms |\n\nNothing was pushed.'
const SAID = 'I fixed the upload. The old plan took 2,500 ms. The new plan took 26 ms. Nothing was pushed.'

test('each sentence gets the place of what it repeats, never an earlier one', async () => {
  const original = toSegments(REPLY)
  expect(matching('I fixed the upload.', original, -1)?.index).toBe(0)
  expect(matching('The old plan took 2,500 ms.', original, 0)?.index).toBe(1)
  expect(matching('Nothing was pushed.', original, 1)?.index).toBe(2)
  expect(matching('Something else entirely.', original, -1)).toBe(null)
  // Never backwards.
  expect(matching('I fixed the upload.', original, 1)).toBe(null)

  // Each sentence gets the place of what it repeats, and the pending rest moves on.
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

test('the reply goes to Haiku as it is, and its sentences take the place of one pending segment', async ($, on) => {
  const { state, sent } = world(on)
  await $.session.start(START)
  await until(() => sent('/watch').length >= 1)
  state.model = { text: SAID }
  await $.turn.complete(answered(REPLY))
  await until(() => sent('/replace').length >= 1)
  await pause()
  expect(state.asked[0]!.system).toBe(PROMPT)
  expect(state.asked[0]!.prompt).toBe(`<reply>\n${REPLY}\n</reply>`)
  // The fake gives the answer in one piece: all but the last, then the last.
  const replaced = sent('/replace').map(request => request.body.segments.map((segment: any) => segment.text))
  expect(replaced).toEqual([
    ['I fixed the upload.', 'The old plan took 2,500 ms.', 'The new plan took 26 ms.', ''],
    ['Nothing was pushed.'],
  ])
  expect((await $.command.run(typed('speak-check'))).text).toContain('Wording by Haiku: the last reply worked')
})

test('a request that fails puts the original in place at once and says why', async ($, on) => {
  const { state, sent } = world(on)
  await $.session.start(START)
  await until(() => sent('/watch').length >= 1)
  const failures = [
    [{ reason: 'api-error', status: 429, error: 'rate_limit' }, 'the Claude usage limit was reached'],
    [{ reason: 'api-error', status: 529, error: 'overloaded' }, 'the request failed (overloaded, status 529)'],
    [{ reason: 'aborted' }, 'it took too long'],
    [{ reason: 'empty-reply' }, 'the answer was empty'],
  ] as const
  for (const [fails, why] of failures) {
    const before = sent('/replace').length
    state.model = { fails }
    await $.turn.complete(answered(REPLY))
    await until(() => sent('/replace').length > before)
    await pause()
    expect(sent('/replace').at(-1)!.body.segments).toEqual(toSegments(REPLY))
    expect((await $.command.run(typed('speak-check'))).text).toContain(why)
  }
})
