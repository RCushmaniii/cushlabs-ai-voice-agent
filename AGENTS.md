# CushLabs AI Voice Agent — agent instructions

## Why this matters before you change anything

Answers the phone for client businesses.

**If this breaks:** Calls go unanswered or are answered badly, in real time, out loud, to a caller who is deciding whether to buy. There is no draft stage here -- what it says is said.

Its risk class and revenue proximity are recorded in `operating-system/portfolio/repo-metadata.json`, and are read from there rather than restated here -- the same rule that governs prices, client facts and platform approvals.
<!-- capability-registry-pointer -->

## Platform approvals — read the registry, never restate it

**Canonical source:** `C:/Users/Robert Cushman/Projects/operating-system/cushlabs/capability-registry.json`

This repo does **not** record platform approval status in prose. Anything here that states whether
Meta, Google, or any other platform has approved something is a **bug** — it will drift, and it has,
four separate times in one week. Ask the registry instead:

```powershell
node "C:/Users/Robert Cushman/Projects/operating-system/scripts/validate-capability-registry.mjs"
```

**What this repo depends on:**

- No platform approval gates this repo today. It ships on the Ultra tier; if that changes, the approval is recorded centrally, not here.

**The distinction that keeps causing errors:** `status: approved` and `reachable_by: any_client` are
different facts. An approval can be granted and still unusable by a paying client. Only
`reachable_by: any_client` makes a capability sellable.

Deep-dive how-to docs in this repo stay where they are — the registry owns _state_, not procedure.

---

## Project Overview

Production AI voice agent platform for lead qualification, appointment booking, and customer conversations. Powered by Vapi (voice infrastructure), Claude (AI), and Google Calendar (scheduling). Express 5 backend with Neon Postgres for persistence and Redis for session caching.

## Tech Stack

- Node.js 22 (Alpine in Docker, runs as the unprivileged `node` user, uid 1000)
- Express 5
- Vapi — voice agent infrastructure (webhook-driven)
- Anthropic Claude — conversational AI
- Google Calendar API — appointment scheduling
- Neon Postgres — persistent storage
- Upstash Redis (REST) — session cache, 24 h TTL per call
- pnpm — package manager

## Project Structure

```
cushlabs-ai-voice-agent/
├── server.js               # Express app entry point
├── routes/
│   ├── webhook.js          # Vapi webhook handlers
│   └── events.js           # Counts page steps
├── services/
│   ├── businesses.js       # Which business a call belongs to, and its settings
│   ├── requests.js         # Booking, cancelling, leads: what the assistant may claim
│   ├── practice.js         # Mike's practice calendar for /roofing and /trades
│   ├── ledger.js           # Permanent record of requests, calls and client settings
│   ├── recovery.js         # Finishes what a call could not
│   ├── calls.js            # Accounts for finished calls and minutes
│   ├── calendar.js         # Google Calendar integration
│   ├── clock.js            # Instants to and from a zone's clock
│   ├── db.js               # Neon Postgres client
│   └── redis.js            # Upstash Redis session cache (REST)
├── data/                   # Static data files
├── scripts/                # Utility scripts
├── docs/                   # Documentation
├── Dockerfile              # Node 22 Alpine, pnpm, USER node (non-root)
├── vapi-config.json        # Vapi assistant configuration
└── package.json
```

## Development Commands

```powershell
# Install dependencies
pnpm install

# Run dev server (auto-restart on changes)
pnpm dev

# Run production
pnpm start
```

### Look at the site without real accounts

```powershell
node scripts/preview.js 3100
```

`pnpm dev` reads the local env file, which holds live credentials. The preview uses placeholders, so pages and headers work and calls, emails and bookings do not.

## Feature team

Twelve review-only specialists in `.claude/agents/`, run by the `feature-team` skill. Use them only when Robert asks for the team or names one. They check a frozen commit without being told what was built. Merging these files never changes the live site.

## Key Patterns & Conventions

- **Webhook-driven:** Vapi sends events to `/webhook` — the app processes and responds
- **Session caching:** Upstash Redis (REST) stores lead data per call with a 24 h TTL
- **External databases:** Neon Postgres is remote (connection string in env), not self-hosted
- **Stateless app layer:** App can be restarted without losing data (Redis is a cache, Postgres is persistent)

- **Every call belongs to one business or is refused.** `resolveBusiness()` decides from Vapi's IDs,
  never from what the caller says. Calendar functions require a business; do not add a default.
- **Client settings live in the database, never in this public repo.** Files go in `clients/` (ignored).
- **Mike (/roofing, /trades) never touches a real calendar.** His tools are answered by
  `services/practice.js`. The note on the page reads how those answers begin, so changing their first
  words means changing `public/js/call-note.js`; `test/practice.test.js` runs one through the other.
