# MIDAS paper-trading program: plan

Status: draft v2, updated 2026-12-21 after a full read of the v2 repo (MIDAS2, HEAD `d62c6e0`). Full findings are kept outside the repo.

## Goal
Run multiple strategies on an IBKR **paper** account with $100,000 starting capital, get a trustworthy daily report, and change strategies only on evidence. No real money. Moving to live money is a separate decision made by Eli alone, outside this plan.

## Ground rules
- Paper only. Claude never touches the IBKR account; Midas trades, Claude reads results and changes code.
- Code changes go on branches; Eli approves merges to main.
- Don't trust the numbers until Phase 3 says so. Every metric must be reproducible from raw fills.
- Strategies are judged on a 20-trading-day cycle, not daily.
- Test the running app, not the docs or test counts. A module counts as done only when the running app calls it.

## Phase 0: Current state (done, 2026-12-21)
v2 has a sound design (one process, SQLite, persisted halt causes, connection supervisor, strategy contract, risk gate, order state machine, large test suite) but the running app only connects to a paper Gateway and watches bars.

| Area | State |
|---|---|
| IBKR connection | Works on the dev Mac; reconnect/backoff wired. Gateway restart/2FA windows not handled specially. Client-ID validation bug. |
| Paper/live safety | Weak. Live account enabled in config; no check that the connected account is the paper one. |
| Scheduler / calendar | Timing works; holidays and early closes ignored. |
| Strategies | Contract is good. No real strategies; only a random test harness. One instance at a time. |
| Order path | Built, not wired. Nothing submits to IBKR. Bracket, short-entry, ID-mapping and price-fallback bugs. |
| Sizing / risk | Notional-cap sizer on NetLiq, not yet fixed-fractional. Unwired; paper risk limits file not loaded. |
| Halt / flatten / kill switch | Halt persistence fixed. Kill switch and wind-down report success without acting. No end-of-day flatten. |
| Reconciliation | Nothing compares with IBKR. |
| Trade records | Schema drift breaks order/fill writes. No orderRef, commission, quotes or equity snapshots. |
| Alerts / logging | Alerts silently dropped; file logger never initialised. |
| Deployment | Not deployable as committed (service file points at a missing entry point; deploy script skips migrations). Never deployed to a server. |
| Tests | 80 of 96 test files pass; 16 fail, 11 from the same schema drift. |
| Repo | MIDAS2 is public; kept outside the repo. |

v1 audit items: halt persistence and TypeScript fixed; sizing fixed in code but unwired; client order IDs partial; order emitter and emergency flatten still open in new forms.

The earlier "it opened and closed positions" was most likely `scripts/run-phase4-integration.js`, which sends 10-share market orders with no stops and bypasses the pipeline.

## Phase 1: Make it able to trade safely (integration)
Goal: one complete, protected bracket trade through the real pipeline on paper, with every record correct. This is the work the v2 plans call "wiring" and is the bulk of the remaining effort.
1. **Housekeeping first:** repo visibility and credential rotation (details kept outside the repo); disable the live account in config and DB; add an account check (connected account must match config and be a paper "DU" account, port must match mode) that refuses to trade otherwise.
2. **Fix schema drift:** reconcile code with migration 201 (account_id everywhere, dropped columns); get all 96 test files green; make `npm test` run all three test styles.
3. **Wire the order path:** session runner gets the pipeline and order manager; schedule the pacer; connect submit/cancel to IBKR. Send the client order ID as `orderRef`; map IBKR order IDs and permIds back.
4. **Fix the bracket:** parent and first child `transmit:false`, last child `true`; numeric parentId; no $100 fallback (block instead); use the quote-aware bracket pricer; shorts get brackets; flips handled or disallowed.
5. **Capture the record:** execDetails with IBKR exec time and permId, commissionReport into fills, quote snapshot (bid/ask/mid, age) at signal and at submit, account snapshots (NetLiquidation) at open, close and every N minutes.
6. **Safety that acts:** kill switch and wind-down wired to cancel-all and close-all; end-of-day flatten for day-trade instances; reconciler against IBKR positions, open orders and executions; naked-position detector; crash recovery at startup.
7. **Alerts that arrive:** Telegram initialised, outbox actually sent, Healthchecks pings; file logger initialised.
8. **Calendar:** load real trading hours so holidays and early closes are respected (fail closed).
9. **Sizing:** fixed fractional risk per trade (risk % of NetLiq ÷ stop distance), with a notional cap; load `risk-limits-paper.yaml`.
- Exit: on the paper account, a Control Strategy bracket enters, its stop and target are live at IBKR, it exits, and orders, fills, commission, quotes and P&L in MIDAS match IBKR's own execution records exactly. Kill switch tested on purpose and flattens.

