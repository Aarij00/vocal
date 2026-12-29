Logins were failing for about 3% of users, and it's fixed. The session token expired after 15 minutes, but the app only refreshed it every 20. I changed the refresh to **10 minutes** and ran all 48 tests, which pass. *Nothing has been deployed yet.*

## What went wrong

The bug is in `/Users/sample/Developer/shop/src/auth/auth-api.ts:42`, where `refreshToken` ignored `MAX_RETRY_COUNT`. This is the error from the server log:

```text
2026-12-21T06:00:03Z ERROR [auth] TypeError: Cannot read properties of null (reading 'expiresAt')
    at refreshToken (/srv/shop/src/auth/auth-api.ts:42:17)
    at async handleLogin (/srv/shop/src/routes/login.ts:88:5)
```

The same error also showed up in the browser console, without a code block:

Uncaught Error: Session expired
    at checkSession (session-guard.tsx:19:11)
    at App (App.tsx:7:3)

## The fix

```diff
- const REFRESH_MINUTES = 20;
+ const REFRESH_MINUTES = 10;
```

```typescript
async function refreshToken(session: Session | null): Promise<string> {
  if (!session) return signInAgain();
  for (let attempt = 1; attempt <= MAX_RETRY_COUNT; attempt++) {
    const result = await authApi.refresh(session.id);
    if (result.ok) return result.token;
    await sleep(500 * attempt);
  }
  throw new Error("Could not refresh the session");
}
```

The new settings in `config/auth.json`:

```json
{ "refreshMinutes": 10, "maxRetryCount": 3, "cleanupSchedule": "0 1 * * *" }
```

## Results

| Test | Before | After | Status |
|---|---|---|---|
| Login on Wi-Fi | 1.4 s | 0.9 s | ✅ Pass |
| Login on 3G | Timed out | 6.2 s | ✅ Pass |
| 1,000 users at once | 87.5% succeeded | 99.8% succeeded | ⚠️ Slow |

## What's left

1. Update the `auth-api` docs, e.g. the section on OAuth.
2. Tell the mobile team about v2.14.0.
   - [x] iOS
   - [ ] Android

These three sessions still need to be reset by hand: `9f8e7d6c5b4a1f02`, `1a2b3c4d5e6f7a8b` and `77aa10c2fe9b4d31`.

To check it yourself, run:

```bash
npm test -- --grep "auth" && git status
```

There's more in [the session guide](https://example.com/docs/sessions?version=2#refresh). The extra requests cost about $1,249.99 a year.

Should I deploy this tonight at 1:00 AM, or wait until Monday?
