# Hookup Plan V2

**Status:** active plan, started 2026-12-22
**Replaces:** the unfinished parts of `docs/MODULE_HOOKUP.md` (v1.9) and `to-do-plans/IBKR_CONNECT_PLAN.md`
**Picture:** the MIDAS module map (claude.ai artifact "MIDAS module map", 2026-12-22) shows every module and its status

## 1. Why this plan exists

MIDAS has 156 source files in `src/`. On 2026-12-22, **97 are loaded by the running app** (`app.js`, plus the strategies loaded by name). The other 59 are written and most have unit tests, but nothing calls them. Another 10 loaded modules are **half-built**: they run, but key parts are stubs or the link they were meant to have is missing.

No existing plan covers this:

- `MODULE_HOOKUP.md` wired startup, the scheduler, market data and the session runner. It names only about 20 modules and is mostly done.
- `V2PLAN2.0.md` designed the missing modules (phases 8, 9, 11, 13, 14, 17). It never planned how to wire them into the app as it was actually built. Its status block is stale (it still says phase 2.3).
- `IBKR_CONNECT_PLAN.md` is about 15–20% done. Its core idea (disconnect overnight, probe instead) was replaced on 2026-12-22 by "MIDAS always keeps Gateway running". The useful remainder moves into phase H4 below.

This plan decides, for every one of those 69 modules, whether to **wire** it, **merge** it into code that already does the job, or **retire** it. It puts the work in an order where each phase makes the next one safe.

## 2. Ground rules

1. **Paper only.** Nothing in this plan enables live trading. `IBKR_LIVE_ENABLED=false` and the live account stay as they are. Phase H7 prepares for live but does not switch it on.
2. **One phase at a time, smallest useful step first.** Each step is one commit: the wiring, its test, and a module-map update.
3. **Every new hookup can be switched off.** Each phase adds one flag in `config/system.yaml` (`hookup.<phase>: true|false`, default true once the phase is done). A misbehaving module can then be cut out without a code change during a trading day.
4. **No double-counting.** Several modules overlap with code that already runs (the order manager handles fills inline, trading-modes replaced system-state). Before wiring one, decide which code owns the job, and delete or delegate the other copy in the same commit.
5. **Exit criteria for every phase:**
   - the phase's modules are reachable from `app.js` (checked by the module-map script from H0)
   - unit tests pass, plus at least one new integration test that runs the real wiring with a fake IBKR client
   - one paper session (or a Control harness run) with the phase switched on and no new errors in the log
   - this document's status table is updated
6. **Never during market hours.** Deploy hookup changes (restart MIDAS on new code) only outside 09:30–16:00 New York unless the change is a fix for something broken.

## 3. Where every module goes

W = wire it, M = merge into the code that already owns the job, R = retire (delete, or keep as a script or test tool only), F = finish (loaded but half-built).

