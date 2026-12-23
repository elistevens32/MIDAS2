# MIDAS multi-strategy paper trading: development plan

Status: draft for Eli's review, 2026-12-23 (revised the same day with Eli's answers on budgets, strategies and market data). Planning only; no code has changed.
Companion file: `to-do-plans/PRIMARY_DAY_STRATEGY_STUB.md` (Eli's primary day-trading strategy, to be filled in).

## Summary

- **Where we are.** The order path works: on Dec 23, `scripts/paper-round-trip.js` told MIDAS to place 6 SPY round trips on paper account DUR448597. All filled, were recorded and ended flat (-$12.40, all commissions). Control did not run. The script placed those trades, not the Control strategy.
- **Why Control can't run yet.** MIDAS strategies act on 5-second bars from IBKR's live feed (`reqRealTimeBars`). The paper account has no API market data, so IBKR refuses those bars (error 420). No bars means no evaluation, and no evaluation means no trades. Fixing this is a data subscription shared to paper, not code.
- **Why the paper UI is empty.** The paper dashboard (`/strategies/paper`) reads only the local database. Its chart draws stored bars, and stored bars come only from the live feed that IBKR is refusing, so the chart has nothing to show. The trade markers and position overlays are drawn on top of those bars. The stats panel can show today's trades for `harness-SPY`, but only if the app server is reading the same database the round-trip script wrote to. No page shows a trade list yet, even though an API for one already exists (`/strategies/api/paper/:id/trades`). Details in section 2.
- **Good news for scaling.** Most of the plumbing for many strategies in one account is already there. Each strategy instance has its own positions (`positions` is keyed by account, instance and symbol), its own fills and orders, and its own round-trip attribution (`src/logging/attribution.js`). Reconciliation already sums every instance's position per contract and compares the total with IBKR. Slippage capture (`src/analytics/slippage.js`) already records decision, submission and fill prices. What's missing is mostly the layer on top: versioned strategy files, equal capital budgets, the trade list, tear sheets, a comparison view and the nightly loop.
- **The main risk is statistical.** With 20 to 50 variants, a one-month leaderboard mostly picks luck. With 20 strategies that have no edge at all, the luckiest one will typically show an annualized Sharpe of about 6.8 after 20 trading days (section 6.4). The plan builds in a trial count, minimum samples and out-of-sample checks so the loop doesn't chase noise.
- **Equal footing needs no extra IBKR accounts.** Every strategy gets $25k of virtual capital and 0.25% risk per trade, about $62.50 (Eli, Dec 23; first set at $100k, lowered the same day). These are numbers in MIDAS's config that every new instance inherits automatically. All strategies still trade through the one paper account, DUR448597. The real limit is that account's buying power, so MIDAS caps the dollar size of each position and of all open positions together (section 4.3).
- **Strategies.** Control is a plumbing test only and is retired once real strategies run. The real strategies are ORB (built first, because its rules are known) and Eli's primary day-trading strategy (stub, rules coming). A third real strategy is picked later.
- **Order of work.** Phase 0 is still the MVP: Control trading by itself for a full session. Then visibility (UI, trade list, daily sheet), then ORB and the primary strategy, then a QA period, then full tear sheets and the comparison view, then the nightly loop, then scaling to 20 to 50. Section 9 has the phases and section 10 the open questions.

## 1. Ground rules (carried over)

- IBKR paper only, account DUR448597, $100k account balance. Each strategy has its own $25k virtual capital inside MIDAS (4.3). Live money is Eli's decision alone.
- Claude never connects to IBKR, never touches the account and never places trades. MIDAS trades on Eli's machine or server.
- Code changes go on branches; Eli approves every merge.
- A locked strategy version never changes. A tweak becomes a new versioned variant.
- Strategies are judged on 20-trading-day cycles.
- Nothing counts until the validation period passes: data, fills and slippage checked. Paper fills are optimistic.
- MVP first (Eli, Dec 21). Everything below waits on Phase 0. Scope that threatens that is flagged.

## 2. The paper UI: what it reads and why it's empty

What the page does (from the code on `main`, b88004f):

| Part of `/strategies/paper` | Source | Why it's empty now |
|---|---|---|
| Instance list | `strategy_instances` rows for the paper account in `config/accounts.yaml` (DUR448597) | Should list `harness-SPY` (plus disabled QQQ, IWM, TLT) on Eli's real database. If it's empty, the app is reading a different database or the migrations haven't run. |
| Chart | `/chart-data/bars/:symbol`, which reads the `bars` table through `src/data/bar-store.js` (5-minute bars by default) | Bars are written by the session runner from IBKR's 5-second real-time bars. IBKR refuses them on paper (error 420), so nothing is stored. The page shows "No Bar Data Available". |
| Trade markers and position lines | `/chart-data/fills/:symbol` and `/chart-data/positions/:symbol` | They are drawn on the chart after the bars load. With no bars there is nothing to place them on. |
| Stats panel (today's P&L, trades, win rate) | `/strategies/api/paper/:id/stats`, which uses `attribution.getForInstance` over `fills` | Should show the 6 round-trip trades for `harness-SPY`, if the app server and the script share `data/midas.db`. "Today" starts at the server's local midnight. |
| Trade list | API exists (`/trades`, `/decisions`, `/chain/:id`, added in H6.3) | No page calls it. |
| Live updates | Page loads once; stats are fetched per instance click | No push from the trading process for P&L or positions. |

To confirm on Eli's machine (5 minutes, read-only):
1. Is `node app.js` running while you look, and does `/strategies/paper` list `harness-SPY`?
2. Click `harness-SPY`. Does the stats panel show 6 trades and about -$12.40 today?
3. `sqlite3 data/midas.db "select count(*) from bars where symbol='SPY'"`. Expect 0 or only historical bars.

What hooking it up takes (Phase 1):
- **Data first.** With the subscription shared to paper, the session runner stores bars and the chart works with no UI change. That's Phase 0.
- **Historical backfill for the chart.** Fill the chart from `reqHistoricalData` (already used in `src/scheduler/handlers/session.js` for gap repair) so it isn't blank before the first live bar or on weekends.
- **Trade list table** on the instance panel, from the existing `/trades` API (columns in section 5).
- **Account strip**: account net liquidation, cash, open positions, day P&L from IBKR's account summary (`src/broker/account-summary.js`), next to the sum of all instance books, with any difference shown in red. That difference is the attribution check.
- **Live refresh** through the existing server-sent events module (`src/ui/sse.js`): position, last price, unrealized and realized P&L per instance, every few seconds.
- **Strategies overview page** (new): one row per instance with version, status, today's net P&L, cycle-to-date net P&L, max drawdown, trades, and days live. Section 6.5 has the comparison chart.

## 3. Phase 0: Control runs by itself (the MVP)

Done when: `node app.js` runs a full regular session on DUR448597, `harness-SPY` opens and closes paper positions on its own from live bars, the database matches IBKR at the close (positions, orders, fills), and the account ends flat.

Steps:
1. **Eli:** add the US equity data subscription on the live login in Client Portal and turn on market data sharing to the paper user (done Dec 23, sharing from the live user). Then restart the paper Gateway, run `scripts/verify-gateway.js --port 4002` and confirm 5-second bars arrive for SPY with no error 420 (no permission), 354 (not subscribed) or 10197 (competing live session).

   **One data session at a time.** IBKR market data shared to paper is tied to the live username, and IBKR serves it to one session at a time. If the live user is logged in elsewhere while MIDAS runs (Client Portal, TWS, IBKR Mobile, the website's trading screens), the paper session can lose its data and IBKR reports error 10197. While MIDAS trades, avoid logging in to the live user anywhere that shows quotes, or check after doing so that bars are still arriving. MIDAS should alert on 10197 (Phase 1). Check the exact behaviour on this account in the first week rather than relying on this description.
2. **Eli or a Mac session:** start `node app.js` before the open with `MIDAS_NO_TRADE` off for paper only. The paper-only guard still blocks live.
3. Let the scheduled tasks run the day: `session_open`, Control cycles, `end_of_day_flatten`, `session_close`, `post_session_reconcile`, `daily_summary`.
4. After the close: compare `control_cycles`, `orders` and `fills` with IBKR's executions for the day. Write down every difference.
5. Check the paper dashboard shows the chart, markers and today's stats.

Open item from earlier (still waiting): the trading gate as built, DAY stops and targets, and skipping the flip's second leg after 15:45 ET. Defaults stand unless Eli says otherwise.

Control's role after Phase 0: it stays as a plumbing test. It runs on its own after code changes to the order path, or for a day when something looks wrong, and is otherwise disabled once ORB is running. Its results never appear on leaderboards.

## 4. Many strategies in one IBKR paper account

### 4.1 Per-strategy books (mostly built)

IBKR nets everything in one account: two strategies long and short 100 SPY show as flat. MIDAS keeps its own book per instance:
- Every order carries `instance_id`; every fill is matched to its order by IBKR execution id; positions are kept per account, instance and symbol.
- Attribution groups each instance's fills into round trips and computes gross P&L, commissions, net P&L, expectancy and drawdown.
- Reconciliation already sums instance positions per contract and compares with IBKR.

To add:
- **Daily attribution check**: the sum of all instance net P&L for the day plus any unattributed fills must equal IBKR's realized P&L for the day, within a few cents. If it doesn't, that day's tear sheets are marked unverified.
- **Unattributed bucket**: fills MIDAS can't tie to an instance (manual trades, the round-trip script) go to a named `unattributed` book, never into a strategy.
- **Per-instance commissions**: IBKR's commission report arrives per execution; keep it on the fill (already done by `orders/commission`), never prorated.

### 4.2 Two strategies on the same symbol

Recommendation: let instances trade independently, each with its own bracket, and rely on attribution.
- IBKR sees two independent order sets. Net position can be zero while each instance has a stop working. That's fine; when a stop fills it belongs to its instance.
- **To verify with IBKR on paper:** whether an order that would trade against our own resting order on the same account gets rejected or cancelled (self-trade prevention). If it does, MIDAS needs a rule, for example delaying the second order or skipping it and logging `blocked_self_cross` so it doesn't distort the strategy's stats.
- Short availability and locate failures are logged per instance as `blocked_shortability`, not counted as losses.
- Alternative if this proves messy: one position per symbol per account, first signal wins. Simpler, but it biases results toward faster strategies. I don't recommend it.

### 4.3 Capital and sizing (decided Dec 23)

Eli's #1 metric is net profit, and net profit is only comparable if every instance plays with the same budget. Eli chose $25k virtual capital and 0.25% risk per trade (about $62.50) for every strategy, Dec 23.

**No separate paper accounts.** Virtual capital is a bookkeeping number, not money in an account. One defaults block in config sets it, and every instance inherits it unless it overrides:

```yaml
# config/strategies/defaults.yaml (proposed)
virtual_capital: 25000         # dollars, per instance (Eli, Dec 23)
risk_per_trade_pct: 0.25       # of virtual capital = $62.50 (Eli, Dec 23)
max_position_notional: 5000    # dollars per position (Eli, Dec 23)
max_instance_notional: 25000   # all open positions of one instance = its capital, no leverage
```

Creating a new variant is one new entry in `instances.yaml` (or one row written by the nightly loop); nothing is set up at IBKR. MIDAS computes each instance's returns, Sharpe and drawdown % on its own $25k, so adding instances never changes another instance's numbers.

**What the real account has to cover.** Every instance still sends real orders to DUR448597. So at any moment the open positions of all instances together must fit inside that one account's buying power. The $100k paper account (a margin account) typically gets intraday buying power of several times its equity under US day-trading rules (often quoted as up to 4x); read the actual figure from the account summary MIDAS already pulls, rather than assuming it.

**Sizing a trade.**
1. Shares = $62.50 / (entry price - stop price), rounded down. Every trade risks the same $62.50.
2. Skip the entry if shares x entry price is above `max_position_notional` ($5,000). The trade is not shrunk to fit, so risk per trade stays equal.
3. Skip the entry if it would push the instance past `max_instance_notional` ($25,000, so at most five full-size positions open at once).
4. Refuse the entry if it would push the whole account's open notional past a share of IBKR-reported buying power (suggested 80%).

**Caps (decided Dec 23).** $5,000 per position and $25,000 of open positions per instance, equal to its capital, so no leverage. The cap is a ceiling, not the usual size: a $50 stock with a $1 stop is 62 shares, about $3,100, well inside it.

**Where the cap bites.** Tight stops on pricier stocks. A $200 stock with a 50-cent stop is 125 shares, about $25,000, so that entry is skipped. ORB uses tight stops, so it will skip more entries than a wide-stop strategy, and its results will lean toward cheaper stocks and wider ranges. Every sheet shows how many entries were skipped for size, so this is visible. If it skips too much, the fix is a variant (for example a far-side stop or a cheaper universe), not changing the cap for one strategy.

**Commissions weigh more at this size.** The Dec 23 round trips cost about $2 each in commissions (6 round trips, $12.40). Against $62.50 of risk, that's about 3% of 1R per trade. A strategy needs an edge comfortably above that to show a profit, so every sheet shows commissions as a share of gross P&L (6.2), and the nightly loop should treat a variant that trades more often as paying more for it. Check IBKR's paper commission plan (fixed or tiered per share) before comparing with live costs.

**Account capacity.** At $25k per instance, a $100k account holds four instances fully invested without leverage, and more with intraday buying power. In practice instances are rarely fully invested at the same time; MIDAS checks the account-wide limit in step 4 on every entry.

**When it doesn't fit.** An entry skipped in step 2, 3 or 4 is logged as `blocked_capacity` and excluded from that strategy's results, with a count on its sheet. MIDAS does not shrink the order to squeeze it in, because then trades would no longer risk the same amount. If capacity refusals become common, that's the signal to move the long tail to shadow mode (4.6).

**Resetting the paper account.** IBKR lets you reset a paper account's balance from Client Portal settings. MIDAS's virtual books don't depend on the IBKR balance, so a reset doesn't change any strategy's numbers, but it should be recorded in the event log and done on a weekend with the account flat.

### 4.4 Versioned strategy files

Today a strategy is one module (`src/strategies/test-harness.js`) loaded by name, and the instance row holds `strategy_name`, `version` and `params`. Proposed layout:

```
src/strategies/
  control/v1.js              # test harness, plumbing only
  orb/v1.js                  # first real strategy, section 8.2
  primary-day/v1.js          # Eli's strategy, section 8.1
config/strategies/
  defaults.yaml              # virtual capital, risk per trade, caps (4.3)
  instances.yaml             # one entry per running instance
  locked.json                # sha256 of each locked file + params
```

- An **instance** = strategy name + version + params + symbols + risk budget, with an id like `orb-v1-p03`.
- **Locking**: when a version or param set starts its first 20-day cycle, its file hash and params go into `locked.json`. A test fails if a locked file changes. A tweak is a new file (`v2.js`) or a new param set, which is a new instance.
- **Registry**: `strategy_instances` gains `cycle_start`, `status` (shadow, paper, retired), `parent_instance` (what it was derived from), `trial_number` and `hypothesis` (one line: what the change is meant to improve).

### 4.5 Strategy contract v2

The contract today is `evaluate(context) -> { targetPosition, nextState }`. That's enough for Control, but a day-trading strategy needs its own exits. v2 adds an optional `exits` block: stop price, target price, time stop, and end-of-day exit time, which the order builder turns into the bracket. Without it, the bracket pricer's defaults apply as now.

### 4.6 Scaling to 20 to 50 instances

Limits to plan around:
- **Market data**: IBKR caps simultaneous market data lines (100 by default) and real-time bar subscriptions, and paces requests. Subscribe once per symbol and fan the bars out to every instance that wants them. Check the current limits for this account before designing around a number.
- **Order rate**: IBKR paces messages per second; the existing pacer (`orders/pacer`) handles bursts, but 50 instances reacting to the same 9:35 bar is a burst. Test it.
- **Capacity**: see 4.3.

Recommendation: **shadow mode** for the long tail. A shadow instance runs the same code on the same bars and records the orders it would have sent, filled by a fill model (next bar's open plus a slippage allowance taken from the real paper fills of the same symbols). Only the champions and a few challengers send real paper orders. Shadow results are labelled as shadow everywhere. This lets 50 variants run without crowding the account, and the real paper instances keep the fill model honest.

## 5. Per-trade list (every strategy, every day)

One row per round trip. All of it comes from data MIDAS already stores, except MAE and MFE, which need the bars during the trade.

| Column | Source |
|---|---|
| Date, instance, strategy, version | `strategy_instances` |
| Symbol, side (long/short), quantity | `orders`, `fills` |
| Entry time, entry price | first entry fill (average if several) |
| Signal price, entry slippage (bps) | decision price from `analytics/slippage.js` vs fill price, signed so positive = cost |
| Exit time, exit price | last exit fill |
| Exit reason | target, stop, time stop, end of day, kill switch, manual (from the order type that closed it) |
| Hold time | exit time - entry time |
| Gross P&L, commissions, net P&L | `attribution` |
| R-multiple | net P&L / initial risk (entry - stop) x quantity |
| MAE, MFE | worst and best price against entry while open, from 5-second bars |
| Chain link | decision id, to open the full decision -> order -> fill timeline (`/chain/:id`) |

Output: a table in the UI and a CSV per instance per day (`reports/YYYY-MM-DD/<instance>-trades.csv`).

## 6. Tear sheets

### 6.1 Conventions

- One daily return series per instance: r = day's net P&L / virtual capital.
- Sharpe, Sortino and volatility are annualized with sqrt(252). Risk-free rate: 0 by default (intraday strategies hold no overnight cash risk), shown on the sheet.
- Every ratio is shown with its sample: days live and trade count. Under a minimum sample the number is greyed with "too few days".
- Net profit is the headline number on every sheet, as Eli asked. Next to it: max drawdown and days live, because net profit without those two can't be compared across instances.

### 6.2 What goes on each sheet

**Daily (per instance, after the close)**
- Trade list (section 5).
- Net P&L, gross P&L, commissions, commissions as % of gross P&L.
- Trade count, win rate, average win, average loss, largest win and loss.
- Average entry slippage in bps and in dollars.
- Intraday max drawdown, time in market.
- Rule blocks and capacity blocks (signals that didn't become trades, and why).
- Not on the daily sheet: Sharpe, Sortino, Calmar. One day can't support them.

**Weekly (week and cycle-to-date)**
- Everything daily, totalled.
- Profit factor = gross profit / |gross loss|.
- Payoff ratio = average win / |average loss|.
- Expectancy per trade = win rate x average win - loss rate x |average loss| (dollars and R).
- Max consecutive wins and losses.
- Max drawdown and drawdown duration (longest time below a previous high).
- SQN = sqrt(n) x mean(R) / std(R), with n capped at 100.
- Rolling 20-day Sharpe, marked as noisy.

**Monthly and quarterly (and since inception)**
- Sharpe = mean(daily r) / std(daily r) x sqrt(252).
- Sortino = mean(daily r) / downside deviation x sqrt(252), downside deviation taken over all days (days above zero count as zero).
- Annualized volatility.
- Max drawdown, drawdown duration, recovery factor = net profit / |max drawdown|.
- Calmar, labelled honestly as "annualized return / max drawdown since inception" (the textbook Calmar uses 36 months, which no instance will have for years).
- Ulcer index = sqrt(mean of squared % drawdowns from the running high).
- Tail ratio = |95th percentile day| / |5th percentile day|.
- Best and worst day, % winning days, skew, kurtosis.
- Exposure (share of the session in a position), correlation with SPY.
- Probabilistic Sharpe Ratio (chance the true Sharpe is above 0, given the sample, skew and kurtosis) and the number of variants tried (6.4).
- Correlation matrix between instances (how many of the 50 are really different).
- Not shown under 6 months: CAGR. It extrapolates.

### 6.3 How much data before a number means anything

The standard error of an annualized Sharpe is roughly sqrt(252 / days) (Lo 2002, assuming independent daily returns):

| Days live | Standard error of annualized Sharpe |
|---|---|
| 20 | about 3.5 |
| 60 | about 2.0 |
| 126 | about 1.4 |
| 252 | about 1.0 |

So a 20-day Sharpe of 3 can't be told apart from zero. Win rate is similar: at 30 trades a 50% win rate has a 95% range of about 32% to 68%; at 400 trades, about 45% to 55%.

Days needed for 95% confidence that the true Sharpe is above zero (normal returns; fat tails and negative skew make it longer):

| True annualized Sharpe | Days needed |
|---|---|
| 1 | about 680 (2.7 years) |
| 2 | about 170 (8 months) |
| 3 | about 80 |
| 4 | about 45 |

Practical consequence: a 20-day cycle is the right rhythm for operations (retire obvious losers, start new variants), but it's too short to crown a winner unless the edge is very large.

### 6.4 Many variants: the multiple-testing problem

If you run N variants and pick the best, the best looks good partly by luck. Estimated annualized Sharpe of the luckiest variant when none of them has any edge:

| Variants | After 20 days | After 60 days | After 252 days |
|---|---|---|---|
| 20 | about 6.8 | about 3.9 | about 1.9 |
| 50 | about 8.1 | about 4.7 | about 2.3 |

(These are my own calculations from the expected maximum of N normal draws, so treat them as estimates.)

Guards built into the plan:
- **Trial count**: every variant ever run is counted, including retired ones. The count is printed next to every Sharpe.
- **Deflated Sharpe Ratio** (Bailey and López de Prado): the chance the best Sharpe beats what luck alone would produce given the number of trials. Promotion uses this, not the raw ranking.
- **Out of sample**: a variant proposed from data up to day X is judged only on what it does after day X. Its pre-launch numbers never count.
- **Minimum sample** for promotion or retirement decisions: a full 20-day cycle and at least 50 round trips. Obvious failures (for example, down more than 3x its expected daily loss for a week, or a code fault) can be stopped any time.
- **Promotion bar** (suggested): positive net profit over at least two cycles, Deflated Sharpe above 0.9 at the trial count, max drawdown inside its budget, and a positive result on real paper fills, not just shadow.

### 6.5 The comparison view

- **Equity curves**: one line per instance, cumulative net P&L in dollars on the same virtual capital, with SPY buy-and-hold on the same capital for reference. Filter by strategy family, status and cycle.
- **Leaderboard**: sorted by net profit, with max drawdown, days live, trade count, profit factor, Sharpe with its PSR, and a "too few days" flag.
- **Cycle view**: each instance's net profit per 20-day cycle side by side, so consistency is visible.

### 6.6 How sheets are produced

- MIDAS computes the numbers itself in code (a new `src/reporting/` module run by the existing `daily_summary` and `weekly_report` tasks), not Claude, so they're reproducible and tested.
- Output per day: `reports/YYYY-MM-DD/` with the trade CSVs, a `metrics.json` per instance, and an HTML tear sheet; plus the same data in the UI.
- Golden tests: fixed fill fixtures with hand-checked Sharpe, drawdown and profit factor values.
- Delivery: UI and files at minimum; Telegram summary (already wired in H4) once Eli sets the bot token.

## 7. The nightly feedback loop

Rhythm (Denver time, matching the earlier plan of about 2 AM Tue-Sat):

1. **After the close (MIDAS, automatic):** reconcile, compute metrics, write `reports/YYYY-MM-DD/`.
2. **Overnight (a scheduled Claude run, read-only on data):**
   - Reads the reports, the trial registry and the cycle calendar.
   - Writes a short analysis: what each instance did, anything broken (data gaps, rejected orders, attribution mismatches), and which instances are near a cycle decision.
   - On cycle boundaries only: proposes new variants. Each proposal names the parent instance, the single change, the hypothesis and the evidence. A cap on new variants per cycle (suggested 5) and a total trial budget keep the multiple-testing problem in check.
   - Writes proposals as code or config on a branch and posts a summary. Never edits a locked version, never touches IBKR, never places trades.
3. **Eli:** reviews and merges. New variants start the next morning, in shadow or paper as set.

Later, only if Eli says so: a standing permission for the loop to start new **shadow** variants without a merge, within the trial budget. Real paper variants would still need his merge.

Why not change strategies every day: a strategy changed daily never builds a sample, so its numbers are always the luck of the last few days. Daily review is fine; daily changes to a running variant aren't. New variants can start any day; each is judged on its own 20 days.

## 8. Real strategies

Control is a test, not a strategy (section 3). The real strategies, in build order:

### 8.1 Eli's primary day-trading strategy

Stub in `to-do-plans/PRIMARY_DAY_STRATEGY_STUB.md`. It lists what needs to be decided (universe, timeframe, entry, exits, risk, session rules) and what MIDAS must support for it. It becomes `src/strategies/primary-day/v1.js` once Eli describes the rules.

### 8.2 ORB v1 (opening range breakout)

Recommended as the first real strategy: its rules are standard and can be written now, while Eli writes up his primary strategy, and it exercises everything the primary strategy will need (strategy-owned stops and targets, a time window, end-of-day exit).

Proposed v1 spec (a starting point for Eli to change; once its first cycle starts, changes become variants):

| Item | Proposed v1 | Eli to confirm |
|---|---|---|
| Universe | Fixed list of liquid names: SPY, QQQ, and a handful of large caps (for example AAPL, MSFT, NVDA, AMZN, TSLA, AMD) | Which names |
| Opening range | High and low of the first 15 minutes (9:30 to 9:45 ET) | 5, 15 or 30 minutes |
| Entry | Long when a 5-second bar closes above the range high; short when one closes below the range low. Market order on that bar close | Long only or both sides |
| Filter | Skip if the range is wider than a set share of the average daily range (for example 50% of 14-day ATR); skip if the day's first bar is a halt or the symbol isn't shortable for shorts | Whether to filter |
| Trades per symbol per day | One | One, or one each way |
| Stop | Opposite side of the range (wider stop, fewer skips for size) or the range midpoint (tighter, more skips) | Which |
| Target | 2R, or none (exit by time) | Which |
| Time stop | No new entries after 11:00 ET; flat by 15:45 ET | Times |
| Sizing | Section 4.3: $62.50 risk, skip if over $5,000 | |

Variants the nightly loop is likely to propose later: 5 vs 30 minute range, midpoint vs far-side stop, 1R/2R/3R targets, volume filter, stocks-in-play universe from a gap scanner (the scanner is still deferred).

What MIDAS needs for ORB v1:

| Need | Status on `main` |
|---|---|
| Live 5-second bars, stored 1- and 5-minute bars | Built; waiting on Phase 0 data |
| Opening range from the first N minutes of bars | To write (a small indicator helper) |
| Market entry on bar close | Built (order builder supports MKT and LMT entries; no stop-entry orders, which v1 doesn't need) |
| Strategy-owned stop and target per trade | Missing: strategy contract v2 (4.5) |
| No entries after a set time; flat by end of day | End-of-day flatten built; entry cut-off goes in the strategy |
| Several symbols per instance | Watchlist and pipeline take a symbol per bar; needs a multi-symbol test |
| ATR filter | Needs daily bars (historical request at startup) |
| Shortability check | Built (`src/risk/shortability.js`) |

Testing path: unit tests on fixed bars, replay on stored historical bars, a few shadow days, then real paper orders and the first 20-day cycle.

### 8.3 Third real strategy

Not chosen yet. VWAP reclaim was second on Eli's earlier list (Dec 21); gap-and-go needs the scanner.

## 9. Phased roadmap

| Phase | What | Depends on | Done when |
|---|---|---|---|
| 0. MVP | Data subscription on paper; Control trades a full session by itself; reconcile | Eli's subscription | Section 3 criteria |
| 1. Visibility | Chart backfill, trade list in UI, account strip with attribution check, live refresh, daily sheet v1 (daily metrics only), unattributed book | 0 | One day of Control shows end to end in the UI and in `reports/` |
| 2. Real strategies | Contract v2 (exits), versioned files and lock check, defaults.yaml with equal budgets, sizing and notional caps, capacity gate logging, same-symbol test on paper; ORB v1 first, then primary-day v1 when Eli's rules are in; Control disabled except as a plumbing test | 1; Eli's rules for primary-day | ORB trades a full day, then ORB and primary-day trade a day together, with no attribution mismatch |
| 3. Validation period | Two 20-day cycles minimum: data gaps, fill quality vs bars, slippage vs signal, paper vs realistic fills, daily attribution check green | 2 | Eli signs off that results can be trusted |
| 4. Full tear sheets | Weekly, monthly, quarterly sheets, PSR, trial count, comparison view and leaderboard | 1 (can overlap 3) | Golden tests pass; sheets for every instance |
| 5. Nightly loop | Scheduled Claude run: analysis first, proposals on cycle boundaries, branch only | 4 | Two cycles of proposals reviewed by Eli |
| 6. Scale | Shared data fan-out, shadow mode with fill model, pacing tests, 20 to 50 instances | 3, 5 | 20+ instances for a cycle without capacity or pacing faults |

Scope notes:
- Phases 0 to 2 are the critical path. ORB v1 can be coded during Phase 1 since its spec doesn't wait on anyone, but it only trades after Phase 0 passes. Phase 4's math can be written while Phase 3 runs, because it's pure code over stored data.
- Scanner, multi-symbol universes and gap-and-go stay deferred, per the MVP rule, unless the primary-day strategy needs a scanner. If it does, that moves into Phase 2 and is the biggest scope risk in this plan.
- Phase 6 is the most likely to grow. Shadow mode is the cheapest way to get to 50 without fighting account capacity.

## 10. Open questions for Eli

Decided Dec 23: $25k virtual capital, 0.25% risk per trade (about $62.50), $5,000 max per position and $25k max open per strategy (entries over the cap are skipped and counted) for every strategy, set in MIDAS config with no extra IBKR accounts; Control is test-only; ORB and the primary strategy are the real strategies; plan stays in `to-do-plans/`. Market data sharing to paper is switched on.

1. **Data check**: after restarting the paper Gateway, does `scripts/verify-gateway.js --port 4002` now show SPY bars? That's the one thing blocking Phase 0.
2. **What the UI showed**: when you looked, was `node app.js` running, and did `harness-SPY` appear in the list with 6 trades today? That tells me whether the only problem is the missing bars.
3. **Account limit**: keep the whole account's open positions under 80% of IBKR-reported buying power?
4. **ORB v1 spec**: the "Eli to confirm" column in 8.2 (names, range length, long only or both, stop, target, cut-off time).
5. **Same symbol**: OK for instances to trade the same symbol independently (recommended), or one position per symbol?
6. **Shadow mode**: OK to run the long tail of variants in shadow (simulated fills) and keep real paper orders for champions and a few challengers?
7. **Nightly loop authority**: proposals on a branch only (recommended to start), or later a standing yes to start shadow variants without a merge?
8. **Variant budget**: how many new variants per 20-day cycle (suggested 5) and how many running at once?
9. **Promotion bar**: does the bar in 6.4 match what you want before a variant becomes a champion?
10. **Reports**: UI and files only, or also Telegram (needs the bot token) or email?

## Sources

- pyfolio round-trip tear sheet example: https://nbviewer.org/github/quantopian/pyfolio/blob/master/pyfolio/examples/round_trip_tear_sheet_example.ipynb
- pyfolio API reference (returns, position, transaction sheets): https://pyfolio.ml4trading.io/api-reference.html
- QuantStats README and stats module: https://github.com/ranaroussi/quantstats
- Calmar ratio: https://en.wikipedia.org/wiki/Calmar_ratio
- Sortino ratio (downside deviation over the whole distribution): https://en.wikipedia.org/wiki/Sortino_ratio
- Ulcer index: https://en.wikipedia.org/wiki/Ulcer_index
- NinjaTrader statistics definitions (profit factor, MAE, MFE): https://ninjatrader.com/support/helpGuides/nt8/statistics_definitions.htm
- Lo (2002), The Statistics of Sharpe Ratios: https://traders.studentorg.berkeley.edu/papers/The-Statistics-of-Sharpe-Ratios.pdf
- Deflated Sharpe ratio: https://en.wikipedia.org/wiki/Deflated_Sharpe_ratio and https://papers.ssrn.com/abstract=2460551
- Bailey, Borwein, López de Prado, Zhu, The Probability of Backtest Overfitting: https://escholarship.org/content/qt4w1110bb/qt4w1110bb.pdf
- Harvey and Liu, Backtesting (Sharpe haircuts): https://people.duke.edu/~charvey/Research/Published_Papers/P120_Backtesting.PDF
- Harvey, Liu, Zhu, ...and the Cross-Section of Expected Returns (t > 3.0): https://www.nber.org/papers/w20592
- System Quality Number: https://www.tradesviz.com/glossary/system-quality-number
- Implementation shortfall (slippage vs decision price): https://en.wikipedia.org/wiki/Implementation_shortfall
