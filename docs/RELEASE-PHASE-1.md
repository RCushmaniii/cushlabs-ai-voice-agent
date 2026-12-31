# Releasing Phase 1: deploy, check, roll back

Written 2026-12-30 for pull request 98. Run on 2026-12-31 with
Robert's approval: every check passed. Results are in `docs/SESSION_LOG.md`.

## What the release changes in production

- The voice-agent container is replaced. A call in progress would lose its tools for a few seconds, so
  deploy when no call is active.
- Three tables are created in the existing database the first time they are needed:
  `business_profiles`, `voice_requests`, `voice_calls`. No existing table is altered or dropped, and no
  existing row is touched.
- Nothing changes in Vapi, Google, DNS or the environment settings. No client is switched on.

## Record first

1. The running image. On 2026-12-30 it was commit `418d441`, image
   `sha256:48b77ddb41258a08d989648332cdaeebe6b581b22b3ee8d9779dfd5523b07a81`. Check again on the day.
2. That no call is active, from Vapi's list of calls.
3. The Vapi credit balance, to measure what the checks cost.

## Deploy

Merge, wait for the `build-image` run on `main`, then on the server:

```bash
cd ~/apps/cushlabs-prod-server && git pull && bash scripts/deploy-service.sh voice-agent
```

The script puts the previous image back by itself if the new one is not healthy within 90 seconds.

## Check, in this order

Stop at the first failure and roll back.

| #   | Check                                                                             | Passes when                                                        | Cost        |
| --- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ----------- |
| 1   | Health page and the four demo pages load                                          | All answer 200, and the running commit is the merged one           | $0          |
| 2   | `docker exec voice-agent node scripts/recover.js`                                 | It prints `0 open.`, which also proves the new tables work on Neon | $0          |
| 3   | One call on the main demo: book, move it to another time, cancel it (about 5 min) | One event after booking, one after moving, none at the end         | about $0.60 |
| 4   | During that call, leave a lead                                                    | It is in the record, and the email reaches Robert's inbox          | included    |
| 5   | `scripts/recover.js` again, three minutes later                                   | `0 open.`                                                          | $0          |
| 6   | A one-minute call on each of the three other demo pages                           | It connects, answers and hangs up cleanly                          | about $0.36 |

Check 3 creates and removes a real event on the demo calendar and emails an invitation to a test
address. It is the only proof that Google accepts an event ID we choose.

**Expected cost: about $1. Stop at $2.** Based on 11 to 12 cents a minute, measured on 2026-12-30. Vapi
has no spending cap, so the limit is kept by stopping, not by a setting.

## Roll back

| What you see                                  | Likely cause                       | Do this                                               |
| --------------------------------------------- | ---------------------------------- | ----------------------------------------------------- |
| Container not healthy                         | The new image does not start       | Nothing: the script restores the old image            |
| "This line is not set up" on a demo           | Assistant ID missing from settings | Roll back, then compare the assistant IDs             |
| Every booking "could not be confirmed"        | Google rejects our event IDs       | Roll back. Delete any test event by hand              |
| `scripts/recover.js` reports a database error | The tables could not be created    | Demos still book. Roll back unless the cause is clear |
| Calls work but a later problem appears        | Anything else                      | Roll back                                             |

Before rolling back, list what is still open, because the old version does not know about these records
and will not finish them:

```bash
docker exec voice-agent node scripts/recover.js
```

Settle those by hand. Then put the recorded image back, without pulling:

```bash
cd ~/apps/cushlabs-prod-server
docker tag REPLACE_WITH_RECORDED_IMAGE ghcr.io/rcushmaniii/cushlabs-ai-voice-agent:latest
docker compose up -d voice-agent
```

**Database:** nothing to undo. The previous version never mentions the three new tables, so it runs with
them in place. Leave them there: they hold the record of what callers asked for, and the next deploy
picks them up as they are.
