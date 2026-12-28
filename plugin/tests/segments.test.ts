import { expect, test } from 'claude-code/testing'
import { toSegments, type Segment } from '../hooks/segments'
import { emptyReport, uploadFix } from './fixtures/samples'

const texts = (md: string): string[] => toSegments(md).map(s => s.text)
const kinds = (md: string): string[] => toSegments(md).map(s => s.kind)
const source = (md: string, s: Segment): string => md.slice(s.start, s.end)

test('AE4: the path becomes its file name and the name becomes words', async () => {
  expect(texts('Set `MAX_RETRY_COUNT` in `/Users/me/app/config.ts`')).toEqual([
    'Set max retry count in config.ts',
  ])
})

test('R8: a file path is spoken as its file name and line', async () => {
  const cases = [
    ['/Users/x/app/src/client.ts:42', 'client.ts, line 42'],
    ['client.ts:42:7', 'client.ts, line 42'],
    ['src/a.ts:10-20', 'a.ts, lines 10 to 20'],
    ['~/.config/app.json', 'app.json'],
    ['src/upload/', 'upload'],
    ['./scripts/run.sh', 'run.sh'],
    ['/Users/me/app', 'app'],
    ['src/upload/__tests__/client.test.ts:7', 'client.test.ts, line 7'],
    ['node_modules/@types/node/index.d.ts', 'index.d.ts'],
  ] as const
  for (const [path, said] of cases) {
    expect(texts(`Look at ${path} now.`)).toEqual([`Look at ${said} now.`])
    expect(texts(`Look at \`${path}\`, then stop.`)).toEqual([`Look at ${said}, then stop.`])
    expect(texts(`Look (in ${path}).`)).toEqual([`Look (in ${said}).`])
  }
  const md = 'See src/a.ts:3.'
  expect(source(md, toSegments(md)[0]!)).toBe(md)
  expect(texts('| File |\n|---|\n| src/upload/client.ts:42 |')).toEqual(['File: client.ts, line 42.'])
})

test('R8: what is not a file path is left as written', async () => {
  for (const one of [
    'Read https://example.com/a/b.ts:4 or www.example.com/docs/a.html today.',
    'See github.com/owner/repo/blob/main/a.ts for it.',
    'Install @scope/name or owner/repo first.',
    'It is up and/or down 24/7 over TCP/IP, e.g./i.e. always.',
    'Due 12/28/2026, about 1/2 done, with input/output and read/write/run.',
    'Type /speak-check or /tmp at 3:45 and call /api/v1/users.',
    'The server is on localhost:3000 or example.com:8080 now.',
    'Keep client.ts/server.ts in step.',
  ]) {
    expect(texts(one)).toEqual([one])
  }
})

test('R8: commands and one-line code blocks keep their paths', async () => {
  expect(texts('Run `cat src/a.ts` or `rm -rf /Users/me/app/dist` first.')).toEqual([
    'Run cat src/a.ts or rm -rf /Users/me/app/dist first.',
  ])
  expect(texts('```\nnode /Users/me/app/run.js\n```')).toEqual(['node /Users/me/app/run.js'])
})

test('formatting symbols are not spoken', async () => {
  expect(texts('**Done.**')).toEqual(['Done.'])
  expect(texts('*Nothing* was ~~really~~ __pushed__ _yet_.')).toEqual(['Nothing was really pushed yet.'])
})

test('abbreviations, versions, decimals and times do not split', async () => {
  for (const one of [
    'Use v2.14.0, e.g. for tests.',
    'It costs $1,249.99, i.e. 87.5% of the total.',
    'Compare API vs. SQL at 3:45 p.m. today.',
    'Read the files, logs, etc. before you start.',
    'Meet at 3 p.m. EST tomorrow.',
    'See e.g. The Guide for Dr. Smith.',
  ]) {
    expect(texts(one)).toEqual([one])
  }
})

test('"ms." ends a sentence, and "Ms." before a name does not', async () => {
  expect(texts('The call took 500 ms. Then it retried.')).toEqual(['The call took 500 ms.', 'Then it retried.'])
  expect(texts('Ask Ms. Lee about it.')).toEqual(['Ask Ms. Lee about it.'])
})

test('sentences are split, one segment each', async () => {
  expect(texts('It failed. Why? Look here! Done.')).toEqual(['It failed.', 'Why?', 'Look here!', 'Done.'])
  expect(texts('It ran etc. Then it stopped.')).toEqual(['It ran etc.', 'Then it stopped.'])
})

