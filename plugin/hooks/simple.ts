// The simple version: Haiku is given the reply as it is, and what it says back
// is what is read. The original is read only when Haiku fails or is late.
//
// This is one of two versions being compared. Deleting it takes this file, its
// tests, its lines in register.tsx and `fallback` on a segment.

import type { EngineInterface } from 'claude-code'

import { finished, replaceSegment } from './helper'
import { recordRewrites, requestProblem } from './replacements'
import { toSegments, type Segment } from './segments'

export const SIMPLE_PROMPT = `You relay a coding agent's reply to the user by voice. The reply is between <reply> tags. The listener is hearing it instead of reading it, so what they hear has to make sense on its own.

Pass the text on verbatim. You are not allowed to change the meaning or wording of anything the coding agent says, unless it would not make sense when read out loud the way it is written. Some examples are tables, code, stack traces and file names, but there may be more. In those cases, say it in a way the listener can understand, without changing its meaning.

Do not leave anything out, add anything of your own, or answer the reply. Output only the words to be spoken.
`

// ---- Where each sentence is in the reply -------------------------------------
// Only for showing it on screen: nothing here changes what is said or asked.

const words = (text: string): Set<string> => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])

/** How far ahead of the last match a sentence is looked for. */
const REACH = 12

/**
 * The part of the original that `sentence` repeats, looking from `after` on:
 * its index and whether the sentence covers all of it. Null when it is in none.
 */
export function matching(sentence: string, original: readonly Segment[], after: number) {
  const said = words(sentence)
  let best: { index: number; score: number; whole: boolean } | null = null
  for (let index = Math.max(0, after); index < Math.min(original.length, after + 1 + REACH); index++) {
    const theirs = words(original[index]!.text)
    const shared = [...said].filter(word => theirs.has(word)).length
    const score = said.size ? shared / said.size : 0
    if (score >= 0.5 && shared >= Math.min(2, said.size) && score > (best?.score ?? 0)) {
      best = { index, score, whole: original[index]!.kind === 'prose' && shared >= 0.7 * theirs.size }
    }
  }
  return best
}

// ---- Putting the words in place as they arrive -------------------------------

/**
 * The reading made of Haiku's sentences. It is one pending segment at first; each
 * batch of sentences takes its place, followed by a new one that knows what to
 * read if nothing more comes.
 */
export function transcript(markdown: string, original: readonly Segment[]) {
  let sentences = 0
  let holds = 0
  /** The last part of the original matched, and where the original would be taken up again. */
  let matched = -1
  let from = 0
  /** Sentences that matched nothing, since the last match. */
  let loose: Segment[] = []

  const hold = (): Segment => {
    const rest = original.slice(from)
    return {
      id: `p${holds++}`, kind: 'prose', text: '', start: rest[0]?.start ?? markdown.length, end: markdown.length,
      needsRewrite: false, pending: true, fallback: rest,
    }
  }
  let held = hold()

  /** Where a sentence that repeats nothing is taken to be, until the next one that does. */
  const provisional = () => {
    const last = original[matched]
    const next = original[matched + 1]
    return { start: last?.end ?? 0, end: next?.end ?? markdown.length }
  }

  return {
    get held() {
      return held
    },
    /** What to read in place of the pending segment when no more words are coming. */
    rest(): Segment[] {
      return original.slice(from)
    },
    /**
     * Takes the next sentences. `tail` replaces the pending segment `replaces`.
     * `placed` are earlier sentences whose place is only now known, which come
     * just before it.
     */
    add(texts: readonly string[], last: boolean) {
      const given = new Set(loose.map(one => one.id))
      const added: Segment[] = []
      const placed: Segment[] = []
      for (const text of texts) {
        const found = matching(text, original, matched)
        const segment: Segment = { id: `h${sentences++}`, kind: 'prose', text, start: 0, end: 0, needsRewrite: false }
        if (!found) {
          Object.assign(segment, provisional())
          loose.push(segment)
          added.push(segment)
          continue
        }
        const at = original[found.index]!
        Object.assign(segment, { kind: at.kind, start: at.start, end: at.end })
        // Those in between get the range between, or with nothing between, the nearer match.
        const before = original[matched]
        const place = found.index > matched + 1 ? { start: before?.end ?? 0, end: at.start } : (before ?? at)
        for (const one of loose) {
          const fixed = { ...one, start: place.start, end: place.end }
          if (given.has(one.id)) placed.push(fixed)
          else added[added.findIndex(other => other.id === one.id)] = fixed
        }
        loose = []
        matched = found.index
        from = Math.max(from, found.whole ? found.index + 1 : found.index)
        added.push(segment)
      }
      const replaces = held
      if (!last) held = hold()
      return { replaces, tail: last ? added : [...added, held], placed }
    },
  }
}

// ---- The request -------------------------------------------------------------

const inFlight = new Set<AbortController>()

export function cancelSimple() {
  for (const controller of inFlight) controller.abort()
  inFlight.clear()
}

/**
 * Gives the program a reading to wait on, then puts Haiku's sentences in it as
 * they arrive. Never rejects.
 */
export async function deliverSimple($: EngineInterface, id: string, finishedAt: number, markdown: string) {
  const original = toSegments(markdown)
  const script = transcript(markdown, original)
  await finished($, { id, finishedAt, segments: [script.held] })

  const put = async (texts: string[], last: boolean) => {
    const { replaces, tail, placed } = script.add(texts, last)
    // Refused when any of the earlier ones is being read, and then only the
    // pending one is replaced.
    if (placed.length && (await replaceSegment($, id, [...placed, replaces], [...placed, ...tail])) !== false) return
    await replaceSegment($, id, [replaces], tail)
  }

  const controller = new AbortController()
  inFlight.add(controller)
  let failure: string | null = null
  let buffer = ''
  try {
    const maxTokens = Math.min(8000, Math.ceil(markdown.length / 2) + 800)
    const stream = $.model.stream(
      {
        model: 'haiku',
        system: SIMPLE_PROMPT,
        prompt: `<reply>\n${markdown}\n</reply>`,
        effort: 'low',
        maxTokens,
        timeoutMs: 60000,
      },
      { signal: controller.signal },
    )
    for await (const { text } of stream) {
      buffer += text
      // The last one may not be finished, so it waits for what follows.
      const complete = toSegments(buffer).slice(0, -1)
      if (complete.length) {
        buffer = buffer.slice(complete[complete.length - 1]!.end)
        await put(complete.map(sentence => sentence.text), false)
      }
    }
    failure = requestProblem(await stream.result, maxTokens)
  } catch {
    failure = 'the request could not be made'
  }
  inFlight.delete(controller)
  if (controller.signal.aborted) return

  const ending = failure ? [] : toSegments(buffer).map(sentence => sentence.text)
  if (ending.length) {
    await put(ending, true)
  } else {
    // Cut short: the original is taken up where Haiku's words stopped.
    failure ??= 'the answer was empty'
    const rest = script.rest()
    // With nothing left to read, the pending segment ends by itself.
    if (rest.length) await replaceSegment($, id, [script.held], rest)
  }
  recordRewrites(1, failure ? [failure] : [])
}