| Module | Decision | Phase | Notes |
|---|---|---|---|
| startup/orchestrator | F | H1 | add crash-recovery step; make step 10 an actual gate |
| startup/pipeline-factory | F | H3, H7 | rules stage (H3); more than one instance per process (H7) |
| scheduler handlers/* | F | H0–H5 | each stub handler is finished in the phase that owns its module |
| broker/message-classifier | F | H0 | act on 1100/1101/1102/2103 |
| data/subscription-manager | F | H0 | call `reestablishAll()` after 1101/1102 |
| safety/reconciler | F | H1 | scheduled reconcile against IBKR, not just a local count |
| notifications/outbox, router, telegram | F | H4 | actually deliver |
| assay/circuit-breaker | F | H2 | real position lookup; close order through the order manager |
| routes/controls, control-strategy, strategies | F | H1, H3 | wind-down, rules, flags, close-position endpoints |
| safety/crash-recovery | W | H1 | |
| safety/shutdown | W | H1 | replaces the SIGTERM/SIGINT handlers in `app.js:267-275` |
| safety/watchdog | W | H1 | |
| safety/wind-down | W | H1 | |
| safety/trading-mode-policy | W | H1 | reads `config/trading-mode-policy.yaml` |
| safety/expectations | W | H1 | |
| core/event-loop-monitor | W | H1 | |
| core/disk-monitor | W | H1 | |
| core/durability | W | H1 | only if write batching is wanted; otherwise R (decide in H1) |
| orders/state-machine | W | H2 | |
| orders/pacer | W | H2 | |
| orders/fill-handler | M | H2 | order-manager delegates partial-fill stop adjustment to it |
| orders/commission | M | H2 | order-manager delegates commission handling to it |
| orders/inactive-classifier | W | H2 | |
| orders/replace-tracker | W | H2 | |
| orders/chaser | W | H2 | |
| orders/tif | W | H2 | |
| risk/post-trade | W | H2 | |
| pipeline/fill-barrier | W | H2 | |
| safety/fill-barrier | M | H2 | its account checks join routing-assertion; one barrier, not two |
| orders/routing-assertion | W | H2 | |
| orders/account-router | W | H7 | needed for more than one account |
| tripwire/registry, tripwire/watcher | W | H3 | |
| rules/engine, loader, validator, scoping, exit-guard, circuit-breaker, recorder | W | H3 | |
| notifications/index | W | H4 | |
| notifications/commands | W | H4 | Telegram /status, /mode, /halt, /flatten |
| notifications/healthchecks | W | H4 | |
| broker/restart-window | W | H4 | replaces `isInRestartWindow` in `orchestrator.js:54-87` |
| broker/clock-drift | W | H4 | |
| broker/request-tracker | W | H4 | |
| data/staleness | W | H5 | |
| data/gap-detector | W | H5 | |
| data/backfill | W | H5 | |
| data/adjustment-detector | W | H5 | |
| data/retention | W | H5 | replaces inline SQL in the bar retention handler |
| broker/contract-details | W | H5 | |
| core/contract-ref | W | H5 | |
| scheduler/calendar-fetcher | W | H5 | |
| scheduler/deferred-tasks | W | H5 | |
| logging/attribution | W | H6 | |
| logging/rollup | W | H6 | |
| logging/query | W | H6 | |
| control/leak-detector | W | H6 | |
| control/session-verification | W | H6 | |
| safety/live-guard | W | H7 | instance verification before promotion |
| control/live-guard | M | H7 | merge into broker/paper-guard; keep one guard |
| core/money | W | H7 | enforce integer cents at the money boundaries |
| core/account-repository | W | H7 | |
| core/system-state | R | H0 | superseded by safety/trading-modes + triage/enforcer; delete after checking no caller needs it |
| core/migrations | R | H0 | stays script-only, but the app checks for pending migrations at startup (H0) |
| control/control-scenario | R | — | test tool, stays script-only (`scripts/run-scenario.js`) |
| testing/chaos-injector | R | — | test tool, stays script-only |

Count: about 45 wired, 5 merged, 4 retired or kept as tools, plus the 10 half-built finished.

**New code the earlier plans call for that does not exist yet:**

| New piece | Phase | From |
|---|---|---|
| `src/broker/gateway-probe.js` + `gateway_probes` table | H4 | IBKR Connect plan, phase 1 |
| `src/notifications/alert-policy.js` | H4 | IBKR Connect plan, phase 4 |
| Market-hours-aware connection health | H4 | IBKR Connect plan, phase 5 |
| `config/rules/*.yaml` | H3 | V2 plan, phase 11 |
| `src/indicators/*` and a reference MA-cross strategy | after H6 | V2 plan, phase 10 (not part of this plan) |

**Dropped from the IBKR Connect plan:** the overnight disconnect, the `connection-schedule.js` probe-only mode, and `overnight-handoff.js`. MIDAS now keeps Gateway running at all times (decision of 2026-12-22). The parts that still matter move into H1 (protective-order check after reconnect, via `tif.verifyOvernightPositions`) and H4 (probe, alerts, health display).

## 4. Phases

Rough sizes are in working sessions of a few hours. Phases H0–H2 come before MIDAS is left running unattended for days. H3 comes before any real strategy.

### H0: Groundwork and connection events (1 session)

Goal: measure hookup progress automatically, and fix the small connection gaps that matter now.

| Step | Work | Where |
|---|---|---|
| H0.1 | `scripts/module-map.js`: prints reachable and unreachable modules (the scan used on 2026-12-22, including strategies and rules loaded by name). `test/constraints/module-reachability.test.js` fails if a module listed as wired in this plan becomes unreachable. | new |
| H0.2 | Act on IBKR system messages: 1100 (connectivity lost) raises `reduce_only` through the enforcer; 1101 (restored, data lost) calls `subscriptionManager.reestablishAll()` and runs reconciliation; 1102 (restored, data kept) clears the cause; 2103/2105 farm-down feeds farm-health. | `broker/message-classifier.js:100-102`, `connection-supervisor.js`, `data/subscription-manager.js:501` |
| H0.3 | Fix the missed-transition catch-up: it checks `regularHours`/`closing`, but Bell's phases are `midday`, `powerHour` and `close`. | `scheduler/handlers/session.js:509-546` vs `scheduler/bell.js:28-34` |
| H0.4 | Call `resetDailyCounters()` at session start (open minus 60 minutes). | `connection-supervisor.js:935`, `config/scheduled-tasks.yaml` |
| | *Done via migration 336. Follow-up 2026-12-22: `src/scheduler/task-config.js` now loads `config/scheduled-tasks.yaml` at every startup. **The YAML is the only switch: a task runs only with `enabled: true`. Everything is off by default and is switched on as its use case arrives (Eli's decision).** On now: `connection_daily_reset`, `session_open`, `session_close`, `heartbeat`, `database_backup_daily`, `backup_verify`. `end_of_day_flatten` stays off: swing strategies will hold overnight, so any automatic end-of-day flatten or wind-down (H1.4) needs Eli's go-ahead before it is enabled. A phase that adds a task adds it with `enabled: false` unless Eli approves.* | |
| H0.5 | Startup check for pending migrations: if `migrations/` has files not in `_migrations`, log an error and refuse to open the trading gate. Verify the recorded checksums. | `orchestrator.js` step 2, `core/migrations` stays script-only |
| H0.6 | Delete `core/system-state.js` once a search confirms nothing needs it; point any `system_state` raw SQL at one helper. | `core/system-state.js` |
| H0.7 | Fix the instance-name drift: the real database has `harness-SPY` where migration 304 says `test-harness-SPY-paper`. Add a migration that makes them agree, then remove the fallback lists in `harness-cli.js` and `place-test-bracket.js`. | `migrations/`, `src/control/harness-cli.js` |

Exit: module-map script in CI; a test where a fake IBKR client sends 1100, then 1101, and MIDAS goes reduce_only, re-subscribes, reconciles and returns to normal.

### H1: Safe when unattended (2–3 sessions)

Goal: a crash, a restart, a hung process or the end of the day never leaves a position or order unmanaged.

| Step | Work | Where |
|---|---|---|
| H1.1 | **Crash recovery** at startup: replay the order journal, find orphan orders and positions, before reconciliation. New orchestrator step between connect and reconcile: `crashRecovery.performRecovery()`. The trading gate stays closed if recovery reports orphans it could not resolve. | `orchestrator.js` steps 8–9, `safety/crash-recovery.js` |
| H1.2 | **Graceful shutdown**: replace the SIGTERM/SIGINT handlers in `app.js:267-275` with `shutdown.init()` + `installSignalHandlers()`. Shutdown stops new entries, waits for in-flight orders, flushes, disconnects, then exits. | `app.js`, `safety/shutdown.js` |
| H1.3 | **Watchdog**: `watchdog.init()` at startup; `runChecks()` from a recurring task every 30 s during the session (naked positions, stuck orders, stale state). Findings raise causes through the policy (H1.5). | `safety/watchdog.js`, `config/scheduled-tasks.yaml` |
| H1.4 | **Wind-down**: `windDown.initiate()` from the end-of-day task (no new entries N minutes before close, flatten what must not be held overnight), and from the Control Center button, which today only logs (`routes/controls.js:779`). | `safety/wind-down.js`, scheduler session handlers, `routes/controls.js` |
| H1.5 | **Trading-mode policy**: every detector (watchdog, staleness, reconciliation breaks, clock drift) raises its cause through `tradingModePolicy.applyPolicy()`, which reads `config/trading-mode-policy.yaml` and calls the enforcer. No detector calls the enforcer directly any more. | `safety/trading-mode-policy.js`, `triage/enforcer.js` |
| H1.6 | **Expectations**: each fill registers an expectation (`registerFillExpectation`); reconciliation consumes it, so a position change MIDAS caused is never reported as a break. | `orders/order-manager.js:473`, `safety/expectations.js`, `safety/reconciler.js` |
| H1.7 | **Scheduled reconciliation**: the `reconcile_positions` / `reconcile_orders` tasks call `startup-reconciliation.reconcileAccount(..., {trigger: 'scheduled'})` instead of counting local rows. After any reconnect, also check that every open position still has its protective stop (`tif.verifyOvernightPositions`); a missing stop raises reduce_only. | `scheduler/handlers/reconciliation.js:26,72,202`, `safety/startup-reconciliation.js`, `orders/tif.js` |
| H1.8 | **Process health**: start `event-loop-monitor` and `disk-monitor` at startup; show both on the health page; disk below the critical threshold raises a cause. | `core/event-loop-monitor.js`, `core/disk-monitor.js`, `ui/health-aggregator.js` |
| H1.9 | Decide on `core/durability` (batched writes). If the database keeps up during the Control harness, retire it. | `core/durability.js` |
| H1.10 | Make orchestrator step 10 a real gate: the order gateway refuses entries until crash recovery and reconciliation have both passed. | `orchestrator.js:330`, `broker/order-gateway.js` |

Exit: integration tests for kill-MIDAS-with-an-open-position then restart; SIGTERM during an open order; watchdog finding a naked position; wind-down at a simulated 15:45. On paper: one Control harness afternoon ending with an automatic wind-down to flat.

### H2: The full order lifecycle (2–3 sessions)

Goal: every order moves through legal states, is paced, and every fill, partial fill, commission and rejection is handled by one owner.

| Step | Work | Where |
|---|---|---|
| H2.1 | **Order state machine**: the order manager changes order status only through `stateMachine.transition()`; illegal transitions are logged and rejected. | `orders/order-manager.js` (`saveOrder`, `handleOrderStatus`), `orders/state-machine.js` |
| H2.2 | **Pacer**: `orderManager.submit()` enqueues through `pacer.enqueue()` instead of calling the order gateway directly; exits and cancels get priority. The pacer calls the gateway, which keeps the no-trade and paper guards. | `orders/order-manager.js:160`, `orders/pacer.js` |
| H2.3 | **Fills and commissions**: the order manager keeps receiving `execDetails`/`commissionReport` (it is the single entry point) but delegates partial-fill stop adjustment to `fillHandler.adjustProtectiveStop` and commission and provisional P&L to `commission.handleCommissionReport`. Remove the duplicated logic from the order manager in the same commit. | `orders/order-manager.js:473-579`, `orders/fill-handler.js`, `orders/commission.js` |
| H2.4 | **Fill barrier**: fills arriving while a strategy is evaluating are queued and applied between evaluations (`pipeline/fill-barrier`), so a strategy never sees a position change mid-evaluation. Merge the account checks from `safety/fill-barrier` into H2.6. | `pipeline/signal-pipeline.js`, `pipeline/fill-barrier.js` |
| H2.5 | **Post-trade checks** after each fill: fill price within tolerance, protective order present (`postTrade.check`, `checkProtectiveOrder`). | `risk/post-trade.js` |
| H2.6 | **Routing assertions**: wrap the gateway submit with `routingAssertion.createCheckedSubmit` so an order, fill or position can never be attributed to the wrong account. | `orders/routing-assertion.js`, `broker/order-gateway.js` |
| H2.7 | **Inactive and rejected orders**: classify `Inactive` statuses (`inactiveClassifier.classify`) into rejected, held or temporary, and act on each. | `orders/order-manager.js:412,579` |
| H2.8 | **Modifications**: route stop and target changes through `replaceTracker.requestModification`; run `checkUnresolvedOnStartup` in crash recovery (H1.1). | `orders/replace-tracker.js` |
| H2.9 | **Chaser**: a recurring task checks `chaser.getOrdersDueForChase()` and re-prices unfilled entry limits within the configured bounds, or abandons them. | `orders/chaser.js`, scheduler |
| H2.10 | **Time in force**: the order builder calls `tif.determineTimeInForce`; protective orders are GTC; `verifyProtectiveOrders` runs after every fill. | `orders/order-builder.js`, `orders/tif.js` |
| H2.11 | Finish the Assay circuit breaker: real `getInstancePosition`, and close orders through the order manager instead of a log line. | `assay/circuit-breaker.js:199-233` |

Exit: integration tests for a partial fill (stop resized), a rejected order (classified, alert), a burst of 100 orders (paced, exits first), and a modify racing a fill. On paper: bracket script plus a Control harness run with zero state-machine violations.

### H3: Exits and rules (2 sessions)

Goal: positions are always protected by MIDAS-side tripwires, and risk rules can veto entries.

| Step | Work | Where |
|---|---|---|
| H3.1 | **Tripwires**: on the first entry fill, `tripwireRegistry.armDefaultsForPosition()` arms stop, target and elapsed-time; `disarmForPosition()` on flat; `adjustStopQuantity()` on partial fills (from H2.3). | `tripwire/registry.js`, order manager fill path |
| H3.2 | **Tripwire watcher**: `watcher.evaluate()` on every bar close and quote snapshot; its fire callback submits an exit through the order manager at exit priority (pacer). | `tripwire/watcher.js`, `trading/session-runner.js` |
| H3.3 | Fix `routes/control-strategy.js:556`, which requires `src/safety/tripwires` (does not exist); point it at the tripwire registry. | `routes/control-strategy.js` |
| H3.4 | **Rules engine**: at startup `rules/loader.loadAllRules()` loads the seven built-in rules in `rules/` (`blackout`, `daily-trade-limit`, `data-quality`, `instance-drawdown`, `loss-cooldown`, `session-phase`, `time-to-close`), validated by `rules/validator`, scoped per instance by `rules/scoping` from `config/rules/*.yaml` (new). | `rules/*`, `orchestrator.js` |
| H3.5 | **Rules stage in the pipeline**: between the strategy and the risk gate, `rulesEngine.evaluate()` can veto an entry. `exit-guard` makes sure no rule ever blocks a move toward flat. `rules/circuit-breaker` disables a rule that keeps throwing; `rules/recorder` logs every veto to the decision log. | `pipeline/signal-pipeline.js`, `startup/pipeline-factory.js` |
| H3.6 | Control Center: the rules list and toggles become real (today hard-coded at `routes/controls.js:803-825`). | `routes/controls.js` |

Note: `instance-drawdown` needs attribution data (H6). Until then it runs in log-only mode.

Exit: tests for a stop tripwire firing on a bar, an elapsed-time exit, a rule vetoing an entry, and a rule that throws being disabled while exits still go through. On paper: a harness session where the session-phase rule blocks entries in the last 15 minutes.

**H3 progress (2026-12-22, branch `hookup/h3`, rebased on H0):** all six steps built and tested; the paper-session check is pending.

| Step | Done | Tests |
|---|---|---|
| H3.4 | `src/rules/runtime.js` loads `rules/`, applies `config/rules/*.yaml` (`enabled`, `mode: enforce\|log_only`, `applies_to`, `parameters`; per-strategy and per-instance overrides), validates the whole set, snapshots each rule to `rule_config_snapshots`, and gives the engine each instance's effective rules. The orchestrator loads it after step 2-3. A config error leaves the rules "not ready": entries are vetoed, exits pass. `rules/engine` gained a per-call rule set and log-only mode. | `test/phase-h3/rules-runtime.test.js` |
| H3.5 | `src/rules/stage.js` between the signal and the risk gate (outcome `blocked_by_rules`, verdicts in `decision_log.rule_verdicts`, every evaluation in `rule_evaluations`, vetoes in `rule_blocks`). The normalized target is turned into shares with the position sizer; holds are not evaluated. `src/rules/context.js` adds session phase from Bell (the "close" phase is the last `session.closePhaseMinutes` = 15), minutes to close, today's market events, today's entry count and last exit (from `fills`), and bar age. | `test/phase-h3/rules-pipeline.test.js` (real pipeline: veto in the last 15 min, exits never blocked, log-only vs enforce, a throwing rule vetoes then is disabled by its circuit breaker while exits pass, not-ready config, switch off) |
| H3.6 | `/control/rules` shows the loaded rules, mode, circuit state and today's vetoes; the toggle changes the runtime until restart (disabling needs `confirmed`), audited in `control_actions`; new `POST /control/rule/:id/circuit-reset`. | `test/phase-h3/rules-controls.test.js` |
| H3.3 | `/control-strategy/api/tripwires` reads `tripwire/registry`. | `test/phase-h3/tripwire-route.test.js` |
| H3.1 + H3.2 | `src/tripwire/manager.js`, driven from `session-runner` (each execDetails, next tick; each bar, before the pipeline). Arms stop + target (from the working bracket legs) + elapsed time on the first entry fill, keeps the stop quantity equal to the position, re-arms on a flip or a replaced stop, disarms on flat. The watcher runs on every bar: elapsed time is MIDAS-enforced; stop and target fire only as a backup when the price crossed **and** the broker leg is no longer working, so IBKR and MIDAS never both exit. A fired tripwire sends a market exit through `orderManager.submit` (`isExit`), retried each bar while the protective legs are cancelled first. Order-manager itself is not edited (H2 owns it). | `test/phase-h3/tripwires.test.js` (real order manager and position tracker, fake IBKR events: arm on fill, partial-fill resize, filled stop leg recorded, stop backup firing on a bar, elapsed-time exit, short side, switch off) |

Switches: `hookup.h3_rules`, `hookup.h3_tripwires`. Rules config: `config/rules/rules.yaml` (session-phase blocks `pre_market, close, post_market, closed`; `instance-drawdown` log-only until H6; `daily-trade-limit` log-only for the `test-harness` strategy, whose cycles are many and short; `blackout`, `loss-cooldown` off).

Remaining / for the merge:
- **Paper session (pending):** a harness afternoon with both switches on: entries vetoed by `session-phase` from 15:45 (check `decision_log` outcome `blocked_by_rules`, `rule_blocks`), exits still sent, three tripwires armed per cycle and all disarmed at flat (`tripwires` table, Control Strategy panel), no `tripwire_exit` events unless a broker leg went missing, no new errors.
- **H2 hand-off (not landed when H3 was built):** H2.2 (3a54f74): checked against the code: the pacer gives `isExit` groups exit priority, and queued orders are saved as `pending`, so the tripwire retry sees `order_in_flight` and never doubles an exit. Re-run `test/phase-h3/tripwires.test.js` after the merge. H2.3: `orders/fill-handler.adjustProtectiveStop` has a tripwire block that looks for type `price_stop` and updates columns that do not exist; the tripwire manager now owns the tripwire quantity, so that block should go (fill-handler only resizes the broker stop). H2.5: `risk/post-trade.checkProtectiveOrder` also looks for `price_stop`; the registry type is `stop`. (Sent to the H1/H2 session.)
- **Overlaps kept on purpose:** the risk gate's own session check (`premarket`/`afterhours`, never set in the pipeline context) and its 120 s bar-freshness check stay; the `data-quality` rule (30 s) is stricter. Decide in H5 whether the gate check goes.
- **Not filled yet:** `instance.attribution` (H6) and data gaps / backfill for `data-quality` (H5). Tripwires are evaluated on bars only; quote snapshots are not wired (5-second bars are frequent enough for now). The elapsed-time default (3 days) is the registry's; no per-strategy setting yet.
- `scripts/module-map.js` strips `/* ... */` before `// ...`, so a line comment containing `/*` (for example a glob like `config/rules/*.yaml`) hides the requires below it. Keep globs out of line comments.

