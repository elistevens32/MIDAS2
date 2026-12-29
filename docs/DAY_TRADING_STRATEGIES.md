# Day trading strategies (paper)

Two SPY strategies, one instance each (a third is described at the end). Files: `src/strategies/<name>.js`;
shared code in `src/strategies/lib/`. Registered, switched off, by migration 380.

"Weighted volume at price" is read as volume-weighted price levels: a volume
profile (how much traded at each price) and VWAP.

| | value-edge-fade | thin-air-breakout |
|---|---|---|
| Suits | range days | trend days |
| Support/resistance | bottom and top of yesterday's value area (the band with 70% of the volume) | high/low of the first 30 minutes, and yesterday's high/low |
| Volume at price | target is yesterday's busiest price (point of control) | only trades when the prices beyond the level hold under half the usual volume (last 3 sessions plus today); must be on the right side of today's VWAP |
| Entry | price pushes out of the value area, then a 5-minute bar closes back inside | a 5-minute bar closes through the level |
| Stop | beyond the extreme of the push | back inside the level |
| Target | point of control, skipped if closer than the stop | 2 times the risk |
| Entry window (New York) | 09:45 to 15:00 | 10:05 to 15:00 |
| Longest hold | 2 hours | 3 hours |

Both: at most one long and one short a day, 30 shares (about $22,000, inside
the $25,000 virtual capital), stop and target working at IBKR from the entry
on, flat 10 minutes before a 16:00 close. A blocked or rejected entry is not
retried.

## First check on history (2026-12-29)

Rules were written first and not tuned to these results. Costs included: 1 cent
a share each way and $1 per order. R = the amount risked on the trade.

| Data | value-edge-fade | thin-air-breakout |
|---|---|---|
| SPY, 5-minute bars, 13 days | 5 trades, -0.14 R each | 8 trades, +0.69 R each |
| SPY, 15-minute bars, 38 days (coarser than the real rules) | 5 trades, -0.69 R each | 25 trades, +0.53 R each |
| SPY, QQQ, IWM, AAPL, MSFT, NVDA, 5-minute bars, 13 days | 31 trades, +0.08 R each (standard error 0.22) | 50 trades, +0.25 R each (standard error 0.20) |

Too few trades, from one market regime, to show an edge for either. The fade
shows none so far. Removing the breakout's volume filter gave about the same
result (81 trades, +0.22 R), so that filter is unproven too.

## Known limits

- The strategy's own exit does not know early closes (next: 2027-11-26).
  `end_of_day_flatten` does, and is on in `config/scheduled-tasks.yaml` (close
  minus 3 minutes). Switch it off before any strategy holds overnight.
- MIDAS must see at least one full earlier session. The feed loads 5 days at the open.

## Third strategy: level-bounce

SPY shares, long and short, from another trader's notes. Migration 381 registers
it as `level-bounce-SPY`, switched off. File: `src/strategies/level-bounce.js`.

- Entry: price touches support or resistance, then a 5-minute bar closes back
  off it, in the direction of the 9 and 21 EMAs and on the right side of VWAP.
  The notes give no trigger, so this rule is ours.
- Levels: daily swing highs and lows, yesterday's high and low, and
  yesterday's volume profile (busiest price and value area).
- Size: loses $500 at the stop, makes $1,000 at the target, up to 130 shares or
  95% of equity. A trade that would need more is made smaller, and risks less.
- At most 3 trades a day, flat 15 minutes before the close.

First check, 13 sessions (Dec 10 to 29), costs included: 14 trades, 5 wins,
-$612. Too few to judge, but it does not support the 72% win rate in the notes.
Rerun with `scripts/backtest-level-bounce.js`.
