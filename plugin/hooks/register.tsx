// Sends every finished reply to the Mac program, along with which session is in
// focus. Nothing here waits on the program in a way that holds up a session.

import type { EngineInterface, Register } from 'claude-code'

import { refreshBar, registerBar, toggleBar } from './bar'
import { check, configure, connect, finished, focusChanged, forget, goodbye, nothingToRead, setup, userSent } from './helper'
import { assistantRows } from './highlight'
import { cancel, deliver, readRow, report } from './relay'
import { registerRows } from './rows'

/**
 * The read key was pressed and the program has no reply of this session, as
 * after a resume: the latest one in the conversation is prepared, only now.
 */
async function readEarlier($: EngineInterface, asked: string) {
  const row = (await assistantRows($)).at(-1)
  if (!row) return nothingToRead($, asked)
  await readRow($, row, reply => finished($, reply, asked))
}

export const register: Register = (on, options) => {
  const text = (value: unknown) => (typeof value === 'string' ? value : '')
  configure({
    speed: typeof options.speed === 'number' ? options.speed : 1,
    keys: {
      toggle: text(options.key_toggle),
      stop: text(options.key_stop),
      back: text(options.key_back),
      forward: text(options.key_forward),
      slower: text(options.key_slower),
      faster: text(options.key_faster),
    },
  })

  /** A command was sent that may start a turn, which would make it a new message. */
  let commandAt: number | undefined
  let replies = 0

  registerRows(on)
  registerBar(on)

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'vocal-setup', description: 'Build and start the program that reads replies aloud' })
    await $.command.register({ name: 'vocal-check', description: 'Show what reading aloud has and what is missing' })
    await $.command.register({ name: 'vocal-bar', description: 'Show or hide the reading controls under the prompt' })
    if (e.isInteractive) {
      const { value } = await $.state.get({ plugin: 'engine', key: 'focus' })
      void focusChanged($, value ?? 'unknown', await $.clock.now()).catch(() => {})
      // A resumed session is the one the person just opened, though its
      // terminal may not have said that it has the focus.
      const resumed = (await assistantRows($).catch(() => [])).length > 0
      if (resumed) await userSent($, await $.clock.now(), false).catch(() => {})
      void connect($, asked => void readEarlier($, asked).catch(() => {})).catch(() => {})
    }
    return started
  }).catch(($, e, next) => next(e))

  on('state.set', { plugin: 'engine', key: 'focus' }, async ($, e, next) => {
    const set = await next(e)
    void focusChanged($, e.value, await $.clock.now()).catch(() => {})
    // Another session may have hidden or shown the bar meanwhile.
    void refreshBar($)
    return set
  }).catch(($, e, next) => next(e))

  on('prompt.submit', async ($, e, next) => {
    if ((e.origin.kind === 'composer' || e.origin.kind === 'bridge') && !e.isMeta) {
      const at = await $.clock.now()
      commandAt = e.command ? at : undefined
      void userSent($, at, !e.command).catch(() => {})
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    if (commandAt !== undefined && e.agentId === undefined) {
      void userSent($, commandAt, true).catch(() => {})
      commandAt = undefined
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    // A subagent's turn is not the reply on screen, and neither is an empty one.
    if (e.agentId === undefined && e.answer.trim()) {
      const at = await $.clock.now()
      replies += 1
      const reply = { id: `r${replies}-${at}`, finishedAt: at, text: e.answer }
      void deliver($, reply, one => finished($, one)).catch(() => {})
    }
    return done
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    cancel()
    // After /clear or /resume the same process goes on with another conversation.
    if (e.reason === 'clear' || e.reason === 'resume') await forget($)
    else await goodbye($)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'vocal-setup' }, async $ => ({
    text: await setup($),
    isTextDisplayOnly: true as const,
  })).catch(($, e, next) => ({ text: `Setup failed: ${next.error.message}`, isTextDisplayOnly: true as const }))

  on('command.run', { command: 'vocal-bar' }, async $ => ({
    text: (await toggleBar($)) ? 'The bar is hidden.' : 'The bar is shown.',
    isTextDisplayOnly: true as const,
  })).catch(($, e, next) => ({ text: `The bar did not change: ${next.error.message}`, isTextDisplayOnly: true as const }))

  on('command.run', { command: 'vocal-check' }, async $ => ({
    text: await check($, report()),
    isTextDisplayOnly: true as const,
  })).catch(($, e, next) => ({ text: `The check failed: ${next.error.message}`, isTextDisplayOnly: true as const }))
}
