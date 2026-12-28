// Marks the part of a reply that is being read, in the reply itself.
//
// Claude Code cannot tint a range of its own Markdown, so only the block that
// holds the sentence is drawn here (a paragraph, a list, a heading, a quote) and
// everything else is left to Claude Code's Markdown. A code block, a table and
// anything not sure to come out the same get a slim bar at their left instead.
//
// Only the message being read holds a mark, so only it is drawn again, and only
// when the segment changes.

import type { Color, Elements as BySurface, EngineInterface, On, RenderElement } from 'claude-code'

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
  /** Whether the terminal draws links, which changes how one reads. */
  links: boolean
}

/** A block of a reply's text in the transcript, and where it starts in the reply. */
type Row = { id: string; text: string; at: number }
type Tracked = { rows: Row[]; segments: Map<string, { start: number; end: number }>; first: string | undefined }

/** Enough for any turn, and for the replies that could still be being read. */
const ROWS = 200
const REPLIES = 20

/** The assistant's text rows as they entered the transcript, oldest first. */
const rows: { id: string; text: string }[] = []
const replies = new Map<string, Tracked>()
/** The rows that hold a mark now, and what each holds. */
let marked = new Map<string, string>()
let tint: Color = 'selectionBg'
let links = false
/** What the program last said, and the segment a new reading has to move past. */
let heard: Reading = { state: 'idle' }
let lastSegment: string | undefined
let staleSegment: string | undefined
/** Classic mode cannot draw again what it has printed. */
let isClassic = false

/**
 * The transcript rows a reply is made of: the latest ones that, one before the
 * other, end the answer. A turn's answer can span several.
 */
function rowsOf(answer: string): Row[] {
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

/** Remembers where a reply is on screen and where its segments are in it. */
export function track(replyId: string, answer: string, segments: readonly Segment[]) {
  replies.set(replyId, {
    rows: rowsOf(answer),
    segments: new Map(segments.map(({ id, start, end }) => [id, { start, end }])),
    first: segments[0]?.id,
  })
  for (const id of replies.keys()) {
    if (replies.size <= REPLIES) break
    replies.delete(id)
  }
}

/** Notes where the segments that took the place of `replaced` and what follows it are. */
export function moved(replyId: string, replaced: string, segments: readonly Segment[]) {
  const reply = replies.get(replyId)
  if (!reply) return
  for (const { id, start, end } of segments) reply.segments.set(id, { start, end })
  if (replaced === reply.first) reply.first = segments[0]?.id
}

/** The conversation is gone. */
export function forgetReplies() {
  rows.length = 0
  replies.clear()
  marked = new Map()
}

/** The theme's selection color, or in the ANSI themes a quieter one of the terminal's. */
async function themeTint($: $): Promise<Color> {
  try {
    const theme = (await $.config.list()).find(row => row.key === 'theme')?.value
    return String(theme).includes('ansi') ? 'userMessageBackground' : 'selectionBg'
  } catch {
    return 'selectionBg'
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

/**
 * Moves the mark to what is being heard. Called each time the program says the
 * reading changed. Never rejects: the highlight must not disturb the reading.
 */
export async function follow($: $, reading: Reading) {
  try {
    const isNew = reading.state !== 'idle' && (heard.state === 'idle' || heard.replyId !== reading.replyId)
    // Until its first segment starts, a new reading still names the segment the
    // one before it ended on.
    if (isNew) staleSegment = lastSegment
    if (reading.segmentId !== staleSegment) staleSegment = undefined
    heard = reading
    if (reading.state !== 'idle' && reading.segmentId) lastSegment = reading.segmentId

    const reply = reading.state === 'idle' ? undefined : replies.get(reading.replyId ?? '')
    const isStale = staleSegment !== undefined && reading.segmentId !== reply?.first
    const span = isStale ? undefined : reply?.segments.get(reading.segmentId ?? '')
    if (isNew) {
      tint = await themeTint($)
      links = await drawsLinks($)
    }

    const next: { id: string; value: Mark }[] = []
    if (reply && span && !isClassic) {
      for (const row of reply.rows) {
        const from = Math.max(0, span.start - row.at)
        const to = Math.min(row.text.length, span.end - row.at)
        if (to > from) next.push({ id: row.id, value: { text: row.text, from, to, tint, links } })
      }
    }
    // A write draws the message again, so only a changed mark is written. The
    // program also answers with no change, to show that it is still there.
    const now = new Map(next.map(({ id, value }) => [id, JSON.stringify(value)]))
    for (const id of marked.keys()) {
      if (!now.has(id)) await $.state.set({ plugin: 'speak', key: 'mark', id }, null)
    }
    for (const { id, value } of next) {
      if (marked.get(id) !== now.get(id)) await $.state.set({ plugin: 'speak', key: 'mark', id }, value)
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
function barred(elements: Elements, child: RenderElement) {
  const { Box } = elements
  return (
    <Box flexDirection="column">
      {child}
      {bar(elements, -1, 'suggestion')}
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
  return <Box flexDirection="column" marginTop={piece.gap}>{piece.isHeard ? barred(elements, own) : own}</Box>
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

/** Registers the drawing and what it needs to know about the transcript. */
export function registerHighlight(on: On) {
  on('session.append', async ($, e, next) => {
    if (e.agentId === undefined && e.message.role === 'assistant') {
      for (const block of e.message.content) {
        if (block.type !== 'text' || !String(block.text).trim()) continue
        rows.push({ id: e.uuid, text: String(block.text) })
        if (rows.length > ROWS) rows.shift()
      }
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || e.props.isSummary) return next(e)
    // Read even where nothing is drawn, so that a change of display mode is heard of.
    const { value } = await $.state.get({ plugin: 'speak', key: 'mark', id: e.requestId })
    isClassic = e.viewport?.isFullscreen === false
    // U11 adds its button around whichever of the two drawings this gives.
    if (!value || isClassic) return next(e)
    return drawMarked($.ui.resolve(e), e.props.text, e.props.isFirstOfReply, value) ?? next(e)
  }).catch(($, e, next) => next(e))
}
