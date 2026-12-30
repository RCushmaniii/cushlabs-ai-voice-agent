# Deployment & Infrastructure

Rewritten 2026-12-29. The Render deployment this file used to describe ended in March 2026 and
its text has been removed. Git history keeps it: `git log -- docs/DEPLOYMENT.md`.

**Verify against the box, never against this file.** Every fact below was read from the running
system on 2026-12-29, and the commands to re-read it are included.

## Where it runs

- **Live URL:** https://voice.cushlabs.ai
- **Host:** Hetzner VPS `cushlabs-prod-01` (`178.156.192.117`), shared with other CushLabs services
- **Orchestration:** `~/apps/cushlabs-prod-server/docker-compose.yml` on the box. The repo
  `cushlabs-prod-server` is the single source of truth for the stack.
- **Container:** `voice-agent`, Node 22 Alpine, runs as the unprivileged `node` user (uid 1000),
  listens on port 3000 bound to `127.0.0.1`
- **TLS and routing:** Caddy on the box, certificates from Let's Encrypt
- **The box holds no checkout of this repo.** It runs the prebuilt image only, and never builds.

## How a change reaches production

1. A pull request is squash-merged to `main`.
2. `.github/workflows/build-image.yml` builds the image and pushes
   `ghcr.io/rcushmaniii/cushlabs-ai-voice-agent:latest`, plus a tag for the full commit SHA.
   Commits that only touch `docs/`, any `.md` file or `LICENSE` do not build.
3. Deployment is manual. The box does not pull on its own. Wait for the build to finish, then:

```bash
ssh deploy@178.156.192.117 'cd ~/apps/cushlabs-prod-server && git pull && bash scripts/deploy-service.sh voice-agent'
```

`deploy-service.sh` records the running image, pulls the new one, recreates the container and
waits up to 90 seconds for the healthcheck. If the container does not report healthy it puts the
old image back. On success it prints the exact command that rolls back to the previous image.

A change to environment variables only needs the container recreated, which the same script does.

## Check what is running

```bash
ssh deploy@178.156.192.117 'docker inspect voice-agent --format "{{.State.Health.Status}} {{index .Config.Labels \"org.opencontainers.image.revision\"}}"'
```

The second value is the commit SHA the running image was built from.

```bash
ssh deploy@178.156.192.117 'docker logs --tail 50 voice-agent'
```

## Environment variables

They live in one env file on the box, next to the compose file:
`~/apps/cushlabs-prod-server/.env.voice-agent`. Nothing is stored in a hosting dashboard.
`.env.example` in this repo is a starting point, not the full list: on 2026-12-29 it did not
include the four Google Calendar names or `SENTRY_DSN`.

`services/env.js` checks them at startup:

| Group       | Names                                                                                                                                                                        | If missing                                                      |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Required    | `VAPI_API_PUBLIC_KEY`, `VAPI_API_PRIVATE_KEY`, `VAPI_ASSISTANT_ID_CUSHLABS`, `DATABASE_URL`                                                                                  | The process exits                                               |
| Recommended | `SENTRY_DSN`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `CALENDAR_ID`, `VAPI_WEBHOOK_SECRET` | A warning is logged and the feature that needs it stops working |

The Vapi key restrictions and the reason for them are in `AGENTS.md`, under "Vapi keys".

## External services

| Service              | Role                                                             | Notes                                                                                                                             |
| -------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Vapi                 | Calls, speech, the assistants and their prompts                  | Assistants and tool definitions live in Vapi, not in this repo. Vapi posts tool calls to `https://voice.cushlabs.ai/api/webhook`. |
| Neon Postgres        | Leads, bookings, transcripts                                     | Tables are created at startup by `services/db.js`.                                                                                |
| Upstash Redis (REST) | Per-call session data with a 24 hour expiry, and the rate limits | No Redis container runs on the box.                                                                                               |
| Google Calendar      | Availability and booking                                         | If Google cannot be reached, nothing is booked and the agent says so. There is no invented fallback schedule.                     |
| Sentry               | Error reporting                                                  | Project `cushlabs-ai-voice-agent`, events tagged `production`.                                                                    |

Spend limits and what Vapi does and does not let you cap are in `docs/COST-CONTROLS.md`.

## Routes

| Route                                                          | Serves                                                              |
| -------------------------------------------------------------- | ------------------------------------------------------------------- |
| `/`                                                            | CushLabs main page                                                  |
| `/services`, `/faq`, `/portfolio`, `/contact`, `/consultation` | Site pages                                                          |
| `/nyc-coaching`, `/medspa`, `/trades`, `/realestate`           | Demo pages, one per assistant                                       |
| `/healthz`                                                     | Container healthcheck                                               |
| `/api/health`                                                  | Health check, returns JSON                                          |
| `/api/config?service=NAME`                                     | The public key and assistant ID a demo page needs                   |
| `/api/contact`                                                 | Contact form                                                        |
| `/api/outbound-call`                                           | Outbound call request from the real estate demo                     |
| `/api/webhook`                                                 | Vapi tool calls and end-of-call reports. Unsigned requests get 401. |

## What a healthy deploy looks like

Checked after the 2026-12-29 deploy of commit `eb114ac`:

- `https://voice.cushlabs.ai/healthz` returns 200
- Every page in the table above returns 200 (`/portfolio` redirects to `/portfolio/` first)
- An unsigned POST to `/api/webhook` returns 401
- The container runs as uid 1000
- A read of Google Calendar availability from inside the container returns real open times
