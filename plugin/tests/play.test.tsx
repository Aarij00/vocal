// The Vocal button under a reply in the transcript.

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
      plugin: 'vocal', surface: 'terminal', component: 'AssistantMessage', requestId: uuid,
      props: { text, isFirstOfReply: true, ...more }, viewport,
    })

  /** What a row's button says, as drawn now. */
  async function buttons(uuid: string, text: string, more: Record<string, unknown> = {}, viewport = SCREEN) {
    const ui = await mount(uuid, text, more, viewport)
    const found = await ui.findAll({ type: 'Button' })
    await ui.unmount()
    return found.map((button: any) => button.text)
  }

  async function press(uuid: string, text: string, key = 'play') {
    const ui = await mount(uuid, text)
    await ui.press({ key })
    await pause()
    await ui.unmount()
  }

  /** Where the button is under a row: always there, on hover, or nowhere. */
  async function place(uuid: string, text: string, viewport = SCREEN) {
    const ui = await mount(uuid, text, {}, viewport)
    const tree: any = await ui.drawn()
    await ui.unmount()
    const below = (tree.children ?? tree.props?.children)?.[1]
    if (!below) return 'none'
    const { position, display, bottom, paddingLeft } = below.props
    expect(paddingLeft).toBe(2)
    if (position !== 'absolute') return 'always'
    // Out of the flow, in the row directly under the reply, so that nothing moves.
    expect([display, bottom, below.hover ?? below.props.hover]).toEqual(['none', -1, { display: 'flex' }])
    return 'hover'
  }

  /** A turn that ends with `text` in the row `uuid`. */
  async function turn(text: string, uuid: string) {
    row(text, uuid)
    await $.turn.complete(answered(text))
    await pause()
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
  return { ...fake, row, mount, buttons, place, turn, press, says, played }
}

const REST = ' ııııı Vocal   Read aloud  Option+R'

test('the latest reply always has the button under it, an older one while pointed at', async ($, on) => {
  const t = await session($, on)
  await t.turn('The first reply.', 'first')
  expect(await t.place('first', 'The first reply.')).toBe('always')
  expect(await t.buttons('first', 'The first reply.')).toEqual([REST])
  // While the next turn runs, what it writes before a tool call gets no button of its own.
  t.row('Looking now.', 'interim')
  expect(await t.place('interim', 'Looking now.')).toBe('hover')
  expect(await t.place('first', 'The first reply.')).toBe('always')
  await t.turn(OLD, 'second')
  expect(await t.place('second', OLD)).toBe('always')
  expect(await t.place('first', 'The first reply.')).toBe('hover')
  expect(await t.buttons('first', 'The first reply.')).toEqual([REST])
})

test('classic mode and a summary get no button', async ($, on) => {
  const t = await session($, on)
  await t.turn(OLD, 'last')
  expect(await t.buttons('last', OLD, {}, { ...SCREEN, isFullscreen: false })).toEqual([])
  expect(await t.buttons('last', OLD, { isSummary: true })).toEqual([])
})

test('a narrow terminal loses the shortcut first, then the words', async ($, on) => {
  const t = await session($, on)
  const at = (columns: number) => t.buttons('old', OLD, {}, { ...SCREEN, columns })
  expect(await at(37)).toEqual([REST])
  expect(await at(36)).toEqual([' ııııı Vocal   Read aloud'])
  expect(await at(26)).toEqual([' ııııı Vocal '])
})

test('/clear leaves no button behind, and /resume puts it under the loaded conversation', async ($, on) => {
  const t = await session($, on)
  await t.turn(OLD, 'last')
  t.state.rows.length = 0
  await $.session.end({ reason: 'clear', sessionId: 's' } as any)
  await pause()
  await t.turn('After the clear.', 'next')
  expect(await t.place('next', 'After the clear.')).toBe('always')
  await $.session.end({ reason: 'resume', sessionId: 's' } as any)
  t.state.rows.length = 0
  t.row('From another day.', 'resumed')
  await t.clock.advance(300)
  await pause()
  expect(await t.place('resumed', 'From another day.')).toBe('always')
})

test('an old reply is worded when first played, and played again without asking', async ($, on) => {
  const t = await session($, on)
  t.row(OLD, 'old')
  await t.buttons('old', OLD)
  expect(t.state.asked).toHaveLength(0)
  await t.press('old', OLD)
  await t.press('old', OLD)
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

test('each row of the reply being read says pause, then resume, and the others read aloud', async ($, on) => {
  const t = await session($, on)
  t.row('Looking now.', 'early')
  t.row('Found it.', 'late')
  t.row(OLD, 'other')
  await $.turn.complete(answered('Looking now.\n\nFound it.'))
  await until(() => t.sent('/reply').length === 1)
  const id = t.sent('/reply')[0]!.body.reply.id
  await t.says('reading', id)
  // Padded, so that the shortcut stays where it is.
  const reading = ' ıl|lı Vocal   Pause       Option+R'
  expect(await t.buttons('early', 'Looking now.')).toEqual([reading])
  expect(await t.buttons('late', 'Found it.')).toEqual([reading])
  expect(await t.buttons('other', OLD)).toEqual([REST])
  // A press on any row of it acts on that reading.
  await t.press('early', 'Looking now.')
  expect(t.played().at(-1).id).toBe(id)
  await t.says('paused', id)
  expect(await t.buttons('late', 'Found it.')).toEqual([' ııııı Vocal   Resume      Option+R'])
  // A row that is not in it is read on its own.
  await t.press('other', OLD)
  expect(t.played().at(-1).id).not.toBe(id)
  expect(t.state.asked.at(-1)!.prompt).toBe(wording(OLD).prompt)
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
  expect(t.state.toasts).toEqual(['To have replies read aloud, run /vocal-setup once.'])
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
