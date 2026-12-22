# MIDAS operations plan: server, monitoring and recovery with Claude

Status: draft, 2026-12-21. Scope: how MIDAS runs unattended on a server, how we know when it breaks, and how it recovers, with Claude helping. Paper trading only. Companion to `docs/PAPER_TRADING_PLAN.md` (the program; on branch `claude/project-thread-bql1h5` until merged) and `docs/RUNBOOK.md` (the incident entries).

## The idea in one paragraph

Recovery is layered, and Claude is the last layer, not the first. MIDAS reconnects to IBKR on its own in seconds. The operating system restarts MIDAS when it crashes. An outside heartbeat and Telegram tell Eli when either of those fails. Claude runs on the same server, reads logs and the database, follows the existing RUNBOOK entries, takes a short list of safe actions, and writes code fixes on a branch for Eli to merge. Claude takes minutes to start and think, so it never sits in the reconnect path, and it never touches orders, credentials or the paper/live setting.

## Ground rules

- Paper only. Nothing here applies to a live account.
- Claude never places, changes or cancels orders, never flattens, never edits IBKR credentials, the IBC/Gateway config, `MIDAS_NO_TRADE`, the account list or the paper/live mode. These are enforced by unix permissions on the server, not only by instructions.
- Claude may: read logs, the database and `/health`; restart services; run diagnostics and reconciliation reports; raise a MIDAS halt (stop new entries, the safe direction); write code on `claude/*` branches and push them.
- Eli approves every merge to `main`. Branch protection on `main` makes that a rule GitHub enforces.
- Every action Claude takes is written to an incident note with the time, the command and the result.
- Keep it small. Each phase below is useful on its own. Stop at the phase that is good enough.

## How recovery is layered

| Layer | Handles | Speed | Already in MIDAS? |
|---|---|---|---|
| 1. MIDAS self-heals | IBKR disconnects, Gateway daily restart, farm drops | seconds | `ConnectionSupervisor` retries forever with backoff and walks fallback client IDs. Restart-window and 2FA handlers exist but are stubs (`src/scheduler/handlers/connection.js`). |
| 2. Process supervision | MIDAS or Gateway crashes, server reboot | ~10 s | `deploy/midas.service` has `Restart=on-failure` and a crash-loop limit (5 restarts in 5 min, then stop). Unit points at a missing entry point; fix to `app.js`. |
| 3. Alerts to Eli | Layers 1-2 failed; server or network down | 1-10 min | `src/notifications/healthchecks.js` (six checks) and Telegram exist, but the scheduled ping is a stub and the outbox marks alerts "sent" without sending. Fixed in program Phase 1, step 7. |
| 4. Claude | Diagnose, take runbook actions, fix code | minutes | New: this plan. |

Layers 1-3 must work without Claude. If Claude is unavailable, out of usage, or wrong, nothing gets worse.

## Server

**Recommendation: one Hetzner Cloud VPS in Ashburn, VA.** It is Hetzner's closest region to IBKR's US servers and matches what `docs/V2PLAN2.0.md` already assumes.

- Size: 4 GB RAM, shared vCPU (CPX21 class). IB Gateway (Java) needs 1-1.5 GB; MIDAS is capped at 512 MB; Claude Code needs headroom. 2 GB is too tight.
- OS: Ubuntu LTS, clock in UTC, `chrony` for time sync (MIDAS checks clock drift).
- Access: SSH keys only, firewall closed except SSH. Use Tailscale (or an SSH tunnel) to reach the MIDAS web UI from the Mac or phone. Port 3000 binds to localhost; `/health` is unauthenticated and must never be public. The Gateway API port (4002) is never exposed.
- **IB Gateway in Docker**, using a maintained image that bundles IBC and Xvfb (for example `gnzsnz/ib-gateway`, version pinned), `TRADING_MODE=paper`, published only on `127.0.0.1:4002`, `restart: unless-stopped`. This is a change from the repo's native IBC units. Reason: those units conflict (three sets), put the Gateway password on the command line, and background Xvfb with `&`. The container replaces all of that with one compose file and an env file only root can read. IBC inside it handles the daily auto-restart.
- **MIDAS and Litestream under systemd**, as already designed in `deploy/`. Fix the unit's `ExecStart` to `app.js` and make `deploy.sh` run the real `.sql` migrations. Pick one set of unit files and delete the others.
- **Backups:** Litestream replicates the SQLite database to an S3-compatible bucket off the server (Hetzner Object Storage, Backblaze B2 or similar), not only the local replica it does today. Keep the existing daily snapshot cron. Test a restore once (`docs/RESTORE.md`).
- **One Gateway restart time.** The restart time is defined five different ways today. Set it once in the Gateway's IBC settings and have MIDAS and Healthchecks read that one value.

## Claude on the server

Three ways Claude works there, from always-on to on-demand.

