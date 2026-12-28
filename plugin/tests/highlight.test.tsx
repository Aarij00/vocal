// What is marked in the transcript while a reply is read.

import { expect, test } from 'claude-code/testing'

import { sentencesFor } from '../hooks/replacements'
import { toSegments, type Segment } from '../hooks/segments'
import { START, answered, pause, until, world } from './fake'

/** A session with one finished reply, and what it takes to read it and look. */
async function reading($: any, on: any, reply: string, options: { theme?: string; terminal?: string } = {}) {
  const fake = world(on, options.terminal ? { terminal: options.terminal } : {})
  const ids: string[] = []
  on('config.list', () => ({ value: [{ key: 'theme', value: options.theme ?? 'dark' }] }))
  on('session.append', ($: any, e: any, next: any) => next(e))
  on('ui.render', { component: 'AssistantMessage' }, ($: any, e: any) => {
    const { Markdown } = $.ui.resolve(e)
    return <Markdown key="own" text={e.props.text} />
  })
  await $.session.start(START)
  await until(() => fake.sent('/watch').length >= 1)

  /** A turn that ends with `text`. Gives the message's row and the reply's id. */
  async function turn(text: string) {
    const before = fake.sent('/reply').length
    // The kit gives an appended row no id, so the test names it, as a session does.
    const uuid = `row-${ids.push(text)}`
    await $.session.append({ uuid, message: { type: 'assistant', role: 'assistant', content: [{ type: 'text', text }] } })
    await $.turn.complete(answered(text))
    await until(() => fake.sent('/reply').length > before)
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
      plugin: 'speak', surface: 'terminal', component: 'AssistantMessage', requestId: row,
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
  expect(next.tints).toEqual(['selectionBg'])
  // The paragraph not being read is left to Claude Code.
  expect(next.markdown).toEqual(['Another paragraph.'])
})

test('the same sentence twice is marked at the place being read', async ($, on) => {
  const reply = 'Run it again. Then wait.\n\nRun it again.'
  const t = await reading($, on, reply)
  await t.says('reading', 's2')
  const got = seen(await t.draw())
  expect(got.tinted).toBe('Run it again.')
  expect(got.markdown).toEqual(['Run it again. Then wait.'])
})

test('pausing keeps the highlight and stopping removes it', async ($, on) => {
  const t = await reading($, on, TWO)
  await t.says('reading', 's1')
  await t.says('paused', 's1')
  expect(seen(await t.draw()).tinted).toBe('Second sentence follows.')
  await t.says('idle')
  const after = seen(await t.draw())
  expect(after.tinted).toBe('')
  expect(after.markdown).toEqual([TWO])
})

