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
/** The most that passing over parts takes, however many, so that a full match is found past a long list. */
const MOST = 0.5
/** How far further on a later sentence may be and still bear an earlier one out. */
const NEAR = 2

/**
 * The part a sentence repeats. `whole` when it covers all of it, and `sure` when
 * each of the two is mostly what they have in common.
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
   * For each sentence: its words, what it matches, and for each part it could be
   * at, where the one before it is then best put.
   */
  const sentences: { said: string[]; found: Map<number, Match>; back: Int32Array }[] = []
  /** For each part, the score of the best placing that puts the last sentence there. */
  let scores = new Float64Array(parts.length)

  return {
    add(sentence: string) {
      const said = [...words(sentence)]
      const all = sum(said)
      const found = new Map<number, Match>()
      const back = new Int32Array(parts.length)
      const next = new Float64Array(parts.length)
      // The best placing of the earlier sentences that ends at or before `index`:
      // the best one near, losing for each part passed over, or the best one
      // anywhere, which loses no more than the most that can be lost.
      let near = -Infinity
      let nearAt = 0
      let far = -Infinity
      let farAt = 0
      for (let index = 0; index < parts.length; index++) {
        near -= PASSED
        // The first sentence is counted from the start of the reply.
        const here = sentences.length ? scores[index]! : index === 0 ? 0 : -Infinity
        if (here >= near) {
          near = here
          nearAt = index
        }
        if (here >= far) {
          far = here
          farAt = index
        }
        const isNear = near >= far - MOST
        const best = isNear ? near : far - MOST
        const at = isNear ? nearAt : farAt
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
          sure: shared.length >= 2 && common >= 0.7 * Math.max(all, weights[index]!),
        })
      }
      scores = next
      sentences.push({ said, found, back })
    },
    /** How many words a sentence and a part have in common, whether or not it is a match. */
    shared(sentence: number, index: number): number {
      return sentences[sentence]!.said.filter(word => parts[index]!.has(word)).length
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
 * Where each sentence is shown. Prose is said word for word, and only code and
 * tables are put into other words, so a sentence that repeats nothing is taken to
 * be about a block: the one just said, or else the first one on the way to the
 * next match, or a later one there that has two more of its words. With no block
 * it gets the range between the matches around it, or up to the next part while
 * no later one has matched.
 */
function places(
  matches: readonly (Match | null)[],
  original: readonly Segment[],
  length: number,
  shared: (sentence: number, index: number) => number,
) {
  const nextAt: (number | undefined)[] = []
  for (let i = matches.length - 1, next: number | undefined; i >= 0; i--) {
    nextAt[i] = next
    next = matches[i]?.index ?? next
  }
  let previous = -1
  /** The block the last sentence that repeats nothing was about, which the next is not put before. */
  let block = 0
  return matches.map((match, i): Pick<Segment, 'kind' | 'start' | 'end'> => {
    const at = (index: number) => {
      const { kind, start, end } = original[index]!
      return { kind, start, end }
    }
    if (match) {
      previous = match.index
      return at(match.index)
    }
    const next = nextAt[i]
    let about: number | undefined
    const last = Math.min(next ?? previous + 1, original.length - 1)
    for (let index = Math.max(previous, block, 0); index <= last; index++) {
      if (original[index]!.kind === 'prose') continue
      if (about === undefined || shared(i, index) >= shared(i, about) + 2) about = index
    }
    if (about !== undefined) {
      block = about
      return at(about)
    }
    const before = original[previous]
    if (next === undefined) {
      return { kind: 'prose', start: before?.end ?? 0, end: original[previous + 1]?.end ?? length }
    }
    const after = original[next]!
    if (next > previous + 1) return { kind: 'prose', start: before?.end ?? 0, end: after.start }
    const nearer = before ?? after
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
      places(matches, original, markdown.length, align.shared).forEach((place, i) => {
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
