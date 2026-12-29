// Marks the part of a reply that is being read, in the reply itself.
//
// Claude Code cannot tint a range of its own Markdown, so only the block that
// holds the sentence is drawn here (a paragraph, a list, a heading, a quote) and
// everything else is left to Claude Code's Markdown. A code block, a table and
// anything not sure to come out the same get a slim bar at their left instead.
//
// Only the message being read holds a mark, so only it is drawn again, and only
// when the segment changes.

import type { Color, Elements as BySurface, EngineInterface, RenderElement, SessionMessage } from 'claude-code'

import type { Reading } from './helper'
import { blockParts, type Line, type Part, type Run } from './markdown'
import type { Segment } from './segments'

type $ = EngineInterface

/** What a marked message is drawn from. */
export type Mark = {
  /** The message's text as it was stored, so that no other message takes the mark. */
  text: string
  /** The part heard, as offsets into `text`. */
  from: number
  to: number
  tint: Color
  /** The bar beside a block that cannot be marked from within. */
  side: Color
  /** Whether the terminal draws links, which changes how one reads. */
  links: boolean
}

/** What a row of the reply being read is drawn from. */
export type Heard = { isPaused: boolean; isEnd: boolean; speed: number; mark: Mark | null }

/** A block of a reply's text in the transcript, and where it starts in the reply. */
export type Row = { id: string; text: string; at: number }
type Tracked = { rows: Row[]; segments: Map<string, { start: number; end: number }> }

/** How far back a reply's rows are looked for: any turn's last words are there. */
const ROWS = 200
const replies = new Map<string, Tracked>()
/** The rows of the reply being read, and what each was last given. */
let marked = new Map<string, string>()
/** For a theme whose lightness cannot be known, the theme's own colors. */
const PLAIN = { tint: 'selectionBg', side: 'suggestion' }
const DARK = { tint: '#5A4C14', side: '#FFD23F' }
const LIGHT = { tint: '#FFE98A', side: '#B58900' }
let colors: { tint: Color; side: Color } = PLAIN
let links = false
/** What the program last said. */
let heard: Reading = { state: 'idle' }
/** The drawing in progress. */
let drawing: Promise<void> = Promise.resolve()
/** Classic mode cannot draw again what it has printed. */
export let isClassic = false

/** The assistant's rows with text, oldest first. */
export async function assistantRows($: $): Promise<{ id: string; text: string }[]> {
  const found = (await $.session.messages({ last: ROWS })) as SessionMessage[]
  return found.flatMap(row =>
    row.role === 'assistant' && row.uuid && row.text.trim() ? [{ id: row.uuid, text: row.text }] : [],
  )
}

/**
 * The transcript rows a reply is made of: the latest ones that, one before the
 * other, end the answer. A turn's answer can span several.
 */
function rowsOf(rows: readonly { id: string; text: string }[], answer: string): Row[] {
  const found: Row[] = []
  let end = answer.length
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!
    const text = row.text.trim()
    const at = answer.lastIndexOf(text, end - text.length)
    // Nothing but space may lie between this row and the one after it.
    if (at < 0 || answer.slice(at + text.length, end).trim()) {
      if (found.length) break
      continue
    }
    found.unshift({ id: row.id, text, at })
    end = at
    if (!answer.slice(0, end).trim()) break
  }
  return found
}

/** Told by each drawing, and by /vocal-setup, which display mode the session is in. */
export function displayMode(classic: boolean) {
  isClassic = classic
}

/** The transcript rows a reply is made of, or none when they cannot be had. */
export async function rowsFor($: $, answer: string): Promise<Row[]> {
  // Without its rows a reply is still read, only not highlighted.
  return rowsOf(await assistantRows($).catch(() => []), answer)
}

/** Remembers where a reply is on screen and where its segments are in it. */
export function track(replyId: string, rows: Row[], segments: readonly Segment[]) {
  replies.set(replyId, { rows, segments: new Map(segments.map(({ id, start, end }) => [id, { start, end }])) })
}

/** Whether a row is part of a reply. */
export function isOnRow(replyId: string, row: string): boolean {
  return replies.get(replyId)?.rows.some(one => one.id === row) ?? false
}

/** The newest reply that is this row and nothing else. */
export function replyOfRow(row: string): string | undefined {
  return [...replies].reverse().find(([, { rows }]) => rows.length === 1 && rows[0]!.id === row)?.[0]
}