test('a session that is not being read draws no highlight', async ($, on) => {
  const t = await reading($, on, TWO)
  const got = seen(await t.draw())
  expect(got.markdown).toEqual([TWO])
  expect(got.tints).toEqual([])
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

test('where the terminal draws links, only the label shows', async ($, on) => {
  const reply = 'See [the docs](https://example.com/d) now.'
  const t = await reading($, on, reply, { terminal: 'WezTerm' })
  await t.says('reading', 's0')
  expect(seen(await t.draw()).tinted).toBe('See the docs now.')
})

test('a sentence over several source lines is marked on all of them', async ($, on) => {
  const reply = 'This sentence starts here,\nand carries on to here. Not this.'
  const t = await reading($, on, reply)
  await t.says('reading', 's0')
  expect(seen(await t.draw()).tinted).toBe('This sentence starts here,\nand carries on to here.')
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

const TABLE = 'Results:\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst a = 1\nconst b = 2\n```\n\nDone.'

test('a rewritten table is barred as a whole while any of its sentences is heard', async ($, on) => {
  const t = await reading($, on, TABLE)
  t.state.model.text = '[2] A is one. B is two. [/]\n[3] It sets two constants. [/]'
  const later = await t.turn(TABLE)
  await until(() => t.sent('/replace').length >= 2)
  for (const [id, block] of [['s1.0', '| a | b |'], ['s1.1', '| a | b |'], ['s2.0', '```ts']] as const) {
    await t.says('reading', id, later.replyId)
    const got = seen(await t.draw(later.row, TABLE))
    expect(got.barred).toHaveLength(1)
    expect(got.barred[0]).toContain(block)
    expect(got.tinted).toBe('')
  }
})

test('a rewritten run of segments is marked on all of them', async ($, on) => {
  const reply = 'It failed:\n\nTypeError: x is undefined\n\nat build (/srv/a.js:8:2)\n\nat main (/srv/b.js:1:1)\n\nThat is all.'
  const t = await reading($, on, reply)
  const all = toSegments(reply)
  expect(all).toHaveLength(5)
  const first = all[1]!
  const last = all[3]!
  t.state.model.text = '[2-4] A type error in the build function. [/]'
  const later = await t.turn(reply)
  await until(() => t.sent('/replace').length >= 1)
  expect(t.sent('/replace')[0]!.body.segments).toEqual(sentencesFor({ ...first, end: last.end }, 'A type error in the build function.'))
  await t.says('reading', 's1.0', later.replyId)
  // Each of the three blocks is marked in full, and the ones around them are not.
  const got = seen(await t.draw(later.row, reply))
  expect(got.tinted).toBe(reply.slice(first.start, last.end).replace(/\n\n/g, ''))
  expect(got.markdown).toEqual(['It failed:', 'That is all.'])
})

test('in classic mode nothing is drawn differently', async ($, on) => {
  const t = await reading($, on, TWO)
  await t.says('reading', 's0')
  const classic = seen(await t.draw(t.row, TWO, { columns: 100, rows: 40, isFullscreen: false }))
  expect(classic.markdown).toEqual([TWO])
})

test('the ANSI themes get a color of their own', async ($, on) => {
  const t = await reading($, on, TWO, { theme: 'dark-ansi' })
  await t.says('reading', 's0')
  expect(seen(await t.draw()).tints).toEqual(['userMessageBackground'])
})

test('a turn that wrote in two blocks marks the block being read', async ($, on) => {
  const t = await reading($, on, TWO)
  // What the turn wrote before a tool call, and after it.
  await $.session.append({ uuid: 'early', message: { type: 'assistant', role: 'assistant', content: [{ type: 'text', text: 'Looking now.' }] } } as any)
  await $.session.append({ uuid: 'late', message: { type: 'assistant', role: 'assistant', content: [{ type: 'text', text: 'Found it.' }] } } as any)
  await $.turn.complete(answered('Looking now.\n\nFound it.'))
  await until(() => t.sent('/reply').length === 2)
  const replyId = t.sent('/reply')[1]!.body.reply.id
  await t.says('reading', 's1', replyId)
  expect(seen(await t.draw('late', 'Found it.')).tinted).toBe('Found it.')
  expect(seen(await t.draw('early', 'Looking now.')).tints).toEqual([])
})

test('an answer that changes nothing writes nothing', async ($, on) => {
  let writes = 0
  on('state.set', { plugin: 'speak', key: 'mark' }, ($: any, e: any, next: any) => (writes++, next(e)))
  const t = await reading($, on, TWO)
  await t.says('reading', 's0')
  await t.says('reading', 's0')
  await t.says('reading', 's0')
  expect(writes).toBe(1)
})

test('the simple version marks each of Haiku\'s sentences where it was found', async ($, on) => {
  const reply = 'The upload bug is fixed now.\n\n| size | time |\n|---|---|\n| small | fast |\n| large | slow |\n\nShould I raise the limit further?'
  const t = await reading($, on, 'An earlier reply.')
  t.state.model.text = 'The upload bug is fixed now. Small files have a fast time and large files have a slow time. Should I raise the limit further?'
  /** Switching prepares the latest reply again, which this waits for. */
  async function use(version: string) {
    const count = t.sent('/reply').length
    await $.command.run({ command: 'speak-version', args: version } as any)
    await until(() => t.sent('/reply').length > count)
    await pause()
  }

  await use('simple')
  const later = await t.turn(reply)
  await until(() => t.sent('/replace').some(request => request.body.replyId === later.replyId))
  await pause()
  await t.says('reading', 'h0', later.replyId)
  expect(seen(await t.draw(later.row, reply)).tinted).toBe('The upload bug is fixed now.')
  await t.says('reading', 'h1', later.replyId)
  expect(seen(await t.draw(later.row, reply)).barred[0]).toContain('| size | time |')
  await t.says('reading', 'h2', later.replyId)
  expect(seen(await t.draw(later.row, reply)).tinted).toBe('Should I raise the limit further?')

  // Back on the numbered version, the reply's own segments are followed again.
  await use('numbered')
  const last = await t.turn(TWO)
  await t.says('reading', 's1', last.replyId)
  expect(seen(await t.draw(last.row, TWO)).tinted).toBe('Second sentence follows.')
})
