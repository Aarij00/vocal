// Whether the words Haiku gave for a table or for code kept the values. The
// tables and answers below are from real runs over made-up replies.

import { expect, test } from 'claude-code/testing'

import { numberProblem, tableProblem } from '../hooks/checks'
import { toSegments } from '../hooks/segments'

const MISSING = 'a table value was missing from the answer'
const INVENTED = 'the answer had a number that is not in the code'

const LOST: [string, string][] = [
  // 05-long-tables, part 14
  [
    "| Failure | In the request | Background thread | Queue and worker |\n|---|---|---|---|\n| API restarts | Upload fails | Jobs lost silently | No loss |\n| Processing crashes | Request returns 500 | Photo stuck forever | Retried 3 times |\n| Disk full | Request returns 500 | Error only in logs | Job moves to the dead letter list |",
    "The table compares the three options under failures: when the API restarts, in the request uploads fail, the background thread loses jobs silently, and the queue has no loss. When processing crashes, in the request returns a 500 error, the background thread leaves the photo stuck forever, and the queue retries three times. When the disk is full, in the request and background thread both return errors, while the queue moves the job to the dead letter list.",
  ],
  // 05-long-tables, part 21
  [
    "| Item | Monthly cost | Needed for |\n|---|---|---|\n| Managed Redis, 1 GB | $35 | Queue and worker |\n| One worker instance | $52 | Queue and worker |\n| Larger API instance | $110 | In the request, Background thread |\n| Extra log storage | $4 | All three |",
    "The table lists monthly costs: managed Redis with 1 gigabyte is 35 dollars, one worker instance is 52 dollars, a larger API instance is 110 dollars and is needed for the in-request and background thread options, and extra log storage is 4 dollars and is needed for all three.",
  ],
]

const KEPT: [string, string][] = [
  // 01-upload-fix, part 17
  [
    "| File size | Before | After | Status |\n|---|---|---|---|\n| 2 MB | 1.4 s | 1.3 s | ✅ Pass |\n| 12 MB | Timed out | 38.7 s | ✅ Pass |\n| 50 MB | Timed out | 1 min 52 s | ⚠️ Slow |",
    "The table compares three file sizes, before and after the change. For a 2 MB file, the time went from 1.4 seconds to 1.3 seconds, and the status is pass. For a 12 MB file, the upload timed out before and took 38.7 seconds after, and the status is pass. For a 50 MB file, the upload timed out before and took 1 minute 52 seconds after, and the status is slow.",
  ],
  // 02-empty-report, part 26
  [
    "| Option | Effort | Risk | What people receive |\n|:--|:-:|:-:|:--|\n| Re-send all 6 | 20 min | Low | Six separate emails, one per missed day |\n| Send one combined report | 1 hr | Medium | One email covering Dec 21–26 |\n| Skip them | None | High | Nothing; the gap stays in the records |",
    "The table compares three options for the missed reports. Re-send all 6 takes 20 minutes of effort with low risk, and people receive six separate emails, one per missed day. Send one combined report takes 1 hour with medium risk, and people receive one email covering December 21 to 26. Skip them takes no effort with high risk, and people receive nothing, so the gap stays in the records.",
  ],
  // 05-long-tables, part 8
  [
    "| Option | Upload returns | Photo ready | Peak API memory |\n|---|---|---|---|\n| In the request | 4.8 s | 4.8 s | 1.9 GB |\n| Background thread | 0.4 s | 5.2 s | 1.7 GB |\n| Queue and worker | 0.3 s | 6.1 s | 240 MB |",
    "The table compares three options on upload return time, photo ready time, and peak API memory: in the request took 4.8 seconds for both upload return and photo ready, with 1.9 gigabytes of memory; the background thread returned uploads in 0.4 seconds, photos were ready in 5.2 seconds, with 1.7 gigabytes of memory; the queue and worker returned uploads in 0.3 seconds, photos were ready in 6.1 seconds, with 240 megabytes of memory.",
  ],
  // 07-french, part 3
  [
    "| Serveur | Utilisé | Libre | État |\n|---|---|---|---|\n| web-1 | 41 Go | 59 Go | Correct |\n| web-2 | 98 Go | 2 Go | Critique |\n| base-1 | 310 Go | 90 Go | À surveiller |",
    "Voici l'état des disques avant le nettoyage. Pour web-1, 41 Go sont utilisés, 59 Go sont libres, et l'état est correct. Pour web-2, 98 Go sont utilisés, 2 Go sont libres, et l'état est critique. Pour base-1, 310 Go sont utilisés, 90 Go sont libres, et l'état est à surveiller.",
  ],
  // 11-git-and-output, part 6
  [
    "| Plan | Quota | Price | Photos per day | Support |\n|---|---|---|---|---|\n| Free | 5 GB | $0 | 50 | Forum |\n| Plus | 100 GB | $4.99 | 500 | Email, 48 hours |\n| Studio | 2 TB | $19.99 | Unlimited | Email, 8 hours |",
    "The table lists three plans. Free costs 0 dollars, has a 5 GB quota, allows 50 photos per day, and offers forum support. Plus costs 4.99 dollars, has a 100 GB quota, allows 500 photos per day, and offers email support with a 48 hour response. Studio costs 19.99 dollars, has a 2 TB quota, allows unlimited photos per day, and offers email support with an 8 hour response.",
  ],
  // 12-settings, part 5
  [
    "| Setting | Staging | Production |\n|---|---|---|\n| Region | eu-west-1 | us-east-2 |\n| Instances | 1 to 3 | 4 to 20 |\n| Alerts | Off | On |\n| Backup retention | 7 days | 35 days |\n| Debug logging | On | Off |",
    "The table compares staging and production across five settings. Region is eu-west-1 for staging and us-east-2 for production. Instances are 1 to 3 for staging and 4 to 20 for production. Alerts are off for staging and on for production. Backup retention is 7 days for staging and 35 days for production. Debug logging is on for staging and off for production.",
  ],
  // 13-hook-and-diff, part 6
  [
    "| Screen | Requests before | Requests after |\n|---|---|---|\n| Orders | 37 | 1 |\n| Customers | 12 | 1 |",
    "On the Orders screen, requests went from 37 down to 1. On the Customers screen, requests went from 12 down to 1.",
  ],
]

