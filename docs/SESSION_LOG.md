# Session Log — cushlabs-ai-voice-agent

Entries are newest-first. Each entry documents one Claude Code working session.
**Open Items** is a standing register pinned above them — read it first.

---

## Open Items

Standing register, scoped to this repo. **An item leaves this list only when it
has been verified end to end against the real system.** "Tests pass" and "the
config looks right" are not verification.

Opened 2026-08-06. These arrived from `ny-eng/docs/HANDOFF.md`, which had been
tracking voice-agent work inside the website repo where nobody would think to look
for it. Verified against this codebase and the live box on arrival.

---

- [ ] **No real booking has been made from the rebuilt `/consultation` page.** Every step up to the human
      check works on the live page. Only Robert can tick that box. A test booking is filled in, in Chrome.
      _Blocks:_ sending prospects there with full confidence. _Closes when:_ a test booking is on the
      calendar with the right time, phone and source, and has been deleted.

- [ ] **James, Sophia and David have not booked in a test.** Clara and both Mikes have. _Blocks:_ showing
      those three as booking demos. _Closes when:_ one call per persona and language books at the hour the
      caller was told.

- [ ] **`/roofing` has not been tried on an iPhone or Safari.** _Blocks:_ showing it to a roofer on their own
      phone. _Closes when:_ one iPhone call works.

- [ ] **Private demo links always use Eastern time.** Found 2026-12-31 with a made-up Austin company. Mike
      does not say the zone, but the note shows "Eastern time". _Blocks:_ nothing for Georgia prospects.
      _Closes when:_ a link can carry its own time zone, or every prospect is in the Eastern zone.

