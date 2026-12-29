// Turns a reply's Markdown into the list of segments to speak.

export type SegmentKind = 'prose' | 'code' | 'table'
export type Segment = {
  id: string // stable within one reply: "s0", "s1", ...
  kind: SegmentKind
  text: string // the words to speak now
  start: number // offsets into the original reply (UTF-16 units), end exclusive
  end: number
  pending?: boolean // set on what is sent while Haiku's words are on their way
  fallback?: Segment[] // for a pending segment: read in its place if the words do not come
}

type Line = { text: string; at: number }
// One spoken character and the part of the reply it came from.
type Ch = { c: string; s: number; e: number; code?: boolean; command?: boolean }
type Draft = Omit<Segment, 'id'>
type Block = { lines: Line[]; start: number; lead: string; heading?: boolean; quote: number }

const FENCE = /^([ \t]*)(`{3,}|~{3,})(.*)$/
const QUOTE = /^ {0,3}(?:>[ \t]?)+/
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const HEADING = /^ {0,3}#{1,6}(?:[ \t]+|$)/
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/
const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+|$)(\[[ xX]\](?:[ \t]+|$))?/
const DELIMITER = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/

export function toSegments(markdown: string): Segment[] {
  const lines: Line[] = []
  let at = 0
  for (const raw of markdown.split('\n')) {
    lines.push({ text: raw.replace(/\r$/, ''), at })
    at += raw.length + 1
  }

  const out: Draft[] = []
  let block: Block | null = null
  let inList = false
  let inComment = false

  const flush = () => {
    if (block) out.push(...prose(block))
    block = null
  }

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!

    const quoteMark = QUOTE.exec(line.text)?.[0] ?? ''
    const quote = quoteMark.split('>').length - 1
    line = { text: line.text.slice(quoteMark.length), at: line.at + quoteMark.length }

    if (inComment || line.text.includes('<!--')) {
      const hidden = hideComments(line.text, inComment)
      inComment = hidden.open
      line = { text: hidden.text, at: line.at }
    }

    if (!line.text.trim()) {
      flush()
      continue
    }

    // A fence can open on the same line as its list marker.
    const bullet = /^[ \t]*([-*+]|\d{1,9}[.)])[ \t]+(?=```|~~~)/.exec(line.text)?.[0]
    if (bullet) {
      inList = true
      line = { text: ' '.repeat(bullet.length) + line.text.slice(bullet.length), at: line.at }
    }

    const fence = FENCE.exec(line.text)
    if (fence && !(fence[2]![0] === '`' && fence[3]!.includes('`'))) {
      flush()
      const [, indent, marks] = fence
      const closing = new RegExp(`^[ \\t]*${marks![0]}{${marks!.length},}[ \\t]*$`)
      const body: string[] = []
      const start = line.at + indent!.length
      let end = line.at + line.text.length
      while (++i < lines.length) {
        const inner = lines[i]!.text
        const mark = quote ? (QUOTE.exec(inner)?.[0] ?? '') : ''
        const content = inner.slice(mark.length)
        end = lines[i]!.at + inner.length
        if (closing.test(content)) break
        body.push(content.slice(Math.min(indent!.length, content.length - content.trimStart().length)))
      }
      out.push(...code(body, start, Math.min(end, markdown.length)))
      continue
    }

    // Indented code outside a list.
    if (!block && !inList && /^( {4}|\t)/.test(line.text)) {
      const body = [line.text.replace(/^( {4}|\t)/, '')]
      let end = line.at + line.text.length
      while (i + 1 < lines.length && /^( {4}|\t)/.test(lines[i + 1]!.text)) {
        const next = lines[++i]!
        body.push(next.text.replace(/^( {4}|\t)/, ''))
        end = next.at + next.text.length
      }
      out.push(...code(body, line.at, end))
      continue
    }

    const next = lines[i + 1]?.text.slice(quoteMark.length) ?? ''
    if (line.text.includes('|') && next.includes('-') && next.includes('|') && DELIMITER.test(next)) {
      flush()
      const header = cells(line)
      const rows: Line[][] = []
      const start = line.at + line.text.length - line.text.trimStart().length
      let end = lines[++i]!.at + lines[i]!.text.length
      while (i + 1 < lines.length) {
        const row = lines[i + 1]!
        const mark = quote ? (QUOTE.exec(row.text)?.[0] ?? '') : ''
        const content = row.text.slice(mark.length)
        if (!content.includes('|')) break
        rows.push(cells({ text: content, at: row.at + mark.length }))
        end = row.at + row.text.length
        i++
      }
      out.push(...table(header, rows, start, end))
      continue
    }

    // A line of "===" or "---" under a paragraph makes it a heading.
    if (block && !block.lead && SETEXT.test(line.text)) {
      block.heading = true
      flush()
      continue
    }

    if (RULE.test(line.text)) {
      flush()
      continue
    }

    const hashes = HEADING.exec(line.text)
    if (hashes) {
      flush()
      inList = false
      const content = line.text.slice(hashes[0].length).replace(/[ \t]+#+[ \t]*$/, '')
      out.push(...prose({
        lines: [{ text: content, at: line.at + hashes[0].length }],
        start: line.at,
        lead: '',
        heading: true,
        quote,
      }))
      continue
    }

    const item = ITEM.exec(line.text)
    if (item) {
      flush()
      inList = true
      const [whole, indent, marker, , box] = item
      const number = /\d+/.exec(marker!)?.[0]
      const state = box ? (box[1] === ' ' ? 'not done: ' : 'done: ') : ''
      block = {
        lines: [{ text: line.text.slice(whole.length), at: line.at + whole.length }],
        // Numbers and check boxes are spoken, so they count as part of the text.
        start: number || box ? line.at + indent!.length : line.at + whole.length,
        lead: (number ? `${number}. ` : '') + state,
        quote,
      }
      continue
    }

    if (block && block.quote === quote) {
      block.lines.push(line)
    } else {
      flush()
      if (!/^[ \t]/.test(line.text)) inList = false
      const indent = line.text.length - line.text.trimStart().length
      block = { lines: [line], start: line.at + indent, lead: '', quote }
    }
  }
  flush()

  return out.map((draft, n) => ({ id: `s${n}`, ...draft, text: normalize(draft.text) }))
}

