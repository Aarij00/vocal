// The reply goes to Haiku as it is, and what it says is put in place as it comes.

import { expect, test } from 'claude-code/testing'

import { transcript } from '../hooks/place'
import { wording } from '../hooks/prompt'
import { toSegments, type Segment } from '../hooks/segments'
import { START, answered, pause, typed, until, world } from './fake'

const REPLY = 'I fixed the upload.\n\n| Plan | Time |\n|---|---|\n| Old | 2,500 ms |\n| New | 26 ms |\n\nNothing was pushed.'
const SAID = 'I fixed the upload. The old plan took 2,500 ms. The new plan took 26 ms. Nothing was pushed.'

/** Haiku's sentences put in a reading one at a time, and where each ends up among the reply's parts. */
function placed(reply: string, said: readonly string[]) {
  const original = toSegments(reply)
  const script = transcript(reply, original)
  const sentences: Segment[] = []
  said.forEach((text, i) => {
    const { tail, corrected } = script.add([text], i === said.length - 1)
    for (const one of [...corrected, ...tail]) if (!one.pending) sentences[Number(one.id.slice(1))] = one
  })
  const under = sentences.map(one => original.flatMap((part, i) => (one.start < part.end && one.end > part.start ? [i] : [])))
  return { original, script, sentences, under }
}

test('each sentence gets the place of what it repeats, and what is left to read moves on', async () => {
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

test('a sentence said twice is placed in order', async () => {
  const reply = 'Run the tests again.\n\nThen wait a minute.\n\nRun the tests again.'
  expect(placed(reply, ['Run the tests again.', 'Then wait a minute.', 'Run the tests again.']).under).toEqual([[0], [1], [2]])
  expect(placed(reply, ['Run the tests again.', 'Run the tests again.']).under).toEqual([[0], [0]])
})

const UPLOAD = [
  'The upload works now.',
  '| File size | Status |\n|---|---|\n| 2 MB | Pass |\n| 50 MB | Slow |',
  'I added a retry to the client.',
  'The error message now names the file that failed.',
  'Note: the 50 MB case passes, but it is close to the limit.',
].join('\n\n')

test('words that stop after a misleading sentence leave nothing unread', async () => {
  // "It passes." is said of the table, and its words are all in the note at the end.
  const { original, script } = placed(UPLOAD, ['The upload works now.', 'It passes.', 'It is marked slow.'])
  expect(script.rest()).toEqual(original.slice(1))
})

test('a sentence said just before a block is matched is shown on the block', async () => {
  const reply = 'This is what the server printed.\n\n```\nTypeError: no customer at handle_invoice\n```\n\nNothing was changed.'
  const said = ['This is what the server printed.', 'A value was missing.', 'The error is a TypeError, no customer, at handle invoice.']
  expect(placed(reply, said).under).toEqual([[0], [1], [1]])
})

test('a long reply is placed, sentence by sentence', async () => {
  const parts = Array.from({ length: 400 }, (_, i) => `Step ${i} moves the file number ${i} to shelf ${i}.`)
  const said = parts.map((part, i) => (i % 7 === 3 ? 'Something is explained here.' : part))
  const { under, script } = placed(parts.join('\n\n'), said)
  expect(under.filter((at, i) => at[0] !== i)).toEqual([])
  expect(script.rest()).toEqual([])
})

test('a sentence that repeats nothing gets the range between its neighbours', async () => {
  const md = 'Here is the first part.\n\n```\nx = 1\ny = 2\n```\n\nHere is the last part.'
  const original = toSegments(md)
  const script = transcript(md, original)
  script.add(['Here is the first part.'], false)
  const unknown = script.add(['It assigns two values.'], false)
  expect(unknown.corrected).toEqual([])
  const last = script.add(['Here is the last part.'], true)
  expect(last.corrected.map(segment => segment.text)).toEqual(['It assigns two values.'])
  expect([last.corrected[0]!.start, last.corrected[0]!.end]).toEqual([original[0]!.end, original[2]!.start])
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
  expect(state.asked[0]!).toMatchObject(wording(REPLY))
  // The fake gives the answer in one piece: all but the last, then the last.
  const replaced = sent('/replace').map(request => request.body.segments.map((segment: any) => segment.text))
  expect(replaced).toEqual([
    ['I fixed the upload.', 'The old plan took 2,500 ms.', 'The new plan took 26 ms.', ''],
    ['Nothing was pushed.'],
  ])
  expect((await $.command.run(typed('vocal-check'))).text).toContain('Wording by Haiku: the last reply worked')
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
    expect((await $.command.run(typed('vocal-check'))).text).toContain(why)
  }
})