/** Notes where segments that took another's place are: Haiku's sentences. */
export function moved(replyId: string, segments: readonly Segment[]) {
  const reply = replies.get(replyId)
  if (!reply) return
  for (const { id, start, end } of segments) reply.segments.set(id, { start, end })
}

/** The conversation is gone. */
export function forgetReplies() {
  replies.clear()
  marked = new Map()
}

/** Whether a theme is light, where that can be known. */
async function lightness($: $, theme: string): Promise<'dark' | 'light' | undefined> {
  const named = /^(dark|light)(-|$)/.exec(theme)?.[1] as 'dark' | 'light' | undefined
  if (named || theme !== 'auto') return named
  // "foreground;background", as ANSI color numbers: 7 and 9 to 15 are light.
  const background = Number.parseInt((await $.env.get('COLORFGBG'))?.split(';').at(-1) ?? '', 10)
  if (Number.isNaN(background)) return undefined
  return background <= 6 || background === 8 ? 'dark' : 'light'
}

/** The brand's colors for a light or a dark theme. In the ANSI themes a quiet one of the terminal's. */
async function themeColors($: $): Promise<typeof colors> {
  try {
    const theme = String((await $.config.list()).find(row => row.key === 'theme')?.value)
    if (theme.includes('ansi')) return { tint: 'userMessageBackground', side: 'suggestion' }
    const kind = await lightness($, theme)
    if (!kind) return PLAIN
    // In 16 colors both brand tints come out as the terminal's own background.
    const few = !(await $.env.get('COLORTERM')) && /^(xterm|screen|linux|ansi|vt100|rxvt)$/.test((await $.env.get('TERM')) ?? '')
    if (few) return { tint: kind === 'dark' ? 'blue' : 'yellow', side: 'yellow' }
    return kind === 'dark' ? DARK : LIGHT
  } catch {
    return PLAIN
  }
}

/** Whether Claude Code draws labelled links as links in this terminal. */
async function drawsLinks($: $): Promise<boolean> {
  try {
    const program = (await $.env.get('TERM_PROGRAM')) ?? ''
    const term = (await $.env.get('TERM')) ?? ''
    return /^(WezTerm|iTerm\.app|ghostty|vscode)$/.test(program) || /kitty|ghostty/.test(term)
  } catch {
    return false
  }
}

/** One drawing at a time, or an earlier one could finish last and stay. */
function inTurn(draw: () => Promise<void>): Promise<void> {
  drawing = drawing.then(draw)
  return drawing
}

/**
 * Moves the mark to what is being heard. Called each time the program says the
 * reading changed. Never rejects: the highlight must not disturb the reading.
 */
export function follow($: $, reading: Reading) {
  return inTurn(() => redraw($, reading))
}

/**
 * Notes better places for sentences the program already has, which only the
 * plugin uses, and moves the mark if the one being heard is among them.
 */
export function correct($: $, replyId: string, segments: readonly Segment[]) {
  moved(replyId, segments)
  return inTurn(async () => {
    if (heard.state === 'idle' || heard.replyId !== replyId) return
    if (segments.some(segment => segment.id === heard.segmentId)) await redraw($, heard)
  })
}

async function redraw($: $, reading: Reading) {
  try {
    const isNew = reading.state !== 'idle' && (heard.state === 'idle' || heard.replyId !== reading.replyId)
    heard = reading

    const reply = reading.state === 'idle' ? undefined : replies.get(reading.replyId ?? '')
    const span = reply?.segments.get(reading.segmentId ?? '')
    if (isNew) {
      colors = await themeColors($)
      links = await drawsLinks($)
    }

    const next: { id: string; value: Heard }[] = []
    if (reply && !isClassic) {
      for (const row of reply.rows) {
        const from = span ? Math.max(0, span.start - row.at) : 0
        const to = span ? Math.min(row.text.length, span.end - row.at) : 0
        const mark = to > from ? { text: row.text, from, to, ...colors, links } : null
        const isEnd = row === reply.rows[reply.rows.length - 1]
        next.push({ id: row.id, value: { isPaused: reading.state === 'paused', isEnd, speed: reading.speed ?? 1, mark } })
      }
    }
    // A write draws the message again, so only a change is written. The
    // program also answers with no change, to show that it is still there.
    const now = new Map(next.map(({ id, value }) => [id, JSON.stringify(value)]))
    for (const id of marked.keys()) {
      if (!now.has(id)) await $.state.set({ plugin: 'vocal', key: 'heard', id }, null)
    }
    for (const { id, value } of next) {
      if (marked.get(id) !== now.get(id)) await $.state.set({ plugin: 'vocal', key: 'heard', id }, value)
    }
    marked = now
  } catch {
    // Speech goes on without the highlight.
  }
}

