// What is read for a reply is what Haiku says for it, put in place a few
// sentences at a time. The reply's own text is read when Haiku fails or is late.
//
// Words are asked for once. They are kept in memory with the reply, so that
// playing it again makes no request.

import type { EngineInterface, ModelCompleteResult } from 'claude-code'

import { NOT_READY, installed, keep, listening, play, reading, replaceSegment, replyById, type Reply } from './helper'
import { isOnRow, replyOfRow, rowsFor, track, type Row } from './highlight'
import { transcript } from './place'
import { wording } from './prompt'
import { toSegments } from './segments'

type $ = EngineInterface

/** Hands a reply to the program: as the latest one, or to be read now. */
type Send = (reply: Reply) => Promise<unknown>

const inFlight = new Set<AbortController>()
/** Replies whose words are Haiku's, or on their way. Any other is asked about when played. */
const worded = new Set<string>()
/** How the last request went: null when it worked. No reply text is kept here. */
let failure: string | null | undefined

/** The conversation is gone, and with it every request made for it. */
export function cancel() {
  for (const controller of inFlight) controller.abort()
  inFlight.clear()
  worded.clear()
}

/** The line /vocal-check shows. */
export function report(): string {
  if (failure === undefined) return 'Wording by Haiku: not used yet in this session'
  if (failure === null) return 'Wording by Haiku: the last reply worked'
  return `Wording by Haiku: failed for the last reply (${failure}), so the original text is read`
}

/** Why a request gave nothing to use, or null when it answered in full. */
function requestProblem(result: ModelCompleteResult, maxTokens: number): string | null {
  if (!result.isAnswered) {
    if (result.reason === 'aborted') return 'it took too long'
    if (result.reason === 'empty-reply') return 'the answer was empty'
    if (result.error === 'rate_limit' || result.status === 429) return 'the Claude usage limit was reached'
    return `the request failed (${result.error}${result.status ? `, status ${result.status}` : ''})`
  }
  if (!result.text.trim()) return 'the answer was empty'
  if (result.usage.output_tokens >= maxTokens) return 'the answer was cut off'
  return null
}

/**
 * Gives the program a reading to wait on, then puts Haiku's sentences in it as
 * they arrive. `rows` are the reply's rows in the transcript, looked for when
 * not given. Never rejects for a failed request.
 */
export async function deliver(
  $: $,
  { id, finishedAt, text, rows }: { id: string; finishedAt: number; text: string; rows?: Row[] },
  send: Send,
) {
  const original = toSegments(text)
  const script = transcript(text, original)
  const controller = new AbortController()
  inFlight.add(controller)
  try {
    // Kept before anything is waited for, so that a second press finds it.
    keep({ id, finishedAt, segments: [script.held] })
    worded.add(id)
    const found = rows ?? (await rowsFor($, text))
    // Cleared while looking: nothing of it is kept.
    if (controller.signal.aborted) return
    track(id, found, original)

    // No request for a reply nobody can hear.
    const asking = original.length > 0 && (await listening($))
    if (controller.signal.aborted) return
    if (!asking) {
      worded.delete(id)
      await send({ id, finishedAt, segments: original })
      return
    }
    await send({ id, finishedAt, segments: [script.held] })
    await ask($, id, text, script, controller.signal)
  } finally {
    inFlight.delete(controller)
  }
}

async function ask($: $, id: string, text: string, script: ReturnType<typeof transcript>, signal: AbortSignal) {
  const put = async (texts: string[], last: boolean) => {
    const { replaces, tail, placed } = script.add(texts, last)
    // Refused when any of the earlier ones is being read, and then only the
    // pending one is replaced.
    if (placed.length && (await replaceSegment($, id, [...placed, replaces], [...placed, ...tail])) !== false) return
    await replaceSegment($, id, [replaces], tail)
  }

  let problem: string | null = null
  let buffer = ''
  try {
    const maxTokens = Math.min(8000, Math.ceil(text.length / 2) + 800)
    const stream = $.model.stream(
      {
        model: 'haiku',
        ...wording(text),
        effort: 'low',
        maxTokens,
        timeoutMs: 60000,
      },
      { signal },
    )
    for await (const chunk of stream) {
      buffer += chunk.text
      // The last one may not be finished, so it waits for what follows.
      const complete = toSegments(buffer).slice(0, -1)
      if (complete.length) {
        buffer = buffer.slice(complete[complete.length - 1]!.end)
        await put(complete.map(sentence => sentence.text), false)
      }
    }
    problem = requestProblem(await stream.result, maxTokens)
  } catch {
    problem = 'the request could not be made'
  }
  if (signal.aborted) return

  const ending = problem ? [] : toSegments(buffer).map(sentence => sentence.text)
  if (ending.length) {
    await put(ending, true)
  } else {
    // Cut short: the original is taken up where Haiku's words stopped.
    problem ??= 'the answer was empty'
    const rest = script.rest()
    // With nothing left to read, the pending segment ends by itself.
    if (rest.length) await replaceSegment($, id, [script.held], rest)
  }
  failure = problem
  if (problem) worded.delete(id)
}

/**
 * Sends the reply that is one row of the conversation, with the words it already
 * has, or asks for them.
 */
export async function readRow($: $, row: { id: string; text: string }, send: Send) {
  const at = await $.clock.now()
  const known = replyOfRow(row.id)
  const reply = known && worded.has(known) ? replyById(known) : undefined
  if (reply) await send(reply)
  else await deliver($, { id: `m${row.id}-${at}`, finishedAt: at, text: row.text, rows: [{ ...row, at: 0 }] }, send)
}

/**
 * The play button on a row. The reading that row is part of is paused or
 * resumed; otherwise the row is read.
 */
export async function press($: $, row: string, text: string) {
  const state = await installed($)
  if (state !== 'ready') {
    void $.ui.toast(NOT_READY[state])
    return
  }
  const send: Send = async reply => {
    const answer = await play($, reply)
    if (!answer) void $.ui.toast('Vocal is not answering. Run /vocal-check to see why.')
    else if (answer.installing) void $.ui.toast("Vocal's voice is still downloading. Speak works as soon as it is ready.")
  }
  const heard = reading.state !== 'idle' && isOnRow(reading.replyId ?? '', row) ? replyById(reading.replyId!) : undefined
  if (heard) await send(heard)
  else await readRow($, { id: row, text }, send)
}