### H4: Alerts and connection visibility (2 sessions)

Goal: when something goes wrong, Eli hears about it, and the health page tells the truth about Gateway.

| Step | Work | Where |
|---|---|---|
| H4.1 | **Notifications on**: `notifications.init()` and `start()` in the orchestrator; the outbox drains to Telegram. Needs a Telegram bot token and chat id in `.env` (Eli sets these; Claude never reads them). | `notifications/index.js`, `scheduler/handlers/notifications.js:60` |
| H4.2 | **Alert policy** (new, from the IBKR Connect plan): severity by market phase, alert after 3 failed connection attempts, a "Gateway recovered" message that closes the alert, quiet hours. | new `notifications/alert-policy.js`, `notifications/router.js` |
| H4.3 | **Telegram commands**: `/status`, `/mode`, `/halt`, `/flatten`, with confirmation for anything that changes trading. | `notifications/commands.js` |
| H4.4 | **Healthchecks.io**: the `healthcheck_ping` task pings the six subsystems, so silence (Mac asleep, MIDAS dead) itself becomes an alert. | `notifications/healthchecks.js`, `scheduler/handlers/health.js:26-33` |
| H4.5 | **Gateway probe** (new): distinguish "Gateway down" from "Gateway up but logged out / 2FA needed" with a short connection on the probe client id (band in `config/client-id-bands.js:79`), recorded in a `gateway_probes` table. 2FA needed becomes a red health state and an alert. | new `broker/gateway-probe.js`, migration |
| H4.6 | **Restart window**: replace the orchestrator's own `isInRestartWindow` with `broker/restart-window.js`, and let the supervisor classify disconnects with it (expected nightly restart vs real outage). Fix the 23:45 UTC assumption in `scheduler/handlers/connection.js` (IBC restarts at 23:45 local time). | `orchestrator.js:54-87`, `broker/restart-window.js` |
| H4.7 | **Clock drift**: a recurring `reqCurrentTime`, fed to `clockDrift.processServerTime`; drift beyond the threshold raises a cause. | `broker/clock-drift.js` |
| H4.8 | **Request tracker**: track outstanding IBKR requests (contract details, positions, historical data) with timeouts, so a request IBKR never answers is noticed. | `broker/request-tracker.js`, supervisor |
| H4.10 | **Write the connection status (required, Eli 2026-12-22)**: the supervisor writes `system_state` `connection_status` (`{ status, accountId, at }` via `core/system-kv`) on every state change. It is read by `connection_health`, `gateway_restart_verify`, `credential_window_end` and `preopen_check`, but nothing writes it, so they always see "unknown". Only after this may those tasks be set to `enabled: true` in `config/scheduled-tasks.yaml`. | `broker/connection-supervisor.js`, `core/system-kv.js` |
| H4.9 | **Health page that knows market hours**: standby-healthy when the market is closed, red "2FA required", time of the last probe, launcher state. | `ui/health-aggregator.js:139-170`, `routes/health.js` |