test('file paths and web addresses are never split', async () => {
  const md = 'Open src/upload/client.test.ts:42 and https://example.com/a.b/c?d=1.2 now. Next.'
  expect(texts(md)).toEqual(['Open client.test.ts, line 42 and https://example.com/a.b/c?d=1.2 now.', 'Next.'])
})

test('__tests__ in a path is not bold', async () => {
  const md = 'The test is in src/upload/__tests__/client.test.ts, next to src/__init__.py.'
  expect(texts(md)).toEqual(['The test is in client.test.ts, next to init.py.'])
  expect(texts('Globs src/*.ts and lib/*.js stay.')).toEqual(['Globs src/*.ts and lib/*.js stay.'])
})

test('names are spoken as words', async () => {
  expect(texts('Call `getUserById` with `user_profile_id`.')).toEqual(['Call get user by id with user profile id.'])
  expect(texts('MAX_RETRY_COUNT and getUserById are set on macOS.')).toEqual([
    'max retry count and get user by id are set on macOS.',
  ])
})

test('digit separators stay part of the number', async () => {
  expect(texts('Wait `120_000` ms.')).toEqual(['Wait 120000 ms.'])
})

test('symbols in short code are spoken by meaning', async () => {
  expect(texts('`a !== b`')).toEqual(['a is not equal to b'])
  expect(texts('`x => x + 1`')).toEqual(['x goes to x plus 1'])
  expect(texts('The `+` and `-` signs')).toEqual(['The plus and minus signs'])
  expect(texts('Cron `0 1 * * *` here')).toEqual(['Cron 0 1 * * * here'])
})

test('paths and shell commands are left as written', async () => {
  expect(texts('Run `npm test -- --grep "upload" && git status` in `~/.config/app.json`')).toEqual([
    'Run npm test -- --grep "upload" && git status in app.json',
  ])
})

test('a labelled link is spoken by its label and a bare address in full', async () => {
  const md = 'See [the docs](https://example.com/a_(b)?v=2) or https://example.com/x.'
  expect(texts(md)).toEqual(['See the docs or https://example.com/x.'])
  expect(source(md, toSegments(md)[0]!)).toBe(md)
})

test('headings are their own sentence', async () => {
  expect(texts('## What changed\nThe timeout moved.')).toEqual(['What changed', 'The timeout moved.'])
  expect(texts('Title\n=====\nBody.')).toEqual(['Title', 'Body.'])
})

test('one-line code is exact, two lines need a rewrite', async () => {
  const one = toSegments('```bash\nrm -rf build_dir && echo ok\n```')
  expect(one).toEqual([
    { id: 's0', kind: 'code', text: 'rm -rf build_dir && echo ok', start: 0, end: 39, needsRewrite: false },
  ])
  const two = toSegments('```js\nconst a = 1\nconst b = 2\n```')
  expect(two.length).toBe(1)
  expect(two[0]!.needsRewrite).toBe(true)
  expect(two[0]!.text).toContain('const a = 1')
  expect(two[0]!.text).toContain('const b = 2')
})

test('a table is one segment that contains every cell with its column', async () => {
  const md = '| File size | Before | Status |\n|:--|:-:|---|\n| 2 MB | 1.4 s | ✅ Pass |\n| 12 MB | a \\| b | ✅ |'
  const out = toSegments(md)
  expect(out.length).toBe(1)
  expect(out[0]!.kind).toBe('table')
  expect(out[0]!.needsRewrite).toBe(true)
  expect(out[0]!.text).toBe('File size: 2 MB. Before: 1.4 s. Status: Pass. File size: 12 MB. Before: a | b. Status: yes.')
  expect(source(md, out[0]!)).toBe(md)
})

test('a fence inside a list item, with tildes, or never closed is recognised', async () => {
  const inList = '- Run this:\n\n    ```\n    npm test\n    ```\n- Then stop.'
  expect(kinds(inList)).toEqual(['prose', 'code', 'prose'])
  expect(texts(inList)).toEqual(['Run this:', 'npm test', 'Then stop.'])
  expect(texts('- ```bash\n  npm test\n  ```\nAfter.')).toEqual(['npm test', 'After.'])
  expect(texts('~~~\n```\nx\n~~~\nAfter.')).toEqual(['```\nx', 'After.'])
  const open = 'Look:\n```\nline one\nline two. Still code.'
  expect(kinds(open)).toEqual(['prose', 'code'])
  expect(source(open, toSegments(open)[1]!)).toBe('```\nline one\nline two. Still code.')
})