test('a table answer that changed or dropped a cell is refused', async () => {
  for (const [table, said] of LOST) expect(tableProblem(table, said)).toBe(MISSING)
})

test('table answers that kept every value are accepted', async () => {
  for (const [table, said] of KEPT) expect([said, tableProblem(table, said)]).toEqual([said, null])
})

const TABLE = '| Job | Tries | Cost |\n|---|---|---|\n| sync_orders | 3 | $4.99 |\n| send | 3 | $1,250 |\n| clean | 12 |  |'

test('each number is needed once for every different cell that holds it', async () => {
  const rest = 'Sync orders tries 3 times for 4.99. Send '
  expect(tableProblem(TABLE, `${rest}tries 3 times for 1250. Clean tries 12 times.`)).toBe(null)
  expect(tableProblem(TABLE, 'Sync orders and send try three times, for 4 dollars and 99 cents and 1,250. Clean tries twelve times.')).toBe(null)
  expect(tableProblem(TABLE, `${rest}costs 1250. Clean tries 12 times.`)).toBe(null)
  expect(tableProblem(TABLE, `${rest}costs 125. Clean tries 12 times.`)).toBe(MISSING)
  expect(tableProblem(TABLE, `${rest}costs 1250. Clean retries.`)).toBe(MISSING)
  // Two columns of one row with different contents that share a number.
  const twice = '| A | B |\n|---|---|\n| 5 GB | 5 users |'
  expect(tableProblem(twice, '5 gigabytes of space for users.')).toBe(MISSING)
  expect(tableProblem(twice, '5 gigabytes of space for 5 users.')).toBe(null)
})

test('each cell with words needs its words', async () => {
  const table = '| Flag | State |\n|---|---|\n| Alerts | Off |\n| Retries | ✅ Pass |'
  expect(tableProblem(table, 'Alerts are off. Retries passed.')).toBe(null)
  expect(tableProblem(table, 'The team offers alerts. Retries passed.')).toBe(MISSING)
  expect(tableProblem(table, 'Alerts are off. Retries failed.')).toBe(MISSING)
})

test('a number that is not in the code or around it is refused', async () => {
  const code = 'Try 3 times.\n\n```js\nawait upload(file, { timeoutMs: 120_000 }) // then 5368709120 bytes\n```'
  expect(numberProblem(code, 'It tries three times, or 3, with a 120 second timeout, which is 2 minutes, for 5 GB.')).toBe(null)
  expect(numberProblem(code, 'It waits 30 seconds.')).toBe(INVENTED)
  expect(numberProblem(code, 'It waits, then stops.')).toBe(null)
  expect(numberProblem('logged at 06:00:03 with cron 0 1 * * *', 'At 6:00 AM, then daily at 1 AM.')).toBe(null)
})

test('the plain form of every table passes its own check', async () => {
  for (const [table] of [...LOST, ...KEPT]) expect(tableProblem(table, toSegments(table)[0]!.text)).toBe(null)
})
