import { expect, test } from 'claude-code/testing'
import { toSegments, type Segment } from '../hooks/segments'

const texts = (md: string): string[] => toSegments(md).map(s => s.text)
const kinds = (md: string): string[] => toSegments(md).map(s => s.kind)
const source = (md: string, s: Segment): string => md.slice(s.start, s.end)

test('a file path is spoken as its file name and line', async () => {
  {
    expect(texts('Set `MAX_RETRY_COUNT` in `/Users/me/app/config.ts`')).toEqual([
      'Set max retry count in config dot T S',
    ])
  }
  {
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
      // A source file's extension is spelled out.
    const spoken = said.replace(/\.(ts|sh)\b/, (_, kind: string) => ` dot ${kind.toUpperCase().split('').join(' ')}`)
    expect(texts(`Look at ${path} now.`)).toEqual([`Look at ${spoken} now.`])
      expect(texts(`Look at \`${path}\`, then stop.`)).toEqual([`Look at ${spoken}, then stop.`])
      expect(texts(`Look (in ${path}).`)).toEqual([`Look (in ${spoken}).`])
    }
    const md = 'See src/a.ts:3.'
    expect(source(md, toSegments(md)[0]!)).toBe(md)
    expect(texts('| File |\n|---|\n| src/upload/client.ts:42 |')).toEqual(['File: client dot T S, line 42.'])
  }
})

test('what is not a file path is left as written', async () => {
  for (const one of [
    'Read https://example.com/a/b.html:4 or www.example.com/docs/a.html today.',
    'See github.com/owner/repo/blob/main/a.html for it.',
    'Install @scope/name or owner/repo first.',
    'It is up and/or down 24/7 over TCP/IP, e.g./i.e. always.',
    'Due 12/28/2026, about 1/2 done, with input/output and read/write/run.',
    'Type /vocal-check or /tmp at 3.45 and call /api/v1/users.',
    'The server is on localhost:3000 or example.com:8080 now.',
    'Keep client.css/server.css in step.',
  ]) {
    expect(texts(one)).toEqual([one])
  }
})

test('commands keep their paths', async () => {
  {
    expect(texts('Run `cat src/a.ts` or `rm -rf /Users/me/app/dist` first.')).toEqual([
      'Run cat src/a dot T S or rm -rf /Users/me/app/dist first.',
    ])
    expect(texts('```\nnode /Users/me/app/run.js\n```')).toEqual(['node /Users/me/app/run dot J S'])
  }
  {
    expect(texts('Run `npm test -- --grep "upload" && git status` in `~/.config/app.json`')).toEqual([
      'Run npm test -- --grep "upload" && git status in app.json',
    ])
  }
})

test('formatting symbols are not spoken, and names are spoken as words', async () => {
  {
    expect(texts('**Done.**')).toEqual(['Done.'])
    expect(texts('*Nothing* was ~~really~~ __pushed__ _yet_.')).toEqual(['Nothing was really pushed yet.'])
  }
  {
    expect(texts('Call `getUserById` with `user_profile_id`.')).toEqual(['Call get user by id with user profile id.'])
    expect(texts('MAX_RETRY_COUNT and getUserById are set on macOS.')).toEqual([
      'max retry count and get user by id are set on macOS.',
    ])
  }
  {
    expect(texts('Wait `120_000` ms.')).toEqual(['Wait 120000 ms.'])
  }
})

test('sentences are split, and abbreviations, versions, decimals and times do not split them', async () => {
  {
    expect(texts('It failed. Why? Look here! Done.')).toEqual(['It failed.', 'Why?', 'Look here!', 'Done.'])
    expect(texts('It ran etc. Then it stopped.')).toEqual(['It ran etc.', 'Then it stopped.'])
  }
  {
    for (const one of [
      'Use 2.14.0, e.g. for tests.',
      'It costs 1,249.99, i.e. 87.5% of the total.',
      'Compare API vs. SQL at 3.45 p.m. today.',
      'Read the files, logs, etc. before you start.',
      'Meet at 3 p.m. EST tomorrow.',
      'See e.g. The Guide for Dr. Smith.',
    ]) {
      expect(texts(one)).toEqual([one])
    }
  }
  {
    expect(texts('The call took 500 ms. Then it retried.')).toEqual(['The call took 500 ms.', 'Then it retried.'])
    expect(texts('Ask Ms. Lee about it.')).toEqual(['Ask Ms. Lee about it.'])
  }
})

test('paths and web addresses are never split', async () => {
  {
    const md = 'Open src/upload/client.test.ts:42 and https://example.com/a.b/c?d=1.2 now. Next.'
    expect(texts(md)).toEqual(['Open client.test dot T S, line 42 and https://example.com/a.b/c?d=1.2 now.', 'Next.'])
  }
  {
    const md = 'The test is in src/upload/__tests__/client.test.ts, next to src/__init__.py.'
    expect(texts(md)).toEqual(['The test is in client.test dot T S, next to init dot P Y.'])
    expect(texts('Globs src/*.ts and lib/*.js stay.')).toEqual(['Globs src/*.ts and lib/*.js stay.'])
  }
})

