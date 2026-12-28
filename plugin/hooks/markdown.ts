// Lays out the blocks of a reply that hold the part being read, the way Claude
// Code's Markdown draws them, keeping where each drawn character came from.
//
// Only what is known to come out the same is laid out here. Anything else is
// left to Claude Code, and marked beside instead.

/** Text drawn in one style. `at` holds, for each UTF-16 unit, its place in the source. */
export type Run = {
  text: string
  at: number[]
  bold?: boolean
  italic?: boolean
  underline?: boolean
  dim?: boolean
  code?: boolean
  /** The address a labelled link opens, where the terminal draws links. */
  href?: string
}

/** A block that wraps by itself: a paragraph, a list item, a heading, a quote. */
export type Line = { indent: number; gap: number; marker?: Run; runs: Run[]; isQuote?: boolean }

/**
 * A stretch of the reply from top to bottom: `lines` to draw, or else `text`
 * for Claude Code's Markdown, with a bar beside it when `isHeard`.
 */
export type Part = { gap: number; text: string; lines?: Line[]; isHeard: boolean }

type Source = { text: string; at: number }
type Unit = { kind: 'prose' | 'fence' | 'table'; lines: Source[] }

const FENCE = /^[ \t]*(`{3,}|~{3,})/
const DELIMITER = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/
const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(?=\S)/
const HEADING = /^ {0,3}(#{1,6})[ \t]+/
const QUOTE = /^ {0,3}>[ \t]?/
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/

/** The reply's blocks, one group for every stretch between blank lines. */
function chunks(text: string): Unit[][] {
  const lines: Source[] = []
  let at = 0
  for (const raw of text.split('\n')) {
    lines.push({ text: raw, at })
    at += raw.length + 1
  }

  const found: Unit[][] = []
  let units: Unit[] = []
  let isList = false
  /** Whether the list's outermost items are numbered. */
  let isOrdered = false
  const end = () => {
    if (units.length) found.push(units)
    units = []
  }
  const add = (kind: Unit['kind'], line: Source) => {
    const last = units[units.length - 1]
    if (kind === 'prose' && last?.kind === 'prose') last.lines.push(line)
    else units.push({ kind, lines: [line] })
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (!line.text.trim()) {
      // A list goes on over blank lines while items or indented text follow.
      let next = i + 1
      while (next < lines.length && !lines[next]!.text.trim()) next++
      const after = lines[next]?.text ?? ''
      const item = ITEM.exec(after)
      if (isList && (/^[ \t]{2,}/.test(after) || (item && /^\d/.test(item[2]!) === isOrdered))) {
        if (units[units.length - 1]?.kind === 'prose') add('prose', line)
      } else {
        end()
        isList = false
      }
      continue
    }
    const fence = FENCE.exec(line.text)?.[1]
    if (fence) {
      const closing = new RegExp(`^[ \\t]*${fence[0]}{${fence.length},}[ \\t]*$`)
      const unit: Unit = { kind: 'fence', lines: [line] }
      while (++i < lines.length) {
        unit.lines.push(lines[i]!)
        if (closing.test(lines[i]!.text)) break
      }
      units.push(unit)
      continue
    }
    const below = lines[i + 1]?.text ?? ''
    if (line.text.includes('|') && below.includes('|') && below.includes('-') && DELIMITER.test(below)) {
      const unit: Unit = { kind: 'table', lines: [line] }
      // Every line up to a blank one is a row, with or without a bar in it.
      while (i + 1 < lines.length && lines[i + 1]!.text.trim()) unit.lines.push(lines[++i]!)
      units.push(unit)
      continue
    }
    const item = ITEM.exec(line.text)
    if (item && (!isList || !item[1])) {
      isList = true
      isOrdered = /^\d/.test(item[2]!)
    }
    add('prose', line)
  }
  end()
  return found
}

const startOf = (unit: Unit) => unit.lines[0]!.at
const endOf = (unit: Unit) => {
  const last = unit.lines[unit.lines.length - 1]!
  return last.at + last.text.length
}

/**
 * The reply as parts, with the blocks that overlap `from` to `to` laid out to
 * be marked. Null when nothing overlaps, or when splitting would change how the
 * rest is drawn.
 */
export function blockParts(text: string, from: number, to: number, hyperlinks: boolean): Part[] | null {
  // A link defined in one block and used in another stops working once split.
  if (/^ {0,3}\[[^\]]+\]:[ \t]/m.test(text)) return null
  const overlaps = (start: number, end: number) => start < to && end > from

  const parts: Part[] = []
  let rest = null as { start: number; end: number } | null
  let isHeard = false
  const flush = () => {
    if (rest) parts.push({ gap: parts.length ? 1 : 0, text: text.slice(rest.start, rest.end), isHeard: false })
    rest = null
  }

  for (const units of chunks(text)) {
    const start = startOf(units[0]!)
    const end = endOf(units[units.length - 1]!)
    if (!overlaps(start, end)) {
      rest = { start: rest?.start ?? start, end }
      continue
    }
    flush()
    isHeard = true
    let afterHeading = false
    units.forEach((unit, i) => {
      const gap = i ? (unit.kind === 'table' || afterHeading ? 1 : 0) : parts.length ? 1 : 0
      const source = text.slice(startOf(unit), endOf(unit))
      const isMarked = overlaps(startOf(unit), endOf(unit))
      const lines = unit.kind === 'prose' && isMarked ? layout(unit.lines, hyperlinks) : null
      afterHeading = unit.kind === 'prose' && HEADING.test(unit.lines[unit.lines.length - 1]!.text)
      parts.push(lines ? { gap, text: source, lines, isHeard: true } : { gap, text: source, isHeard: isMarked })
    })
  }
  flush()
  return isHeard ? parts : null
}

// ---- Blocks ------------------------------------------------------------------

type Ch = { c: string; at: number }

/** The characters of a line from `skip` on, without trailing space. */
function characters(line: Source, skip: number): Ch[] {
  const text = line.text.replace(/[ \t\r]+$/, '')
  const found: Ch[] = []
  for (let i = skip; i < text.length; i++) found.push({ c: text[i]!, at: line.at + i })
  return found
}

const fixed = (text: string, at: number, style: Partial<Run> = {}): Run => ({ text, at: Array(text.length).fill(at), ...style })

type Block =
  | { kind: 'text'; indent: number; gap: number; marker?: Run; body: Ch[]; column: number; style: Partial<Run> }
  | { kind: 'quote'; gap: number; lines: Ch[][] }

function letters(n: number): string {
  return n > 26 ? letters(Math.floor((n - 1) / 26)) + letters(((n - 1) % 26) + 1) : 'abcdefghijklmnopqrstuvwxyz'[n - 1]!
}

function roman(n: number): string {
  const values = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']] as const
  let rest = n
  let found = ''
  for (const [value, mark] of values) {
    while (rest >= value) {
      found += mark
      rest -= value
    }
  }
  return found
}

/** Prose lines as blocks to draw, or null when one of them is not known well. */
function layout(source: Source[], hyperlinks: boolean): Line[] | null {
  const blocks: Block[] = []
  // The open lists: where each one's items and their text start.
  const lists: { marker: number; column: number; indent: number; width: number; number: number; isOrdered: boolean }[] = []
  let blank = false
  let afterHeading = false

  for (const line of source) {
    const { text } = line
    if (!text.trim()) {
      blank = true
      continue
    }
    const open = blocks[blocks.length - 1]
    const gap = afterHeading ? 1 : 0
    const spaces = text.length - text.trimStart().length
    afterHeading = false

    if (/^ {0,3}(<|\[\^)/.test(text) || /(\\|<!--)\s*$/.test(text) || text.includes('<!--') || text.includes('\t')) return null

    const heading = HEADING.exec(text)
    if (heading) {
      lists.length = 0
      const body = characters({ ...line, text: text.replace(/[ \t]+#+[ \t]*$/, '') }, heading[0].length)
      const style = heading[1]!.length === 1 ? { bold: true, italic: true, underline: true } : { bold: true }
      blocks.push({ kind: 'text', indent: 0, gap, body, column: 0, style })
      afterHeading = true
      blank = false
      continue
    }

    // A line of "===" or "---" under text makes a heading of it.
    if (open && !blank && /^ {0,3}(=+|-+)[ \t]*$/.test(text)) return null

    if (RULE.test(text)) {
      lists.length = 0
      blocks.push({ kind: 'text', indent: 0, gap, body: [...'---'].map(c => ({ c, at: line.at })), column: 0, style: {} })
      blank = false
      continue
    }

    const quote = QUOTE.exec(text)
    if (quote) {
      const inner = text.slice(quote[0].length)
      // A quote holding more than sentences is laid out by Claude Code.
      if (/^\s*(>|#|[-*+] |\d+[.)] |```|~~~|\|)/.test(inner) || !inner.trim()) return null
      lists.length = 0
      const body = characters(line, quote[0].length)
      if (open?.kind === 'quote' && !blank) open.lines.push(body)
      else blocks.push({ kind: 'quote', gap, lines: [body] })
      blank = false
      continue
    }

    const item = ITEM.exec(text)
    // Only a list that starts at 1 can interrupt a paragraph.
    const interrupts = item && (!open || blank || lists.length > 0 || !/^\d/.test(item[2]!) || parseInt(item[2]!, 10) === 1)
    if (item && interrupts) {
      const [whole, indent, marker, space] = item
      if (space!.length > 4) return null
      while (lists.length && indent!.length < lists[lists.length - 1]!.column) {
        if (indent!.length >= lists[lists.length - 1]!.marker) break
        lists.pop()
      }
      const isOrdered = /^\d/.test(marker!)
      // Numbered and bulleted items do not share a list.
      const sibling = lists[lists.length - 1]
      if (sibling && indent!.length < sibling.column && sibling.isOrdered !== isOrdered) lists.pop()
      let list = lists[lists.length - 1]
      if (!list || indent!.length >= list.column) {
        if (indent!.length >= (list?.column ?? 0) + 4) return null
        list = { marker: indent!.length, isOrdered, column: 0, indent: list ? list.indent + list.width : 0, width: 0, number: isOrdered ? parseInt(marker!, 10) : 0 }
        lists.push(list)
      } else {
        list.number += 1
      }
      const depth = lists.length - 1
      if (isOrdered && depth > 2) return null
      const shown = !isOrdered ? '- ' : `${depth === 0 ? list.number : depth === 1 ? letters(list.number) : roman(list.number)}. `
      list.column = whole!.length
      list.width = shown.length
      blocks.push({
        kind: 'text', indent: list.indent, gap, marker: fixed(shown, line.at + indent!.length),
        body: characters(line, whole!.length), column: whole!.length, style: {},
      })
      blank = false
      continue
    }

    if (!open) {
      // Indented code.
      if (spaces >= 4) return null
      blocks.push({ kind: 'text', indent: 0, gap, body: characters(line, spaces), column: 0, style: {} })
    } else if (blank) {
      // Another paragraph of the list item above.
      const list = lists[lists.length - 1]
      if (!list || spaces < 2 || spaces >= list.column + 4) return null
      blocks.push({ kind: 'text', indent: list.indent + list.width, gap: 1, body: characters(line, spaces), column: list.column, style: {} })
    } else if (open.kind === 'quote') {
      open.lines.push(characters(line, spaces))
    } else if (afterHeading || (open.style.bold && !open.marker)) {
      blocks.push({ kind: 'text', indent: 0, gap, body: characters(line, spaces), column: 0, style: {} })
    } else {
      const previous = open.body[open.body.length - 1]
      open.body.push({ c: '\n', at: previous ? previous.at + 1 : line.at }, ...characters(line, Math.min(spaces, open.column)))
    }
    blank = false
  }

  const lines: Line[] = []
  for (const block of blocks) {
    if (block.kind === 'text') {
      const runs = inline(block.body, block.style, hyperlinks)
      if (!runs) return null
      lines.push({ indent: block.indent, gap: block.gap, ...(block.marker ? { marker: block.marker } : {}), runs })
      continue
    }
    const runs: Run[] = []
    for (const [i, body] of block.lines.entries()) {
      const own = inline(body, { italic: true }, hyperlinks)
      if (!own) return null
      // The bar is marked along with the first word of its line.
      const previous = runs[runs.length - 1]?.at
      if (i) runs.push(fixed('\n', previous ? previous[previous.length - 1]! + 1 : 0))
      runs.push(...own)
    }
    lines.push({ indent: 0, gap: block.gap, runs, isQuote: true })
  }
  return lines
}