- [ ] **Booking works for one business only: CushLabs.** _Update 2026-12-31: the code for steps 1 to 3 is live
      (#98) and was tested with two fictional businesses, but no second business is switched on. The
      description that follows is from before that release._ `services/calendar.js` hard-codes one
      Google calendar, one time zone, 9 to 5 hours, a 30-minute visit and one event title, for every
      assistant. `routes/webhook.js` uses the assistant ID as a label only, so a call from an
      assistant it cannot identify still books onto Robert's calendar. Harmless for demos.
      _Blocks:_ the first paying client. _Plan, agreed 2026-12-30, not started:_ 1. A settings record per client: assistant, calendar, time zone, hours, visit length, event title. 2. Google first, by the client sharing their calendar with one CushLabs booking account
      ("make changes to events"). No sign-in flow, no per-client keys. 3. Refuse to book when the call's client cannot be identified. Ships with step 1. 4. Microsoft or booking-software adapters only when a client needs one. Microsoft sends an
      unverified publisher's calendar request to the client's IT admin, so it is not one click.
      _Closes when:_ a second business's assistant books onto that business's calendar on a test
      call, and a call from an unknown assistant is refused. Phone delivery and the questions for a
      first client are in `docs/CLIENT-DELIVERY.md`.

---

_Closed 2026-12-31: Mike judging damage he cannot see. His new instructions forbid it, and three live
storm-damage calls that night (two on `/roofing` in English, one in Spanish) had no such remark._

_Released 2026-12-31: the `/roofing` redesign (#103), deployed as `ce31d2c`. One real call on the live page
(142 seconds, $0.25) showed the running transcript, and the note came out right: name, number, address,
"Callback needed", no booking claimed. The lead was saved and its alert reached Robert's inbox. The server's
answers do arrive in the browser in the format `js/roofing.js` reads. Not checked: a booking made from this
page, Safari and iPhone._

_Closed 2026-12-31: alerts and contact messages go through Resend, which refuses with an error, and every
refusal is reported to Sentry (#101, deployed as `cd79fd7`). A call alert sent by the live container and a
message sent through the live contact page both reached Robert's inbox, not spam._

_Closed 2026-12-30: the four call pages load `@vapi-ai/web` 3.1.1 (daily-js 0.94.0), PR #96, deployed
as `418d441`. A real call on each live page connected, heard a spoken question, answered it and hung up,
with no "no longer supported" error. Spanish, the typed email box and Firefox were checked the same way
before the deploy, on the live origin. The microphone is now requested before the call is created, so a
visitor without microphone access no longer starts a paid call. Safari and iPhone were not checked._

_Closed 2026-12-30: Vapi accepts the private key again. The dashboard showed no private key at
all, so the one in both env files had been deleted; when and by what is not known. A new key,
`voice-agent-server-2026-12-30`, was created with no origin or assistant restriction and written
to `VAPI_API_PRIVATE_KEY` and `VAPI_API_KEY` in the local `.env` and the box env file. Checked
from inside the recreated production container: `/assistant`, `/call` and `/phone-number` all
return 200. The public key in the container is the one in the dashboard. The previous box env file
is kept at `~/.env-backups/` on the box._

_Closed 2026-12-29: `docs/DEPLOYMENT.md` no longer describes Render. The body was rewritten for
the Hetzner box from facts read off the running system the same night, and the Render text was
removed rather than kept under a banner. `.env.example` was completed the next day: every name the code reads, with
`GROQ_API_KEY` dropped because nothing reads it._

_Closed 2026-08-07: auto reload turned OFF by Robert. **The credit balance is now the spend
ceiling, and on Vapi it is the only one that exists** — no spending limit, no monthly budget,
and concurrency cannot be lowered below 10. Worst case is therefore the remaining balance,
about $9.79, instead of ~$50/hour billed to the card indefinitely._

_Recorded honestly: this is **owner-confirmed, not tool-verified.** Vapi exposes no billing API,
so unlike every other item closed in this register there is no probe behind it — the evidence is
Robert's word and the screenshot he sent. If it is ever worth re-confirming, it is a dashboard
read, and the decision rule to apply is in `docs/COST-CONTROLS.md` §4: flip it back ON only for a
paying client whose live call must not drop, accepting that nothing sits behind it._

_Closed 2026-08-07: "Vapi auto-recharge state has never been re-verified." It has now been read
— auto reload ON, $10 at a $5 threshold — and replaced by the item above, which records the
finding rather than the question. Reading it also exposed a defect in the plan that had been
sitting behind this item the whole time: the fallback it assumed, "if ON, set a Spending Limit,"
was never available, because **Vapi has no spending limit.** That instruction was written on
2026-07-25 in `1caf1ef` from assumption rather than from the dashboard, and it made ON look
survivable for two weeks. `docs/COST-CONTROLS.md` §1 and §3 now document both fictional controls
as unavailable instead of deleting them, so the same steps do not get re-derived later._

_Closed 2026-08-06: the `OUTBOUND_CALLS_PER_DAY=0` no-op, fixed in #49 and merged as `bab5ae1`.
Closed against the stated bar, not below it. The parse now goes through `intFromEnv`; five
regression tests cover it, one asserting the old broken expression so the trap shows up in test
output; and the fix was probed in the **deployed container**, not just in CI —_
`docker exec -e T_CAP=0 voice-agent node -e "…"` _returned `0` from `intFromEnv` and `50` from
the old `Number(x) || 50` form side by side in the same process. Live re-probe after deploy:
outbound still `503`, `/healthz` `200`, all five browser demos `200` with assistant and browser
token present._

_Closed 2026-08-06: PR #45 merged as `fe072a8` once GitHub Actions recovered. Worth keeping
the reason it was held — the red check on that PR was_ "The job was not acquired by Runner of
type hosted" _, meaning no test ever executed. A phantom red from a platform outage is
indistinguishable at a glance from a real failure, and the fix is to re-trigger and get a
genuine run, never to merge past it. Re-run on the same HEAD went green in 21s; the local
suite was independently confirmed at 37/37 first._

<!-- New entries go above this line -->

## Session: 2026-12-31, night (the roofing review, built and live)

**Outcome:** Every item in the outside review of `/roofing` is live, except more industry pages (put off on
purpose). #106 to #111 are deployed and the assistants are synced. One test booking waits for Robert.

### Accomplished

- **Booking page** repaired (#106, #107) and rebuilt in the roofing look (#109).
- **Practice calendar** for Mike (#109). He can no longer reach Robert's real calendar.
- **Mike's instructions** rewritten in English and Spanish (#109, #110).
- **`/roofing`**: an accurate office note, six scenarios, free-trial and founder sections, and a new sample
  call in which Mike books the visit (#109, #111).
- **Page counter** (`page_events`) and **private prospect links** (`/demo/<code>`) (#109, #110).
- **Feature team** of 12 review-only specialists (#108). Reviews ran on Fable.

### Checked on the live site

- Ten text conversations with Mike, then four voice calls: two English and one Spanish on `/roofing`, and one
  on a private link. Each note matched what was said. The events were counted.
- Robert's calendar, 2026-12-31 to 2027-01-15, holds nothing from these calls. Lead alerts arrived with the
  address.

### Decisions Made

- No price on `/roofing` yet. More industry pages wait until this one brings in conversations.
- The sample is now one real call with both sides as recorded. David is still disclosed as a computer voice.

### Lessons Learned

- **Vapi adds its own filler when a tool has no start message.** An empty `request-start` message silences it.
- **Vapi fills in `{{...}}` and `{% if %}` in a prompt at the start of a call.** Tested in a separate chat
  before the live assistant was changed.
- **The private key cannot start a web call (401).** Use `POST /call` with the `vapi.websocket` transport.
- **Test notes email Robert.** Six made-up callers reached his inbox that night.

### Rolling back

Restore Mike's old instructions first, then the old image. New Mike on old code could book the real calendar.
The restore script is in Robert's `.claude/plans/mike-backup-2026-12-31/`. The scripts and voice clips for
live test calls are in `.claude/plans/mike-live-call-tools/`.

### Immediate Next Steps

1. Finish the test booking (revenue: this is the page that turns a roofer into a conversation).
2. Try one call from an iPhone.
3. Make private links for the first few real roofers and start the conversations.

## Session: 2026-12-31, evening (roofing page redesigned and live, lessons written down)

**Outcome:** The redesigned `/roofing` is live (#103, `ce31d2c`) and passed one real call. Nothing is in flight.

### Accomplished

- `/roofing` rebuilt from Robert's concept images. The office note fills in as the sample call plays, and a
  live call ends with the note Mike really wrote.
- One real call checked from browser to inbox. Details are in the release note under Open Items.

### Decisions Made

- David keeps the "Daniel" voice: the sample is a stored MP3, so a retired voice cannot break it (Robert).
- The team of 12 review-only specialists waits for the next big piece of work (Robert). The brief is saved in
  Claude's private memory for this repo.
- The homepage rebrand belongs in the main website's repo. The booking page concept is separate work.

### Lessons Learned

- **Estimate call cost from minutes.** 142 seconds cost $0.25, about 11 cents a minute. The estimate given to
  Robert was 5 cents, taken from calls of a few seconds.
- **A simulated voice service proves the page, not the conversation.** Every simulated case passed; the
  real call is what exposed Mike's remark about the damage.
- **Listen to what the assistant claims, not only what it files.** The note was correct while the speech was not.
- **The public Vapi key works only on `https://voice.cushlabs.ai`.** A live call cannot be tested from
  localhost. Load the live page in headless Chromium and replace `getUserMedia` with recorded clips.
- **Tests that read page source break when code moves to another file.** Update them in the same commit.
- **Images are cached for a year.** A changed image needs a new filename.
- **Use only the two real mailboxes in tests.** Plus-addresses bounce.
- **An "ok" from a form is not delivery.** Save first, email second, and report a refused email.

### Immediate Next Steps

Ordered by "don't break what is being shown to people", then closeness to revenue.

- [ ] Stop Mike judging roof damage. Waiting for Robert's yes: it changes a live assistant and needs a paid call.
- [ ] Try `/roofing` on an iPhone.
- [ ] Name a first roofing client.

### Technical Debt

- GitHub lists 2 dependency advisories here (1 moderate, 1 low). Not opened this session.

---

## Session: 2026-12-31 (Phase 1 and the roofing page released)

**Outcome:** The client foundation and `/roofing` are live. No client is switched on.

### Accomplished

- #98 deployed as `355b855`, then #99 as `8b3db79`. Both healthy, `recover.js` printed `0 open.` after each.
- One live call to Clara booked, moved and cancelled a visit. The calendar showed 1, 1, then 0 events, so
  Google accepts our event IDs. A lead from the same call was saved in Neon and its email arrived.
- One short call on each of `/medspa`, `/nyc-coaching`, `/trades` and `/roofing` connected and ended cleanly.
- The sample call's homeowner was re-recorded with Cartesia's "Daniel". Mike's side was not altered.
- Formspree replaced by Resend for call alerts and the contact page (#101). The old contact endpoint saved
  messages without emailing anyone and answered "ok" even when saving failed.
- Vapi cost for the day: $0.56, the voice recording included.

### Decisions Made

- Voice price for now: $349 a month (Robert). The voice pages now follow the official Ultra terms.
- Robert wants alerts sent the way ny-eng sends them. It moved from Formspree to Resend on 2026-12-30:
  save first, email second, report a refused email to Sentry.

### Immediate Next Steps

- [x] Put Robert's photo on `/roofing` in place of the drawing (#103).

### Notes

- Only info@cushlabs.ai and robert@cushlabs.ai receive mail. The test booking used a "+" address and bounced.
- Not checked: Safari and iPhone, and a call through a phone number.

## Session: 2026-12-30, night (voice library upgrade live, client foundation built on a branch)

**Outcome:** The web demos run on a supported voice library. The code that lets separate businesses use
the agent is written and tested offline on `feat/client-foundation`. It is not merged or deployed.

### Accomplished

- Vapi web library 2.5.2 to 3.1.1, deployed and checked with a real call on each page (#96).
- Per-business settings, a permanent record of requests and calls, automatic recovery, separate
  booking limits and minute counts. Two fictional businesses tested through the real webhook.
- A fresh reviewer found nine defects the tests had missed. All fixed, eight with a new test. The
  ninth stops Sentry from storing webhook bodies and was checked by the reviewer's probe.

- An independent review of pull request 98 found three more: a client booking could be cancelled with no
  record of it, recovery could stop while a recent request was still open, and an email alone was enough
  to promise a callback. All reproduced as failing tests first, then fixed. Two related gaps fixed with
  them: a cancel interrupted halfway forgot which event it was removing, and more than 200 open
  requests stalled.

### Decisions Made

- No named client yet. Target: Atlanta roofers, phone overflow first (Robert).
- Recommended, not decided: one Vapi account for demos and one for all clients
  (`docs/VAPI-ACCOUNTS.md`).
- Client settings live in the database because this repository is public.
- Client alerts use Formspree, one form per client (Robert).

### Immediate Next Steps

- [ ] Final independent review of the pull request, then Robert's yes to deploy. Steps, checks, cost and
      rollback are in `docs/RELEASE-PHASE-1.md`.
- [ ] After deploying: one real demo booking, changed and cancelled. Events are now created with an ID
      we choose, and only Google can confirm it accepts that.
- [ ] Read the Formspree plan's monthly limit before the first client. The free plan is 50 for the whole
      account, and past the limit messages are stored but not emailed.

### Technical Debt

- The ledger ran on an in-memory Postgres in tests, not on Neon.
- Sentry's build tool carries a moderate `glob` advisory (GHSA-ph72-6qx5-m2gq). Not part of this work.

## Session: 2026-12-30, evening (demo booking made to work, typed email box, client delivery written down)

**Outcome:** Clara books, changes and cancels real calendar events on the live demo, and a web caller
can type their email. PRs #87 to #89, #91 to #94, all deployed.

### Accomplished

- Google Calendar calls time out; a reply with no event ID is not a booking.
- Every web assistant has booking tools and founder facts. The repo is the source of truth
  (`services/web-assistants.js`, written to Vapi by `scripts/sync-assistants.js`).
- A second booking in the same call replaces the first; `cancel_booking` removes only that one.
- Failed bookings and leads are emailed to Robert. Limits: 1 per call, 2 per email a day, 10 a day.
- Email box during web calls, verified on a live call. Invite, accept and cancel verified with Yahoo.
- `docs/CLIENT-DELIVERY.md`: website button and phone forwarding, calendar plan.

### Decisions Made

- Phone and website are one product; phone clients get busy/no-answer forwarding, built when a
  first client is named.
- Calendar events are created before the old one is deleted, so a failure never leaves neither.

### Immediate Next Steps

- [x] Upgrade the Vapi web SDK (don't break what is being shown to people: top of the ladder).
- [ ] Robert: book by voice once using the email box, before 2027-01-11.
- [ ] Name a first client, their booking system, website or phone, and carrier.

### Technical Debt

- Which booking belongs to a live call is held in memory; a restart mid-call loses it.

### Testing notes

- A live web call can be driven headless: Chromium fake microphone, then `vapi.send` add-message
  with role `user`. Mid-call `system` messages were ignored by the assistant.
- Two workflows start on merge; wait for "Build & push image" by name before deploying.

---

## Session: 2026-12-30 (Vapi key replaced, example template completed, calendar plan for paying clients)

**Outcome:** the server can talk to Vapi again and the plan for client calendars is written down.
The next session starts the digital receptionist product from the two Open Items above.

### Accomplished

- **New Vapi private key installed** from the clipboard into the local env file and the box env
  file, both names. Checked from inside the recreated container: three Vapi endpoints return 200.
- **The example env template lists every name the code reads (#86).** Robert edited the file; an
  agent permission rule denies edits to it.
- **All ten Vapi assistants read (#85).** Found six with no tools. A parallel session fixed that in #89.

### Decisions Made

- **Two calendar adapters at most, built on demand.** Per-client settings and Google by calendar
  sharing come first. Buying a unified calendar API (Nylas class) waits for a client on something
  other than Google or Microsoft. Vapi's built-in calendar tools are ruled out: they bypass the
  server's booking checks. Vendor prices were read from third-party pages and not confirmed.
- **Build starts when a first client is named,** or earlier for a demo on a prospect's own calendar.

### Immediate Next Steps

- [ ] Test calls on the live demos (first Open Item). On top by revenue proximity: a prospect who
      hears a booking that did not happen is a lost sale.
- [ ] Robert names the first client and what they book in: Google Calendar, Outlook or a booking
      app. Then build steps 1 to 3 of the calendar plan as one PR.

### Technical Debt

- #87, #88 and #89 were merged by a parallel session with no entry in this log.

### Open Questions / Blockers

- Whether Google Workspace admins limit outside calendar sharing to free/busy only. Not checked.

---

## Session: 2026-12-29 (debt sweep: both advisories closed, five Dependabot PRs cleared, deployed)

**Outcome:** production runs commit `eb114ac`. No open Dependabot alerts or PRs. One new problem
found: Vapi rejected the private key. Fixed 2026-12-30 (see Open Items).

### Accomplished

- **Both security advisories closed (#72).** `body-parser` 2.3.0 → 2.4.0 (high) and `qs` 6.16.0 →
  6.17.1 (medium), with Express 5.3.0. `pnpm audit` reports nothing.
- **Ten-day-old unpushed commit published (#82).** Real screenshots on the portfolio page and
  unmeasured claims removed from six pages, English and Spanish. It had sat on a local branch
  since 2026-12-19.
- **Grouped major bumps (#83):** `@sentry/node` 11, `dotenv` 18, `googleapis` 188,
  `docker/build-push-action` v7. Replaced four Dependabot PRs with one build.
- **One deploy for all of it plus the booking fix (#81),** with `deploy-service.sh`. Checked live:
  `/healthz` and every page 200, the seven new screenshots 200, unsigned webhook POST 401,
  uid 1000, and a real Google Calendar availability read from inside the container returning
  open times on New York's clock with the `-05:00` offset.
- **`docs/DEPLOYMENT.md` rewritten** for Hetzner; Render text removed.
- **Sentry project platform** changed from `javascript-nextjs` to `node-express`.

### Decisions Made

- **`googleapis` stops at 188, not 191.** 188 is what Dependabot proposed and CI had already run.
- **Rollback image recorded before the deploy:** `sha256:ef7617caed81…`, built 2026-12-10 from
  `72efe39`. It is still on the box.

### Not logged at the time

Work between 2026-10-26 and this entry has no session entry. From git history: AGENTS.md adopted
(2026-10-28), Vapi key rotation recorded (2026-12-04), gitleaks hook and CI check (#77), outbound
appointment-setter with pre-dial gate (#78), interruption and farewell fix (#79), PORTFOLIO.md
claims (#80).

---

## Session: 2026-12-29 (safe booking: time zones, double bookings, false confirmations)

**Outcome:** pull request opened, not merged or deployed. First step of getting this service ready to
take a paying customer's calls.

### Accomplished

- **Times are now offered on the caller's clock.** They were generated in Guadalajara time and read
  out unlabelled, so a New York caller offered "9:00 AM" was being given 9:00 AM Guadalajara time.
- **A taken slot is refused.** Booking never checked the calendar; two callers could get the same time.
- **No false confirmations.** With Google credentials missing, booking returned success with no event
  (reported in operating-system `PROGRESS.md`, 2026-12-26). When Google failed, availability returned
  invented open hours. Both now throw, and the agent tells the caller nothing is booked.
- 12 tests in `test/calendar.test.js`; the full suite passes (132).

### Decisions Made

- **`date_time` must carry a numeric UTC offset.** Without one the agent is asked to resend it, never
  guessed at. "Z" is refused because models append it to local times.
- **Bookings are serialised in process.** Enough for one container; a second instance needs a shared lock.
- **No calendar credentials means no booking**, including on a local machine.

### Immediate Next Steps

- [ ] After deploying: one English and one Spanish demo call that books, checked on the calendar. The
      tests use a fake Google and do not exercise the live assistants' prompts.

---

## Session: 2026-10-26 (container runs as non-root, Sentry finally live in production)

**Outcome:** PR #69 merged and deployed. The production container now runs as uid 1000 instead
of root, the image no longer ships `.git`, and Sentry receives production errors for the first
time.

### Accomplished

- **`USER node` in the Dockerfile (#69).** The image's built-in unprivileged user. No `chown`
  was needed because the app writes nothing to disk (Neon and Upstash are remote, `public/` is
  read-only), so the image size did not grow; it shrank 658 → 649 MB once `.dockerignore` stopped
  copying `.git`, `.github`, `docs` and `test` into it.
- **Proved it before editing.** The then-current production image was run on the box with
  `--user 1000:1000` on a spare localhost port against the real env file: process `uid=1000`,
  `/healthz` 200, index and CSS 200, Neon tables initialized, unsigned webhook POST 401.
- **Deployed with `cushlabs-prod-server/scripts/deploy-service.sh voice-agent`** (auto-rollback if
  the healthcheck fails within 90 s). Live container verified: `uid=1000(node)`, healthy,
  https://voice.cushlabs.ai/healthz 200.
- **Sentry in production.** The container had been logging `Missing recommended vars: SENTRY_DSN`
  on every start. The DSN of the existing Sentry project `cushlabs-ai-voice-agent` and
  `NODE_ENV=production` are now in the box's env file (so events are tagged `production`, not
  `development`). The project's single issue alert ("high priority issues", 30-minute cadence,
  email) is filtered to `environment:production`; a local run can never page.
- **Docs corrected:** `CLAUDE.md` and `README.md` said Node 20; the Dockerfile has used Node 22.

### Decisions Made

- **No `ignoreErrors` list in `Sentry.init` yet.** The project has had zero issues in 90 days and
  the Express handler only reports 5xx. Add filters when a real noisy issue appears, not before.
- **`REDIS_URL` stays in the env file.** `services/env.js` lists it as REQUIRED and the process
  exits without it, although nothing reads its value (sessions use Upstash REST). The clean fix is
  to drop it from `REQUIRED` here, then remove it from the box; the prod-server log previously
  said to delete it from the env file first, which would have taken the service down.

### Immediate Next Steps

- [x] Drop `REDIS_URL` from `REQUIRED` in `services/env.js` — done 2026-10-26 (chore/drop-redis-url):
      REQUIRED no longer lists it, the two Upstash REST vars are RECOMMENDED, and the stale
      "Redis 7 container" wording in CLAUDE.md, README and `.env.example` now describes Upstash.
      The `REDIS_URL` line comes out of the box env file right after this image deploys.
- [x] Sentry project platform is still `javascript-nextjs`; set it to `node-express` so the SDK
      hints match (cosmetic). Done 2026-12-29.

---

## Session: 2026-10-17 (Grok Voice 3.0 evaluated — declined, stay on Vapi)

**Outcome:** no code, config, or deployment change. Decision recorded so it is not re-researched.

- **Reviewed xAI's Grok Voice 3.0 announcement** ($0.08/min speech-to-speech, 2026-10-14) against
  the current Vapi pipeline (Deepgram → Claude Sonnet / Groq → Cartesia, tools via `/api/webhook`).
- **Key finding: Vapi cannot run it.** Vapi lists xAI only as an LLM, STT, or TTS provider; its
  only speech-to-speech option is OpenAI Realtime (checked https://docs.vapi.ai/openai-realtime and
  https://vapi.ai/partnerships/directory/partner/xai). Trying Grok Voice means a separate build:
  a WebSocket client, a short-lived browser auth endpoint, the 8 tools re-wired, and our own
  call-duration limits.
- **What a swap would lose:** Claude Sonnet as the brain, the hand-picked Mexican Cartesia voices
  for the Spanish assistants, and Vapi's per-assistant max-duration / silence-timeout settings.
- **Benchmark caveats:** time to first audio regressed 0.70s → 0.81s vs Grok Voice 2.0; #2 on
  τ-Voice behind GPT-Live-1; Starlink/Tesla figures come from sister companies; Spanish / Mexican
  accent support not confirmed in xAI docs.
- **Decision (Robert):** no test, no change. Lifetime Vapi spend is $0.21, so per-minute savings
  are irrelevant, and the upside was not certain enough to justify the build.
- **Revisit only if:** Vapi adds Grok Voice as a native realtime provider, Mexican Spanish is
  proven, or call volume makes per-minute cost matter.

**Immediate next steps:** none from this session. Open Items register unchanged.

---

## Session: 2026-08-08 (Closeout — repo purpose doc, and the accomplishments record)

Continuation of the 2026-08-07 session past midnight; the substantive work is in that entry.

### Accomplished

- **`docs/REPO_PURPOSE.md` added (#54).** This was the last CushLabs repo without one. Written
  as its own map of the conversational surfaces from the voice end, following the
  `cushlabs-whatsapp` precedent — explicitly **not** a clone of the Messenger family's shared
  table, and the file says so, because "update all three" applies only inside that family.
  The section that earns its place is _"The constraint that makes this repo different"_: this
  is the only CushLabs surface billing per second of audio to an anonymous visitor, and because
  the Vapi Web SDK requires a browser-side key in the page, server-side rate limiting cannot
  protect that path. Previously that was only discoverable as a comment in `server.js`.
- **Also recorded the strict split with `cushlabs-prod-server`** — app code here,
  `docker-compose.yml` and `Caddyfile` there, six co-tenant services on the same box — so a
  compose change never lands in a voice-agent PR and takes the other five services with it.
- **Three accomplishments logged** (`a-163` infrastructure, `a-164` portfolio, `a-165`
  infrastructure) plus a correction appended to `a-155`, whose title claimed every repo had a
  purpose doc before this one existed.

### Decisions Made

- **One inference in REPO_PURPOSE.md is labelled as an inference.** The white-glove-not-self-serve
  boundary was decided for the Messenger product, not here, so it reads as a reason to ask before
  building ops UI rather than as settled law. Inventing a decision that was never made is how
  these documents start drifting.

### Technical Debt

- **`operating-system/strategy/accomplished.json` is written concurrently by parallel sessions.**
  Mid-task it grew 156 → 162 items when another session committed `bf0db24`, invalidating IDs read
  minutes earlier. Caught by a guard rather than by luck. Not this repo's file, so not on this
  register — but the next thing writing to it should derive IDs at write time, not from an
  earlier read.

### Open Questions / Blockers

- None.

---

## Session: 2026-08-07 (Vapi's cost controls are mostly imaginary, and the shutoff left a public leak)

### Accomplished

- **Turned off the last unbounded spend path.** Auto reload was ON ($10 at a $5 threshold) with
  nothing behind it. Robert switched it off; the credit balance (~$9.79) is now the ceiling.
- **Found that two of the four cost controls this repo documented do not exist** (#51). Vapi has
  no spending limit, no monthly budget, and concurrency cannot be lowered below 10 — verified
  against vendor docs, not assumed. Both were written here on 2026-07-25 from guesswork.
- **Closed a live leak on a public page** (#52). `public/realestate.html` renders the server's
  `error` verbatim, so pressing "Call Now" on the portfolio demo returned
  _"Missing VAPI_API_PRIVATE_KEY, VAPI_PHONE_NUMBER_ID, or VAPI_ASSISTANT_ID_REALESTATE"_ to any
  visitor. The 503 body is now generic, details go to `console.warn`, `/api/config` exposes an
  `outboundEnabled` boolean, and the dial form disables itself up front with a bilingual note.
- **Corrected the PORTFOLIO.md outbound claim** to say built-and-working-but-switched-off, rather
  than implying a live capability behind a disabled button.

### Decisions Made

- **The auto-reload question has one input, written down to stop it oscillating:** a paying client
  whose live call must not drop. No client → OFF. This had read as contradictory advice for two
  weeks only because the docs offered a third option, "ON plus a Spending Limit," that was never real.
- **Marked the fictional controls as unavailable rather than deleting them**, so the same steps do
  not get re-derived in six weeks.

### Technical Debt

- `docs/DEPLOYMENT.md` — last Render artifact. Labelled with a banner, so not silently wrong.

### Open Questions / Blockers

- None. The auto-reload close is owner-confirmed rather than tool-verified; Vapi has no billing API.

---

## Session: 2026-08-06 (Backlog closeout — 7 Dependabot PRs, all 7 advisories, and the falsy-zero bug)

### Accomplished

- **All 7 Dependabot PRs closed; zero PRs now open.** Batched into #47 (npm) and #48 (actions)
  rather than merged in sequence, which would have meant four lockfile rebase cycles.
- **All 7 security advisories cleared** — 3 high, 3 moderate, 1 low. `brace-expansion` (3 high)
  left the tree entirely with googleapis 174; `@opentelemetry/core` came along with the Sentry
  bump; `qs` → 6.15.3 and `body-parser` → 2.3.0 needed no override, because Express 5.2.1's
  ranges already permitted the patched versions and the lockfile was simply stale.
- **Fixed the `|| 50` falsy-zero bug (#49)** and closed its register item against the stated bar —
  deployed and probed in the running container, not just green in CI. See the closed-items note.
- **Deleted `keep-alive.yml`** — pinged every 14 min to stop a Render cold start on a platform
  this service left on 2026-07-25. ~103 no-op runs/day, and it swallowed failures with `|| echo`
  so it was never monitoring either.
- **Corrected the public README**, which still advertised Render hosting and a self-ping
  keep-alive that does not exist in `server.js` (`RENDER_EXTERNAL_URL` appears nowhere in code).

### Decisions Made

- **Superseded rather than merged the Dependabot PRs:** #29 would not even have fixed its own
  advisory — it proposed brace-expansion 5.0.6 where the high alerts require 5.0.9. #24 was
  obsolete outright; `redis` left the project in `eb8ee69`.
- **No pnpm override for `qs`/`body-parser`:** pinning against Express's own resolution for a
  staleness problem would be debt, not a fix.

### Technical Debt

- `docs/DEPLOYMENT.md` still describes the Render deployment in its body. It carries a historical
  banner, so it is labelled rather than misleading — lower priority than the README was.

### Open Questions / Blockers

- Vapi auto-recharge — still the one control that cannot be read from here. Dashboard-only.

---

## Session: 2026-08-06 (Spend audit — answering "is something wasting my money" from the API, not from reasoning)

### Accomplished

- **Answered the spend question with evidence: nothing was ever spending.** `GET /call?limit=100`
  returned exactly **1 call in the account's entire history** — a `webCall` on 2026-07-28, 148s,
  **$0.2066**, `customer-ended-call`. **Zero outbound phone calls have ever been placed.** Lifetime
  spend on the account is twenty-one cents.
- **Confirmed nothing is scheduled.** VPS crontab holds one line (weekly `docker image prune`);
  systemd timers are OS housekeeping plus two `marketsignal-*` units belonging to a different app.
  Nothing touches the voice agent. No Claude-side crons or routines either.
- **Re-confirmed outbound is off:** `VAPI_PHONE_NUMBER_ID` — 0 active, 1 commented out.
- **Put a number on the one live spend path.** All 9 assistants carry `maxDurationSeconds: 600`,
  so the public-key web-call path — which `server.js:129-134` correctly notes the per-IP limiter
  cannot protect, since the browser key is public by design — is bounded at ~$0.84 per call.

### Decisions Made

- **PR #45 left unmerged:** GitHub platform incident, not a review concern. Moved to Open Items.
- **`|| 50` still not fixed:** unchanged from this morning's reasoning — outbound is off by a
  stronger mechanism, so it stays a latent trap, tracked, not bundled into a spend shutoff.

### Immediate Next Steps

- [ ] Merge PR #45 once GitHub merges are available again.
- [ ] Read Vapi → Settings → Billing for auto-recharge + Spending Limit. Last unverified control.
- [ ] Fix `server.js:257` `|| 50`, cover the zero case, deploy, re-probe on the box.

### Technical Debt

- Aggregate spend on the public demo key is bounded per-call but not in total. Per-call is verified;
  the org-level ceiling is not, and there is no Vapi API for it.

### Open Questions / Blockers

- Vapi auto-recharge state — dashboard-only, unreadable from here.

---

## Session: 2026-08-06 (Outbound PSTN calling turned off — and the documented way to do it turned out to be a no-op)

### Accomplished

- **Outbound billed calling is off, verified against the live system.** Robert's
  decision; the question had been open since PR #41 in July, which capped outbound
  but never settled whether it should exist.
- **Caught that the approved method would not have worked.** The plan of record — in
  `ny-eng/docs/HANDOFF.md` and echoed in `docs/COST-CONTROLS.md` — was
  `OUTBOUND_CALLS_PER_DAY=0`. `server.js:257` is
  `Number(process.env.OUTBOUND_CALLS_PER_DAY) || 50`, and `0` is falsy, so zero
  resolves back to **50**. Following the documented procedure would have produced a
  confident "outbound is disabled" report with outbound still running at its
  original rate.
- **Used the kill switch already in the code instead.** `server.js:272` returns 503
  _"Outbound calling is not configured"_ if `VAPI_API_PRIVATE_KEY`,
  `VAPI_PHONE_NUMBER_ID`, or `VAPI_ASSISTANT_ID_REALESTATE` is missing — before any
  Vapi/Twilio request is made. `VAPI_PHONE_NUMBER_ID` is read in exactly **one**
  runtime place (`server.js:269`, inside that handler), so commenting it out in
  `.env.voice-agent` disables outbound and nothing else. The other two are shared:
  `VAPI_API_PRIVATE_KEY` is used across the service, and
  `VAPI_ASSISTANT_ID_REALESTATE` also feeds the `assistants` map at `server.js:115`
  — blanking that one would have made `/api/config?service=realestate` silently fall
  through to the CushLabs assistant (`server.js:142`) rather than fail, which is
  worse than a visible error.
- **Verified end to end, before and after, on the real endpoint.** Probed
  `POST /api/outbound-call` with a deliberately invalid number (`+1000`) so no call
  could be placed in either state — the env check at `:272` runs before phone
  validation at `:280`, so the two states are distinguishable at zero cost:

  |        | Response                                                                     |
  | ------ | ---------------------------------------------------------------------------- |
  | Before | `HTTP 400` — _"Invalid phone number"_, i.e. env check **passed**, route live |
  | After  | `HTTP 503` — _"Outbound calling is not configured"_                          |

  All five browser voice demos re-checked after the restart: `realestate`,
  `cushlabs`, `coaching`, `medspa`, `trades` each return `200` with `assistantId`
  and `publicKey` present. All six compose services healthy.

### Decisions Made

- **Commented the line out rather than deleting it**, with a marker comment above,
  so the value never left the box and re-enabling is removing one `#`.
- **Did not fix the `|| 50` falsy-zero bug in the same change.** Outbound is already
  off by a stronger mechanism, so the bug is now latent; fixing it means a code
  change plus an image rebuild and manual pull, and bundling that with a spend
  shutoff would have made it impossible to tell which change did what. Tracked in
  Open Items.

### Files Touched

- `.env.voice-agent` **on the box** (not in the repo) — `VAPI_PHONE_NUMBER_ID`
  commented out. Timestamped backup written alongside it before the edit.
- `/home/deploy/toggle_outbound.py` on the box — idempotent
  `check` / `disable` / `enable` helper. Reports counts and filenames only; never
  reads or prints a value. **`enable` is the one-command rollback.**
- `docs/COST-CONTROLS.md` — corrected the tuning section.

### Lessons

- **The `||` default is a footgun for any numeric env var whose meaningful value is
  zero**, which is every cap, ceiling, limit, and timeout. `server.js:257` was the
  only instance in this repo; worth grepping for on sight elsewhere.
- **A documented procedure nobody has executed is a hypothesis.** This one had been
  written down twice, in two repos, and carried forward through three sessions
  without once being run.

## Session: 2026-07-07

### Accomplished

- Fixed the voice widget (was fully broken in prod) across 3 CSP PRs: #34 allow Daily.co domains, #35 add media/TURN relays (`*.pluot.blue` + broad `wss:`), #36 add `'unsafe-eval'` — the actual fix. Daily eval()s its call-machine bundle; the real error was hidden behind a generic `daily-error` and only surfaced by reproducing headless with Playwright (`server.js` CSP block).
- Pinned Vapi web SDK `@latest` → `2.5.2` on all 4 widget pages (#37).
- Shipped Mexican Spanish (es-MX) voice tied to the site language switcher (#38): created 4 es-MX Vapi assistants (Clara/Mike/Sophia/James) with Mexican Cartesia voices + Deepgram `nova-2/es` + es-MX prompts; `/api/config?lang=es` returns `*_ES` assistant with English fallback; widget pages re-resolve assistant at click time from `localStorage['cushlabs-lang']`. New tooling: `scripts/create-spanish-assistants.js`. 32 tests pass.
- Verified end-to-end headless: EN and ES both connect clean; ES path requests `lang=es` and loads the Spanish assistant.
- Fixed a 24h HTML cache bug (#39): `express.static` sent `Cache-Control: max-age=86400` on unhashed HTML, so returning visitors ran stale code for a day — this is why the Spanish voice looked broken live (cached HTML called `/api/config` without `&lang`). HTML/CSS/JS now `no-cache` (ETag revalidate); images/fonts stay immutable.
- Fixed premature Spanish call termination (#40): es-MX `endCallPhrases` contained courtesy phrases ("muchas gracias", "que tenga buen día") — these fire when the assistant says them, and Clara opens turns with "muchas gracias", so calls ended at 22–36s (diagnosed via Vapi call logs + transcripts). Now only true farewells (adiós/hasta luego/hasta pronto), patched live on all 4 es-MX assistants + tooling constant. Also: widget error handlers now treat the benign "Meeting has ended"/ejected Daily error as a normal end (no more "Something went wrong" on a clean hangup).

### Decisions Made

- Separate es-MX assistants over one bilingual auto-detect assistant: brand standard requires guaranteed Mexican voice + es-MX prompt.
- `'unsafe-eval'` accepted in CSP: Daily's documented requirement (Vapi doesn't expose `avoidEval`); acceptable for a public demo page.
- Deepgram `nova-2` (not `nova-3`) for Spanish STT — proven es support.

### Immediate Next Steps

- [ ] Robert to place a live Spanish call (real mic) on https://voice.cushlabs.ai/ to confirm a full multi-turn conversation now holds (post-endCallPhrases fix) + accent quality.
- [ ] Consider enabling the language switcher on medspa/nyc-coaching pages (assistants + wiring already Spanish-ready; nav.js `i18nPages` currently excludes them).

### Technical Debt

- realestate/David (outbound-only) has no Spanish variant — out of scope for web widget, revisit if outbound Spanish is needed.
- Daily 0.85.0 "nearing end of support" console notice is Vapi-owned (bundles `@daily-co/daily-js ^0.85.0`); clears when Vapi bumps upstream.
- Testing gap: headless Playwright verify uses a fresh (cacheless) context, so it passed while real returning browsers served stale cached HTML. Post-deploy checks should assert `Cache-Control` headers, not just a clean fresh-context load.

### Open Questions / Blockers

- None.
