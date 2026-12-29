// The controls under the prompt: a button for each shortcut, in the row under
// Claude Code's own hint line.

import type { EngineInterface, On } from 'claude-code'

import { pressKey, shortcut, type Reading } from './helper'

type $ = EngineInterface

/** What the program last said, or null when it cannot be used. */
let said: Reading | null = null

/** Draws the bar again if what it shows changed. Never rejects. */
export async function refreshBar($: $) {
  try {
    const value =
      said?.keys && !(await $.store.get('hidden'))
        ? { state: said.state, keys: said.keys, ...(said.state === 'idle' ? {} : { speed: said.speed ?? 1 }) }
        : null
    const { value: shown } = await $.state.get({ plugin: 'speak-it', key: 'bar' })
    // A write draws the bar again, so only a change is written.
    if (JSON.stringify(value) !== JSON.stringify(shown ?? null)) await $.state.set({ plugin: 'speak-it', key: 'bar' }, value)
  } catch {
    // Reading aloud goes on without the bar.
  }
}

export async function showBar($: $, reading: Reading | null) {
  said = reading
  await refreshBar($)
}

/** Hides the bar in every session, or shows it again. True when it is now hidden. */
export async function toggleBar($: $) {
  const hidden = !(await $.store.get('hidden'))
  await $.store.set('hidden', hidden)
  await refreshBar($)
  return hidden
}

async function press($: $, command: string) {
  if (command === 'hide') {
    await toggleBar($)
    void $.ui.toast('The bar is hidden. /speak-bar brings it back.')
  } else if (!(await pressKey($, command))) {
    void $.ui.toast('Speak It is not answering. Run /speak-check to see why.')
  }
}

/** The columns the engine leaves left of this site, and between two items. */
const INDENT = 2
const GAP = 3

export function registerBar(on: On) {
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    const line = await next(e)
    if (e.surface !== 'terminal') return line
    const { value } = await $.state.get({ plugin: 'speak-it', key: 'bar' })
    if (!value) return line
    const { Box, Text, Button } = $.ui.resolve(e)

    const button = (command: string, symbol: string) => {
      const keys = shortcut(value.keys[command])
      return { command, symbol, keys, width: symbol.length + (keys ? keys.length + 1 : 0) }
    }
    const items = [button('toggle', value.state === 'reading' ? '‖' : '▶')]
    if (value.state !== 'idle') {
      const speed = `${value.speed}x`
      items.push(
        button('back', '‹'), button('forward', '›'), button('slower', '−'),
        { command: '', symbol: speed, keys: '', width: speed.length },
        button('faster', '+'), button('stop', '■'),
      )
      // The terminal's main screen reports no clicks, so there the bar only
      // names the shortcuts, and offers nothing that has none.
      if (e.viewport?.isFullscreen !== false) items.push(button('hide', 'hide'))
    }
    // Whole items are left off the right, so that none is cut or wraps.
    let room = (e.viewport?.columns ?? 80) - INDENT + GAP
    const fitting = items.filter(item => (room -= item.width + GAP) >= 0)

    return (
      <Box flexDirection="column">
        {line}
        <Box flexDirection="row" columnGap={GAP} height={1} overflow="hidden">
          {fitting.map(({ command, symbol, keys }) => (
            <Box flexShrink={0}>
              {command ? (
                <Button key={command} plain dimColor onPress={() => void press($, command).catch(() => {})}>
                  {symbol}
                  {keys ? <Text dimColor> {keys}</Text> : ''}
                </Button>
              ) : (
                <Text dimColor>{symbol}</Text>
              )}
            </Box>
          ))}
        </Box>
      </Box>
    )
  }).catch(($, e, next) => next(e))
}
