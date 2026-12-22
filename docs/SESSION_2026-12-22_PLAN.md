# Session plan — 2026-12-22 (paper MVP push)

**Goal:** MIDAS opens and closes paper trades automatically through IB Gateway,
and the connection stays up and recovers on its own.
**Window:** full trading days are 22 and 23 December only (24 Dec closes 13:00
New York, 25 Dec closed).

Decisions recorded 2026-12-21 with Eli.

## Current state (end of 2026-12-21)

- `main` = combined work (overnight branch, plan docs, login guard, account change).
- Paper account **DUR448597** (replaced DUT059793), Gateway 10.50 on port 4002.
- MIDAS connects as client 1, health green. `.env`: `MIDAS_NO_TRADE=false`
  (paper orders allowed), `IBKR_LIVE_ENABLED=false`, live account disabled.
- Database migrated through 335; backup at `data/midas.db.bak-2026-12-21-pre-335`.
- IBC points at Gateway 10.50 (`~/Documents/ibc-install/resources/gatewaystartmacos.sh`).
- Guard lockout from the 2026-12-21 failed IBC login is still in place.
- Market data sharing to the paper user was turned on by Eli (untested).

## Policy

- **Paper:** experiment freely; mistakes and breakage are expected. No extra
  confirmation needed for paper orders, test trades or stress tests.
- **Live:** every safeguard stays. Do not touch live mode, live credentials or
  the live account.

## Eli's tasks before the session

1. Gateway → Configure → Settings → API → Settings: **uncheck "Read-Only API"**,
   **check "Allow connections from localhost only"**, socket port 4002. (Decision Q2: option a.)
2. Put the paper username and password that work into `~/ibc/config-paper.ini`
   (needed for automated Gateway start). Claude never reads this file.

## Work, in order

### 1. Infrastructure that must land first
1. Fix `db.queryFirst` (does not exist; db exports `queryOne`) in
   `routes/strategies.js` and `routes/alerts.js`. Affects dashboard position
   lookups incl. Flatten; alerts route errors at every poll.
2. Startup position reconciliation with IBKR (orchestrator step 9 skips it even
   with trading on, and logs the wrong reason). MIDAS must know its positions
   after any restart. Highest-value item.
3. Test failures A and B (safety layer):
   - A: `phase-04-partition/trading-modes`, `phase-08/trading-modes`,
     `phase-06-isolation/isolation` call removed `raiseCause()`; move to
     `enforcer.raiseModeCause()`.
   - B: `phase-08/wind-down` expects mode `wind_down`; code uses `reduce_only`
     (registry CONN-040). Confirm `reduce_only` is intended, update tests.
   Keep it quick: fix and move on.
4. Gateway API settings (Eli, above).

### 2. Remaining test failures (same session) — whole suite green
- C: `phase-05/contract-details` collides with SPY (756733) seeded by migration 330.
- D: `phase-03/outbox`, `phase-03/router` are Jest-style but run under Mocha.
- E: `phase-04/request-tracker` passes but never exits (likely an open timer).

### 3. Automated Gateway start (Decision Q3: as automated as possible)
- MIDAS starts Gateway itself through IBC and the login guard
  (`deploy/start-gateway-macos.sh`) when it is not running, and restarts it
  after the daily disconnect.
- Use IBC/Gateway auto-restart so the daily restart keeps the session without
  a new login; Eli logs in manually (with 2FA) once a week.
- When a manual login is needed (weekly re-auth, guard lockout), MIDAS says so
  clearly (log + dashboard) instead of retrying.
- Never more than one failed login: the guard's lockout stays the rule.
- Prerequisite: Eli's task 2, then `deploy/gateway-login-guard.sh clear`, then a
  guarded launch + `node scripts/verify-gateway.js --port 4002` (expect DUR448597).

### 4. MVP trades, step by step (Decision Q6: option a)
1. `node scripts/place-test-bracket.js --price <SPY>` (dry run), then `--send`:
   non-filling bracket, acks, cancels. Also confirms Read-Only API is off.
2. One manual round trip: buy 1 SPY at market, check fill, position and
   MIDAS-vs-IBKR records, then sell.
3. Control harness (random fire, `control-random`): repeated open/close cycles,
   reconcile after each (GATEWAY_CHECKLIST steps 7–8).
4. Stress: restart MIDAS with a position open, kill Gateway mid-trade, drop the
   network; check reconnect and that records still match IBKR.

### 5. Market data (Decision Q4: option a)
Sharing enabled by Eli. Verify at the open that the paper session receives live
SPY quotes; fall back to delayed data only if it does not.

## Deferred
Telegram alerts, VPS/server move, holiday calendar, multiple strategy
instances per process.

## Keeping MIDAS running on the Mac
See the session notes: start MIDAS detached under `caffeinate`, and for
lid-closed running either use clamshell mode (power + external display) or
`sudo pmset -a disablesleep 1` (undo with `sudo pmset -a disablesleep 0`).