- **Private demo links** (`/demo/<code>`) are the roofing page with a prospect's company name; Mike answers
  as that company. Names live in the database, never here. Make, list and stop links with
  `docker exec voice-agent node scripts/prospect-demo.js add "Company" "City, State"`. Times stay Eastern.
- **Page steps are counted in `page_events`** from fixed lists in `routes/events.js`, never with
  personal details. Read them with `docker exec voice-agent node scripts/page-report.js 30`.
- **Do not make the assistant claim more than was confirmed.** Stored, alerted and booked are separate.

## Environment Variables

See `.env` on VPS at `~/apps/cushlabs-prod-server/.env.voice-agent`. Key vars include:

- Vapi API credentials
- Anthropic API key
- Google Calendar OAuth credentials
- Neon Postgres connection string
- Upstash Redis REST URL + token

### Vapi keys — rotated and locked down 2026-12-04 (read before adding an assistant or a page)

- **The public key is restricted** to origin `https://voice.cushlabs.ai`, to the 9 assistants that
  existed on 2026-12-04, and refuses transient (inline) assistants. A new assistant, or the widget
  embedded on any other origin (including localhost), gets a 403 from Vapi until it is added to the
  public key's restrictions (`PATCH https://api.vapi.ai/token/{id}` with the private key, field
  `restrictions.allowedAssistantIds` / `allowedOrigins`). Re-send the full arrays; the PATCH replaces them.
- **Why:** the original private key was hardcoded in commit `88cafb5` (2026-02-28). PR #31 removed
  it from the code in June, but this repo is public and git history kept it, so it stayed usable for
  9 months. On 2026-12-02 someone scripted 15 web calls, some with inline gpt-4o-mini assistants;
  all failed and cost $0.05. The key was rotated 2026-12-04 and the old one deleted (now returns 401).
- **Never hardcode a fallback value for a key in a script.** Removing it later does not remove it
  from history. `VAPI_API_KEY` and `VAPI_API_PRIVATE_KEY` hold the same private key.
- The `CARTESIA_API_KEY` in the env is dead (Cartesia returns 401) and nothing at runtime uses it:
  Vapi voices come from Vapi's own Cartesia account.

### Web demo assistants: the repo is the source of truth

`services/web-assistants.js` defines their tools, booking rules and founder facts. After changing it,
deploy, then run `docker exec voice-agent node scripts/sync-assistants.js` on the box. Edits made to a
prompt in the Vapi dashboard are overwritten (Clara and Mike entirely; the other demo personas only
below the `CUSHLABS SHARED RULES` marker). To roll back past the practice calendar, restore Mike's old
prompt in Vapi first, then the code: new Mike on old code could book Robert's real calendar. The outbound setter is separate: `scripts/outbound/create-assistant.js`.

## Production Deployment — Hetzner VPS

- **Hosted on:** Hetzner VPS (cushlabs-prod-01) via Docker
- **Host:** `178.156.192.117`
- **SSH:** `ssh deploy@178.156.192.117`
- **URL:** https://voice.cushlabs.ai
- **VPS path:** none — the box holds no checkout of this repo (removed 2026-10-26); it runs the GHCR image only
- **Orchestration:** `~/apps/cushlabs-prod-server/docker-compose.yml`
- **Domain:** `voice.cushlabs.ai` (HTTPS via Caddy/Let's Encrypt)
- **Internal port:** 3000 (behind Caddy reverse proxy, bound to `127.0.0.1`)
- **Redis:** Upstash (REST, external) via `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`; there is no Redis container on the box
- **Database:** Neon Postgres (external, connection string in env)
- **Health check:** `GET /healthz`

### Deploy

```bash
ssh deploy@178.156.192.117 'cd ~/apps/cushlabs-prod-server && git pull && docker compose pull voice-agent && docker compose up -d voice-agent'
```

The box never builds: CI pushes `ghcr.io/rcushmaniii/cushlabs-ai-voice-agent:latest` from main, and the compose service pulls it (verified on the box 2026-10-12, `cushlabs-prod-server/docker-compose.yml`). Wait for the main `build-image` run before deploying. Config-only changes (env vars) just need `docker compose restart voice-agent`. Roll back by re-tagging a previous image as `:latest` and running `docker compose up -d voice-agent` without pulling.

### Logs

```bash
ssh deploy@178.156.192.117 'docker logs -f voice-agent'
```

### Vitals

Add to HTML pages:

```html
<script
  src="https://vitals.cushlabs.ai/tracker.js"
  data-site="voice"
  defer
></script>
```

## Known Issues

- Redis is a cache only — if Upstash is unreachable, in-flight lead data for a call is lost but nothing persistent is affected
- Google Calendar OAuth tokens need periodic refresh
