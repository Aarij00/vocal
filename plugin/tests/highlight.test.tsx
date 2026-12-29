// What is marked in the transcript while a reply is read.

import { expect, test } from 'claude-code/testing'

import { toSegments, type Segment } from '../hooks/segments'
import { START, answered, pause, until, world } from './fake'

/** A session with one finished reply, and what it takes to read it and look. */
async function reading($: any, on: any, reply: string, options: { theme?: string; terminal?: string } = {}) {
  const fake = world(on, options.terminal ? { terminal: options.terminal } : {})
  const ids: string[] = []
  on('config.list', () => ({ value: [{ key: 'theme', value: options.theme ?? 'dark' }] }))
  on('ui.render', { component: 'AssistantMessage' }, ($: any, e: any) => {
    const { Markdown } = $.ui.resolve(e)
    return <Markdown key="own" text={e.props.text} />
  })
  await $.session.start(START)
  await until(() => fake.sent('/watch').length >= 1)

  /** A turn that ends with `text`, which Haiku does not word unless it is told to. */
  async function turn(text: string) {
    const before = fake.sent('/reply').length
    const uuid = `row-${ids.push(text)}`
    fake.state.rows.push({ role: 'assistant', text, uuid, toolUses: [] })
    await $.turn.complete(answered(text))
    await until(() => fake.sent('/reply').length > before)
    await pause()
    return { row: uuid, replyId: fake.sent('/reply')[before]!.body.reply.id as string }
  }
  const first = await turn(reply)

  /** The program says what it is doing. */
  async function says(state: 'idle' | 'reading' | 'paused', segmentId?: string, replyId = first.replyId) {
    fake.state.reading = state === 'idle' ? { state } : { state, replyId, segmentId: segmentId! }
    const watches = fake.sent('/watch').length
    await fake.clock.advance(25000)
    await until(() => fake.sent('/watch').length > watches, 'the next watch')
    await pause()
  }

  /** The message as drawn now. */
  async function draw(row = first.row, text = reply, viewport = { columns: 100, rows: 40, isFullscreen: true }) {
    const ui = await $.ui.mount({
      plugin: 'vocal', surface: 'terminal', component: 'AssistantMessage', requestId: row,
      props: { text, isFirstOfReply: true }, viewport,
    })
    const tree = await ui.drawn()
    await ui.unmount()
    return tree
  }
  return { ...fake, ...first, says, draw, turn }
}

type Node = { type?: string; props?: Record<string, any>; children?: unknown[] }

const childrenOf = (node: Node): unknown[] => {
  const inside = node.children ?? node.props?.children ?? []
  return Array.isArray(inside) ? inside : [inside]
}

function every(node: unknown, visit: (node: Node, tinted: boolean) => void, tinted = false) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) return node.forEach(child => every(child, visit, tinted))
  // The label under the reply has a background of its own, and is no part of it.
  if ((node as Node).type === 'Button' || (node as Node).props?.backgroundColor === '#FFD23F') return
  const own = tinted || Boolean((node as Node).props?.backgroundColor)
  visit(node as Node, own)
  for (const child of childrenOf(node as Node)) every(child, visit, own)
}

/** The text on the tint, the tint's color, and the Markdown left to Claude Code, marked or not. */
function seen(tree: unknown) {
  let tinted = ''
  let all = ''
  const tints = new Set<string>()
  const markdown: string[] = []
  const barred: string[] = []
  every(tree, (node, isTinted) => {
    if (node.props?.backgroundColor) tints.add(node.props.backgroundColor)
    if (node.type === 'Markdown') markdown.push(node.props!.text)
    if (node.type === 'Link') {
      all += node.props!.label
      if (isTinted) tinted += node.props!.label
    }
    for (const child of childrenOf(node)) {
      if (typeof child !== 'string' || child.startsWith('▎\n')) continue
      all += child
      if (isTinted) tinted += child
    }
    // A bar is a column of its own beside the Markdown it marks.
    const [own, bar] = childrenOf(node) as Node[]
    if (own?.type === 'Markdown' && bar?.props?.position === 'absolute') barred.push(own.props!.text)
  })
  return { tinted, all, tints: [...tints], markdown, barred }
}

