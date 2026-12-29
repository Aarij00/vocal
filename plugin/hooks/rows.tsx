// How a reply is drawn in the transcript: the part being read marked, and a play
// button that shows while the pointer is on the reply.

import type { Elements, On, RenderElement } from 'claude-code'

import { displayMode, drawMarked } from './highlight'
import { press } from './relay'

/**
 * The button shows at the reply's top, over the bullet, and in the blank row
 * under it, since the top of a long reply is often scrolled away. Both are placed
 * out of the flow, so that nothing moves when they show.
 */
function withButton(
  { Box, Button }: Pick<Elements['terminal'], 'Box' | 'Button'>,
  row: string,
  drawing: RenderElement,
  isPlaying: boolean,
  onPress: () => void,
) {
  const label = isPlaying ? '‖ ' : '▶ '
  return (
    <Box key={`speak-it-${row}`} flexDirection="column">
      {drawing}
      <Box position="absolute" top={1} left={0} display="none" hover={{ display: 'flex' }}>
        <Button key="play" plain label={label} onPress={onPress} />
      </Box>
      <Box position="absolute" bottom={-1} left={0} display="none" hover={{ display: 'flex' }}>
        <Button key="play-below" plain label={label} onPress={onPress} />
      </Box>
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
    const isPlaying = value ? !value.isPaused : false
    // Not waited for: wording a reply takes longer than a press may.
    return withButton(elements, e.requestId, drawing, isPlaying, () => void press($, e.requestId, e.props.text).catch(() => {}))
  }).catch(($, e, next) => next(e))
}
