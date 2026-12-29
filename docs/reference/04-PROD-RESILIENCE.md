# 04 — Prod Resilience

Ops runbook for keeping a wedged container from becoming a silent multi-hour outage. Written
after the `PROD-WEDGE` incident (2026-07-30). Full incident writeup + phased fix design:
`docs/PROD-RESILIENCE-BRIEF.md`.

---

## The bare-Traefik-404 signature

If prod (or stage) starts returning a `text/plain`, ~19-byte body reading exactly
`404 page not found` — **that is Traefik, not the app.** Traefik generates that response itself
when it has **no router** for the host, which happens whenever the target container has no IP on
the `hosting` network (mid-restart, mid-recreate, or crashed and not yet back up).

Diagnostic tell: the app's own Next.js 404 page is HTML, has headers, and is styled. Traefik's
bare 404 is plain text with none of that. If you see the plain-text version, look at the
container's state (`docker ps`, `docker inspect <container> --format '{{.State.Status}}
{{.State.Health.Status}}'`), not the app code.

**Do not "fix" a bare-Traefik-404 by restarting Traefik.** It's shared across ~58 containers on
the box (`docs/PROD-RESILIENCE-BRIEF.md` §3 capacity note) — a restart bounces every host it
routes for, not just the one you're debugging.

## Why `unless-stopped` alone isn't enough

Docker's `restart: unless-stopped` policy only fires on **process exit**. A container whose
process is alive but wedged — event loop dead, not serving requests, healthcheck failing — is
invisible to it. That's exactly what happened on 2026-07-30: the app wedged at 04:28 UTC, the
healthcheck failed continuously, and nothing acted on it until the process finally exited on its
own at 06:13 UTC — 1h45m later. `restart: unless-stopped` is necessary but not sufficient;
something has to translate "unhealthy" into an action.

## Autoheal — the missing link

