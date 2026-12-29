// An organization's guard passes over a user's hooks on some events, and tells
// Claude about it in the conversation. The plugin must register none of them.

import { expect, test } from 'claude-code/testing'

import { register } from '../hooks/register'

/** https://code.claude.com/docs/en/plugins/mods/admin.md, "Know which hooks of a user's mod don't run". */
const PASSED_OVER =
  /^(classic\..*|prompt\.(compose|section|context|attachment)|skill\.prompt|attribution\.text|telemetry\.log|session\.(compact|append)|settings\.read|tool\.describe)$/

test('no hook is on an event an organization passes over', () => {
  const events: string[] = []
  register(((event: string) => (events.push(event), { catch: () => {} })) as any, {})
  expect(events.length).toBeGreaterThan(5)
  expect(events.filter(event => PASSED_OVER.test(event))).toEqual([])
})