test('check boxes, nested lists and ordered numbers', async () => {
  const md = '- **Done**\n  - [x] Add a test\n  - [ ] Run it\n3. Third step. More.\n4) Fourth'
  expect(texts(md)).toEqual(['Done', 'done: Add a test', 'not done: Run it', '3. Third step.', 'More.', '4. Fourth'])
})

test('rules and comments are silent, quotes are prose', async () => {
  const md = 'One.\n\n---\n\n> Note: two.\n> > Three.\n\n<!-- hidden\nsecret. -->\n\n* * *\nFour <!-- no --> five.'
  expect(texts(md)).toEqual(['One.', 'Note: two.', 'Three.', 'Four five.'])
  expect(texts('Write `<!-- x -->` here.')).toEqual(['Write <!-- x --> here.'])
})

test('e.g. and vs. at the end of a list item drop nothing', async () => {
  expect(texts('- API, e.g., vs.\n- Next item\n- Last')).toEqual(['API, e.g., vs.', 'Next item', 'Last'])
})

test('a very long sentence splits only at a natural break', async () => {
  const part = 'the job reads /a/b.c and writes 1,249.99 rows to user_table with care'
  const md = Array.from({ length: 8 }, () => part).join(', ') + '.'
  const out = toSegments(md)
  expect(out.length > 1).toBe(true)
  for (const s of out.slice(0, -1)) expect(s.text.endsWith(',')).toBe(true)
  expect(out.map(s => s.text).join(' ')).toBe(md.replace(/user_table/g, 'user table').replace(/\/a\//g, ''))
})

test('the same sentence twice gets its own position', async () => {
  const md = 'Same here. Same here.\n\nSame here.'
  const out = toSegments(md)
  expect(out.map(s => [s.id, s.start, s.end])).toEqual([
    ['s0', 0, 10],
    ['s1', 11, 21],
    ['s2', 23, 33],
  ])
})

test('positions are UTF-16 offsets into the original reply', async () => {
  const md = 'Hi 👋 there.\r\n- **Bold** `code_x` end.'
  const out = toSegments(md)
  expect(out.map(s => source(md, s))).toEqual(['Hi 👋 there.', '- **Bold** `code_x` end.'.slice(2)])
})

test('an empty reply gives an empty list', async () => {
  expect(toSegments('')).toEqual([])
  expect(toSegments(' \n\t\n')).toEqual([])
  expect(toSegments('---')).toEqual([])
})

// Words of everything outside code blocks, tables, link targets and comments.
function proseWords(md: string): string[] {
  const kept = md
    .replace(/^```[\s\S]*?^```$/gm, ' ')
    .replace(/^\|.*$/gm, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\]\([^)\s]*\)/g, ']')
    .replace(/\[[ x]\]/g, ' ')
    // Only the file name of a path is spoken.
    .replace(/(?<![\w/:])[~.]?(?:[\w.-]*\/)+(?=[\w-]+(?:\.\w+)+)/g, '')
  return words(kept)
}

function words(s: string): string[] {
  return s.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z0-9]+/g) ?? []
}

for (const [name, md] of [['upload fix', uploadFix], ['empty report', emptyReport]] as const) {
  test(`sample reply ${name}: no prose word is lost and positions hold`, async () => {
    const out = toSegments(md)
    const spoken = words(out.filter(s => s.kind === 'prose').map(s => s.text).join(' '))
    let at = 0
    const missing: string[] = []
    for (const word of proseWords(md)) {
      const found = spoken.indexOf(word, at)
      if (found < 0) missing.push(word)
      else at = found + 1
    }
    expect(missing).toEqual([])
    let last = 0
    out.forEach((s, i) => {
      expect(s.id).toBe(`s${i}`)
      expect(s.start >= last && s.end > s.start && s.end <= md.length).toBe(true)
      expect(md.slice(last, s.start)).not.toMatch(/[A-Za-z]{4,} [A-Za-z]{4,}/)
      last = s.end
    })
    for (const s of out.filter(x => x.kind === 'table')) expect(source(md, s).startsWith('|')).toBe(true)
    for (const s of out.filter(x => x.kind === 'code')) expect(source(md, s).startsWith('```')).toBe(true)
  })
}