// ---- Code and tables -------------------------------------------------------

function code(body: string[], start: number, end: number): Draft[] {
  const lines = [...body]
  while (lines.length && !lines[0]!.trim()) lines.shift()
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop()
  if (!lines.length) return []
  const single = lines.length === 1
  const text = single
    ? lines[0]!.trim()
    : lines.filter(l => l.trim()).map(l => splitNames(l.trim())).join('\n')
  return [{ kind: 'code', text, start, end }]
}

// Splits a table row on pipes that are neither escaped nor inside inline code.
function cells(line: Line): Line[] {
  const found: Line[] = []
  const text = line.text
  let from = 0
  let ticks = false
  for (let i = 0; i <= text.length; i++) {
    if (text[i] === '\\') {
      i++
      continue
    }
    if (text[i] === '`') ticks = !ticks
    if (i >= text.length || (text[i] === '|' && !ticks)) {
      found.push({ text: text.slice(from, i), at: line.at + from })
      from = i + 1
    }
  }
  if (found.length && !found[0]!.text.trim()) found.shift()
  if (found.length && !found[found.length - 1]!.text.trim()) found.pop()
  return found
}

const sayCell = (cell: Line | undefined) => (cell ? plain(inline([{ ...cell, text: cell.text.trim() }])) : '')

function table(header: Line[], rows: Line[][], start: number, end: number): Draft[] {
  const say = sayCell
  const stop = (text: string) => (/[.!?…:;]$/.test(text) ? text : `${text}.`)
  const names = header.map(say)
  const said: string[] = []
  for (const row of rows) {
    for (let i = 0; i < Math.max(row.length, names.length); i++) {
      const value = say(row[i]) || 'empty'
      said.push(stop(names[i] ? `${names[i]}: ${value}` : value))
    }
  }
  if (!rows.length) said.push(stop(names.filter(Boolean).join(', ')))
  return [{ kind: 'table', text: said.join(' '), start, end }]
}

// ---- Prose -----------------------------------------------------------------

