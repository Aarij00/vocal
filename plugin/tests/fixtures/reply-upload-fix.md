Everything below is made-up sample content, so none of these files or numbers are real.

## Summary

The upload bug is fixed. Photos larger than 10 MB failed because the request timed out after 30 seconds. I raised the limit to **120 seconds** and added a retry. *Nothing has been pushed yet.*

## What changed

1. The timeout now comes from a config value instead of being fixed in the code.
2. A failed upload retries up to 3 times, with a longer wait each time.
3. The error message now names the file that failed.

The main change is in `/Users/sample/Developer/photo-app/src/upload/client.ts:42`, and the test is in `src/upload/__tests__/client.test.ts`.

## Code

```typescript
async function uploadWithRetry(file: File, maxAttempts = 3): Promise<string> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await upload(file, { timeoutMs: 120_000 });
    } catch (error) {
      if (attempt === maxAttempts) throw error;
      await sleep(1000 * 2 ** attempt); // wait 2s, then 4s
    }
  }
  throw new Error(`Upload failed: ${file.name}`);
}
```

To run the tests:

```bash
npm test -- --grep "upload" && git status
```

## Results

| File size | Before | After | Status |
|---|---|---|---|
| 2 MB | 1.4 s | 1.3 s | ✅ Pass |
| 12 MB | Timed out | 38.7 s | ✅ Pass |
| 50 MB | Timed out | 1 min 52 s | ⚠️ Slow |

## Harder things to read aloud

- **Abbreviations:** API, JSON, SQL, OAuth, e.g., vs.
- **Numbers:** $1,249.99, 87.5%, v2.14.0, 2026-12-28, 3:45 PM
- **Names in code:** `getUserById`, `MAX_RETRY_COUNT`, `user_profile_id`
- **Link:** [the example docs](https://example.com/docs/uploads?version=2#limits)
- **Symbols:** `a !== b`, `x => x + 1`, `~/.config/app.json`

> Note: the 50 MB case passes, but it is only 8 seconds under the limit.

Should I raise the timeout to 180 seconds, or split large files into smaller parts?

---

That's the end of the sample. Things to listen for: whether it reads the code block line by line or skips it, whether table cells keep their column names, and how it says the file paths and symbols.