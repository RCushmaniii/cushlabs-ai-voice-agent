# Outbound setter — runbook

The outbound setter cold calls a business, and tries to book a 15-minute English call between the
owner and Robert, or to get the owner's direct WhatsApp or email. It does not quote prices and does
not close. Who is called, why, and until when is decided in
`operating-system/strategy/OUTBOUND-PLAYBOOK.md` and `operating-system/strategy/DECISION-LOG.md`;
this file only says how to run it.

## Where things live

| What                                                | Where                                                          |
| --------------------------------------------------- | -------------------------------------------------------------- |
| What the agent says (script, objections, voicemail) | `services/outbound/script.js`                                  |
| The Vapi assistant definition                       | `services/outbound/assistant.js`                               |
| The pre-dial gate (every rule a call must pass)     | `services/outbound/gate.js`                                    |
| Spend cap                                           | `services/outbound/budget.js`                                  |
| Calling hours and campaign dates                    | `services/outbound/hours.js`                                   |
| Do-not-call detection in transcripts                | `services/outbound/dnc-detect.js`                              |
| Booking onto Robert's calendar                      | `services/outbound/slots.js`, `owner-calendar.js`, `tools.js`  |
| Batch runner                                        | `services/outbound/runner.js`, `scripts/outbound/run-batch.js` |
| Tests, including the script's golden set            | `test/outbound.test.js`                                        |

The prospect list, every call, and the do-not-call list are in Neon (`outbound_prospects`,
`outbound_calls`, `outbound_dnc`). They are never files in this repository: the repo is public.

## The rules a call must pass, in order

1. The number normalises to `+52` and ten digits.
2. The number is not on the do-not-call list.
3. The business has a `phone_source_url`: the page where the business itself publishes the number.
4. Robert approved the business (`approved_at`).
5. The business is not already finished (booked, contact captured, not interested, wrong number).
6. It is a weekday inside the campaign dates, 10:00–13:00 or 16:00–18:00 **in the business's own
   time zone**.
7. Fewer than three attempts, none today, none in flight.
8. Today's call count and the campaign spend cap both have room for the worst case of one more call.

The list and the budget are re-read immediately before each dial, not once per batch.

## The spend cap

Vapi has no spending limit (see `docs/COST-CONTROLS.md`). The cap is enforced by the runner, which
is the only code path that can place these calls:

- `OUTBOUND_CAP_USD` — campaign total. Default 40. Cannot be set above 100.
- `OUTBOUND_MAX_CALLS_PER_DAY` — default 15, cannot exceed 30. `0` switches calling off.
- `OUTBOUND_MAX_CALL_SECONDS` — default 240, cannot exceed 300. Sent to Vapi on every call, so Vapi
  itself ends the call at that length.

A call that has not reported its cost is counted at its worst case. The Vapi credit balance, with
auto reload off, is the only ceiling on the vendor's side.

## Commands

All run inside the production container. `HOST` is the server in `AGENTS.md`.

Create or update the assistant after changing the script:

```bash
ssh deploy@HOST 'docker exec voice-agent node scripts/outbound/create-assistant.js'
```

Import businesses (JSON array on standard input), then approve them by id:

```bash
ssh deploy@HOST 'docker exec -i voice-agent node scripts/outbound/import-prospects.js' < prospects.json
ssh deploy@HOST 'docker exec voice-agent node scripts/outbound/import-prospects.js --approve 1,2,3'
```

See who would be called, without calling anyone (the default):

```bash
ssh deploy@HOST 'docker exec voice-agent node scripts/outbound/run-batch.js --limit 5'
```

Place the calls. At most ten per run, one at a time:

```bash
ssh deploy@HOST 'docker exec -e OUTBOUND_ASSISTANT_ID=... -e OUTBOUND_PHONE_NUMBER_ID=... voice-agent node scripts/outbound/run-batch.js --limit 5 --live'
```

Review every call, with its recording link:

```bash
ssh deploy@HOST 'docker exec voice-agent node scripts/outbound/report.js --transcripts'
```

## If something goes wrong

- **Stop all calling:** set `OUTBOUND_MAX_CALLS_PER_DAY=0`, or simply do not run the batch. Nothing
  dials on a schedule.
- **A batch stops with "did not end within its limit":** the call row stays `dialing`, keeps counting
  at worst case, and blocks that business. Check the call in Vapi before touching the row.
- **Someone was called who should not have been:** add the number to `outbound_dnc` first, then find
  which rule above let it through and add the case to `test/outbound.test.js` the same day.