function prose(block: Block): Draft[] {
  // A new line is a new sentence unless it clearly carries on the one before.
  const groups: Line[][] = []
  block.lines.forEach((line, i) => {
    const wraps = i > 0 && (/^\s*[a-z(]/.test(line.text) || /,\s*$/.test(block.lines[i - 1]!.text))
    if (wraps) groups[groups.length - 1]!.push(line)
    else groups.push([line])
  })

  const drafts: Draft[] = []
  for (const group of groups) {
    const chars = inline(group)
    const parts = block.heading ? [chars] : sentences(chars).flatMap(shorten)
    for (const part of parts) {
      const text = plain(part)
      if (!/[\p{L}\p{N}]/u.test(text)) continue
      let start = Infinity
      let end = 0
      for (const ch of part) {
        if (ch.c === ' ' && !ch.code) continue
        start = Math.min(start, ch.s)
        end = Math.max(end, ch.e)
      }
      drafts.push({ kind: 'prose', text, start, end })
    }
  }
  if (drafts.length) {
    drafts[0]!.text = block.lead + drafts[0]!.text
    drafts[0]!.start = Math.min(drafts[0]!.start, block.start)
  }
  return drafts
}

const KNOWN_TAG = /^<\/?(br|b|i|u|em|strong|sub|sup|kbd|details|summary|mark|p)\b[^<>]*>/i

// Removes Markdown from lines of prose, keeping where each character came from.
function inline(lines: Line[]): Ch[] {
  let text = ''
  const pos: number[] = []
  lines.forEach((line, n) => {
    const trimmed = line.text.trim()
    const from = line.at + line.text.indexOf(trimmed)
    if (n > 0) {
      text += ' '
      pos.push(from - 1)
    }
    for (let i = 0; i < trimmed.length; i++) pos.push(from + i)
    text += trimmed
  })
  return scan(text, pos)
}

function scan(text: string, pos: number[]): Ch[] {
  const out: Ch[] = []
  const span = (from: number, to: number) => ({ s: pos[from]!, e: pos[to - 1]! + 1 })
  const put = (value: string, from: number, to: number, isCode = false, command = false) => {
    const at = span(from, to)
    for (const c of value.split('')) out.push({ c, ...at, code: isCode, command })
  }
  const drop = emphasis(text)
  let pending: number | null = null // start of removed markers to fold into the next character

  for (let i = 0; i < text.length; ) {
    const rest = text.slice(i)
    const before = out.length
    let used = 1

    if (drop.has(i)) {
      const marker = drop.get(i)!
      if (marker.opens) pending ??= pos[i]!
      else if (out.length) out[out.length - 1]!.e = pos[i + marker.length - 1]! + 1
      i += marker.length
      continue
    }

    const ticks = /^`+/.exec(rest)?.[0]
    const link = /^!?\[/.test(rest) ? readLink(rest) : null
    const auto = /^<((?:https?|mailto):[^\s<>]+)>/.exec(rest)
    const tag = KNOWN_TAG.exec(rest)

    if (ticks) {
      const close = new RegExp(`(?<!\`)${ticks}(?!\`)`).exec(rest.slice(ticks.length))
      if (close) {
        used = ticks.length * 2 + close.index
        const inner = rest.slice(ticks.length, ticks.length + close.index).trim()
        put(spokenCode(inner), i, i + used, true, COMMAND.test(inner) || /\s/.test(inner))
      } else {
        used = ticks.length
      }
    } else if (link) {
      used = link.length
      const inner = scan(link.label, pos.slice(i + link.labelAt, i + link.labelAt + link.label.length))
      if (inner.length) {
        inner[0]!.s = pos[i]!
        inner[inner.length - 1]!.e = pos[i + used - 1]! + 1
        out.push(...inner)
      }
    } else if (auto) {
      used = auto[0].length
      put(auto[1]!, i, i + used)
    } else if (tag) {
      used = tag[0].length
      put(' ', i, i + used)
    } else if (rest[0] === '\\' && /^\\[\\`*_{}[\]()#+\-.!|<>~]/.test(rest)) {
      used = 2
      put(rest[1]!, i, i + 2)
    } else {
      put(rest[0]!, i, i + 1)
    }

    if (pending !== null && out.length > before) {
      out[before]!.s = Math.min(out[before]!.s, pending)
      pending = null
    }
    i += used
  }
  return out
}

// Finds pairs of ** and ~~ markers. Globs such as src/*.ts are not pairs.
// Underscores need no pairing: they are turned into spaces later.
function emphasis(text: string): Map<number, { length: number; opens: boolean }> {
  const found = new Map<number, { length: number; opens: boolean }>()
  const open: { at: number; marks: string }[] = []
  const hidden = text.replace(/(`+)[\s\S]*?\1/g, m => 'x'.repeat(m.length))
  for (const run of hidden.matchAll(/\*+|~~+/g)) {
    const marks = run[0]
    const at = run.index
    const prev = hidden[at - 1] ?? ' '
    const next = hidden[at + marks.length] ?? ' '
    const canClose = !/\s/.test(prev) && !/[\p{L}\p{N}/]/u.test(next)
    const canOpen = !/\s/.test(next) && !/[\p{L}\p{N}/]/u.test(prev)
    const match = canClose ? open.map(o => o.marks).lastIndexOf(marks) : -1
    if (match >= 0) {
      found.set(open[match]!.at, { length: marks.length, opens: true })
      found.set(at, { length: marks.length, opens: false })
      open.length = match
    } else if (canOpen) {
      open.push({ at, marks })
    }
  }
  return found
}

// Reads "[label](target)", "[label][ref]" or an image at the start of the text.
function readLink(rest: string): { label: string; labelAt: number; length: number } | null {
  const labelAt = rest[0] === '!' ? 2 : 1
  let depth = 1
  let i = labelAt
  for (; i < rest.length; i++) {
    if (rest[i] === '[') depth++
    else if (rest[i] === ']' && --depth === 0) break
  }
  const label = rest.slice(labelAt, i)
  const close = rest[i + 1] === '(' ? ')' : rest[i + 1] === '[' ? ']' : ''
  if (!label || !close) return null
  let open = 0
  for (let j = i + 1; j < rest.length; j++) {
    if (rest[j] === rest[i + 1]) open++
    else if (rest[j] === close && --open === 0) return { label, labelAt, length: j + 1 }
  }
  return null
}

// Splits at sentence ends. Dots inside paths, names and numbers have no space
// after them, so they never count.
function sentences(chars: Ch[]): Ch[][] {
  const text = chars.map(c => c.c).join('')
  const parts: Ch[][] = []
  let from = 0
  for (const end of text.matchAll(/[.!?…]+["'”’)\]]*(?=\s|$)/g)) {
    const at = end.index
    const to = at + end[0].length
    if (chars[at]!.code) continue
    let next = to
    while (next < text.length && /\s/.test(text[next]!)) next++
    if (next < text.length) {
      const following = text.slice(next)
      if (/^[a-z]/.test(following) && !chars[next]!.code) continue
      if (text[at] === '.') {
        const word = /[\p{L}.]*$/u.exec(text.slice(0, at))![0].replace(/^\./, '').toLowerCase()
        if (/^(e\.g|i\.e|vs|cf|approx|mr|mrs|dr|prof)$/.test(word)) continue
        // "ms" is also milliseconds. The title is written "Ms." before a name.
        if (word === 'ms' && text.slice(at - 2, at) === 'Ms' && /^\p{Lu}/u.test(following)) continue
        if (/^(no|fig)$/.test(word) && /^\d/.test(following)) continue
        if (/^[ap]\.m$/.test(word) && /^[A-Z]{2,4}\b/.test(following)) continue
      }
    }
    parts.push(chars.slice(from, to))
    from = to
  }
  parts.push(chars.slice(from))
  return parts
}

const LONG = 300

// Splits a very long sentence at a semicolon, dash or comma near its middle.
function shorten(chars: Ch[]): Ch[][] {
  if (chars.length <= LONG) return [chars]
  const text = chars.map(c => c.c).join('')
  const middle = text.length / 2
  for (const pattern of [/; /g, / [—–] |—/g, /, /g]) {
    const breaks = [...text.matchAll(pattern)]
      .map(m => m.index + m[0].trimEnd().length)
      .filter(i => !chars[i - 1]!.code && i > 60 && i < text.length - 60)
      .sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle))
    if (breaks.length) return [...shorten(chars.slice(0, breaks[0])), ...shorten(chars.slice(breaks[0]))]
  }
  return [chars]
}

// ---- Words -----------------------------------------------------------------

// A dollar amount, unless a magnitude follows it, as in "$5 million".
const MONEY = /\$(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d\d))?(?![\d,]*\d|\.\d|[KMBkmb]\b| (?:thousand|million|billion))/g
const TIME = /(?<!:)\b([01]?\d|2[0-3]):([0-5]\d)\b(?!:)(?=(\s*[AaPp]\.?[Mm]\b)?)/g
const VERSION = /\bv(\d+(?:\.\d+)+)\b/g
const SOURCE_FILE = /(?<![\p{L}\p{N}_])([\p{L}\p{N}_]+)\.(tsx|ts|jsx|js|py|md|sh|rs|go|yml)(?![\p{L}\p{N}_])/gu