## Phase 2: Server and first real strategies
- Server: stand up the VPS (Hetzner per docs, or Eli's choice): Node, IB Gateway paper via IBC, systemd units fixed and unified, Gateway password off the command line, backups. Handle the nightly restart and Sunday 2FA.
- Reset paper account to $100,000.
- Multi-instance: allow several strategy instances to run side by side (pipeline is currently a singleton). Versioned strategy files so a locked version and a new variant can run together.
- Port the first 2-3 strategies (Eli to choose; e.g. one intraday, one swing) from their TradingView definitions into the strategy contract, each with its own stop/target/time-exit rules.
- Exit: one full session with all strategies at minimum size, every order accounted for on both sides.

## Phase 3: Validation and hardening (QA period)
Purpose: prove the data is right before any strategy result counts.
- **Fill reconciliation:** every MIDAS fill matched to an IBKR execution (Flex Query / execution report): quantity, price, time, commission.
- **Independent P&L:** recompute daily P&L, positions and cash from raw fills with a separate script; must match MIDAS and the IBKR statement.
- **Slippage:** paper fills are optimistic. Measure fill vs bid/ask/mid at signal and at submit (side-adjusted). Apply a conservative haircut on top of paper fills (spread-crossing plus a bps charge, larger for thin names and open/close). Report raw and adjusted P&L; judge strategies on adjusted.
- **Market data:** spot-check bars against an independent source.
- **Edge cases:** partial fills, rejects, cancels, exchange halts, gaps, short-borrow availability, duplicate orders, restarts mid-session, Gateway nightly restart, DST, early closes, corporate actions.
- **Safety:** kill switch, wind-down, end-of-day flatten, reconciler break and live-account guard each tested on purpose.
- Exit: 10 consecutive trading days with zero unexplained discrepancies (threshold to agree, e.g. $1 or 1 share), all edge cases handled or logged as known.

## Phase 4: Daily reporting pipeline
- MIDAS writes an end-of-day results file (trades, fills, quotes at signal, positions, account snapshots, per-strategy P&L) and pushes it to the private repo (e.g. `results/YYYY-MM-DD.json`).
- Nightly run at 2:00 AM Denver, Tue-Sat (covers Mon-Fri sessions). Reads results, runs the reconciliation checks, updates a Google Sheet, writes a short report ready by morning.
- Per strategy and portfolio, for day / week / quarter / since start: net P&L (raw and slippage-adjusted), max drawdown, current drawdown, Sharpe, Calmar, number of trades, win rate, profit factor, average win/loss, exposure.
- Sharpe and Calmar shown on rolling windows only; flagged as unreliable under ~20 trading days. (No such metrics exist in MIDAS today; they are built here from the equity curve added in Phase 1.)

## Phase 5: Strategy cycle
- Each strategy has an ID and version. Locked versions never change; a tweak is a new variant running alongside.
- Capital allocation per strategy: fixed fractional risk (per strategy, set in Phase 2).
- Every 20 trading days: review each strategy, recommend keep / lock / retire / spin up a variant. Eli decides.
- Daily report may note issues but does not change strategies between cycles, except for bugs.

## Open questions
- Repo visibility before plans and results are pushed (kept outside the repo).
- Which strategies first, and are their rules already defined in TradingView/PineScript?
- Server: does the VPS exist yet, or is everything still on the Mac?
- Is the local `midas.db` built from these migrations?
- Kraken/BTC perp adapter (`docs/crypto/CRYPTO_BROKER_PLAN.md`): in scope here or later?
- Discrepancy threshold for the Phase 3 exit.