// ---- Drawing ----------------------------------------------------------------

type Elements = Pick<BySurface['terminal'], 'Box' | 'Text' | 'Markdown' | 'Link'>

/** The runs of one line, with the part heard on the tint. */
function pieces({ Text, Link }: Elements, runs: Run[], { from, to, tint }: Mark) {
  return runs.flatMap(run => {
    const style = {
      ...(run.bold ? { bold: true } : {}),
      ...(run.italic ? { italic: true } : {}),
      ...(run.underline ? { underline: true } : {}),
      ...(run.dim ? { dimColor: true } : {}),
      ...(run.code ? { color: 'permission' as const } : run.href ? { color: 'blueBright' as const } : {}),
    }
    // Where the heard part starts and ends inside this run.
    const inside = (at: number) => at >= from && at < to
    const cuts: { text: string; isRead: boolean }[] = []
    for (let i = 0; i < run.text.length; i++) {
      const isRead = inside(run.at[i]!)
      const last = cuts[cuts.length - 1]
      if (last && last.isRead === isRead) last.text += run.text[i]
      else cuts.push({ text: run.text[i]!, isRead })
    }
    return cuts.map(cut => (
      <Text {...style} {...(cut.isRead ? { backgroundColor: tint } : {})}>
        {run.href ? <Link href={run.href} label={cut.text} /> : cut.text}
      </Text>
    ))
  })
}

/** A column of bars as tall as what is beside it. */
function bar({ Box, Text }: Elements, left: number, color?: Color) {
  return (
    <Box position="absolute" top={0} bottom={0} left={left} width={1} overflow="hidden">
      <Text {...(color ? { color } : { dimColor: true })}>{'▎\n'.repeat(400)}</Text>
    </Box>
  )
}

function line(elements: Elements, item: Line, value: Mark) {
  const { Box, Text } = elements
  if (item.isQuote) {
    // The bar stands beside every row the quote wraps to.
    return (
      <Box flexDirection="column" marginTop={item.gap} paddingLeft={2}>
        <Text>{pieces(elements, item.runs, value)}</Text>
        {bar(elements, 0)}
      </Box>
    )
  }
  return (
    <Box flexDirection="row" marginTop={item.gap} paddingLeft={item.indent}>
      {item.marker ? (
        <Box flexShrink={0}>
          <Text>{pieces(elements, [item.marker], value)}</Text>
        </Box>
      ) : (
        []
      )}
      <Box flexGrow={1} flexShrink={1}>
        <Text>{pieces(elements, item.runs, value)}</Text>
      </Box>
    </Box>
  )
}

/** A bar beside a block, in the gutter, so that nothing moves. */
function barred(elements: Elements, child: RenderElement, color: Color) {
  const { Box } = elements
  return (
    <Box flexDirection="column">
      {child}
      {bar(elements, -1, color)}
    </Box>
  )
}

function part(elements: Elements, piece: Part, value: Mark) {
  const { Box, Markdown } = elements
  if (piece.lines) {
    return (
      <Box flexDirection="column" marginTop={piece.gap}>
        {piece.lines.map(item => line(elements, item, value))}
      </Box>
    )
  }
  const own = <Markdown text={piece.text} />
  return <Box flexDirection="column" marginTop={piece.gap}>{piece.isHeard ? barred(elements, own, value.side) : own}</Box>
}

/**
 * A reply's text as Claude Code draws it, with the part heard marked. Undefined
 * when the mark is not for this text.
 */
export function drawMarked(elements: Elements, text: string, isFirstOfReply: boolean, value: Mark): RenderElement | undefined {
  const at = text.indexOf(value.text)
  if (at < 0) return undefined
  const shifted = { ...value, from: value.from + at, to: value.to + at }
  const parts = blockParts(text, shifted.from, shifted.to, value.links)
  if (!parts) return undefined
  const { Box, Text } = elements
  return (
    <Box flexDirection="row" marginTop={1}>
      <Box width={2} flexShrink={0}>
        <Text color="text">{isFirstOfReply ? '⏺' : ' '}</Text>
      </Box>
      <Box flexDirection="column" flexGrow={1} flexShrink={1}>
        {parts.map(piece => part(elements, piece, shifted))}
      </Box>
    </Box>
  )
}
