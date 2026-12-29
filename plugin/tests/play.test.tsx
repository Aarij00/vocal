// The Vocal row under a reply in the transcript.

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

  /** A row's buttons, its dim words and where it is, as drawn now. */
  async function look(uuid: string, text: string, more: Record<string, unknown> = {}, viewport = SCREEN) {
    const ui = await mount(uuid, text, more, viewport)
    const buttons = (await ui.findAll({ type: 'Button' })).map((button: any) => button.text || button.props.label)
    const texts = (await ui.findAll({ type: 'Text' })).filter((node: any) => node.props.dimColor).map((node: any) => node.text)
    const tree: any = await ui.drawn()
    await ui.unmount()
    return { buttons, texts, tree }
  }
  const buttons = async (...args: Parameters<typeof look>) => (await look(...args)).buttons

  async function press(uuid: string, text: string, key = 'play') {
    const ui = await mount(uuid, text)
    await ui.press({ key })
    await pause()
    await ui.unmount()
  }

  /** How the row under a reply shows: it stays, while it is read, on hover, or never. */
  async function place(uuid: string, text: string) {
    const { tree } = await look(uuid, text)
    const below = (tree.children ?? tree.props?.children)?.[1]
    if (!below) return 'never'
    const { position, display, bottom, paddingLeft, marginTop } = below.props
    expect(paddingLeft).toBe(2)
    // In the flow with a blank row above, or out of it, directly under the reply.
    if (position !== 'absolute') {
      expect(marginTop).toBe(1)
      return 'stays'
    }
    expect(bottom).toBe(-1)
    if (display !== 'none') return 'while read'
    expect(below.hover ?? below.props.hover).toEqual({ display: 'flex' })
    return 'hover'
  }

  /** A turn that ends with `text` in the row `uuid`. */
  async function turn(text: string, uuid: string) {
    row(text, uuid)
    await $.turn.complete(answered(text))
    await pause()
  }

  /** The program says what it is doing. */
  async function says(state: 'idle' | 'reading' | 'paused', replyId = '', speed = '1.0') {
    fake.state.reading = state === 'idle' ? { state } : { state, replyId, segmentId: 'h0', speed }
    const watches = fake.sent('/watch').length
    await fake.clock.advance(25000)
    await until(() => fake.sent('/watch').length > watches, 'the next watch')
    await pause()
  }

  const played = () => fake.sent('/play').map(request => request.body.reply)
  return { ...fake, row, mount, look, buttons, place, turn, press, says, played }
}

const REST = ' Vocal   ⏵ Speak  Option+R'
const icons = (...symbols: string[]) => symbols.map(symbol => ` ${symbol} `)
const PLAYING = icons('⏮', '⏸', '⏭', '−', '+', '⏹')

test('the latest reply always has the row under it, an older one while pointed at', async ($, on) => {
  const t = await session($, on)
  await t.turn('The first reply.', 'first')
  expect(await t.place('first', 'The first reply.')).toBe('stays')
  expect(await t.buttons('first', 'The first reply.')).toEqual([REST])
  // While the next turn runs, what it writes before a tool call gets no row of its own.
  t.row('Looking now.', 'interim')
  expect(await t.place('interim', 'Looking now.')).toBe('hover')
  expect(await t.place('first', 'The first reply.')).toBe('stays')
  await t.turn(OLD, 'second')
  expect(await t.place('second', OLD)).toBe('stays')
  expect(await t.place('first', 'The first reply.')).toBe('hover')
  expect(await t.buttons('first', 'The first reply.')).toEqual([REST])
})

test('classic mode and a summary get no row', async ($, on) => {
  const t = await session($, on)
  await t.turn(OLD, 'last')
  expect(await t.buttons('last', OLD, {}, { ...SCREEN, isFullscreen: false })).toEqual([])
  expect(await t.buttons('last', OLD, { isSummary: true })).toEqual([])
})

