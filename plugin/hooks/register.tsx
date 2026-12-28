// Sends every finished reply to the Mac program, along with which session is in
// focus. Nothing here waits on the program in a way that holds up a session.

import type { EngineInterface, Register } from 'claude-code'

import { check, configure, connect, finished, focusChanged, forget, goodbye, listening, setup, userSent } from './helper'
import { registerHighlight, track } from './highlight'
import { withPending } from './replacements'
import { cancelRewrites, rewrite, worthAsking } from './rewrite'
import { toSegments } from './segments'

/**
 * Gives the program a finished reply at once, as plain text, and then asks for
 * better words for the parts that need them.
 */
async function deliver($: EngineInterface, id: string, finishedAt: number, answer: string) {
  const segments = toSegments(answer)
  track(id, answer, segments)
  // No request for a reply nobody can hear.
  const asking = (await listening($)) && worthAsking(answer, segments)
  await finished($, { id, finishedAt, segments: asking ? withPending(segments) : segments })
  if (asking) await rewrite($, id, answer, segments)
}

export const register: Register = (on, options) => {
  const text = (value: unknown) => (typeof value === 'string' ? value : '')
  configure({
    voice: text(options.voice),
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

  registerHighlight(on)

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'speak-setup', description: 'Build and start the program that reads replies aloud' })
    await $.command.register({ name: 'speak-check', description: 'Show what reading aloud has and what is missing' })
    if (e.isInteractive) {
      const { value } = await $.state.get({ plugin: 'engine', key: 'focus' })
      void focusChanged($, value ?? 'unknown', await $.clock.now()).catch(() => {})
      void connect($).catch(() => {})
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
      const at = await $.clock.now()
      replies += 1
      void deliver($, `r${replies}-${at}`, at, e.answer).catch(() => {})
    }
    return done
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    cancelRewrites()
    // After /clear or /resume the same process goes on with another conversation.
    if (e.reason === 'clear' || e.reason === 'resume') await forget($)
    else await goodbye($)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'speak-setup' }, async $ => ({
    text: await setup($),
    isTextDisplayOnly: true as const,
  })).catch(($, e, next) => ({ text: `Setup failed: ${next.error.message}`, isTextDisplayOnly: true as const }))

  on('command.run', { command: 'speak-check' }, async $ => ({
    text: await check($),
    isTextDisplayOnly: true as const,
  })).catch(($, e, next) => ({ text: `The check failed: ${next.error.message}`, isTextDisplayOnly: true as const }))
}
