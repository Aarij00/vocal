// The play button on a reply in the transcript.

import { expect, test } from 'claude-code/testing'

import { wording } from '../hooks/prompt'
import { START, answered, pause, until, world } from './fake'

const OLD = 'An older reply about the login.'
const SCREEN = { columns: 100, rows: 40, isFullscreen: true }

async function session($: any, on: any, options: { built?: boolean } = {}) {
  const fake = world(on, options)
  fake.state.model = { text: 'Said in other words.' }
  on('config.list', () => ({ value: [] }))
  on('ui.render', { component: 'AssistantMessage' }, ($: any, e: any) => {
    const { Markdown } = $.ui.resolve(e)
    return <Markdown key="own" text={e.props.text} />
  })
  await $.session.start(START)
  if (options.built !== false) await until(() => fake.sent('/watch').length >= 1)

  const row = (text: string, uuid: string) => fake.state.rows.push({ role: 'assistant', text, uuid, toolUses: [] })

  const mount = (uuid: string, text: string, more: Record<string, unknown> = {}, viewport = SCREEN) =>
    $.ui.mount({
      plugin: 'speak-it', surface: 'terminal', component: 'AssistantMessage', requestId: uuid,
      props: { text, isFirstOfReply: true, ...more }, viewport,
    })

  /** The labels of a row's buttons, as drawn now. */
  async function buttons(uuid: string, text: string, more: Record<string, unknown> = {}, viewport = SCREEN) {
    const ui = await mount(uuid, text, more, viewport)
    const found = await ui.findAll({ type: 'Button' })
    await ui.unmount()
    return found.map((button: any) => button.props.label)
  }

  async function press(uuid: string, text: string, key = 'play') {
    const ui = await mount(uuid, text)
    await ui.press({ key })
    await pause()
    await ui.unmount()
  }

  /** The program says what it is doing. */
  async function says(state: 'idle' | 'reading' | 'paused', replyId = '') {
    fake.state.reading = state === 'idle' ? { state } : { state, replyId, segmentId: 'h0' }
    const watches = fake.sent('/watch').length
    await fake.clock.advance(25000)
    await until(() => fake.sent('/watch').length > watches, 'the next watch')
    await pause()
  }

  const played = () => fake.sent('/play').map(request => request.body.reply)
  return { ...fake, row, mount, buttons, press, says, played }
}

test('a button is there to show on hover, over the bullet and under the reply', async ($, on) => {
  const t = await session($, on)
  const ui = await t.mount('old', OLD)
  const tree: any = await ui.drawn()
  await ui.unmount()
  // A keyed box holds the reply as it was, and two boxes out of the flow that are not drawn at rest.
  expect(tree.props.key ?? tree.key).toBe('speak-it-old')
  const [own, top, below] = tree.children ?? tree.props.children
  expect(own.type).toBe('Markdown')
  for (const box of [top, below]) {
    expect([box.props.position, box.props.display, box.hover]).toEqual(['absolute', 'none', { display: 'flex' }])
  }
  expect([top.props.top, below.props.bottom]).toEqual([1, -1])
  expect(await t.buttons('old', OLD)).toEqual(['▶ ', '▶ '])
  // Classic mode draws nothing again, and a summary is not the reply.
  expect(await t.buttons('old', OLD, {}, { ...SCREEN, isFullscreen: false })).toEqual([])
  expect(await t.buttons('old', OLD, { isSummary: true })).toEqual([])
})


test('an old reply is worded when first played, and played again without asking', async ($, on) => {
  const t = await session($, on)
  t.row(OLD, 'old')
  await t.buttons('old', OLD)
  expect(t.state.asked).toHaveLength(0)
  await t.press('old', OLD)
  await t.press('old', OLD, 'play-below')
  expect(t.state.asked).toHaveLength(1)
  expect(t.played()).toHaveLength(2)
  expect(t.played()[1].id).toBe(t.played()[0].id)
  expect(t.played()[1].segments.map((segment: any) => segment.text)).toEqual(['Said in other words.'])
  // It does not take the place of the session's latest reply.
  expect(t.sent('/reply')).toHaveLength(0)
})

test("the latest reply's words are used again", async ($, on) => {
  const t = await session($, on)
  t.row(OLD, 'new')
  await $.turn.complete(answered(OLD))
  await until(() => t.sent('/replace').length === 1)
  await t.press('new', OLD)
  expect(t.state.asked).toHaveLength(1)
  expect(t.played()[0].id).toBe(t.sent('/reply')[0]!.body.reply.id)
})