Exit: an alert reaches the phone for a forced disconnect and clears on recovery; a stopped MIDAS produces a Healthchecks.io alert; health shows standby overnight.

**H4 done 2026-12-22 (branch `hookup/h4`).** Everything H4 starts goes through `src/startup/h4-wiring.js` (three marked call sites in the orchestrator). Switches: `hookup.h4` plus `h4_notifications`, `h4_alert_policy`, `h4_commands`, `h4_healthchecks`, `h4_probe`, `h4_clock_drift`, `h4_request_tracker`, `h4_health`. Tests: `test/phase-h4/*` (9 files).

| Step | Result |
|---|---|
| H4.1 | `notifications/settings.js` reads env vars; outbox drains to Telegram, or a log-only channel without it (alert logged, marked undelivered). Fixed: the scheduler drain read a `notification_outbox` table that never existed; plain-text rows that 15 modules insert straight into `outbox` were treated as corrupt. Escalations now repeat the alert text. |
| H4.2 | `notifications/alert-policy.js` + `broker/connection-alerts.js`. Regular/pre-market: critical after 3 failed reconnects; ramp 5 min; after hours 30 min; overnight 3 failed probes; weekend never; silent inside restart windows, alerts on overrun; recovery message acknowledges the alert. Quiet hours now local time (22:00-06:00) and a held-back alert is retried. `connection_status` in system_state is now written (nothing wrote it). |
| H4.3 | `/status`, `/mode`, `/mode reduce_only|normal`, `/halt`, `/flatten` (kill switch), `/ack`, `/help`; changes need `/confirm`; only allowed chats; commands sent while MIDAS was down are skipped; paper/live never switched from Telegram. New cause `operator_halt` (RISK-017). |
| H4.4 | `healthcheck_ping` pings six checks (success or `/fail`); restart window and weekend are not broker failures. |
| H4.5 | `broker/gateway-probe.js`, client id 202, migration 340 `gateway_probes`. Port checked with lsof first; connects only when the port listens and MIDAS is not connected. Paper only. Unit-tested against fakes only. |
| H4.6 | `broker/restart-window.js` works in local time (23:45 daily, Sunday 07:05 cold restart, DST-aware); orchestrator's copy removed; supervisor does not count disconnects in the window; restart tasks run every 5 min and ask restart-window. |
| H4.7 | Supervisor heartbeat -> `broker/clock-drift`; > 5 s twice raises `system_clock_drift` through the trading-mode policy (reduce_only, `config/trading-mode-policy.yaml`) and alerts; clears within 2 s. |
| H4.8 | `broker/request-tap.js` tracks positions, open orders, account summary, contract details, historical data and executions until answered (15 s / 60 s); a timeout alerts. Fixed `RequestTracker.stop()`. |
| H4.9 | IBKR organ: standby overnight, red "2FA required" at any hour, scheduled restart, last probe age; `/health/ibkr` adds alert state, requests in flight, restart window. |

H4.10 done: every connection supervisor writes `connection_status` (`{ status, accountId, at, accounts }`, `broker/connection-status.js`) on each state change; `status` is `ready` while any account is ready. Test: `test/phase-h4/connection-status.test.js`.