/** Writes out what a voice reads wrongly: money, times, versions and file names. */
function normalize(text: string): string {
  return text
    .replace(MONEY, (_, whole: string, cents?: string) => {
      const dollars = whole.replaceAll(',', '')
      const said = `${dollars} dollar${dollars === '1' ? '' : 's'}`
      return cents && cents !== '00' ? `${said} and ${Number(cents)} cent${Number(cents) === 1 ? '' : 's'}` : said
    })
    .replace(TIME, (_, hour: string, minute: string, half?: string) => {
      if (minute === '00') return half ? hour : `${hour} o'clock`
      return `${hour} ${minute[0] === '0' ? `oh ${minute[1]}` : minute}`
    })
    .replace(VERSION, (_, numbers: string) => `version ${numbers.replaceAll('.', ' point ')}`)
    .replace(SOURCE_FILE, (_, name: string, kind: string) => `${name} dot ${kind.toUpperCase().split('').join(' ')}`)
}

function plain(chars: Ch[]): string {
  let text = shortenPaths(chars)
  text = text.replace(/✅|✔️?/g, m => mark(text, m, 'yes')).replace(/❌|✖️?/g, m => mark(text, m, 'no'))
  text = text.replace(/⚠️?/g, m => mark(text, m, 'warning'))
  return splitNames(text)
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
    .replace(/(\d)\s?–\s?(?=([A-Z][a-z]+ )?\d)/g, '$1 to ')
    .replace(/ (→|->|=>) /g, ' to ')
    .replace(/(^|\s)~(?=\$?\d)/g, '$1about ')
    .replace(/\s+/g, ' ')
    .trim()
}