// ---- Inside a block ----------------------------------------------------------

/** A piece of a line: text already styled, or markers that may still pair. */
type Node =
  | { kind: 'run'; run: Run }
  | { kind: 'delim'; mark: string; at: number[]; left: number; canOpen: boolean; canClose: boolean }

const PUNCTUATION = /[\p{P}\p{S}]/u

/** Removes inline Markdown, keeping each character's place. Null when unsure. */
function inline(chars: Ch[], base: Partial<Run>, hyperlinks: boolean): Run[] | null {
  const source = chars.map(ch => ch.c).join('')
  // Images, footnotes, reference links and bare "www." addresses are drawn in ways not copied here.
  const prose = source.replace(/(`+)[\s\S]*?\1/g, '')
  // Struck-through text depends on the terminal, so it is left alone too.
  if (/!\[|\[\^|\]\[|~~|(^|[\s(])www\./.test(prose)) return null

  const nodes: Node[] = []
  const put = (from: number, to: number, style: Partial<Run> = {}) => {
    const text = source.slice(from, to)
    const at = chars.slice(from, to).map(ch => ch.at)
    const last = nodes[nodes.length - 1]
    if (last?.kind === 'run' && !last.run.code && !last.run.href && !style.code && !style.href) {
      last.run.text += text
      last.run.at.push(...at)
    } else {
      nodes.push({ kind: 'run', run: { ...base, ...style, text, at } })
    }
  }

  for (let i = 0; i < source.length; ) {
    const rest = source.slice(i)
    const escaped = /^\\[!-/:-@[-`{-~]/.test(rest)
    if (escaped) {
      put(i + 1, i + 2)
      i += 2
      continue
    }
    const ticks = /^`+/.exec(rest)?.[0]
    if (ticks) {
      const close = new RegExp(`(?<!\`)${ticks}(?!\`)`).exec(rest.slice(ticks.length))
      if (!close) {
        put(i, i + ticks.length)
        i += ticks.length
        continue
      }
      let from = i + ticks.length
      let to = from + close.index
      const inner = source.slice(from, to)
      if (/^ [\s\S]* $/.test(inner) && inner.trim()) {
        from += 1
        to -= 1
      }
      put(from, to, { code: true })
      const code = nodes[nodes.length - 1]!
      if (code.kind === 'run') code.run.text = code.run.text.replace(/\n/g, ' ')
      i += ticks.length * 2 + close.index
      continue
    }
    if (rest[0] === '[') {
      const link = /^\[((?:\\.|\[[^\]\\]*\]|[^\]\[\\])*)\]\(([^()\s<>]*(?:\([^()\s]*\)[^()\s<>]*)*)\)/.exec(rest)
      if (link) {
        const [whole, label, url] = link
        const inner = inline(chars.slice(i + 1, i + 1 + label!.length), base, hyperlinks)
        if (!inner || !inner.length) return null
        const last = inner[inner.length - 1]!
        const end = last.at[last.at.length - 1]!
        // A terminal that draws links shows the label alone; others show the
        // address after it. A mail address is shown by both.
        const isMail = url!.startsWith('mailto:')
        const isSelf = label === url
        const isLinked = hyperlinks && !isMail && !isSelf
        // Only a full address can be made a link here.
        if (isLinked && !/^https?:\/\//.test(url!)) return null
        for (const run of inner) nodes.push({ kind: 'run', run: isLinked ? { ...run, href: url! } : run })
        if (!isLinked && !isSelf) nodes.push({ kind: 'run', run: fixed(` (${url!.replace(/^mailto:/, '')})`, end, base) })
        i += whole!.length
        continue
      }
      // A link with a title or an address in brackets.
      if (/^\[[^\]]*\]\(/.test(rest)) return null
    }
    const auto = /^<((?:https?:\/\/)[^\s<>]+)>/.exec(rest)
    if (auto) {
      put(i + 1, i + 1 + auto[1]!.length, hyperlinks ? { href: auto[1]! } : {})
      i += auto[0].length
      continue
    }
    const bare = /^https?:\/\/[^\s<]+/.exec(rest)?.[0]
    if (bare && !/[\p{L}\p{N}]/u.test(source[i - 1] ?? '')) {
      let address = bare.replace(/[.,:;!?"'*_~]+$/, '')
      while (address.endsWith(')') && address.split(')').length > address.split('(').length) address = address.slice(0, -1)
      put(i, i + address.length, hyperlinks ? { href: address } : {})
      i += address.length
      continue
    }
    const marks = /^(\*+|_+)/.exec(rest)?.[0]
    if (marks) {
      const before = source[i - 1] ?? ' '
      const after = source[i + marks.length] ?? ' '
      const leftFlank = !/\s/.test(after) && (!PUNCTUATION.test(after) || /\s/.test(before) || PUNCTUATION.test(before))
      const rightFlank = !/\s/.test(before) && (!PUNCTUATION.test(before) || /\s/.test(after) || PUNCTUATION.test(after))
      // An underscore inside a word is only an underscore.
      const canOpen = marks[0] === '*' ? leftFlank : leftFlank && (!rightFlank || PUNCTUATION.test(before))
      const canClose = marks[0] === '*' ? rightFlank : rightFlank && (!leftFlank || PUNCTUATION.test(after))
      const at = chars.slice(i, i + marks.length).map(ch => ch.at)
      nodes.push({ kind: 'delim', mark: marks[0]!, at, left: marks.length, canOpen, canClose })
      i += marks.length
      continue
    }
    put(i, i + 1)
    i += 1
  }

  emphasize(nodes)

  const runs: Run[] = []
  for (const node of nodes) {
    if (node.kind === 'run') runs.push(node.run)
    // Markers that paired with nothing are drawn as written.
    else if (node.left) runs.push({ ...base, text: node.mark.repeat(node.left), at: node.at.slice(0, node.left) })
  }
  return runs
}

/** Pairs "*" and "_" markers, innermost first, and styles what they hold. */
function emphasize(nodes: Node[]) {
  for (let c = 0; c < nodes.length; c++) {
    const closer = nodes[c]!
    if (closer.kind !== 'delim' || !closer.canClose) continue
    for (let o = c - 1; o >= 0 && closer.left; o--) {
      const opener = nodes[o]!
      if (opener.kind !== 'delim' || opener.mark !== closer.mark || !opener.canOpen || !opener.left) continue
      const used = opener.left >= 2 && closer.left >= 2 ? 2 : 1
      for (let i = o + 1; i < c; i++) {
        const inside = nodes[i]!
        if (inside.kind === 'delim') {
          // A marker left between them can no longer pair.
          inside.canOpen = inside.canClose = false
        } else if (used === 2) {
          inside.run.bold = true
        } else {
          inside.run.italic = true
        }
      }
      opener.left -= used
      closer.left -= used
      if (opener.left) o++
    }
  }
}