[`willfarrell/autoheal`](https://hub.docker.com/r/willfarrell/autoheal) watches Docker's own
healthcheck status and restarts any container labeled `autoheal=true` once it's been `unhealthy`
long enough. It's the piece that was missing: the healthcheck in both compose files was already
correct, it just wasn't wired to anything that acts on it.

- Deployed once, standalone, via `docker-compose.autoheal.yml` at repo root — **not** as a service
  inside either app compose file. Prod and stage are separate compose projects; embedding autoheal
  in both would spin up two autoheal containers fighting over the same name.
- Only touches containers carrying the `autoheal=true` label — both `leads-crm` (prod) and
  `leads-crm-dev` (stage) carry it, nothing else on the shared box does.
- Mounts `/var/run/docker.sock`. That's inherent to how any container-restarting watcher works,
  not a shortcut taken here — worth knowing before treating the container as routine.

**Measured recovery time: ~2m30s** (verified on stage 2026-07-30), against the **1h45m** the real
incident ran dark. Most of that is the healthcheck itself — `interval 30s × retries 3` before it
declares the container unhealthy — with autoheal adding only ~15s on top. **To recover faster,
tighten the healthcheck, not autoheal.**

**How to reproduce the failure (two traps — both cost real time on 2026-07-30):**

- ❌ **`docker exec <container> sh -c 'kill -STOP 1'` is a silent no-op.** Linux discards signals
  sent to PID 1 *from inside its own PID namespace* unless PID 1 has a handler, and SIGSTOP can
  never have one. The process keeps serving, the healthcheck keeps passing, and it looks like
  autoheal is broken when nothing is wrong.
- ✅ **Signal from the host instead**, where that protection doesn't apply:
  ```bash
  HP=$(docker inspect leads-crm-dev --format '{{.State.Pid}}')
  kill -STOP $HP
  grep ^State /proc/$HP/status      # MUST read "T (stopped)"
  ```
- ❌ **Don't verify via `RestartCount`** — it only counts *restart-policy* restarts, and autoheal
  issues an explicit `docker restart`, which doesn't bump it. It stays `0` on a working system.
- ✅ **Verify via:** `docker logs autoheal` showing `found to be unhealthy - Restarting container
  now`, a changed `{{.State.Pid}}`, and health going `unhealthy → starting → healthy`.

See the brief §4 for the full gate.

## Detection — UptimeRobot is what's actually live (as of 2026-07-30)

**UptimeRobot is the live detection layer.** Keyword monitor on
`https://edgex.zunkireelabs.com/login`, keyword `EdgeX`, 5-minute interval, alerting
sadin@/anish@/hardik@zunkireelabs.com — **alert delivery tested end-to-end and confirmed by all
three recipients.**

**Why keyword, not a plain HTTP-up check:** the login page is client-rendered, so the string
"Sign in" never appears in the raw HTML UptimeRobot fetches — a keyword monitor looking for that
text would report DOWN permanently, from the moment it's created. `EdgeX` comes from the
server-rendered `<title>` and is present in the initial HTML response, so it actually works. This
is a trap someone will re-hit if the monitor is ever recreated — write the keyword down, don't
re-derive it.

**Why an external SaaS over `scripts/uptime-watchdog.sh` (our own script):** the watchdog sends
alerts via **Resend — our own infrastructure**. If Resend is down, the API key rotates, or the
sender domain de-verifies, the watchdog's alert fails silently, at exactly the moment a monitor of
last resort most needs to still work. A monitor must not share fate with what it monitors, so a
free third-party SaaS with its own alerting path is the primary layer.

`scripts/uptime-watchdog.sh` is **available but not installed anywhere** — it is merged to the repo
and kept as an optional second layer, not currently running on any box (dev box, VPS, or otherwise).
If it's ever installed, the install path and config are in `docs/PROD-RESILIENCE-BRIEF.md` §2.4;
config is entirely env-driven (`WATCHDOG_TARGETS`, `WATCHDOG_ALERT_TO`, `WATCHDOG_ALERT_FROM`,
`RESEND_API_KEY`, `WATCHDOG_STATE_DIR`) — nothing hardcoded, and it refuses to run without an
explicit `WATCHDOG_ALERT_TO`. `WATCHDOG_ALERT_FROM` defaults to `noreply@lead-crm.zunkireelabs.com`
— the same Resend-verified domain the app itself sends from (`PLATFORM_EMAIL_ADDRESS`,
`src/lib/email/index.ts:19-20`) — since an unverified From domain gets the send rejected by Resend,
which would silently defeat the alert. See the script's header comment for the full behavior spec
(2-failure threshold, alert-once-per-outage, recovery notice, always exits 0 so cron doesn't spam).

## Memory: swap is not a safety net here

`docker-compose.prod.yml` / `docker-compose.yml` set `mem_limit` **equal to** `memswap_limit`,
which disables swap for the container. That's deliberate, not an oversight: a Node process that's
about to exceed its memory cap either gets OOM-killed immediately (loud, ~30s to recover via the
restart policy) or, if swap is available, thrashes for hours as GC repeatedly touches pages that
have been paged out (quiet, exactly what turned this incident into a 1h45m hang instead of a fast
crash). A loud short restart beats a silent long hang every time — see the brief §1.1 for the
full reasoning and the measured baselines (`memory.current` after 30 idle minutes) the current
caps are calibrated against.

`NODE_OPTIONS=--max-old-space-size=...` for the **runtime** container lives in compose,
next to `mem_limit`, not in the Dockerfile — the same image runs at two different memory caps
(prod 2 GB, stage 1 GB), so the heap ceiling can't be baked in at build time. The Dockerfile's
`NODE_OPTIONS` on the **builder** stage is a separate, correct setting for the build process
itself and is not touched by this.

## Background timers — runner health (added 2026-10, Outreach Phase 4)

The email-blast, SMS scheduled-send, scheduled-send, bulk-enroll (and, from Phase 4b, auto-send) workers are **in-process timers** started
from `src/instrumentation.ts` via `startRunnerTimer` (`src/lib/ops/runner-timer.ts`) — **not Inngest** (its shared quota
was exhausted once and silently blocked every blast). A timer that stops or wedges fails *silently*: scheduled emails
simply never go out. So every pass records a heartbeat row (`runner_heartbeats`, mig 261) and
**`GET /api/health/runners`** returns:

- `200 {"status":"ok", …}` — every runner finished a pass in the last 5 minutes (or 5 intervals), measured from the later
  of its last pass and this process's start (a fresh restart gets a grace period);
- `503 {"status":"stale", …}` — at least one runner has not; the body names which;
- `503 {"status":"error"}` — the heartbeat table can't be read.

**To get alerted, add a second UptimeRobot keyword monitor (nothing alerts until someone does this):**
URL `https://<host>/api/health/runners` · type **Keyword** · keyword `"status":"ok"` (including the quotes) · alert when
the keyword is **missing** · 5-minute interval · same contacts as the login monitor. Do it for prod and, if wanted,
stage. The route is public and returns only runner names and ages (never error text).

Detection only: nothing restarts the container on its own for this — a wedged timer needs a human (or `docker restart`).