// The characters as text, with file paths cut down to the file name and line.
// Commands in inline code are left as written.
function shortenPaths(chars: Ch[]): string {
  let text = ''
  let run = ''
  const flush = () => {
    text += run.replace(/\S+/g, word => {
      const [, before, path, after] = /^([("'`“‘[<{]*)(.*?)([)"'”’\]>}.,;:!?…]*)$/.exec(word)!
      return before! + (spokenPath(path!) ?? path) + after
    })
    run = ''
  }
  for (const ch of chars) {
    if (ch.command) {
      flush()
      text += ch.c
    } else {
      run += ch.c
    }
  }
  flush()
  return text
}

const LINE = /^(.+?):(\d+)(?:[-–](\d+))?(?::\d+)?$/
const FILE = /\.[A-Za-z][A-Za-z0-9]{0,7}$/
const DOMAIN = /\.(com|org|net|io|dev|app|ai|co|sh|gg|so|edu|gov|uk|de)$/i
const ROOT = /^\/(Users|home|var|etc|tmp|usr|opt|private|Applications|Library|System|Volumes|srv|root|bin|mnt)\//

// What to say for a file or folder path, or null for anything else: web and mail
// addresses, package names, globs, dates and words such as "and/or".
function spokenPath(word: string): string | null {
  if (/:\/\/|^www\.|^@|@[^/]*:|[=*?{}|$\\]/.test(word)) return null
  const at = LINE.exec(word)
  const path = at ? at[1]! : word
  const parts = path.split('/').filter(part => part && !/^(\.\.?|~)$/.test(part))
  const name = parts[parts.length - 1]
  if (!name || !/\p{L}/u.test(name)) return null
  const isFile = FILE.test(name) && !/^(e\.g|i\.e|a\.m|p\.m)$/i.test(name)
  if (!path.includes('/')) {
    // A bare name needs a line number, and "example.com:8080" is not one.
    if (!at || !isFile || DOMAIN.test(name)) return null
  } else {
    const first = path.split('/')[0]!
    if (DOMAIN.test(first) && !first.startsWith('.')) return null
    // "client.ts/server.ts" names two files.
    if (parts.length === 2 && !/^[~./]/.test(path) && FILE.test(parts[0]!)) return null
    const rooted = /^(~|\.\.?)\//.test(path) || ROOT.test(path)
    if (!isFile && !rooted && !path.endsWith('/')) return null
  }
  if (!at) return name
  return at[3] ? `${name}, lines ${at[2]} to ${at[3]}` : `${name}, line ${at[2]}`
}

// An emoji mark is only spoken when it is all there is.
function mark(text: string, emoji: string, word: string): string {
  return /[\p{L}\p{N}]/u.test(text.replace(emoji, '')) ? '' : word
}

// Underscores separate words, and camel case names such as getUserById are read
// as words.
function splitNames(text: string): string {
  return text
    // Digit separators, as in 120_000, are part of the number.
    .replace(/(?<=\d)_(?=\d{3}(?!\d))/g, '')
    .replace(/(?<![\w./\\-])[a-z]+(?:[A-Z][a-z0-9]+){2,}(?![\w/\\-]|\.\w)/g, camel)
    .replace(/\b[A-Z0-9]+(?:_+[A-Z0-9]+)+\b/g, name => name.toLowerCase())
    .replace(/(?<=[\p{L}\p{N}])_+(?=[\p{L}\p{N}])/gu, ' ')
    .replace(/(?<![\p{L}\p{N}\s])_+|_+(?![\p{L}\p{N}\s])|(?<=\s|^)_+(?=[\p{L}\p{N}])|(?<=[\p{L}\p{N}])_+(?=\s|$)/gu, '')
}

function camel(name: string): string {
  const parts = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]{2,})([A-Z][a-z])/g, '$1 $2').split(' ')
  // iOS, iPhone and the like are one word.
  if (parts[0]!.length < 2) return name
  return parts.map(p => (/^[A-Z]?[a-z0-9]+$/.test(p) ? p.toLowerCase() : p)).join(' ')
}

