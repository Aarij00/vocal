// The words that take the place of a segment, and whether getting them worked.
// Nothing here makes a request or talks to the program.

import type { ModelCompleteResult } from 'claude-code'

import { toSegments, type Segment } from './segments'

/** Marks the segments whose words are on their way, which the program holds back. */
export function withPending(segments: readonly Segment[]): Segment[] {
  return segments.map(segment => (segment.needsRewrite ? { ...segment, pending: true } : segment))
}

/**
 * New words for a segment, one segment a sentence so that back and forward
 * still move by sentence. All keep the original's place in the reply. Empty
 * when there is nothing to say.
 */
export function sentencesFor(original: Segment, spoken: string): Segment[] {
  return toSegments(spoken).map((sentence, n) => ({
    id: `${original.id}.${n}`,
    kind: original.kind,
    text: sentence.text,
    start: original.start,
    end: original.end,
    needsRewrite: false,
  }))
}

/** Why a request gave nothing to use, or null when it answered in full. */
export function requestProblem(result: ModelCompleteResult, maxTokens: number): string | null {
  if (!result.isAnswered) {
    if (result.reason === 'aborted') return 'it took too long'
    if (result.reason === 'empty-reply') return 'the answer was empty'
    if (result.error === 'rate_limit' || result.status === 429) return 'the Claude usage limit was reached'
    return `the request failed (${result.error}${result.status ? `, status ${result.status}` : ''})`
  }
  if (!result.text.trim()) return 'the answer was empty'
  if (result.usage.output_tokens >= maxTokens) return 'the answer was cut off'
  return null
}

const REFUSAL = /^\W*(i['’]?m sorry|sorry[,.]|i (can(no|['’])t|won['’]t|will not|am unable)|i['’]?m (unable|not able)|as an ai\b)/i

/** Why an answer should not be spoken in place of the original, or null. */
export function textProblem(spoken: string, originalLength: number): string | null {
  if (!/[\p{L}\p{N}]/u.test(spoken)) return 'the answer was empty'
  if (REFUSAL.test(spoken.trim())) return 'Haiku declined'
  // A table said in sentences is longer than its Markdown, but not many times longer.
  if (spoken.length > 3 * originalLength + 600) return 'the answer was far longer than the original'
  return null
}

let last: { total: number; problems: string[] } | undefined

/** Remembers how the rewrites of a reply went. No reply text is kept. */
export function recordRewrites(total: number, problems: string[]) {
  last = { total, problems }
}

/** The line /speak-check shows. */
export function rewriteReport(): string {
  if (!last) return 'Rewrites: none yet in this session'
  const { total, problems } = last
  if (!problems.length) return 'Rewrites: the last one worked'
  const why = [...new Set(problems)].join('; ')
  return `Rewrites: ${problems.length} of ${total} in the last reply failed (${why}), so the original text is read`
}