**Scheduled tasks (Eli's policy: `enabled: true` in the YAML is the only switch).** H4's tasks are in `config/scheduled-tasks.yaml` with `enabled: false`: `outbox_drain`, `escalation_check`, `healthcheck_ping`, `gateway_restart_pending`, `gateway_restart_verify`, `cold_restart_pending`. Recommended to switch on (H4.10 is done, so the connection readers now see real data): `escalation_check` (re-sends unacknowledged critical alerts), `healthcheck_ping` (needed for the Healthchecks.io exit criterion; sends nothing without `HEALTHCHECKS_PING_KEY`), `cold_restart_pending` (Sunday 2FA heads-up), `gateway_restart_verify` and `connection_health` (log only). Optional: `outbox_drain` (backstop; the outbox drains itself every second), `gateway_restart_pending` (log only). The Telegram alerts, the connection alert policy, the probe, clock drift and request tracking do not depend on any scheduled task.

**Pending for Eli (needs the phone, the real Gateway or a restart):**
1. Set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (optionally `TELEGRAM_ALLOWED_CHAT_IDS`) and `HEALTHCHECKS_PING_KEY` in `.env` (see `.env.example`), after merging: stop MIDAS, `node scripts/run-migrations.js --up` (applies 340; until then the schema check holds MIDAS in reduce_only), restart outside market hours. Eli enabled 5 H4 tasks on 2026-12-22: escalation_check, healthcheck_ping, cold_restart_pending, gateway_restart_verify, connection_health.
2. In Healthchecks.io, after the first pings create the six `midas-*` checks, set each to period 5 min, grace 10 min (auto-created checks default to 1 day).
3. Phone tests: `/status` answers; stop the paper Gateway during a weekday evening and see the alert (after-hours rule: 30 min) and the "recovered" message; stop MIDAS and see Healthchecks.io alert.
4. First real probe run: watch `gateway_probes` rows and `/health/ibkr` for a day, including the 23:45 restart and Sunday's cold restart (2FA).
5. Confirm IBC's `ColdRestartTime` in `~/ibc/config-paper.ini` is 07:05; if not, set `GATEWAY_COLD_RESTART_TIME` (and `GATEWAY_DAILY_RESTART_TIME` if AutoRestartTime is not 23:45).

### H5: Data quality (2 sessions)

Goal: strategies never act on stale, missing or adjusted bars.

| Step | Work | Where |
|---|---|---|
| H5.1 | **Staleness**: `staleness.recordBarReceived()` on every bar; `checkStaleness()` in the stale-data task raises reduce_only through the policy (today it only logs, `scheduler/handlers/health.js:155`). Separate a halted symbol from a dead feed. | `data/staleness.js`, bar path |
| H5.2 | **Gaps and backfill**: at startup and session open, `gapDetector.detectRepairableGaps()` then `backfill.planBackfill()` / `executeBackfill()` within IBKR's historical-data pacing; bars stay unusable until repaired. | `data/gap-detector.js`, `data/backfill.js` |
| H5.3 | **Adjustments**: compare backfilled bars with stored ones (`adjustmentDetector.checkBatch`); a split or correction alerts and invalidates indicator state. | `data/adjustment-detector.js` |
| H5.4 | **Retention**: the bar-retention task calls `retention.purgeAll()`, which respects each instance's lookback, instead of inline SQL. | `data/retention.js` |
| H5.5 | **Contract details**: daily refresh (`contract_refresh` task, a stub today at `scheduler/handlers/data.js:69`) through `broker/contract-details.js` into `core/contract-ref.js`, giving trading hours to the session provider and Bell. | `broker/contract-details.js`, `core/contract-ref.js` |
| H5.6 | **Calendar**: the `calendar_fetch` task (stub at `data.js:27`) uses `scheduler/calendar-fetcher.js` for holidays and half days. | `scheduler/calendar-fetcher.js` |
| H5.7 | **Deferred tasks**: one-shot tasks that survive a restart (e.g. "re-check this order at 10:05") through `scheduler/deferred-tasks.js`, processed on each scheduler tick. | `scheduler/deferred-tasks.js` |

Exit: tests for a missing hour of bars (repaired before trading), a frozen feed (reduce_only), and the 2026-12-24 half day closing at 13:00.

**H5 status (2026-12-22, branch `hookup/h5`, based on `hookup/h1-h2-rebased` at a7a85b7, main d79eaf7):** all seven steps done, one commit each, with integration tests in `test/hookup-h5/` (fake IBKR client through the real event dispatcher, temp database with all migrations). Everything meets in one new module, `src/data/data-quality.js`; scheduler handlers delegate to it when their switch is on and keep the pre-H5 code when it is off (never both). Both bar paths report to a new `src/data/bar-events.js`.

| Step | What runs now | Test |
|---|---|---|
| H5.1 | `stale_data_check` (every minute, regular session only, 3-minute opening grace): all symbols stale → `stale_market_data` (resource `bar-feed`, reduce_only through the policy); one symbol silent while others update → `symbol_halted` for it. Both clear when bars return. | `staleness-wiring.test.js` (frozen feed → reduce_only) |
| H5.2 | At startup (first ready connection) and from `preopen_check`: gaps in the last two regular sessions → `market_data_gap` for the symbol at once, re-fetch through `backfill.executeBackfill` (10 s apart, 60 per 10 min), rebuild 5m-1h bars, clear when IBKR answered. | `gap-repair.test.js` (missing hour repaired before the open) |
| H5.3 | Re-fetched bars that exist (subscription backfill, bars around a repaired gap) go through `adjustmentDetector.checkBatch`: unused bars corrected; a used bar → `bar_correction`; a split-like factor → `adjustment_divergence` + one critical alert; instances on the symbol lose `warmup_ready`. | `adjustments.test.js` |
| H5.4 | `bar_retention_cleanup` → `retention.purgeAll()` with requirements from enabled instances and the watchlist (1m 30 days … 1d 2 years); replaces the flat 90-day SQL. | `retention.test.js` |
| H5.5 | `contract_refresh` → `reqContractDetails` → `contract-details` → `contract-ref`; liquidHours feed the session provider (which now also parses IBKR's current hours format). Also at startup when details are missing or a day old. | `contract-refresh.test.js` |
| H5.6 | `calendar_fetch` (weekly, and at startup, local only) loads `config/market-calendar.yaml` (NYSE 2026-2027) and IBKR's stored hours into `trading_calendar`; the session provider uses it for dates IBKR's hours do not cover. | `calendar-half-day.test.js` (12-24 closes at 13:00) |
| H5.7 | Deferred tasks run on every scheduler tick; data quality retries an unresolved gap repair every 5 minutes (max 12). | `deferred-tasks.test.js` |

Switches: `hookup.h5` and `h5_staleness`, `h5_gaps`, `h5_adjustments`, `h5_retention`, `h5_contracts`, `h5_calendar`, `h5_deferred` in `config/system.yaml`. The data-quality tasks (`stale_data_check`, `preopen_check`, `contract_refresh`, `calendar_fetch`, `bar_retention_cleanup`) are loaded by `scheduler/task-config` like every other task: each runs only once `enabled: true` in `config/scheduled-tasks.yaml` (Eli's decision, 2026-12-22; all are off until he approves). Recommended to enable, in this order: `calendar_fetch` (local only, no IBKR request; the startup load already covers 12-24, so this only keeps it fresh), `stale_data_check` (only ever reduces risk; reduce_only on a dead feed), `contract_refresh` (read-only IBKR request, one per symbol a day; after the first manual check of SPY's hours), `preopen_check` (gap repair: read-only historical requests, but it blocks entries for a symbol until its bars are repaired, so enable after watching one repair on the paper Gateway), `bar_retention_cleanup` last (deletes bars; nothing needs it yet, the real database holds about 150 bars). Startup work (calendar load, contract refresh when stale, gap repair) does not depend on these switches; it follows the `hookup.h5_*` switches.

Notes and open items for H5:
- **Merge:** `hookup/h5` contains `hookup/h1-h2-rebased` (for `trading-mode-policy` and `core/hookup`); merge H1/H2 first. The H5 modules are in the WIRED list of `test/constraints/module-reachability.test.js` (all reachable from app.js). No migrations were needed (none in 350-359).
- **Alerts** go to the event log (`data_quality_alert`) and the console only; switch `sendAlert` in `data-quality.js` to `notifications/index` when H4 lands.
- **Symbol scope:** `trading-modes.getCurrentMode()` does not filter by symbol, so any symbol cause (`market_data_gap`, `symbol_halted`, ...) blocks new entries for every symbol. Safe, but coarser than intended; fixing it belongs to trading-modes.
- **Bars marked consumed:** `bar_correction` only fires for bars marked with `bar-store.markConsumed`, which the 5s pipeline does not call. Until it does, every correction is treated as "not yet used" and simply applied.
- **H1 watchdog** has its own market-data-age check (`getMarketDataAgeFn`, not wired yet). When it is wired, feed it from `staleness` rather than adding a second detector.
- **Real database today** has no 1-minute bars for recent sessions and no contract hours: the first pre-open run after deploy asks IBKR for two full sessions of SPY (2 requests) and holds `market_data_gap` (reduce_only) until they arrive.
- **Needs a real Gateway or paper session** (pending for Eli): first `contract_refresh` (check the stored liquidHours of SPY and that the Bell's 12-24 close stays 13:00), first gap repair against IBKR historical data (pacing, the `endDateTime` format `YYYYMMDD-HH:MM:SS` UTC, error 162 for empty minutes), a paper session with `stale_data_check` running (no false feed death in quiet minutes; 5s bars count), and a Gateway restart while subscriptions backfill (H5.3 comparison on real data).
- `config/market-calendar.yaml`: check against nyse.com; add 2028 before December 2027.

### H6: Attribution and Control verification (1–2 sessions)

Goal: the results of each strategy instance can be measured and trusted.

| Step | Work | Where |
|---|---|---|
| H6.1 | **Attribution**: per-instance trades, P&L, drawdown, margin and turnover from the decision log and fills; feeds the `instance-drawdown` rule (switch it from log-only to enforcing). | `logging/attribution.js` |
| H6.2 | **Rollup**: nightly task compacts the decision log. | `logging/rollup.js` |
| H6.3 | **Query**: routes for the strategies page and diagnostics use `logging/query.js` (trade chains, no-signal breakdown). | `logging/query.js`, `routes/strategies.js` |
| H6.4 | **Control harness verification**: start a `leak-detector` session with each harness run (reservations and tripwires must balance); `session-verification` checks the session closes flat. | `control/leak-detector.js`, `control/session-verification.js`, `control/harness-cli.js` |
| H6.5 | Finish the strategies page close-position button (`routes/strategies.js:424`). | `routes/strategies.js` |

Exit: an afternoon of Control harness cycles with attribution matching IBKR's realized P&L to the cent, and zero leaks.

**H6 notes (2026-12-22, branch `hookup/h6`).** Switch: `hookup.h6` (off = strategies stats from the old fill count, no query routes (503), no rollup, no harness verification, flatten pauses without closing).

| Step | Done | Tests |
|---|---|---|
| H6.1 | Attribution rebuilt as round trips (flat to flat per symbol, FIFO lots, flips split): the old grouping looked for `fills.side = 'entry'`, which order-manager never writes, dropped partial quantities and counted entry commission twice. Every commission cent lands in exactly one round trip. New API: `getTrades`, `buildLedger`, `getDrawdown`, `getRuleAttribution` (the `context.instance.attribution` object the `instance-drawdown` rule reads; cents, `drawdown` = current drawdown from the net equity peak, unrealized P&L not included). Strategies stats route serves it. | `test/phase-14/h6-attribution.test.js` |
| H6.2 | Nightly `decision_log_rollup` (06:20 UTC, in `config/scheduled-tasks.yaml` with `enabled: false` until Eli switches it on; handler in `scheduler/handlers/reporting.js`). Rollup windows are now half-open and chained (they used to overlap). Rows are marked `rolled_up_at`, not deleted (decision_log is append-only), so disk use is not bounded yet. | `test/phase-14/h6-rollup.test.js` |
| H6.3 | `routes/strategies.js` `/api/:type/:instance/{decisions,diagnostics,trades,chain/:id}`; `/control-strategy/api/attribution` cross-checks each harness cycle (cycle verifier's recorded gross P&L and commission) against attribution. Fixed: `getTradeChain` queried a non-existent `orders.chain_id`; no-signal reasons are read from `stages.signal.reason`; `/control-strategy/api/pnl-delta` selected a non-existent `commission_final` column and failed on every call. | `test/phase-14/h6-query.test.js` |
| H6.4 | `/controls/harness/start` starts a leak-detector session for the run; `/harness/stop` runs `harnessCli.endRunVerification` (leaks, flat, MIDAS vs IBKR positions via `SessionCloseVerifier`; read-only `reqPositions` on an existing connected adapter, else "unavailable"); result in the response, `control_actions` and a `harness_run_verified` event. Leak checks are now scoped to the run's instance and start time; new final check for stop/target orders still working. | `test/phase-14/h6-harness-verification.test.js` |
| H6.5 | Flatten button: pause, cancel the instance's working orders, wait for IBKR, market close per position via `orderManager.submit`, wait until flat; `success:false` with the reason otherwise. | `test/phase-14/h6-close-position.test.js` |

Pending / deferred:
- **Exit check on real data: not possible yet.** The September 2026 harness history in `data/midas.db` has 0 fills; its 12 orders are all `pending`; its 40 `control_cycles` have no entry order id and a placeholder $450.00 fill price. The cent-for-cent check was done on simulated harness cycles through the real order manager instead. On the next paper harness afternoon: `GET /control-strategy/api/attribution?instanceId=harness-SPY` must show `mismatched: 0, unmatched: 0` and, once H2.3 records IBKR's realizedPNL on fills (`fills.realized_pnl_cents`), `ibkrMismatched: 0` (each round trip's `ibkrDeltaCents` is attribution net minus IBKR's realized P&L), and each `/controls/harness/stop` must report `verification.passed: true`.
- **instance-drawdown rule (H3)**: attribution is wired into the rules context (`src/rules/context.js`, after the merge). The rule is still `mode: log_only` in `config/rules/rules.yaml`; switching it to `enforce` is Eli's decision. Values are cents, so the instance's `max_drawdown` must be declared in cents. H6 does not touch `src/rules` or `rules/`.
- **Reservation and tripwire leak checks** are in place but have nothing to see today: no code path calls `exposureLedger.reserve` (H2 wires pacer/fill-handler) and nothing writes `tripwires` (H3). Tested with rows made the way H2/H3 will. The protective-order check works now.
- Broker check compares the instance's symbols with the account's net IBKR position: correct while the harness is alone on its paper account (H7 multi-instance needs per-instance attribution of broker positions).
- **Switch on the rollup** when wanted: `enabled: true` for `decision_log_rollup` in `config/scheduled-tasks.yaml` (it only marks rows and writes `attribution_rollup`). H6 has no migration.
- After the H2 merge, delete `lastBarCloseCents` in `routes/strategies.js` (copy of `orderManager.lastPriceCents`, which the route already prefers).
- Decision-log disk growth: decide whether rolled-up rows may be deleted (append-only rule) or moved to an archive file.
- Not yet shown on the pages: the new query routes have no UI beyond the existing stats panel (JSON only).

### H7: More than one instance, and ready for live (later, 2 sessions)

Only after weeks of clean paper results. Live stays off at the end of this phase.

| Step | Work | Where |
|---|---|---|
| H7.1 | Pipeline per instance: remove the module-level state in the signal pipeline so the factory can build one pipeline per enabled instance (today one per process, `pipeline-factory.js:97-101`, `scheduler/handlers/session.js:150`). | `pipeline/*`, `startup/pipeline-factory.js` |
| H7.2 | `orders/account-router` resolves each order's account from its instance. | `orders/account-router.js` |
| H7.3 | `safety/live-guard` verifies an instance before promotion; merge `control/live-guard` into `broker/paper-guard` so there is one guard. | `safety/live-guard.js`, `promotion/*` |
| H7.4 | `core/money` at the boundaries: all prices and P&L in integer cents (V2 plan constraint 6), asserted where values enter and leave. | `core/money.js` |
| H7.5 | `core/account-repository` for account-scoped database access. | `core/account-repository.js` |

**H7 notes (2026-12-24, branch `holiday/4-parallel-strategies`).** Paper only; nothing here enables live trading.

| Step | Done | Tests |
|---|---|---|
| H7.1 | `signal-pipeline.create()` gives every enabled instance its own pipeline. The session runner evaluates, in id order, each instance whose `symbols` include the bar's symbol (before, the one instance was evaluated on every watchlist symbol). One that throws does not stop the rest. An instance with a symbol missing from the account's watchlist is reported at the open (`instance_symbols_not_watched`). Harness verification takes off what other instances hold before comparing with IBKR's net position. | `test/hookup-h7/ten-instances.test.js` |
| H7.2 | Each instance is tied to its account's connection at the open through `orders/account-router`. If that fails it gets no pipeline (`pipeline_not_created`). An entry for any other account is refused; exits are never refused. | same |
| H7.4 | `core/money` converts prices, commissions and account values coming from IBKR, and refuses an entry price that is not whole cents. Exits and protective orders are rounded, never refused. | existing order, commission and account-state tests |
| H7.5 | `core/account-repository` supplies an account's enabled instances. Other account queries stay where they are. | existing + same |

Ten simulated instances on three symbols, 30 minutes of 5-second bars against the mock Gateway: about 30 ms per round of bars in the cloud workspace, every position matched its own fills and the broker's net.

Pause and Start now act on the next bar. Before, the pipeline kept a cached copy of the switch, so a paused strategy could open another trade, and one paused in the middle of an exit could be left holding shares with its stop already cancelled. A paused strategy opens nothing and manages what it holds until flat, as the button says.

Instances are read at the first session open after a start, so a newly added one needs a restart.

Limits that matter with 3 to 10 strategies (unchanged here, Eli's decision):
- `maxConcurrentPositions` is 10 for the whole system (`src/risk/limits.js`). Ten strategies holding one position each reach it; the eleventh entry is blocked.
- The entry rate limit (10 entries a minute) does nothing today: no code calls `governor.recordAction`.
- Order size comes from the account's equity (10% of it), not from each strategy's $25,000. The $25,000 budget, 0.25% risk and $5,000 cap in `to-do-plans/MULTI_STRATEGY_PLAN.md` are not built. `params.maxShares` is the only per-strategy cap.
- Account equity is stored once, not per account. Fine with one enabled account.

Modules still not loaded by the app, and why:
- Test tools: `testing/chaos-injector`, `control/control-scenario`, `control/scenarios/eleven-scenarios`. `core/migrations` runs from its script only.
- Live promotion: `safety/live-guard`, `control/live-guard` (H7.3).
- Not needed: `pipeline/fill-barrier` (evaluation is synchronous, H2.4), `safety/fill-barrier` (repeats `orders/routing-assertion`), `safety/classifiers/timing` (can never match: the reconciler already allows for working orders before it reports a break). Could be deleted.

## 5. Order and timing

| When | Phases | Why |
|---|---|---|
| Now (12-23 to 12-24) | MVP first trades on DUR448597 (bracket, round trip, Control harness) | Prove the existing loop before changing it |
| Week of 12-28 | H0, H1 | Needed before MIDAS runs unattended for days |
| Early January | H2, H3 | Needed before any real strategy |
| January | H4 | Alerts; needs Telegram set up |
| January–February | H5, H6 | Data quality and measurement |
| Later | H7, then the first real strategy and the live discussion | |

H4.1 (Telegram delivery) can move earlier if alerts are wanted sooner. It is independent of H1–H3.

## 6. Status

Update this table as each phase moves.

| Phase | Status | Modules reachable | Notes |
|---|---|---|---|
| Baseline 2026-12-22 | — | 97 / 156 | 59 not connected, 10 half-built |
| H0 Groundwork and connection events | done 2026-12-22 | 102 / 160 | +5 new modules (connectivity-events, hookup, migration-check, system-kv, scheduler/task-config), core/system-state deleted; `node scripts/module-map.js`. Switch: `hookup.h0`. Scheduled tasks: YAML loaded at startup, `enabled: true` is the only switch (see H0.4 note). ~30 raw `system_state` statements left for their owning phases (decision: convert when each phase touches its file) |
| H1 Safe when unattended | done on branch `hookup/h1-h2-rebased` (2026-12-22, rebased onto main d79eaf7), merged 2026-12-22; paper-session exit pending | 113 / 162 before H2 (every H1 module reachable; `core/durability` deleted) | see H1 notes below |
| H2 Order lifecycle | done on branch `hookup/h1-h2-rebased` (2026-12-22), merged 2026-12-22; paper-session exit pending | 125 / 164 on the branch (`node scripts/module-map.js`; all H1/H2 modules in WIRED) | see H2 notes below. Migration 370 |
| H3 Exits and rules | built and merged 2026-12-22; paper session pending | 114 / 163 (with H0) | +4 new modules (rules/runtime, rules/stage, rules/context, tripwire/manager); rules/* and tripwire/* reachable. Switches: `hookup.h3_rules`, `hookup.h3_tripwires`. H2.2 / H2.3 / H2.5 hand-off notes under H3 |
| H4 Alerts and connection visibility | done 2026-12-22 (merged 2026-12-22) | 116 / 167 on the branch (main + H4) | +14 H4 modules reachable, incl. 7 new files (connection-status too): notifications index/commands/healthchecks (+ new settings, alert-policy), broker restart-window/clock-drift/request-tracker (+ new request-tap, gateway-probe, connection-alerts), new startup/h4-wiring. H4.10 done. Migration 340. H4 tasks in the YAML are `enabled: false` pending Eli. Pending: phone and real-Gateway checks (see H4 notes) |
| H5 Data quality | done, merged 2026-12-22 | +9 wired (+2 new) | H5.1-H5.7, 7 integration test files; real Gateway / paper session checks pending, see H5 notes |
| H6 Attribution and Control verification | code done, merged 2026-12-22 | 107 / 160 (on main d79eaf7) | +5 wired: logging/attribution, rollup, query, control/leak-detector, session-verification. Switch: `hookup.h6`. Rollup task in the YAML, off. Pending: paper harness afternoon (exit check), instance-drawdown enforcing after H3 merge, leak checks meaningful after H2/H3 (see H6 notes) |
| **All of H0–H6 merged into main 2026-12-22** | merged (integration merges, suite 158/158 files) | 167 / 177 from app.js (`node scripts/module-map.js`) | Merge order H1/H2, H3, H4, H5, H6 onto main d79eaf7. Migrations 340 (H4) and 370 (H2) applied to the real DB with the merge. Scheduled tasks on: H0's six plus H4's five; everything else `enabled: false`. H6's lastBarCloseCents copy removed (routes/strategies.js now calls orderManager.lastPriceCents). Paper-session checks for H1–H6 still to run on DUR448597 |
| H7 Multi-instance, live readiness | H7.1, H7.2, H7.4, H7.5 built 2026-12-24 on branch `holiday/4-parallel-strategies`, not merged; H7.3 (live promotion) not started | 170 / 177 files' modules (`node scripts/module-map.js`) | Switches: `hookup.h7`, `h7_instances`, `h7_routing`. See H7 notes |

Target at the end of H7: 152 of 155 modules reachable (156 minus the deleted `core/system-state`). The three that stay unreachable on purpose are the script-only tools: `core/migrations`, `control/control-scenario` and `testing/chaos-injector`. If `core/durability` is retired in H1.9, the target becomes 151 of 154.

## 7. H1 notes (2026-12-22, branch `hookup/h1-h2-rebased`; the original `hookup/h1-h2` is frozen at 49f3253)

All ten steps are committed, one per step, with integration tests in `test/hookup-h1/` (real dispatcher, order gateway, order manager, journal and scheduler; fake IBKR `test/mocks/mock-ib-gateway.js` via `test/mocks/hookup-harness.js`). Switches: `h1` plus one `h1_*` key per step in `config/system.yaml` (read by `src/core/hookup.js`, same file as H0's).

| Step | Where it landed | Test |
|---|---|---|
| H1.1 crash recovery | `src/startup/account-readiness.js` (`prepareAccount`, orchestrator step 9): IBKR open orders and today's executions replayed into the order manager, then `crashRecovery.performRecovery({ accountId, resolve })` | `crash-restart.test.js` (kill with an open position, stop fills while down, restart) |
| H1.2 graceful shutdown | `src/safety/shutdown-wiring.js`, `app.js`; order gateway entry blockers | `graceful-shutdown.test.js` (SIGTERM during an open order) |
| H1.3 watchdog | `src/safety/watchdog-wiring.js`, task `watchdog_check` (every minute plus 30 s later) | `watchdog.test.js` (naked position) |
| H1.4 wind-down | `src/safety/wind-down-wiring.js`, tasks `wind_down_start` (close-15m) and `wind_down_tick`, Control Center button | `wind-down.test.js` (simulated 15:45, flat at 15:57) |
| H1.5 policy | `trading-mode-policy.applyPolicy()` used by break classifier, account-state, market-data-type, watchdog, readiness, disk | `trading-mode-policy.test.js` |
| H1.6 expectations | order manager registers one per execution; `expected` classifier registered | `expectations.test.js` |
| H1.7 scheduled reconciliation | `src/scheduler/handlers/safety.js` wraps `reconcile_*`; protective-stop check after every readiness check | `scheduled-reconcile.test.js` |
| H1.8 process health | `src/core/process-health.js`; Disk card on the health page; registry PERS-010 `disk_space_critical` | `process-health.test.js` |
| H1.9 durability | retired (measured 0.014 ms per insert on a copy of the real database) | - |
| H1.10 entry gate | per-account gate in `account-readiness.js`, enforced by the order gateway | `entry-gate.test.js` |

**Found and fixed on the way** (they affect every phase):
- `config/scheduled-tasks.yaml` was never loaded: the `scheduled_tasks` table was empty and no recurring task had ever run. Settled on main (Eli, 2026-12-22): main's `src/scheduler/task-config.js` loads the YAML at startup and `enabled: true` is the only switch. The H1/H2 tasks (`watchdog_check`, `wind_down_start`, `wind_down_tick`, `chase_orders`) are in the YAML as `enabled: false` until Eli switches them on; `end_of_day_flatten` stays off (swing strategies hold overnight).
- Session-relative schedules (`close-3m`) re-ran on every tick after their time (`calculateNextRun` returned today's time when it had passed).
- The risk gate let entries through in `wind_down` and `flatten` mode.
- `crashRecovery.performRecovery` would have flagged every working GTC stop as an orphan at each restart.
- No reconciliation break classifier was registered in production: every difference counted as genuine.

**Deliberately not done:** the watchdog does not check connection state (owned by H0's connectivity events) or stale market data (owned by H5's staleness). Disk emergency (2%) raises the same cause and does not shut MIDAS down. The plan asked for the watchdog every 30 s from a task; the scheduler resolves minutes, so the task runs a second pass 30 s later.

**Pending (needs Eli or a paper session):**
- Restart MIDAS on the merged code outside market hours, then check the startup log for step 9/10 lines (`entries OPEN`), `Loaded N scheduled task(s)`, and no `trading-mode-policy.yaml` errors.
- Paper exit criterion: one Control harness afternoon ending with the automatic wind-down to flat (15:45 wind-down, 15:57 flatten).
- Done at the end of H2: the H1 and H2 modules are in the WIRED list of `test/constraints/module-reachability.test.js`, `core/durability` in RETIRED.
- The Mac's data disk was at 9.9% free on 2026-12-22: the health page shows Disk amber; at 5% MIDAS goes reduce_only.

## 8. H2 notes (2026-12-22, branch `hookup/h1-h2-rebased`)

One commit per step, integration tests in `test/hookup-h2/` (same harness and fake IBKR as H1). Switches: `h2` plus one `h2_*` key per step in `config/system.yaml`.

| Step | Commit | Where it landed | Test |
|---|---|---|---|
| H2.1 state machine | 9242cde | every status change goes through `setStatus` → `stateMachine.transition()`; illegal ones logged and refused | `state-machine.test.js` |
| H2.2 pacer | a9c254b | `orderManager.submitPaced`: a bracket is queued as one item (exits first), broker ids allocated and guards re-run at send time; 10 messages per second | `pacer.test.js` |
| H2.3 fills, commissions | aa8817f | `fillHandler.adjustProtectiveStop` resizes the stop/target at IBKR on partial fills; `commission.handleCommissionReport` (IBKR's Double.MAX treated as "no value", realized P&L = IBKR realizedPNL × 100) | `fills.test.js` |
| H2.4 fill barrier | 2eb79d7 | not wired: evaluation is synchronous, so a fill can never land mid-evaluation | `fill-barrier-not-needed.test.js` (fails if evaluation becomes async) |
| H2.5 post-trade | fa4c5ff, e54f836, ccc7417 | after each fill: price tolerance (non-protective orders only), protection present at IBKR; a naked position raises its cause through the policy. An armed MIDAS tripwire alone does not count as protection. Flatten closes are priced at the last bar (≤15 min) and a miss is info only | `post-trade.test.js` |
| H2.6 routing | b0f43cd, 50f4abf | gateway asserts the account; entries for another account's instance refused; exits always sent (logged and alerted); foreign executions/open orders ignored | `routing.test.js` |
| H2.7 inactive | eec2386 | `inactiveClassifier`: rejected, temporary (stays working, reason kept), terminated; every rejection alerted, critical when protective | `inactive.test.js` |
| H2.8 modifications | 2f7004c | `orderManager.modifyWorkingOrder` through the replace tracker (migration 370: stop prices, failure reason); timeouts in the watchdog task; unresolved ones checked against IBKR at readiness | `modifications.test.js` |
| H2.9 chaser | dccb507 | task `chase_orders` (60 s, `enabled: false`) reprices or abandons unfilled entry limits | `chaser.test.js` |
| H2.10 time in force | 1bf6ce3 | order builder uses `tif`; protective orders GTC; after each fill the open-order view is checked, non-GTC stop at IBKR is a critical alert | `tif.test.js` |
| H2.11 circuit breaker | a0640a0 | real positions per instance; closes through `orderManager.flattenAccount(accountId, {instanceId})` | `circuit-breaker.test.js` |

**Found and fixed on the way:**
- Post-trade naked-position check would have counted a MIDAS-side tripwire as protection.
- The routing check refused `scripts/place-test-bracket.js` (instance on another account) and emergency exits; the script now picks an instance on the chosen account, and exits are never refused.
- Commission reports with IBKR's "no value" (Double.MAX) would have been booked as huge commissions.

**Deliberately not done:**
- H2.4: no fill barrier needed (see above). `safety/fill-barrier` stays unwired; it duplicates `routing-assertion`. Deleting it and its two tests is Eli's call.
- Post-trade limit, exposure and daily-loss checks are not wired (the risk gate already covers them before the order).

**Pending (needs Eli or a paper session):**
- Restart MIDAS on the merged code outside market hours (picks up migration 370 and the new code).
- Paper exit criteria: `scripts/place-test-bracket.js --send` on the paper account, then one Control harness run with zero state-machine violations in the log.
- Switch on the new tasks when wanted: `watchdog_check`, `wind_down_start`, `wind_down_tick`, `chase_orders` (all `enabled: false`).