test('the reply being heard shows pause on each of its rows, and a paused one play', async ($, on) => {
  const t = await session($, on)
  t.row('Looking now.', 'early')
  t.row('Found it.', 'late')
  t.row(OLD, 'other')
  await $.turn.complete(answered('Looking now.\n\nFound it.'))
  await until(() => t.sent('/reply').length === 1)
  const id = t.sent('/reply')[0]!.body.reply.id
  await t.says('reading', id)
  expect(await t.buttons('early', 'Looking now.')).toEqual(['‖ ', '‖ '])
  expect(await t.buttons('late', 'Found it.')).toEqual(['‖ ', '‖ '])
  expect(await t.buttons('other', OLD)).toEqual(['▶ ', '▶ '])
  // A press on any row of it acts on that reading.
  await t.press('early', 'Looking now.')
  expect(t.played().at(-1).id).toBe(id)
  await t.says('paused', id)
  expect(await t.buttons('late', 'Found it.')).toEqual(['▶ ', '▶ '])
  // A row that is not in it is read on its own.
  await t.press('other', OLD)
  expect(t.played().at(-1).id).not.toBe(id)
  expect(t.state.asked.at(-1)!.prompt).toContain(OLD)
})

test('a row of a reply that is not being read is read on its own', async ($, on) => {
  const t = await session($, on)
  t.row('Looking now.', 'early')
  t.row('Found it.', 'late')
  await $.turn.complete(answered('Looking now.\n\nFound it.'))
  await until(() => t.sent('/reply').length === 1)
  await t.press('late', 'Found it.')
  expect(t.state.asked.at(-1)!.prompt).toBe(wording('Found it.').prompt)
})

test('words that did not come are asked for again the next time it is played', async ($, on) => {
  const t = await session($, on)
  t.state.model = { fails: { reason: 'aborted' } }
  await t.press('old', OLD)
  t.state.model = { text: 'Said in other words.' }
  await t.press('old', OLD)
  await t.press('old', OLD)
  expect(t.state.asked).toHaveLength(2)
  expect(t.played().at(-1).segments.map((segment: any) => segment.text)).toEqual(['Said in other words.'])
})

test('two replies being worded at once keep their own words', async ($, on) => {
  const t = await session($, on)
  t.state.model = { text: 'Said in other words.', hangs: true }
  await t.press('a', 'The first one.')
  await t.press('b', 'The second one.')
  await t.clock.advance(600000)
  await until(() => t.sent('/replace').length === 2)
  const [a, b] = t.played()
  expect(a.id).not.toBe(b.id)
  expect(t.sent('/replace').map(request => request.body.replyId).sort()).toEqual([a.id, b.id].sort())
})

test('clearing the conversation stops every request and drops the words', async ($, on) => {
  const t = await session($, on)
  await t.press('done', OLD)
  t.state.model = { text: 'Said late.', hangs: true }
  await t.press('a', 'The first one.')
  await t.press('b', 'The second one.')
  const before = t.sent('/replace').length
  await $.session.end({ reason: 'clear', sessionId: 's' } as any)
  await t.clock.advance(600000)
  await pause()
  expect(t.sent('/replace')).toHaveLength(before)
  t.state.model = { text: 'Said again.' }
  const asked = t.state.asked.length
  await t.press('done', OLD)
  expect(t.state.asked).toHaveLength(asked + 1)
})

test('with the program not built, a press says to run setup and asks nothing', async ($, on) => {
  const t = await session($, on, { built: false })
  await t.press('old', OLD)
  expect(t.state.toasts).toEqual(['To have replies read aloud, run /speak-setup once.'])
  expect(t.state.asked).toHaveLength(0)
})

test('in a reopened session the button and the read key share the words', async ($, on) => {
  const t = await session($, on)
  t.row(OLD, 'last')
  await t.press('last', OLD)
  t.state.reading = { state: 'idle', wanted: '1' }
  await t.clock.advance(25000)
  await until(() => t.sent('/reply').length === 1)
  expect(t.sent('/reply')[0]!.body.asked).toBe('1')
  expect(t.sent('/reply')[0]!.body.reply.id).toBe(t.played()[0].id)
  expect(t.state.asked).toHaveLength(1)
})
