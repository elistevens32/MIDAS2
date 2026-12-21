# Gateway Checklist — first real paper run

Written 2026-12-21 after the overnight run (branch `overnight/2026-12-21-9q2lqs`).
Everything here needs IB Gateway **paper** running on your Mac. None of it
was run from the cloud: the overnight work was tested against a mock gateway,
which proves MIDAS's wiring, not IBKR's behaviour. This list is what closes
that gap.

It covers, in order: MODULE_HOOKUP 5.7, CONTROL_PLAN_V2 Phase 0 and Phase 1
exit criteria, one bracketed test order, and one Control session.

**Time:** about 20 minutes of setup, then a market session.
Steps 1–5 work any time Gateway is up. Steps 6–8 need US market hours
(9:30–16:00 New York = 7:30–14:00 in Utah). Start step 8 before 13:00 Utah
so the harness has time to cycle before it stops opening at 15:45 New York.

**Safety for the whole list**
- Paper only. The live account is disabled in `config/accounts.yaml`; the
  paper-only guard refuses orders unless the account id starts with `DU`, the
  port is 4002 (or 7497), the type is paper, and IBKR's own `managedAccounts`
  on that connection lists only paper accounts.
- `.env` keeps `MIDAS_NO_TRADE=true`. You set `MIDAS_NO_TRADE=false` only on
  the command line for steps 6 and 8, so closing the terminal puts it back.
- Stop at the first step whose result doesn't match. Each step says what
  "good" looks like.

---

## 0. Get the branch and back up the database

```bash
cd ~/Documents/MIDAS2
# Stop MIDAS if it is running (Ctrl-C in its terminal), then:
git fetch origin
git status                     # should be clean; stash or commit anything local first
git checkout overnight/2026-12-21-9q2lqs
cp data/midas.db "data/midas.db.bak-$(date +%Y%m%d-%H%M)"
npm run test:all               # optional: ~15 min; see "Known test failures" below
```

**Good:** checkout succeeds, the backup file exists. No `npm install` is
needed; package.json did not change.

## 1. Migrate the database

```bash
node scripts/run-migrations.js --status
node scripts/run-migrations.js --up
node scripts/run-migrations.js --status
```

**Good:** migrations 332, 333 and 334 apply without error and `--status`
shows none pending.
- 332 puts back order and decision-log columns that migration 201 dropped
  (safe to run on a DB that already has some of them).
- 333 fixes the `control_cycle_events` foreign key that made every
  `control_cycles` insert fail.
- 334 disables the placeholder account `paper` (no port, unknown to IBKR).

## 2. Sync accounts and point Control at your paper account

```bash
node scripts/seed-accounts.js
node scripts/run-harness-integration.js assign-account
```

**Good:**
- `seed-accounts` lists your paper account (masked, `DU*****..`) as enabled
  on port 4002, and the live account as **disabled**. If live still shows
  enabled, stop: check `config/accounts.yaml`.
- `assign-account` prints `test-harness-SPY-paper -> DU*****..`.
- In the instance list `seed-accounts` prints, `test-harness-SPY-paper`
  should be the only enabled instance. MIDAS evaluates only the first
  enabled instance per process for now. Disable any others in the UI or with
  `sqlite3 data/midas.db "UPDATE strategy_instances SET enabled = 0 WHERE id != 'test-harness-SPY-paper';"`

## 3. Start IB Gateway (paper) and check the connection — MODULE_HOOKUP 5.7 part 1

```bash
~/ibc/gatewaystartmacos.sh -inline      # or start IB Gateway by hand, paper login
# wait until Gateway shows it is logged in, then in another terminal:
lsof -nP -iTCP:4002 -sTCP:LISTEN
node scripts/verify-gateway.js --port 4002
```

**Good:** `lsof` shows a listener on 4002. `verify-gateway` exits 0, shows an
account starting with `D`, "Account type: PAPER", and a next valid id.

If IBC reports "Too many failed login attempts" again: wait 15–30 minutes
before the next try (more tries extend the lockout), check the paper
username/password in `~/ibc/config-paper.ini`, or log in to Gateway by hand
once. If the API connects but nothing comes back, look for the "not a
brokerage account" dialog in Gateway first (`AcceptNonBrokerageAccountWarning`,
see `docs/RUNBOOK.md`).

## 4. Market data — CONTROL_PLAN_V2 Phase 0 exit criteria

```bash
node scripts/test-market-data.js SPY
```

**Good:** "ALL TESTS PASSED": bid, ask and last within 1 second, market data
type **1 (LIVE)**. Outside market hours you may only get a frozen/last
price; run it again after 9:30 New York. Type 3 (DELAYED) means the paper
account has no live data subscription for SPY: stop here, Control's stops
would be priced from 15-minute-old quotes.

## 5. Start MIDAS with orders still blocked — CONTROL_PLAN_V2 Phase 1 part 1, MODULE_HOOKUP 5.7 part 2

```bash
npm start
```

**Good** in the log:
- `[STARTUP] Step 1: Config validated (MIDAS_NO_TRADE=true, orders blocked)`
- one connection, for the paper account only (no attempt on port 4001)
- when the session starts (at 9:30 New York, or right away if you start
  MIDAS during market hours) the line `[SESSION] Order path for DU*****..:
  NOT READY - MIDAS_NO_TRADE is active` (that is correct for this step)
- during market hours: bars arriving for SPY, and `decision_log` rows
  appearing. Check with
  `sqlite3 data/midas.db "SELECT COUNT(*), MAX(tick_timestamp) FROM decision_log;"`
