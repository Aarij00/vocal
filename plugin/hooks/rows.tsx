// How a reply is drawn in the transcript: the part being read marked, and a play
// button that shows while the pointer is on the reply.

import type { Elements, On, RenderElement } from 'claude-code'

import { displayMode, drawMarked } from './highlight'
import { press } from './relay'

/**
 * The button shows in the blank row under the reply. Where the reply's end is
 * scrolled out of view it shows at the top right too, in the blank row above the
 * reply. Both are placed out of the flow, so that nothing moves or is covered.
 */
function withButton(
  { Box, Button }: Pick<Elements['terminal'], 'Box' | 'Button'>,
  row: string,
  drawing: RenderElement,
  label: string,
  isEndHidden: boolean,
  onPress: () => void,
) {
  return (
    <Box key={`speak-it-${row}`} flexDirection="column">
      {drawing}
      {/* As wide as the reply, so that the pointer can cross the row to the button. */}
      <Box position="absolute" bottom={-1} left={0} right={0} paddingLeft={2} display="none" hover={{ display: 'flex' }}>
        <Button key="play" plain label={label} onPress={onPress} />
      </Box>
      {isEndHidden ? (
        <Box position="absolute" top={0} right={0} display="none" hover={{ display: 'flex' }}>
          <Button key="play-top" plain label={label} onPress={onPress} />
        </Box>
      ) : (
        []
      )}
    </Box>
  )
}

export function registerRows(on: On) {
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || e.props.isSummary) return next(e)
    // Read even where nothing is drawn, so that a change of display mode is heard of.
    const { value } = await $.state.get({ plugin: 'speak-it', key: 'heard', id: e.requestId })
    // Classic mode draws nothing again, so it gets neither a mark nor a button.
    const isClassic = e.viewport?.isFullscreen === false
    displayMode(isClassic)
    if (isClassic) return next(e)
    const elements = $.ui.resolve(e)
    const marked = value?.mark ? drawMarked(elements, e.props.text, e.props.isFirstOfReply, value.mark) : undefined
    const drawing = marked ?? (await next(e))
    const label = !value ? '▶ Read aloud' : value.isPaused ? '▶ Resume' : '‖ Pause'
    const { onScreen } = e.props
    const isEndHidden = onScreen ? onScreen.last < onScreen.of - 1 : false
    // Not waited for: wording a reply takes longer than a press may.
    return withButton(elements, e.requestId, drawing, label, isEndHidden, () => void press($, e.requestId, e.props.text).catch(() => {}))
  }).catch(($, e, next) => next(e))
}
