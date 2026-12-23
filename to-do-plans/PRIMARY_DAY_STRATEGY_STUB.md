# Primary day-trading strategy: stub

Status: placeholder, 2026-12-23. Eli will describe the rules; nothing here is decided yet.
Becomes `src/strategies/primary-day/v1.js` after Phase 0 (Control trading by itself) is done.
Parent plan: `to-do-plans/MULTI_STRATEGY_PLAN.md`.

## 1. Identity

- Name: `primary-day` (working name, Eli to rename)
- Version: v1 (locked once its first 20-day cycle starts; any change after that is v2 or a new param set)
- Hypothesis in one line: _TBD (what edge it exploits and why it should persist)_
- Long, short or both: _TBD_

## 2. Universe

- Symbols: _TBD (fixed list such as SPY/QQQ, or picked each morning by a scanner)_
- Filters if scanned: price range, average daily volume, gap %, relative volume, float, news: _TBD_
- When the list is fixed for the day: _TBD (for example 9:25 ET)_
- Note: if this needs a scanner, the scanner moves from "deferred" into Phase 2. That is the largest scope item in the plan.

## 3. Data and timeframe

- Bars the rules read: _TBD (5-second, 1-minute, 5-minute)_
- Indicators: _TBD (VWAP, opening range, moving averages, ATR, relative volume)_
- Warm-up needed before the first signal: _TBD (for example previous day's high/low, first 5 minutes)_
- Premarket data needed: _TBD_

## 4. Entry

- Setup conditions: _TBD_
- Trigger: _TBD_
- Order type: _TBD (market, limit at signal price, stop-limit on breakout)_
- Entry window: _TBD (for example 9:35 to 11:30 ET only)_
- Max entries per symbol per day / re-entry rule: _TBD_

## 5. Exits

- Initial stop: _TBD (fixed cents, ATR multiple, below opening-range low)_
- Target: _TBD (R multiple, prior high, none)_
- Trailing or breakeven move: _TBD_
- Time stop: _TBD (exit if not working after N minutes)_
- End of day: flat by _TBD_ ET (default 15:45)

## 6. Risk and sizing

- Risk per trade: 0.25% of $25k virtual capital = $62.50 (decided Dec 23 for every strategy, from config defaults; no separate IBKR account)
- Max position notional: from config defaults (plan section 4.3; $25k approved, pending a leverage check), unless this strategy needs a different cap
- Max concurrent positions: _TBD_
- Daily loss limit for the instance: _TBD (stop new entries for the day after this)_
- Max trades per day: _TBD_

## 7. Session rules

- Skip days: _TBD (FOMC, CPI, half days, earnings for the symbol)_
- Halts and gaps through the stop: _TBD_

## 8. What MIDAS needs to support it

Checked against the code on `main` (b88004f):

| Need | Status |
|---|---|
| Live 5-second bars and stored 1-minute/5-minute bars | Built; blocked on the paper data subscription |
| Strategy-owned stop and target per trade | Missing: needs strategy contract v2 (plan section 4.5) |
| Time stop and end-of-day exit | End-of-day flatten exists; per-strategy time stop needs contract v2 |
| VWAP, opening range, ATR helpers | Bars carry VWAP; indicator helpers to be written |
| Scanner / daily universe | Deferred; only if section 2 needs it |
| Per-instance daily loss limit | Instance drawdown rule exists (H6), enforcement is an open question |
| Trade list and tear sheet | Plan sections 5 and 6 |

## 9. How v1 gets tested

1. Unit tests on fixed bar fixtures: each rule produces the expected signal, stop and target.
2. Replay on stored historical bars (no orders) to check it trades at all and at sensible times.
3. Shadow mode for a few days on live bars, then real paper orders.
4. First full 20-day cycle starts once Eli is happy with the replay and shadow days. Version locked at that point.
