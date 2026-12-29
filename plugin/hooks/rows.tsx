// How a reply is drawn in the transcript: the part being read marked, and the
// Vocal row under it. The latest reply always has the row, with a blank one above
// it, and so does one being read; any other while the pointer is on it.

import type { Elements, EngineInterface, On } from 'claude-code'

import { pressKey } from './helper'
import { assistantRows, displayMode, drawMarked, type Heard } from './highlight'
import { press } from './relay'

type $ = EngineInterface

/** The columns the row is indented by, to line up with the reply's text. */
const INDENT = 2
const LABEL = ' Vocal '
const SPEAK = '  ⏵ Speak'
/** How wide the controls are: pause and stop, with back and next, with the speed too. */
const MEDIUM = 27
const FULL = 42
/** Between the controls and what is said about the one pointed at. */
const HINT_GAP = 4

/** The reply row that keeps the controls under it. */
let latest: string | undefined

/** Puts the permanent row under the last reply, or takes it away when there is none. */
export async function markLatest($: $) {
  const row = (await assistantRows($).catch(() => [])).at(-1)?.id
  if (row === latest) return
  // One state for each row, so that only these two are drawn again.
  if (latest) await $.state.set({ plugin: 'vocal', key: 'latest', id: latest }, false)
  if (row) await $.state.set({ plugin: 'vocal', key: 'latest', id: row }, true)
  latest = row
}

/** The conversation is gone. */
export function forgetLatest() {
  latest = undefined
}

type Drawn = {
  row: string
  heard: Heard | null | undefined
  /** The shortcuts in words, by command; `none` for a command without one. */
  keys: Record<string, string>
  columns: number
}

type Parts = Pick<Elements['terminal'], 'Box' | 'Text' | 'Button'>

/** A speed in five columns, so that nothing moves when it changes. */
function speed(value: number) {
  const text = `${value}×`
  return text.padStart(Math.floor((5 + text.length) / 2)).padEnd(5)
}

function controls({ Box, Text, Button }: Parts, at: Drawn, onPlay: () => void, onKey: (command: string) => void) {
  const { heard, columns } = at
  const key = (command: string) => (at.keys[command] === 'none' ? '' : (at.keys[command] ?? ''))
  const label = (
    <Text bold color="#191810" backgroundColor="#FFD23F">
      {LABEL}
    </Text>
  )

  if (!heard) {
    // A narrow terminal loses the shortcut first, then the words.
    const room = columns - INDENT - LABEL.length - SPEAK.length
    const toggle = key('toggle')
    return (
      <Button key="play" plain onPress={onPlay}>
        {label}
        {room >= 0 ? SPEAK : ''}
        {toggle && room >= toggle.length + 2 ? <Text dimColor>{`  ${toggle}`}</Text> : ''}
      </Button>
    )
  }

  const room = columns - INDENT
  const gap = (width: number) => <Box width={width} flexShrink={0} />
  const scope = (command: string) => `${at.row.slice(-40)}-${command}`
  // Three columns each, so that it is easy to hit.
  const icon = (command: string, symbol: string, onPress: () => void, id = command) => (
    <Box flexShrink={0} hover={{ scope: scope(command) }}>
      <Button key={id} plain label={` ${symbol} `} onPress={onPress} />
    </Box>
  )
  const control = (command: string, symbol: string) => icon(command, symbol, () => onKey(command))
  const names = [
    ['toggle', heard.isPaused ? 'Resume' : 'Pause'],
    ['back', 'Back'],
    ['forward', 'Next'],
    ['slower', 'Slower'],
    ['faster', 'Faster'],
    ['stop', 'Stop'],
  ] as const
  const hints = names.map(([command, name]) => ({ command, text: key(command) ? `${name}  ${key(command)}` : name }))
  // What is said goes first when room runs out, then the speed, then back and next.
  const hasHint = room >= FULL + HINT_GAP + Math.max(...hints.map(hint => hint.text.length))

  return (
    <Box flexDirection="row">
      <Box flexShrink={0}>{label}</Box>
      {gap(1)}
      {room >= MEDIUM ? [control('back', '⏮'), gap(2)] : []}
      {icon('toggle', heard.isPaused ? '⏵' : '⏸', onPlay, 'play')}
      {room >= MEDIUM ? [gap(2), control('forward', '⏭')] : []}
      {room >= FULL
        ? [
            gap(3),
            control('slower', '−'),
            gap(1),
            <Box flexShrink={0}>
              <Text dimColor>{speed(heard.speed)}</Text>
            </Box>,
            control('faster', '+'),
          ]
        : []}
      {gap(3)}
      {control('stop', '⏹')}
      {/* Placed out of the flow, so that nothing moves when one shows. */}
      {hasHint
        ? hints.map(({ command, text }) => (
            <Box position="absolute" top={0} left={FULL + HINT_GAP} display="none" hover={{ scope: scope(command), display: 'flex' }}>
              <Text dimColor>{text}</Text>
            </Box>
          ))
        : []}
    </Box>
  )
}

export function registerRows(on: On) {
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || e.props.isSummary) return next(e)
    const row = e.requestId
    // Read even where nothing is drawn, so that a change of display mode is heard of.
    const { value: heard } = await $.state.get({ plugin: 'vocal', key: 'heard', id: row })
    // Classic mode draws nothing again, so it gets neither a mark nor a button.
    const isClassic = e.viewport?.isFullscreen === false
    displayMode(isClassic)
    if (isClassic) return next(e)
    const { value: isLatest } = await $.state.get({ plugin: 'vocal', key: 'latest', id: row })
    const { value: keys } = await $.state.get({ plugin: 'vocal', key: 'keys' })
    const elements = $.ui.resolve(e)
    const { Box } = elements
    const marked = heard?.mark ? drawMarked(elements, e.props.text, e.props.isFirstOfReply, heard.mark) : undefined
    const drawing = marked ?? (await next(e))
    const under = controls(
      elements,
      { row, heard, keys: keys ?? {}, columns: e.viewport?.columns ?? 80 },
      // Not waited for: wording a reply takes longer than a press may.
      () => void press($, row, e.props.text).catch(() => {}),
      command =>
        void pressKey($, command)
          .then(done => done || $.ui.toast('Vocal is not answering. Run /vocal-check to see why.'))
          .catch(() => {}),
    )
    // The latest reply's row takes room, with a blank one above it. An older
    // one's is placed out of the flow, directly under its reply, so that nothing
    // moves or is covered, and stays where it was pressed while it is read.
    const place = isLatest ? (
      <Box marginTop={1} paddingLeft={INDENT} height={1} overflow="hidden">
        {under}
      </Box>
    ) : (
      // As wide as the reply, so that the pointer can cross the row to the button.
      <Box
        position="absolute" bottom={-1} left={0} right={0} height={1} overflow="hidden" paddingLeft={INDENT}
        {...(heard?.isEnd ? {} : { display: 'none' as const, hover: { display: 'flex' as const } })}
      >
        {under}
      </Box>
    )
    return (
      <Box key={`vocal-${row}`} flexDirection="column">
        {drawing}
        {place}
      </Box>
    )
  }).catch(($, e, next) => next(e))
}