const LONE: Record<string, string> = {
  '+': 'plus', '-': 'minus', '*': 'star', '/': 'slash', '=': 'equals', '==': 'double equals',
  '===': 'triple equals', '!=': 'not equals', '!==': 'not equals', '=>': 'arrow', '->': 'arrow',
  '&&': 'and', '||': 'or', '??': 'question mark question mark', '>': 'greater than', '<': 'less than',
  '>=': 'greater than or equal to', '<=': 'less than or equal to', '|': 'pipe', '_': 'underscore',
  '#': 'hash', '`': 'backtick', '~': 'tilde', '.': 'dot',
}

const BETWEEN: Record<string, string> = {
  '!==': 'is not equal to', '!=': 'is not equal to', '===': 'equals', '==': 'equals', '=': 'equals',
  '>=': 'is at least', '<=': 'is at most', '>': 'is greater than', '<': 'is less than',
  '&&': 'and', '||': 'or', '??': 'or else', '=>': 'goes to', '->': 'goes to',
  '+': 'plus', '-': 'minus', '*': 'times', '/': 'divided by', '+=': 'plus equals', '-=': 'minus equals',
}

const COMMAND = /^(\$ |(npm|npx|yarn|pnpm|bun|git|gh|cd|ls|rm|cp|mv|mkdir|cat|grep|curl|docker|python3?|pip|node|swift|make|claude|ssh|sudo|brew|cargo|go|echo) )|(^|\s)--?[A-Za-z]/

// Short inline code. Paths, addresses and commands are left as written.
function spokenCode(code: string): string {
  if (LONE[code]) return LONE[code]
  if (COMMAND.test(code) || /^(~|\.{0,2}\/|[a-z]+:\/\/)|^\S*\/\S*$/.test(code)) return code
  const tokens = code.split(' ')
  const operand = (t: string | undefined) => t !== undefined && /[\p{L}\p{N}_)\]'"]/u.test(t)
  const said = tokens
    .map((t, i) => (BETWEEN[t] && operand(tokens[i - 1]) && operand(tokens[i + 1]) ? BETWEEN[t] : t))
    .join(' ')
  return said
    .replace(/(^|[\s(])!(?=[A-Za-z_])/g, '$1not ')
    .replace(/(?<![\w-])[A-Za-z]+[a-z0-9][A-Z][A-Za-z0-9]*(?![\w-])/g, camel)
    .replace(/(?<=\w)\(\)/g, '')
}

// Blanks out HTML comments on one line, keeping the length, and leaving
// comments quoted in inline code alone.
function hideComments(line: string, open: boolean): { text: string; open: boolean } {
  let text = ''
  let ticks = false
  for (let i = 0; i < line.length; i++) {
    if (open) {
      if (line.startsWith('-->', i)) {
        open = false
        text += '   '
        i += 2
      } else {
        text += ' '
      }
      continue
    }
    if (line[i] === '`') ticks = !ticks
    if (!ticks && line.startsWith('<!--', i)) {
      open = true
      text += '    '
      i += 3
      continue
    }
    text += line[i]
  }
  return { text, open }
}