- if Control is enabled and the market is open, decisions end in a
  rejection with reason MIDAS_NO_TRADE, and **no row in `orders` has a
  broker order id**:
  `sqlite3 data/midas.db "SELECT COUNT(*) FROM orders WHERE broker_order_id IS NOT NULL;"` → 0

Stop MIDAS (Ctrl-C) before step 6.

## 6. One bracketed test order — CONTROL_PLAN_V2 Phase 1 part 2

Needs market hours (IBKR accepts the bracket either way, but do it while the
market is open so step 8 follows straight on). Use roughly the current SPY
price; the parent goes 10% below it so it cannot fill.

```bash
node scripts/place-test-bracket.js --price 590.00                 # dry run, connects to nothing
MIDAS_NO_TRADE=false node scripts/place-test-bracket.js --price 590.00 --send
```

**Good:**
- Dry run prints three orders: `BUY 1 SPY LMT` (transmit=false), `SELL 1 SPY
  STP` (transmit=false), `SELL 1 SPY LMT` (transmit=true).
- The `--send` run prints "Order path ready", then an IBKR id and IBKR status
  for each order (parent `Submitted` or `PreSubmitted`, children
  `PreSubmitted`), then all three `Cancelled`, then
  **"PASS: bracket accepted by IBKR and cancelled; nothing filled."**
- In Gateway's (or TWS's) order view you may see the three orders appear
  and disappear, grouped under one parent.

Exit codes: 1 = refused (read the reason: usually MIDAS_NO_TRADE not set, or
the paper guard), 2 = IBKR didn't acknowledge, 3 = cancel not confirmed
(cancel by hand in Gateway/TWS), 4 = something filled (flatten SPY by hand).

## 7. Control: enable before MIDAS starts

```bash
node scripts/run-harness-integration.js enable
node scripts/run-harness-integration.js status
```

**Good:** status shows the instance enabled on your paper account, phase IDLE.

## 8. One Control session through IBKR paper — CONTROL_PLAN_V2 Phase 4.1–4.2

Terminal A (MIDAS, orders allowed for this run only):

```bash
MIDAS_NO_TRADE=false npm start
```

**Good** at startup: `[STARTUP] Step 1: PAPER TRADING ENABLED (MIDAS_NO_TRADE
is not true; all enabled accounts are paper)`, and once the session starts,
`[SESSION] Order path for DU*****..: READY`. If startup refuses with "paper trading requires every
enabled account to be a paper account", it names the account that isn't:
disable it and start again. That refusal is the guard working.

Terminal B (watch):

```bash
node scripts/run-harness-integration.js smoke      # waits for one full cycle
node scripts/run-harness-integration.js status
```

**Good:** "SMOKE TEST PASSED", one cycle with outcome `completed`. Then let
it run. Check every 15 minutes or so:

```bash
sqlite3 -header data/midas.db "SELECT cycle_number, outcome, entry_filled, flip_leg, failure_stage, checks_failed FROM control_cycles ORDER BY id DESC LIMIT 10;"
sqlite3 -header data/midas.db "SELECT action, quantity, order_type, bracket_role, status, broker_order_id FROM orders ORDER BY created_at DESC LIMIT 9;"
sqlite3 -header data/midas.db "SELECT symbol, quantity FROM positions WHERE quantity != 0;"
```

**Good while running:**
- Cycles keep completing (`completed`, sometimes `stopped_out`); no `failed`,
  `timeout` or `entry_failed`.
- Each entry is three orders (entry, stop, target) with broker ids; at most
  one entry working at a time.
- Every few cycles a flip shows `flip_leg` 1 then 2 in the same cycle.
- Gateway's own positions for SPY match the `positions` query (0 or ±the
  harness quantity).

**Good at the close:**
- After 15:45 New York no new cycle opens; the harness shows `SESSION_END`.
- At 15:57 New York the `end_of_day_flatten` task runs; the log shows
  success, and both Gateway and the `positions` query show SPY flat with no
  working orders.
- Then Ctrl-C MIDAS. `.env` still has `MIDAS_NO_TRADE=true` for the next
  start.

**If anything goes wrong mid-session:** Ctrl-C MIDAS, then in Gateway/TWS
cancel open orders and close SPY by hand. The kill switch in the UI now runs
cancel-all and close-all through the order path and reports FAILED (instead
of a false success) if it can't confirm flat.

**Optional tight-stop scenario** (CONTROL_PLAN_V2 4.3), after a clean
session: `node scripts/run-harness-integration.js tight-stop`. Expect mostly
`stopped_out`, never `entry_failed`.

---

## What to send back

The output of steps 3, 4 and 6, the smoke result, and the three `sqlite3`
queries from step 8 at the close. That is enough to tick CONTROL_PLAN_V2
success criteria 1, 2, 5 and 6 and the Phase 0/1 exit boxes.

## Known gaps on this branch (so they don't surprise you)

- **Alerts are not delivered.** Telegram is never initialised at startup, so
  a timeout or circuit-breaker alert is logged, not sent. Watch the log.
- **Reconciliation with IBKR is not wired.** MIDAS trusts its own records;
  compare against Gateway by eye at the close (step 8).
- **Holidays and early closes are ignored.** Don't run Control on 24 Dec
  (early close 13:00 New York) or 25 Dec.
- **One strategy instance per MIDAS process** for now.
- **Known test failures** in `npm run test:all` that are not on the order
  path: config and promotion-workflow (need `ajv/dist/2020`), dashboard
  strategies, outbox, two trading-modes tests and wind-down (the
  `wind_down_active` tier question in the report), isolation (uses the old
  `raiseCause`), contract-details, request-tracker (times out, also at
  baseline). Details in the overnight report.