### 1. Remote Control: Eli and Claude look together
Claude Code is installed on the server under its own unix user (`claude`). A Remote Control session (`claude remote-control`, started in Claude's checkout of MIDAS2) runs under a systemd user service or tmux so it survives disconnects. From Claude Duet, Eli opens that session and can ask Claude to read logs, check `/health`, look at today's fills, or restart a service. This is the "see the application running" piece and needs no custom code.

### 2. Incident hook: something breaks, Claude is paged
A small watchdog script (`ops/watchdog.sh`, on a systemd timer every 2 minutes) checks a handful of facts (see "What to watch"). When a fact has been bad for longer than its grace period, it:
1. Sends Eli one Telegram line: what is wrong, since when.
2. Collects diagnostics into an incident folder: last 300 log lines, `/health` output, `systemctl status`, container status, disk and memory.
3. Runs Claude headless (`claude -p`) with the incident folder and the matching RUNBOOK entry, a fixed tool allowlist, and a turn limit.
4. Claude writes `incident.md` (what it saw, what it did, what it recommends), takes only runbook-approved actions, and if the cause is a code bug, pushes a fix on a `claude/fix-*` branch.
5. The watchdog sends Eli a second Telegram line with Claude's one-line summary.

The same script is wired as `OnFailure=` on `midas.service`, so a crash loop (systemd gave up after 5 restarts) pages Claude immediately.

Rate limits keep this cheap and safe: one Claude run per incident (not per check), at most six incident runs a day, and no run during the planned Gateway restart window. Each run uses Eli's Claude usage.

Why a separate watchdog and not MIDAS itself: if MIDAS is the thing that crashed, it can't page anyone.

### 3. Scheduled checks: three a trading day
Server cron, in ET, Monday to Friday, trading days only:
- **Pre-open, 9:00:** watchdog facts plus "Gateway is connected to the paper account, today's session times loaded, no open halt causes." Script only; pages Claude only if something is off.
- **Midday, 12:30:** same, plus bars arriving and order/fill writes succeeding. Script only.
- **Post-close, 16:30:** Claude runs a short review: errors and warnings in today's logs, reconciliation result, anything unusual, and opens a fix branch if a bug showed up. One Telegram line; the note is kept with the incidents.

These run on the server, not as cloud routines, because cloud runs can't reach it. The 2 AM nightly report in the program plan stays as designed: MIDAS pushes its results file to the repo and the cloud run reads it.

### Where Claude's notes go
Incident and review notes are written to `/opt/midas-ops/incidents/YYYY-MM-DD-HHMM-<kind>/` on the server and pushed to an `ops-log` branch of the private repo, so Claude Duet can read them from anywhere. Telegram carries only the one-liners.

## Guardrails, enforced

| Guardrail | How |
|---|---|
| Claude can't read secrets | MIDAS runs as `midas`; `config/.env` and the Gateway env file are `0600`, owned by `midas`/root. The `claude` user isn't in those groups. |
| Claude can't trade | No IBKR credentials or client ID is available to the `claude` user. MIDAS's order path stays behind `MIDAS_NO_TRADE` and the paper-account guard (program Phase 1). |
| Claude's actions are a fixed list | `sudoers` allows the `claude` user exactly: restart/status of `midas`, `litestream` and the Gateway container; `journalctl` for those units; `ops/diagnostics.sh`; `ops/reconcile-report.sh` (read-only); `ops/halt.sh` (raise a no-new-entries halt). Nothing else as root. |
| Claude can't change main | Branch protection on `main` requires a pull request; Claude's deploy key can push only branches. |
| Deploys are safe | `deploy.sh` deploys only `main`, refuses during market hours or with open positions unless Eli passes `--force`. After Eli merges a fix, Claude may run it outside market hours. |
| Second line of defence | Claude Code's own settings on the server deny edits to `config/`, `.env*`, `deploy/ibc*` and any SQLite write. Unix permissions are the real guard; this catches mistakes. |
| Everything is logged | Every command Claude runs in an incident goes into its `incident.md`; the sudo log keeps the rest. |

## What to watch

Keep this list short. Each item is a yes/no fact the watchdog can check without Claude.

| Fact | How it's checked | Grace |
|---|---|---|
| MIDAS process up | `systemctl is-active midas` and `/health` answers | 2 min |
| Gateway connected, account is paper | `/health/ibkr`: connected, `managedAccounts` starts with `DU`, port 4002 | 5 min (suppressed in restart window) |
| Bars arriving in session | newest bar age during regular hours | 3 min |
| Order and fill writes succeed | no write errors in the last 15 min (after program Phase 1) | none |
| Reconciliation clean | last reconcile has zero breaks (after program Phase 1) | none |
| Gateway restart came back | connected again within 15 min of the restart time | 15 min |
| Disk and memory | disk > 15% free, memory < 85% | 10 min |
| Backups fresh | Litestream replica lag (existing `check-replica-freshness.sh`) | 15 min |

Healthchecks.io (free tier) watches the server from outside, so a dead server or network still gets noticed. Start with two checks instead of the six in `healthchecks.js`: **alive** (pinged every minute when the scheduler ticks and the database answers) and **broker** (pinged every 5 minutes only when connected to the paper account, paused during the restart window). Healthchecks.io sends its own alert to Telegram or email. Add the other four later only if they'd have caught something the two didn't.

## Top incident playbooks

Each one points at an existing RUNBOOK entry. Claude follows the entry; these lines set what Claude may do on its own.

| Incident | First responder | Claude may | Claude hands to Eli |
|---|---|---|---|
| IBKR disconnect outside the restart window | MIDAS reconnects | After 5 min still down: collect diagnostics, restart the Gateway container once, check it reconnects. RUNBOOK: "Gateway Crashed Outside Restart Window". | If a second restart fails, or IBKR reports a login or account problem. |
| Gateway didn't return after daily restart | IBC | Restart the container once; check the login log. RUNBOOK: "Gateway Did Not Return After Daily Restart". | Any login failure. |
| Weekly re-login / 2FA (Sunday) | Eli on his phone | Remind Eli Sunday evening if the Gateway is waiting on a login; confirm it reconnected. RUNBOOK: "Sunday 2FA Not Completed". | Always: only Eli can approve a login. |
| MIDAS crash loop | systemd (5 restarts, then stops) | Read the stack trace, find the cause, raise a halt if positions are open, push a fix branch. Restart MIDAS only if the cause was transient (e.g. disk full, now cleared). RUNBOOK: "Restart Loop Detected". | Any fix that needs a merge; any open position while MIDAS is down. |
| Data stale | MIDAS staleness check | Check the market-data type and subscription; restart MIDAS outside open positions. RUNBOOK: "Bar Subscription Requested But Never Streaming", "Market Data Not Live". | If restarting doesn't bring bars back. |

An open position while MIDAS is down is protected by its bracket stop at IBKR (once program Phase 1 wires brackets). Claude reports it; Eli decides what to do with it.

## Phases

| Phase | What | Done when |
|---|---|---|
| **0. Local Mac, now** | On the Mac, Eli runs `claude remote-control` in the MIDAS2 folder (Claude Code installed and signed in) and leaves it running. From Claude Duet, Claude can then start MIDAS against the paper Gateway with `MIDAS_NO_TRADE=true`, tail the logs, and read `/health`. | Claude can start MIDAS on the Mac, report its connection and bar status, and stop it. |
| **1. Server basics** | VPS, Gateway container, MIDAS and Litestream under systemd, off-box backups, Tailscale, Healthchecks (two checks), Telegram alerts actually sending (needs program Phase 1 step 7). | A forced crash restarts in seconds; a stopped server alerts Eli's phone within 10 min; a restore test passes. |
| **2. Claude on the server** | `claude` user, sudoers list, Remote Control service, ops scripts (diagnostics, reconcile report, halt), the three scheduled checks. | Eli can open the server session from Claude Duet; the post-close review arrives on a trading day. |
| **3. Automatic paging** | Watchdog timer, `OnFailure=` hook, headless incident runs, `ops-log` branch. | A staged incident (stop the Gateway container mid-session on paper) produces a Telegram line, an incident note and a correct recovery. |

Phase 1 depends on code from the program plan: Telegram and Healthchecks wired, file logger on, `/health/ibkr` reporting the managed account. Phase 3 is the one most likely to grow; build it after a few weeks of seeing which incidents really happen.

## What we're deliberately not building

- No Kubernetes, no second server, no failover Gateway.
- No custom monitoring dashboard; MIDAS's health page plus Healthchecks.io is enough.
- No Claude-driven order handling of any kind.
- No inbound webhook that wakes Claude from the internet. The trigger lives on the server; nothing new is exposed.

## Open decisions for Eli

1. **Gateway in Docker** instead of the repo's native IBC units? (Recommended.)
2. **Claude may raise a halt** (stop new entries) on its own during an incident? Flattening stays yours. (Recommended yes.)
3. **Claude may deploy after you merge**, outside market hours? Or do you run every deploy yourself?
4. **Claude login on the server:** a long-lived token from your Claude account (`claude setup-token`) or a separate API key with its own spending cap.
5. **Backup bucket:** Hetzner Object Storage, Backblaze B2, or another provider.
6. **Alert channel:** Telegram only, or Telegram plus email from Healthchecks.io.
7. **The one Gateway restart time** (IBC default is around 23:45 ET).
8. **Phase 0 now?** If yes, start Remote Control on the Mac in the MIDAS2 folder and tell Claude.
