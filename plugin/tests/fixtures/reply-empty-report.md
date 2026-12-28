This one is also made up. It has longer paragraphs, a diff, an error log, JSON and nested lists.

## Why the nightly report was empty

The report job ran on time, but it found zero rows. The job runs at 1:00 AM in New York, while the database stores times in UTC. The query asked for "today" in UTC, and at that hour the UTC day was only a few hours old, so almost no orders matched.

Nobody noticed for 6 days because the job still exited with code 0. An empty report looked the same as a successful one.

### The error I found in the log

```text
2026-12-21T06:00:03Z WARN  [report-job] query returned 0 rows (took 41ms)
2026-12-21T06:00:03Z ERROR [mailer] TypeError: Cannot read properties of undefined (reading 'total')
    at buildSummary (/srv/reports/src/summary.js:88:21)
    at async main (/srv/reports/src/index.js:17:3)
```

### The fix

```diff
- WHERE created_at >= CURRENT_DATE
+ WHERE created_at >= :start_utc
+   AND created_at <  :end_utc
```

The new config in `config/report.json`:

```json
{
  "timezone": "America/New_York",
  "schedule": "0 1 * * *",
  "failOnEmpty": true,
  "recipients": ["ops@example.com"]
}
```

## Where things stand

- **Done**
  - Query uses the previous full day in New York time
  - Job fails with exit code 1 when there are no rows
- **Blocked**
  - Re-sending the 6 missed reports
    - Needs access to the `reports-archive` bucket
- **Next**
  - [x] Add a test for the daylight saving change
  - [ ] Run the job once by hand

## Options for the missed reports

| Option | Effort | Risk | What people receive |
|:--|:-:|:-:|:--|
| Re-send all 6 | 20 min | Low | Six separate emails, one per missed day |
| Send one combined report | 1 hr | Medium | One email covering Dec 21–26 |
| Skip them | None | High | Nothing; the gap stays in the records |

I recommend **re-sending all 6**. It uses the existing code, and each report keeps its correct date.

---

End of sample. New things to listen for: whether it reads the `+` and `-` signs in the diff, how it handles the timestamps and cron schedule `0 1 * * *`, and whether you can hear the difference between nested list levels and checked or unchecked boxes.