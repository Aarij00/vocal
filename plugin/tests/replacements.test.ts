// The words that take a segment's place, and what counts as a failure.

import { expect, test } from 'claude-code/testing'

import { finished, hello, replaceSegment } from '../hooks/helper'
import { recordRewrites, requestProblem, rewriteReport, sentencesFor, textProblem, withPending } from '../hooks/replacements'
import { toSegments } from '../hooks/segments'
import { typed, world } from './fake'

const TABLE = 'Results:\n\n| Plan | Time |\n|---|---|\n| Old | 2,500 ms |\n| New | 26 ms |\n'
const usage = { input_tokens: 1, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

test('only tables and longer code are held back', async () => {
  const segments = withPending(toSegments(TABLE + '\n```\nls\n```\n'))
  expect(segments.map(segment => segment.pending === true)).toEqual([false, true, false])
})

test('new words become one segment a sentence, all at the place of the original', async () => {
  const table = toSegments(TABLE)[1]!
  const sentences = sentencesFor(table, 'The old plan takes 2,500 milliseconds. The new plan takes 26, see src/a.ts:4.')
  expect(sentences.map(segment => segment.id)).toEqual(['s1.0', 's1.1'])
  expect(sentences.map(segment => segment.text)).toEqual([
    'The old plan takes 2,500 milliseconds.',
    'The new plan takes 26, see a.ts, line 4.',
  ])
  for (const segment of sentences) {
    expect([segment.start, segment.end, segment.kind]).toEqual([table.start, table.end, 'table'])
    expect(segment.pending).toBe(undefined)
  }
  expect(sentencesFor(table, ' \n ')).toEqual([])
})

test('AE6: a usage limit, a timeout, a refusal and an empty or oversized answer are failures', async () => {
  const failed = (more: object) => requestProblem({ isAnswered: false, usage, ...more } as any, 100)
  expect(failed({ reason: 'api-error', status: 429, error: 'rate_limit' })).toBe('the Claude usage limit was reached')
  expect(failed({ reason: 'api-error', status: 529, error: 'overloaded' })).toBe('the request failed (overloaded, status 529)')
  expect(failed({ reason: 'aborted' })).toBe('it took too long')
  expect(failed({ reason: 'empty-reply' })).toBe('the answer was empty')
  const answered = (text: string, output_tokens = 10) =>
    requestProblem({ isAnswered: true, text, usage: { ...usage, output_tokens } }, 100)
  expect(answered('Fine.')).toBe(null)
  expect(answered('  ')).toBe('the answer was empty')
  expect(answered('Half a sente', 100)).toBe('the answer was cut off')
  expect(textProblem("I can't help with that.", 200)).toBe('Haiku declined')
  expect(textProblem('I’m sorry, but no.', 200)).toBe('Haiku declined')
  expect(textProblem('...', 200)).toBe('the answer was empty')
  expect(textProblem('x '.repeat(700), 100)).toBe('the answer was far longer than the original')
  expect(textProblem('The job failed because it cannot read the total.', 200)).toBe(null)
})

test('the report says how the last rewrites went, without reply text', async () => {
  recordRewrites(2, [])
  expect(rewriteReport()).toBe('Rewrites: the last one worked')
  recordRewrites(3, ['it took too long', 'it took too long'])
  expect(rewriteReport()).toBe(
    'Rewrites: 2 of 3 in the last reply failed (it took too long), so the original text is read',
  )
})

test('a replacement and a failure are sent to the program', async () => {
  const sent: { route: string; body: any }[] = []
  // This copy of the helper module is the test's own, so it gets its own stand-in.
  const $ = {
    env: { get: async (name: string) => (name === 'HOME' ? '/Users/me' : undefined) },
    process: { hookEnv: async () => ({ CLAUDE_PLUGIN_DATA: '/data' }) },
    http: {
      fetch: async (url: string, init: { body: string }) => {
        sent.push({ route: url.replace('http://speak', ''), body: JSON.parse(init.body) })
        return { status: 200, text: '{"known":true,"problems":[]}' }
      },
    },
  } as any
  const segments = withPending(toSegments(TABLE))
  const table = segments[1]!
  await finished($, { id: 'r1', finishedAt: 1, segments })
  await hello($)
  const sentences = sentencesFor(table, 'One. Two.')
  await replaceSegment($, 'r1', [table], sentences)
  const replaced = sent.at(-1)!
  expect(replaced.route).toBe('/replace')
  expect([replaced.body.replyId, replaced.body.segmentId]).toEqual(['r1', 's1'])
  expect(replaced.body.segments).toEqual(sentences)
  // A program that starts again is given the new words, not the pending segment.
  await hello($)
  expect(sent.at(-1)!.body.reply.segments.map((segment: any) => segment.id)).toEqual(['s0', 's1.0', 's1.1'])
  await replaceSegment($, 'r0', [table], [])
  expect(sent.at(-1)!.body.segments).toEqual([{ ...table, pending: false }])
})

test('the check shows how rewrites went', async ($, on) => {
  world(on)
  const answer = await $.command.run(typed('speak-check'))
  expect(answer.text).toContain('Rewrites: ')
})
