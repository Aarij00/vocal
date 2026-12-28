// Looks for the values of a table or a block of code in the words that are to
// replace it. Both lean towards refusing: the plain form of a table pairs every
// value with its column, so falling back to it loses nothing.

import { tableCells } from './segments'

// Words for numbers a person is likely to say in full.
const NAMES: Record<string, number> = {
  zero: 0, one: 1, once: 1, two: 2, twice: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70,
  eighty: 80, ninety: 90, hundred: 100,
}

const words = (text: string): string[] => text.toLowerCase().match(/\p{L}+/gu) ?? []

/** The numbers written in digits. "1,249" and "120_000" are one number each. */
const digits = (text: string): number[] =>
  (text.replace(/(?<=\d)[,_](?=\d{3}(?!\d))/g, '').match(/\d+(\.\d+)?/g) ?? []).map(Number)

/** The numbers in digits, and those written as English words. */
const numbers = (text: string): number[] => [...digits(text), ...words(text).flatMap(word => NAMES[word] ?? [])]

/** How often a number is said, counting "4 dollars and 99 cents" as 4.99. */
function said(number: number, spoken: string): number {
  let count = numbers(spoken).filter(other => other === number).length
  const [whole, fraction] = String(number).split('.')
  if (fraction) {
    count += spoken.match(new RegExp(`(?<![\\d.])${whole}\\b[^\\d.]{0,20}\\b${fraction.padEnd(2, '0')}\\s*cents`, 'g'))?.length ?? 0
  }
  return count
}

// Units are said as other words ("s" is "seconds"), and small words come and go.
const SKIP = new Set('a an the of in to and or per is s ms us sec secs min mins h hr hrs d kb mb gb tb go mo ko x'.split(' '))
const MONTHS = new Set('jan feb mar apr jun jul aug sep oct nov dec'.split(' '))

function among(word: string, spoken: ReadonlySet<string>): boolean {
  if (word === 'none' && spoken.has('no')) return true
  const stem = word.length > 3 && !word.endsWith('ss') ? word.replace(/s$/, '') : word
  if (spoken.has(word) || spoken.has(stem) || spoken.has(`${word}s`)) return true
  // "fail" is in "failed", but "off" is not in "offers".
  return (stem.length >= 4 || MONTHS.has(stem)) && [...spoken].some(other => other.startsWith(stem))
}

/** Why the words for a table may not be used, or null. */
export function tableProblem(markdown: string, spoken: string): string | null {
  // Identical cells may be said together, so each content counts once.
  const contents = [...new Set(tableCells(markdown).map(cell => cell.toLowerCase()))]
  const needed = new Map<number, number>()
  for (const number of contents.flatMap(digits)) needed.set(number, (needed.get(number) ?? 0) + 1)
  const heard = new Set(words(spoken))
  const missing =
    [...needed].some(([number, times]) => said(number, spoken) < times) ||
    contents.some(cell => words(cell).some(word => word.length > 1 && !SKIP.has(word) && !among(word, heard)))
  return missing ? 'a table value was missing from the answer' : null
}

// Seconds and milliseconds, minutes and hours, bytes and their multiples.
const FACTORS = [1, 60, 3600, 60_000, 3_600_000, 1000, 1000 ** 2, 1000 ** 3, 1024, 1024 ** 2, 1024 ** 3]

/**
 * Why the words for code may not be used, or null: they hold a number that is
 * neither in the block and the text around it nor one of those in another unit.
 */
export function numberProblem(source: string, spoken: string): string | null {
  const known = numbers(source).flatMap(number => FACTORS.flatMap(factor => [number * factor, number / factor]))
  const invented = digits(spoken).some(number => !known.some(other => Math.abs(other - number) <= 1e-9 * number))
  return invented ? 'the answer had a number that is not in the code' : null
}