/** What a segment's own stretch of the reply shows on screen, markers removed. */
const source = (reply: string, segment: Segment) =>
  reply.slice(segment.start, segment.end).replace(/\*\*|`/g, '')

const TWO = 'First sentence here. Second sentence follows.\n\nAnother paragraph.'

test('the highlight moves to the next sentence when the segment changes', async ($, on) => {
  const t = await reading($, on, TWO)
  await t.says('reading', 's0')
  expect(seen(await t.draw()).tinted).toBe('First sentence here.')
  await t.says('reading', 's1')
  const next = seen(await t.draw())
  expect(next.tinted).toBe('Second sentence follows.')
  expect(next.tints).toEqual(['#5A4C14'])
  // The paragraph not being read is left to Claude Code.
  expect(next.markdown).toEqual(['Another paragraph.'])
})

const THEMES = [
  ['dark-daltonized', '', '#5A4C14', '#FFD23F'],
  ['light', '', '#FFE98A', '#B58900'],
  ['light-ansi', '', 'userMessageBackground', 'suggestion'],
  ['auto', '15;0', '#5A4C14', '#FFD23F'],
  ['auto', '0;15', '#FFE98A', '#B58900'],
  // What cannot be known keeps the theme's own colors.
  ['auto', '', 'selectionBg', 'suggestion'],
  ['custom:mine', '', 'selectionBg', 'suggestion'],
] as const
/** In 16 colors, where the brand's tints would not show. */
const FEW = ['light', 'xterm', 'yellow', 'yellow'] as const

test('the highlight takes the brand color that shows in the theme', async ($, on) => {
  let background = ''
  let term = ''
  on('env.get', { name: 'COLORFGBG' }, () => ({ value: background || undefined }))
  on('env.get', { name: 'TERM' }, () => ({ value: term || undefined }))
  const reply = 'Read this.\n\n```\nx\n```'
  const options = { theme: '' }
  const t = await reading($, on, reply, options)
  for (const [theme, colorfgbg, tint, side] of [...THEMES, FEW]) {
    options.theme = theme
    background = colorfgbg === 'xterm' ? '' : colorfgbg
    term = colorfgbg === 'xterm' ? colorfgbg : ''
    await t.says('idle')
    await t.says('reading', 's0')
    expect(seen(await t.draw()).tints).toEqual([tint])
    await t.says('reading', 's1')
    const colors: unknown[] = []
    every(await t.draw(), node => node.type === 'Text' && node.props?.color && colors.push(node.props.color))
    expect(colors).toContain(side)
  }
})

test('the same sentence twice is marked at the place being read', async ($, on) => {
  const reply = 'Run it again. Then wait.\n\nRun it again.'
  const t = await reading($, on, reply)
  await t.says('reading', 's2')
  const got = seen(await t.draw())
  expect(got.tinted).toBe('Run it again.')
  expect(got.markdown).toEqual(['Run it again. Then wait.'])
})

test('pausing keeps the highlight, and a reply that is not being read has none', async ($, on) => {
  const t = await reading($, on, TWO)
  expect(seen(await t.draw()).tints).toEqual([])
  await t.says('reading', 's1')
  await t.says('paused', 's1')
  expect(seen(await t.draw()).tinted).toBe('Second sentence follows.')
  await t.says('idle')
  const after = seen(await t.draw())
  expect(after.tinted).toBe('')
  expect(after.markdown).toEqual([TWO])
})


test('only the message being read is marked, though another holds the same text', async ($, on) => {
  const t = await reading($, on, TWO)
  const later = await t.turn(TWO)
  await t.says('reading', 's0', later.replyId)
  expect(seen(await t.draw(later.row)).tinted).toBe('First sentence here.')
  expect(seen(await t.draw(t.row)).tints).toEqual([])
  // The earlier reply is still being read after a newer one arrived.
  await t.says('reading', 's1', t.replyId)
  expect(seen(await t.draw(t.row)).tinted).toBe('Second sentence follows.')
  expect(seen(await t.draw(later.row)).tints).toEqual([])
})

test('bold, inline code and a link are inside the highlighted sentence', async ($, on) => {
  const reply = 'Plain start. Set **the limit** in `config.ts`, see [the docs](https://example.com/d) now. After.'
  const t = await reading($, on, reply)
  await t.says('reading', 's1')
  expect(seen(await t.draw()).tinted).toBe('Set the limit in config.ts, see the docs (https://example.com/d) now.')
})

test('list items and nested lists are marked one at a time, with their markers drawn', async ($, on) => {
  const reply = '1. first\n2. second\n   - nested\n     - deeper\n3. third'
  const t = await reading($, on, reply)
  const segments = toSegments(reply)
  const expected = ['1. first', '2. second', 'nested', 'deeper', '3. third']
  for (const [i, segment] of segments.entries()) {
    await t.says('reading', segment.id)
    const got = seen(await t.draw())
    expect(got.tinted).toBe(expected[i]!)
    expect(got.all).toContain('1. first2. second- nested- deeper3. third')
  }
})

test('CJK and emoji text is marked by UTF-16 offsets', async ($, on) => {
  const reply = '🎉🎉 done now. これは文です。 次の文 🚀 here.'
  const t = await reading($, on, reply)
  for (const segment of toSegments(reply)) {
    await t.says('reading', segment.id)
    expect(seen(await t.draw()).tinted).toBe(source(reply, segment))
  }
})

test('in classic mode nothing is drawn differently', async ($, on) => {
  const t = await reading($, on, TWO)
  await t.says('reading', 's0')
  const classic = seen(await t.draw(t.row, TWO, { columns: 100, rows: 40, isFullscreen: false }))
  expect(classic.markdown).toEqual([TWO])
})

test('a turn that wrote in two blocks marks the block being read', async ($, on) => {
  const t = await reading($, on, TWO)
  // What the turn wrote before a tool call, and after it.
  t.state.rows.push({ role: 'assistant', text: 'Looking now.', uuid: 'early', toolUses: [] })
  t.state.rows.push({ role: 'assistant', text: 'Found it.', uuid: 'late', toolUses: [] })
  await $.turn.complete(answered('Looking now.\n\nFound it.'))
  await until(() => t.sent('/reply').length === 2)
  const replyId = t.sent('/reply')[1]!.body.reply.id
  await t.says('reading', 's1', replyId)
  expect(seen(await t.draw('late', 'Found it.')).tinted).toBe('Found it.')
  expect(seen(await t.draw('early', 'Looking now.')).tints).toEqual([])
})

test('an answer that changes nothing writes nothing', async ($, on) => {
  let writes = 0
  on('state.set', { plugin: 'vocal', key: 'heard' }, ($: any, e: any, next: any) => (writes++, next(e)))
  const t = await reading($, on, TWO)
  await t.says('reading', 's0')
  await t.says('reading', 's0')
  await t.says('reading', 's0')
  expect(writes).toBe(1)
})

test('each of Haiku\'s sentences is marked where it says, a table as a whole', async ($, on) => {
  const reply = 'The upload bug is fixed now.\n\n| size | time |\n|---|---|\n| small | fast |\n| large | slow |\n\nShould I raise the limit further?'
  const t = await reading($, on, 'An earlier reply.')
  t.state.model = { text: 'The upload bug is fixed now. Small files have a fast time and large files have a slow time. Should I raise the limit further?' }
  const later = await t.turn(reply)
  await t.says('reading', 'h0', later.replyId)
  expect(seen(await t.draw(later.row, reply)).tinted).toBe('The upload bug is fixed now.')
  await t.says('reading', 'h1', later.replyId)
  expect(seen(await t.draw(later.row, reply)).barred[0]).toContain('| size | time |')
  await t.says('reading', 'h2', later.replyId)
  expect(seen(await t.draw(later.row, reply)).tinted).toBe('Should I raise the limit further?')
})

const UPLOAD = [
  'The upload works now.',
  '| File size | Status |\n|---|---|\n| 2 MB | Pass |\n| 50 MB | Slow |',
  'I added a retry to the client.',
  'The error message now names the file that failed.',
  'Note: the 50 MB case passes, but it is close to the limit.',
].join('\n\n')
/** What Haiku says of it: "It passes." is about a row, and its words are all in the note. */
const EARLY = 'The upload works now. It passes. It is marked slow. '
const LATE = 'I added a retry to the client. The error message now names the file that failed.'

test('a sentence that fits a part far below by chance is marked where it belongs', async ($, on) => {
  const t = await reading($, on, 'An earlier reply.')
  t.state.model = { text: EARLY + LATE }
  const later = await t.turn(UPLOAD)
  for (const id of ['h1', 'h2']) {
    await t.says('reading', id, later.replyId)
    const got = seen(await t.draw(later.row, UPLOAD))
    expect(got.tinted).toBe('')
    expect(got.barred[0]).toContain('| File size | Status |')
  }
  await t.says('reading', 'h3', later.replyId)
  expect(seen(await t.draw(later.row, UPLOAD)).tinted).toBe('I added a retry to the client.')
})

test('the mark moves when the sentence being heard turns out to be elsewhere', async ($, on) => {
  // The words are put in place in two goes, and the second waits for the first to be answered.
  const t = await reading($, on, 'An earlier reply.')
  let release = () => {}
  t.state.replacing = new Promise<void>(resolve => (release = resolve))
  t.state.model = { text: EARLY + LATE }
  t.state.rows.push({ role: 'assistant', text: UPLOAD, uuid: 'upload', toolUses: [] })
  const before = t.sent('/replace').length
  await $.turn.complete(answered(UPLOAD))
  await until(() => t.sent('/replace').length > before)
  const replyId = t.sent('/reply')[1]!.body.reply.id as string
  await t.says('reading', 'h1', replyId)
  // All that is known so far points at the note.
  expect(seen(await t.draw('upload', UPLOAD)).tinted).toContain('passes')

  release()
  await until(() => t.sent('/replace').length > before + 1)
  await pause()
  // The program has said nothing new, and no sentence it has is sent to it again.
  const got = seen(await t.draw('upload', UPLOAD))
  expect(got.tinted).toBe('')
  expect(got.barred[0]).toContain('| File size | Status |')
  const sent = t.sent('/replace').flatMap(request => request.body.segments.map((segment: any) => segment.id))
  expect(sent.filter(id => id.startsWith('h'))).toEqual(['h0', 'h1', 'h2', 'h3', 'h4'])
})
