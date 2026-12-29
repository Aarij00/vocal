// Sends every finished reply to the Mac program, along with which session is in
// focus. Nothing here waits on the program in a way that holds up a session.

import type { EngineInterface, Register } from 'claude-code'

import {
  autoSpeak, check, configure, connect, finished, focusChanged, forget, goodbye, isAutoSpeak, keepAutoSpeak,
  nothingToRead, recallAutoSpeak, setup, shareKeys, userSent,
} from './helper'
import { assistantRows, displayMode } from './highlight'
import { cancel, deliver, readRow, report } from './relay'
import { forgetLatest, markLatest, registerRows } from './rows'

/**
 * The read key was pressed and the program has no reply of this session, as
 * after a resume: the latest one in the conversation is prepared, only now.
 */
async function readEarlier($: EngineInterface, asked: string) {
  const row = (await assistantRows($)).at(-1)
  if (!row) return nothingToRead($, asked)
  await readRow($, row, reply => finished($, reply, { asked }))
}

/** The row under the last reply, with the shortcuts it names. */
async function showLatest($: EngineInterface) {
  await keepAutoSpeak($)
  await shareKeys($)
  await markLatest($)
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

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'vocal-setup', description: 'Build and start the program that reads replies aloud' })
    await $.command.register({ name: 'vocal-check', description: 'Show what reading aloud has and what is missing' })
    await $.command.register({
      name: 'vocal-autospeak',
      description: 'Read each new reply of this session aloud',
      argumentHint: '[on|off]',
    })
    // Before anything that writes it: the plugin may have been loaded again.
    await recallAutoSpeak($)
    if (e.isInteractive) {
      const { value } = await $.state.get({ plugin: 'engine', key: 'focus' })
      void focusChanged($, value ?? 'unknown', await $.clock.now()).catch(() => {})
      // A resumed session is the one the person just opened, though its
      // terminal may not have said that it has the focus.
      const resumed = (await assistantRows($).catch(() => [])).length > 0
      if (resumed) await userSent($, await $.clock.now(), false).catch(() => {})
      if (resumed) await showLatest($)
      void connect($, asked => void readEarlier($, asked).catch(() => {})).catch(() => {})
    }
    return started
  }).catch(($, e, next) => next(e))

  on('state.set', { plugin: 'engine', key: 'focus' }, async ($, e, next) => {
    const set = await next(e)
    void focusChanged($, e.value, await $.clock.now()).catch(() => {})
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
      void showLatest($).catch(() => {})
      const at = await $.clock.now()
      replies += 1
      const reply = { id: `r${replies}-${at}`, finishedAt: at, text: e.answer }
      // A turn that was interrupted, or ended in an error, must not start talking.
      const speak = isAutoSpeak && e.reason === 'answer' && !e.isAborted
      void deliver($, reply, one => finished($, one, { speak })).catch(() => {})
    }
    return done
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    cancel()
    forgetLatest()
    // After /clear or /resume the same process goes on with another conversation.
    if (e.reason === 'clear' || e.reason === 'resume') await forget($)
    else await goodbye($)
    const ended = await next(e)
    // /resume swaps the conversation inside the process and no session.start
    // follows, so its last reply is looked for once it is loaded. After /clear
    // too, what the plugin keeps in the session's state has to be put back.
    if (e.reason === 'resume' || e.reason === 'clear')
      void (async () => {
        for (const ms of [300, 3000]) {
          await $.clock.sleep(ms)
          await showLatest($)
        }
      })().catch(() => {})
    return ended
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'vocal-setup' }, async ($, e) => {
    // A session with no reply yet has drawn nothing that would tell its mode.
    displayMode(e.presentation?.isFullscreen === false)
    return { text: await setup($), isTextDisplayOnly: true as const }
  }).catch(($, e, next) => ({ text: `Setup failed: ${next.error.message}`, isTextDisplayOnly: true as const }))

  on('command.run', { command: 'vocal-autospeak' }, async ($, e) => ({
    text: await autoSpeak($, e.args),
    isTextDisplayOnly: true as const,
  })).catch(($, e, next) => ({ text: `Autospeak was not changed: ${next.error.message}`, isTextDisplayOnly: true as const }))

  on('command.run', { command: 'vocal-check' }, async $ => ({
    text: await check($, report()),
    isTextDisplayOnly: true as const,
  })).catch(($, e, next) => ({ text: `The check failed: ${next.error.message}`, isTextDisplayOnly: true as const }))
}
