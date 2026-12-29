// Puts Haiku's sentences in a reading as they arrive, each with the place in the
// reply it says, which is what gets highlighted and what is read from if the
// words stop coming.

import type { Segment } from './segments'

// ---- Where each sentence is in the reply -------------------------------------
// For showing it on screen, and for where the reply is taken up again if the
// words stop coming: nothing here changes what is said or asked.

const words = (text: string): Set<string> => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])

/** The least a sentence and a part must have in common, of 1, to be a match. */
const MATCH = 0.45
/** What each part passed over takes from a match, so that the nearer of two wins. */
const PASSED = 0.04
/** How far further on a later sentence may be and still bear an earlier one out. */
const NEAR = 2

/**
 * The part a sentence repeats. `whole` when it covers all of it, and `sure` when
 * it has most of what tells the part from the others.
 */
type Match = { index: number; whole: boolean; sure: boolean }

/**
 * Places the sentences of a reading among the reply's parts. They are placed all
 * together, in order, so that a sentence that fits a part far off by chance is
 * put right by the ones after it. Rare words count for more than common ones.
 */
function aligner(original: readonly Segment[]) {
  const parts = original.map(part => words(part.text))
  /** In how many parts each word is. */
  const uses = new Map<string, number>()
  for (const part of parts) for (const word of part) uses.set(word, (uses.get(word) ?? 0) + 1)
  // A word the reply does not have counts as much as one that a single part has.
  const weight = (word: string) => Math.log(1 + parts.length / (uses.get(word) ?? 1))
  const sum = (of: Iterable<string>) => {
    let total = 0
    for (const word of of) total += weight(word)
    return total
  }
  const weights = parts.map(sum)
  /**
   * For each sentence: what it matches, and for each part it could be at, where
   * the one before it is then best put.
   */
  const sentences: { found: Map<number, Match>; back: Int32Array }[] = []
  /** For each part, the score of the best placing that puts the last sentence there. */
  let scores = new Float64Array(parts.length)

  return {
    add(sentence: string) {
      const said = [...words(sentence)]
      const all = sum(said)
      const found = new Map<number, Match>()
      const back = new Int32Array(parts.length)
      const next = new Float64Array(parts.length)
      // The best placing of the earlier sentences that ends at or before `index`.
      let best = -Infinity
      let at = 0
      for (let index = 0; index < parts.length; index++) {
        best -= PASSED
        // The first sentence is counted from the start of the reply.
        const here = sentences.length ? scores[index]! : index === 0 ? 0 : -Infinity
        if (here >= best) {
          best = here
          at = index
        }
        back[index] = at
        next[index] = best
        const shared = said.filter(word => parts[index]!.has(word))
        if (!shared.length) continue
        const common = sum(shared)
        // A part longer than the sentence counts as no longer, or a table or a
        // long paragraph could match none of the sentences said about it.
        const score = (2 * common) / (all + Math.min(weights[index]!, all))
        if (score < MATCH) continue
        next[index] = best + score
        found.set(index, {
          index,
          whole: original[index]!.kind === 'prose' && shared.length >= 0.7 * parts[index]!.size,
          sure: shared.length >= 2 && common >= 0.5 * weights[index]!,
        })
      }
      scores = next
      sentences.push({ found, back })
    },
    /** The match of every sentence so far, or null for one that repeats no part where it is. */
    matches(): (Match | null)[] {
      let index = 0
      for (let i = 1; i < scores.length; i++) if (scores[i]! > scores[index]!) index = i
      const matches: (Match | null)[] = []
      for (let i = sentences.length - 1; i >= 0; i--) {
        matches[i] = sentences[i]!.found.get(index) ?? null
        index = sentences[i]!.back[index]!
      }
      return matches
    },
  }
}

/**
 * Where each sentence is shown. One that repeats nothing gets the range between
 * the matches around it, or up to the next part while no later one has matched.
 * With nothing between the two it gets one of them.
 */
function places(matches: readonly (Match | null)[], original: readonly Segment[], length: number) {
  const nextAt: (number | undefined)[] = []
  for (let i = matches.length - 1, next: number | undefined; i >= 0; i--) {
    nextAt[i] = next
    next = matches[i]?.index ?? next
  }
  let previous = -1
  return matches.map((match, i): Pick<Segment, 'kind' | 'start' | 'end'> => {
    if (match) {
      previous = match.index
      const { kind, start, end } = original[match.index]!
      return { kind, start, end }
    }
    const before = original[previous]
    const next = nextAt[i]
    if (next === undefined) {
      return { kind: 'prose', start: before?.end ?? 0, end: original[previous + 1]?.end ?? length }
    }
    const after = original[next]!
    if (next > previous + 1) return { kind: 'prose', start: before?.end ?? 0, end: after.start }
    // What is said of code or a table is often worded unlike it, so a sentence
    // just before one is taken to be about it.
    const nearer = after.kind === 'prose' ? (before ?? after) : after
    return { kind: 'prose', start: nearer.start, end: nearer.end }
  })
}

/**
 * The first part to read if no more words come. A match that would pass over
 * parts not yet reached is believed only if it is a sure one, or a later sentence
 * is a little further on: a wrong guess here would leave text unread.
 */
function resumeAt(matches: readonly (Match | null)[]): number {
  let from = 0
  matches.forEach((match, i) => {
    if (!match) return
    const { index, whole, sure } = match
    if (index > from && !sure) {
      const further = matches.find((other, j) => j > i && other && other.index > index)
      if (!further || further.index > index + NEAR) return
    }
    from = Math.max(from, whole ? index + 1 : index)
  })
  return from
}

// ---- Putting the words in place as they arrive -------------------------------

/**
 * The reading made of Haiku's sentences. It is one pending segment at first; each
 * batch of sentences takes its place, followed by a new one that knows what to
 * read if nothing more comes.
 */
export function transcript(markdown: string, original: readonly Segment[]) {
  const align = aligner(original)
  const sentences: Segment[] = []
  let holds = 0
  /** Where the original would be taken up again. */
  let from = 0

  const hold = (): Segment => {
    const rest = original.slice(from)
    return {
      id: `p${holds++}`, kind: 'prose', text: '', start: rest[0]?.start ?? markdown.length, end: markdown.length,
      pending: true, fallback: rest,
    }
  }
  let held = hold()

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
     * `corrected` are earlier sentences that are now shown somewhere else.
     */
    add(texts: readonly string[], last: boolean) {
      const given = sentences.length
      for (const text of texts) {
        sentences.push({ id: `h${sentences.length}`, kind: 'prose', text, start: 0, end: 0 })
        align.add(text)
      }
      const matches = align.matches()
      const corrected: Segment[] = []
      places(matches, original, markdown.length).forEach((place, i) => {
        const old = sentences[i]!
        if (old.start === place.start && old.end === place.end) return
        sentences[i] = { ...old, ...place }
        if (i < given) corrected.push(sentences[i]!)
      })
      from = resumeAt(matches)
      const replaces = held
      if (!last) held = hold()
      const added = sentences.slice(given)
      return { replaces, tail: last ? added : [...added, held], corrected }
    },
  }
}
