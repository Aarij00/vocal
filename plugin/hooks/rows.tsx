// How a reply is drawn in the transcript: the part being read marked, and the
// Vocal button in the row under it. The latest reply always has the button, an
// older one while the pointer is on it.

import type { Elements, EngineInterface, On } from 'claude-code'

import { assistantRows, displayMode, drawMarked } from './highlight'
import { press } from './relay'

type $ = EngineInterface

const YELLOW = '#FFD23F'
const INK = '#1B1A12'
/** The columns the button is indented by, to line up with the reply's text. */
const INDENT = 2
const LABEL = ' ııııı Vocal '.length
/** Wide enough for any of the words, so that what follows them stays put. */
const WORDS = 'Read aloud'.length

/** The row that has the permanent button. */
let latest: string | undefined

/** Puts the permanent button under the last reply, or takes it away when there is none. */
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

type Drawn = { isHeard: boolean; isPaused: boolean; key: string; columns: number }

function button({ Button, Text }: Pick<Elements['terminal'], 'Button' | 'Text'>, at: Drawn, onPress: () => void) {
  const wave = at.isHeard && !at.isPaused ? 'ıl|lı' : 'ııııı'
  const words = !at.isHeard ? 'Read aloud' : at.isPaused ? 'Resume' : 'Pause'
  // A narrow terminal loses the shortcut first, then the words.
  const room = at.columns - INDENT - LABEL - 2 - WORDS
  return (
    <Button key="play" plain onPress={onPress}>
      <Text bold color={INK} backgroundColor={YELLOW}>{` ${wave} Vocal `}</Text>
      {room >= 0 ? `  ${words.padEnd(WORDS)}` : ''}
      {at.key && room >= at.key.length + 2 ? <Text dimColor>{`  ${at.key}`}</Text> : ''}
    </Button>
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
    const { value: key } = await $.state.get({ plugin: 'vocal', key: 'readKey' })
    const elements = $.ui.resolve(e)
    const { Box } = elements
    const marked = heard?.mark ? drawMarked(elements, e.props.text, e.props.isFirstOfReply, heard.mark) : undefined
    const drawing = marked ?? (await next(e))
    const under = button(
      elements,
      { isHeard: Boolean(heard), isPaused: heard?.isPaused ?? false, key: key ?? '', columns: e.viewport?.columns ?? 80 },
      // Not waited for: wording a reply takes longer than a press may.
      () => void press($, row, e.props.text).catch(() => {}),
    )
    // Both places are the row directly under the reply. The latest one's takes
    // room; an older one's is placed out of the flow, so that nothing moves.
    const place = isLatest ? (
      <Box paddingLeft={INDENT} height={1} overflow="hidden">
        {under}
      </Box>
    ) : (
      // As wide as the reply, so that the pointer can cross the row to the button.
      <Box position="absolute" bottom={-1} left={0} right={0} height={1} overflow="hidden" paddingLeft={INDENT} display="none" hover={{ display: 'flex' }}>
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
