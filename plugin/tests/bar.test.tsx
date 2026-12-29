// The controls under the prompt.

import { expect, test } from 'claude-code/testing'

import { START, pause, typed, until, world } from './fake'

async function session($: any, on: any, options: { built?: boolean } = {}) {
  const fake = world(on, options)
  on('ui.render', { component: 'PromptHint' }, ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{e.props.hint}</Text>
  })
  await $.session.start(START)
  if (options.built !== false) await until(() => fake.sent('/watch').length >= 1)
  await pause()

  const mount = (columns = 100, isFullscreen = true) =>
    $.ui.mount({
      plugin: 'speak-it', surface: 'terminal', component: 'PromptHint', requestId: 'hint',
      props: { hint: '? for shortcuts', isDraft: false, isWorking: false },
      viewport: { columns, rows: 40, isFullscreen },
    })

  /** The row under the engine's line, item by item. */
  async function bar(columns?: number, isFullscreen?: boolean) {
    const ui = await mount(columns, isFullscreen)
    const found = await ui.findAll({ type: 'Text' })
    expect(found[0]!.text).toBe('? for shortcuts')
    const items: string[] = []
    for (const node of await ui.findAll({ type: 'Box' })) if (node.props.flexShrink === 0) items.push(node.text)
    await ui.unmount()
    return items
  }

  async function press(key: string) {
    const ui = await mount()
    await ui.press({ key })
    await pause()
    await ui.unmount()
  }

  async function says(reading: Record<string, string>) {
    fake.state.reading = reading
    const watches = fake.sent('/watch').length
    await fake.clock.advance(25000)
    await until(() => fake.sent('/watch').length > watches, 'the next watch')
    await pause()
  }

  return { ...fake, bar, press, says }
}

const reading = (state: string, speed = '1.0') => ({ state, speed, replyId: 'r', segmentId: 's' })
const ALL = ['‖ ⌥R', '‹ ⌥[', '› ⌥]', '− ⌥-', '1x', '+ ⌥=', '■ ⌥X', 'hide']

test('the bar offers what can be done now, at the speed in use, in one row', async ($, on) => {
  const t = await session($, on)
  expect(await t.bar()).toEqual(['▶ ⌥R'])
  await t.says(reading('reading'))
  expect(await t.bar()).toEqual(ALL)
  // What does not fit is left off the right, and the main screen has no clicks.
  expect(await t.bar(19)).toEqual(ALL.slice(0, 2))
  expect(await t.bar(100, false)).toEqual(ALL.slice(0, -1))
  await t.says(reading('paused', '1.5'))
  expect((await t.bar()).slice(0, 5)).toEqual(['▶ ⌥R', '‹ ⌥[', '› ⌥]', '− ⌥-', '1.5x'])
  await t.says({ state: 'idle' })
  expect(await t.bar()).toEqual(['▶ ⌥R'])
})

test('a button does what its shortcut does, in this session', async ($, on) => {
  const t = await session($, on)
  await t.says(reading('reading'))
  await t.press('faster')
  await t.press('toggle')
  expect(t.sent('/press').map(request => request.body.command)).toEqual(['faster', 'toggle'])
  expect(t.sent('/press')[0]!.body.session).toBe(t.sent('/hello')[0]!.body.session)
})

test('hide removes the bar for good, and /speak-bar brings it back', async ($, on) => {
  const t = await session($, on)
  await t.says(reading('reading'))
  await t.press('hide')
  expect(await t.bar()).toEqual([])
  expect(t.state.store).toEqual({ hidden: true })
  expect(t.state.toasts).toEqual(['The bar is hidden. /speak-bar brings it back.'])
  // It stays hidden through later news.
  await t.says(reading('paused'))
  expect(await t.bar()).toEqual([])
  expect((await $.command.run(typed('speak-bar'))).text).toBe('The bar is shown.')
  expect((await t.bar())[0]).toBe('▶ ⌥R')
})

test('with the program not built there is no bar', async ($, on) => {
  const t = await session($, on, { built: false })
  expect(await t.bar()).toEqual([])
})