test('symbols in short code are spoken by meaning', async () => {
  expect(texts('`a !== b`')).toEqual(['a is not equal to b'])
  expect(texts('`x => x + 1`')).toEqual(['x goes to x plus 1'])
  expect(texts('The `+` and `-` signs')).toEqual(['The plus and minus signs'])
  expect(texts('Cron `0 1 * * *` here')).toEqual(['Cron 0 1 * * * here'])
})

test('a labelled link is spoken by its label and a bare address in full', async () => {
  const md = 'See [the docs](https://example.com/a_(b)?v=2) or https://example.com/x.'
  expect(texts(md)).toEqual(['See the docs or https://example.com/x.'])
  expect(source(md, toSegments(md)[0]!)).toBe(md)
})

test('headings, rules, comments and quotes', async () => {
  {
    expect(texts('## What changed\nThe timeout moved.')).toEqual(['What changed', 'The timeout moved.'])
    expect(texts('Title\n=====\nBody.')).toEqual(['Title', 'Body.'])
  }
  {
    const md = 'One.\n\n---\n\n> Note: two.\n> > Three.\n\n<!-- hidden\nsecret. -->\n\n* * *\nFour <!-- no --> five.'
    expect(texts(md)).toEqual(['One.', 'Note: two.', 'Three.', 'Four five.'])
    expect(texts('Write `<!-- x -->` here.')).toEqual(['Write <!-- x --> here.'])
  }
})

test('lists keep their numbers and check boxes', async () => {
  {
    const md = '- **Done**\n  - [x] Add a test\n  - [ ] Run it\n3. Third step. More.\n4) Fourth'
    expect(texts(md)).toEqual(['Done', 'done: Add a test', 'not done: Run it', '3. Third step.', 'More.', '4. Fourth'])
  }
  {
    expect(texts('- API, e.g., vs.\n- Next item\n- Last')).toEqual(['API, e.g., vs.', 'Next item', 'Last'])
  }
})

test('code blocks and tables are one segment each', async () => {
  {
    const one = toSegments('```bash\nrm -rf build_dir && echo ok\n```')
    expect(one).toEqual([
      { id: 's0', kind: 'code', text: 'rm -rf build_dir && echo ok', start: 0, end: 39},
    ])
    const two = toSegments('```js\nconst a = 1\nconst b = 2\n```')
    expect(two.length).toBe(1)
    expect(two[0]!.text).toContain('const a = 1')
    expect(two[0]!.text).toContain('const b = 2')
  }
  {
    const md = '| File size | Before | Status |\n|:--|:-:|---|\n| 2 MB | 1.4 s | ✅ Pass |\n| 12 MB | a \\| b | ✅ |'
    const out = toSegments(md)
    expect(out.length).toBe(1)
    expect(out[0]!.kind).toBe('table')
    expect(out[0]!.text).toBe('File size: 2 MB. Before: 1.4 s. Status: Pass. File size: 12 MB. Before: a | b. Status: yes.')
    expect(source(md, out[0]!)).toBe(md)
  }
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

test('a very long sentence splits only at a natural break', async () => {
  const part = 'the job reads /a/b.c and writes 1,249.99 rows to user_table with care'
  const md = Array.from({ length: 8 }, () => part).join(', ') + '.'
  const out = toSegments(md)
  expect(out.length > 1).toBe(true)
  for (const s of out.slice(0, -1)) expect(s.text.endsWith(',')).toBe(true)
  expect(out.map(s => s.text).join(' ')).toBe(md.replace(/user_table/g, 'user table').replace(/\/a\//g, ''))
})

test('positions are UTF-16 offsets into the original reply, each sentence its own', async () => {
  {
    const md = 'Same here. Same here.\n\nSame here.'
    const out = toSegments(md)
    expect(out.map(s => [s.id, s.start, s.end])).toEqual([
      ['s0', 0, 10],
      ['s1', 11, 21],
      ['s2', 23, 33],
    ])
  }
  {
    const md = 'Hi 👋 there.\r\n- **Bold** `code_x` end.'
    const out = toSegments(md)
    expect(out.map(s => source(md, s))).toEqual(['Hi 👋 there.', '- **Bold** `code_x` end.'.slice(2)])
  }
  expect(toSegments(' \n\t\n---')).toEqual([])
})


test('money, times, versions and file names are written out as they are said', async () => {
  expect(texts('It costs $1,249.99, or $1. Not $5 million.')).toEqual(['It costs 1249 dollars and 99 cents, or 1 dollar.', 'Not $5 million.'])
  expect(texts('At 1:00 AM, then 1:00, 3:05 and 3:45 PM.')).toEqual(["At 1 AM, then 1 o'clock, 3 oh 5 and 3 45 PM."])
  expect(texts('Ship v2.14.0 at 2026-12-21T06:00:03Z or 12:30:45.')).toEqual(['Ship version 2 point 14 point 0 at 2026-12-21T06:00:03Z or 12:30:45.'])
  expect(texts('Fix `auth-api.ts` and App.tsx:7 in `/srv/app/src/client.py`.')).toEqual(['Fix auth-api dot T S and App dot T S X, line 7 in client dot P Y.'])
})

test("words already written for a voice pass through unchanged", async () => {
  const said = 'The fix is in auth-api dot T S, line 42. It took 1 dollar and 5 cents at 3 45 PM, in version 2 point 1.'
  expect(texts(said).join(' ')).toBe(said)
})