test('a reply being read has the controls under its last row, without the pointer', async ($, on) => {
  const t = await session($, on)
  t.row('Looking now.', 'early')
  t.row('Found it.', 'late')
  await $.turn.complete(answered('Looking now.\n\nFound it.'))
  await until(() => t.sent('/reply').length === 1)
  const id = t.sent('/reply')[0]!.body.reply.id
  await t.turn(OLD, 'other')
  await t.says('reading', id, '1.5')
  expect(await t.place('late', 'Found it.')).toBe('while read')
  expect(await t.place('early', 'Looking now.')).toBe('hover')
  const late = await t.look('late', 'Found it.')
  expect(late.buttons).toEqual(PLAYING)
  expect(late.texts[0]).toBe('1.5× ')
  expect(late.texts.slice(1)).toEqual([
    'Pause  Option+R', 'Back  Option+<', 'Next  Option+>', 'Slower  Option+Down', 'Faster  Option+Up', 'Stop  Option+X',
  ])
  expect(await t.buttons('other', OLD)).toEqual([REST])
  // Paused, here or because another pane started to read.
  await t.says('paused', id, '1.5')
  const paused = await t.look('late', 'Found it.')
  expect(paused.buttons).toEqual(icons('⏮', '⏵', '⏭', '−', '+', '⏹'))
  expect(paused.texts[1]).toBe('Resume  Option+R')
  // Done or stopped: back to hover only.
  await t.says('idle')
  expect(await t.place('late', 'Found it.')).toBe('hover')
  expect(await t.buttons('late', 'Found it.')).toEqual([REST])
})

test('each control does what its shortcut does, and pause sends the reply', async ($, on) => {
  const t = await session($, on)
  await t.turn(OLD, 'last')
  const id = t.sent('/reply')[0]!.body.reply.id
  await t.says('reading', id)
  for (const key of ['back', 'forward', 'slower', 'faster', 'stop', 'play']) await t.press('last', OLD, key)
  expect(t.sent('/press').map(request => request.body.command)).toEqual(['back', 'forward', 'slower', 'faster', 'stop'])
  expect(t.sent('/press')[0]!.body.session).toBe(t.sent('/hello')[0]!.body.session)
  expect(t.played().at(-1).id).toBe(id)
  t.state.running = 0
  await t.press('last', OLD, 'stop')
  expect(t.state.toasts).toEqual(['Vocal is not answering. Run /vocal-check to see why.'])
})

test('a narrow terminal loses whole things from the right, never pause and stop', async ($, on) => {
  const t = await session($, on)
  t.state.keys = { ...t.state.keys, stop: 'none' }
  await t.turn(OLD, 'last')
  const at = (columns: number) => t.look('last', OLD, {}, { ...SCREEN, columns })
  expect((await at(28)).buttons).toEqual([REST])
  expect((await at(27)).buttons).toEqual([' Vocal   ⏵ Speak'])
  expect((await at(17)).buttons).toEqual([' Vocal '])
  // Twice: the request already waiting was answered with the keys as they were.
  await t.says('reading', t.sent('/reply')[0]!.body.reply.id)
  await t.says('paused', t.sent('/reply')[0]!.body.reply.id)
  await t.says('reading', t.sent('/reply')[0]!.body.reply.id)
  // The widest thing said of a control is 19 columns; one without a key has only its name.
  expect((await at(67)).texts).toContain('Stop')
  expect((await at(66)).texts).toEqual([' 1×  '])
  expect((await at(44)).buttons).toEqual(PLAYING)
  expect((await at(43)).buttons).toEqual(icons('⏮', '⏸', '⏭', '⏹'))
  expect((await at(28)).buttons).toEqual(icons('⏸', '⏹'))
})

test('/clear leaves no row behind, and /resume puts it under the loaded conversation', async ($, on) => {
  const t = await session($, on)
  await t.turn(OLD, 'last')
  t.state.rows.length = 0
  await $.session.end({ reason: 'clear', sessionId: 's' } as any)
  await pause()
  await t.turn('After the clear.', 'next')
  expect(await t.place('next', 'After the clear.')).toBe('stays')
  await $.session.end({ reason: 'resume', sessionId: 's' } as any)
  t.state.rows.length = 0
  t.row('From another day.', 'resumed')
  await t.clock.advance(300)
  await pause()
  expect(await t.place('resumed', 'From another day.')).toBe('stays')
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

test('a press on a row of the reply being read acts on that reading, on another reads it', async ($, on) => {
  const t = await session($, on)
  t.row('Looking now.', 'early')
  t.row('Found it.', 'late')
  t.row(OLD, 'other')
  await $.turn.complete(answered('Looking now.\n\nFound it.'))
  await until(() => t.sent('/reply').length === 1)
  const id = t.sent('/reply')[0]!.body.reply.id
  await t.says('reading', id)
  await t.press('early', 'Looking now.')
  expect(t.played().at(-1).id).toBe(id)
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

test('while the voice is still downloading, a press says so', async ($, on) => {
  const t = await session($, on)
  t.state.settingUp = true
  await t.press('old', OLD)
  expect(t.state.toasts).toEqual(["Vocal's voice is still downloading. Speak works as soon as it is ready."])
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
