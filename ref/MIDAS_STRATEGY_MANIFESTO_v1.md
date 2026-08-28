# MIDAS Strategy Manifesto — v1

**Status:** Living document. Update as decisions are made.
**Audience:** Any AI agent or developer building strategies for MIDAS, and the humans reviewing that work.
**Companion documents:** `MIDAS_V2_IMPLEMENTATION_PLAN.md` (the infrastructure), `MIDAS_STATUS_REPORT.md` (the v1 audit).

---

## 0. Read this first

This document defines **how strategies are written for MIDAS and why**. It is not a strategy. It contains no trading edge, no parameters, no market opinions. It is the contract between a strategy and the system that runs it.

If you are an agent picking this up in a new thread: the infrastructure described here already exists. Do not redesign it. Your job is to write strategies that fit the contract, and to say so clearly if the contract prevents something the strategy genuinely needs.

**The single most important rule:** a strategy decides *what position to hold*. It does not decide how large, whether it is permitted, how the order is placed, or when to give up. Those belong to other components, deliberately.

---

## 1. The contract

Every strategy is a **pure function** with this signature:

```js
evaluate(context) → { targetPosition, nextState }
```

That is the entire interface. There is nothing else.

### 1.1 — Why pure

A pure function performs no I/O, reads no clock, touches no network, and mutates nothing outside its return value. Given identical inputs it produces identical outputs, every time.

This is not stylistic preference. Four capabilities depend on it:

- **Replay.** A recorded session can be fed back through the real strategy offline to investigate what happened and why. Impossible if the strategy reads a clock or a database.
- **Testing.** A strategy can be tested with fabricated bars and asserted against exactly. No mocking, no fixtures, no broker.
- **Comparison against backtests.** MIDAS's signals can be diffed against a PineScript backtest over the same window. Divergence means an implementation bug. If the strategy is non-deterministic, divergence means nothing.
- **Confidence.** A strategy that cannot behave differently on identical inputs cannot surprise you in a way you cannot reproduce.

**Concretely forbidden inside a strategy:**

| Forbidden | Why | Use instead |
|---|---|---|
| `Date.now()`, `new Date()` | Breaks determinism and replay | `context.timestamp` |
| Network calls, `fetch` | Non-deterministic, slow, can fail mid-evaluation | Data comes in the context |
| Database reads or writes | Same | `context.state` in, `nextState` out |
| `Math.random()` unseeded | Non-reproducible | A seeded PRNG carried in state |
| Placing orders directly | Bypasses the risk gate | Return a target position |
| Calculating position size | Sizing is a risk decision, not a strategy decision | Return target as a direction/intent; the risk gate sizes it |
| Reading global or module-level mutable state | Hidden input, breaks purity | Put it in `context.state` |
| Logging side effects that matter | The decision log captures everything already | Return reasoning in the result |

---

## 2. Target position semantics — the central idea

**A strategy does not emit "buy" or "sell". It emits what it wants to hold right now.**

This single decision collapses several concepts into one mechanism:

| Current position | Returns | Meaning |
|---|---|---|
| 0 | `+1` (long intent) | Entry |
| 0 | `-1` (short intent) | Short entry |
| Long | `0` | Exit |
| Long | `+1` (unchanged) | Hold |
| Long | partial | Scale out |
| Long | `-1` | Reverse — the system closes and opens opposite |
| 0 | `0` | Do nothing |

There is no separate exit function, no separate scaling logic, no position-management module. **Entry, exit, hold, scale, and reverse are all the same call.**

### 2.1 — The consequence: strategies are evaluated every bar

Because the return value is "what I want to hold," the strategy must be asked on **every** bar, not only when flat. An evaluation while holding a position *is* position management.

This is what people build elaborate "position monitor" subsystems for. In MIDAS it falls out of the contract for free — provided the strategy can see its own position, which it can (§3.2).

### 2.2 — Direction, not quantity

A strategy expresses intent and direction. It does **not** compute share counts.

Sizing is a function of account equity, risk tolerance, stop distance, and portfolio-level exposure — none of which a strategy should know or care about. The risk gate owns it. A strategy that sizes its own positions has made a risk decision it is not authorized to make, and it will be wrong the moment account equity changes.

The strategy may express a **relative** conviction (full position versus half) if the system supports it, but never an absolute quantity.

---

## 3. The context object

Everything a strategy knows arrives here. Nothing else is available.

```js
context = {
  timestamp,        // evaluation time (bar close), UTC — use this, never a clock
  instanceId,       // this strategy instance
  bars,             // see 3.1
  position,         // see 3.2
  state,            // see 3.3
  params,           // see 3.4
  instruments,      // tick size, hours, multiplier, shortability per symbol
}
```

### 3.1 — `bars` — multi-symbol, multi-timeframe

Keyed by symbol, then timeframe:

```js
context.bars['SPY']['5m']   // array of closed bars, oldest first
context.bars['SPY']['1h']
context.bars['DIA']['5m']
```

**Only what the strategy declared in config is present.** Requesting an undeclared symbol or timeframe returns undefined — declare what you need.

**THE RULE THAT MATTERS MOST — higher-timeframe bars are the last *closed* bar as of `context.timestamp`.**

At 10:05 on a 5-minute bar, the 1-hour bar covering 10:00–11:00 has not closed. It is not available. The last element of `context.bars['SPY']['1h']` is the 09:00–10:00 bar.

Reading a forming higher-timeframe bar is **lookahead bias** — the single most common reason a strategy backtests beautifully and loses money live. The system makes it structurally impossible, but a strategy author should understand why, because the same mistake can be made in the PineScript version and then the two will disagree.

The forming bar of *any* timeframe, including the primary one, is never visible. Strategies see closed bars only.

**Convention:** three timeframes is standard (Elder's Triple Screen, 1986) — one for trend, one for intermediate structure, one for entry timing. More is permitted; more is rarely better.

### 3.2 — `position` — this instance's position only

```js
context.position = {
  quantity,          // SIGNED — negative is short, zero is flat
  averageEntry,
  unrealizedPnl,
  realizedPnlToday,
  barsHeld,
  timeHeldMs,
  entryTimestamp,
}
```

**Scope:** this instance's position in this symbol. A strategy never sees the account's total position, another instance's position, or account equity. Those are risk-layer concerns.

**What position visibility enables:** exits, scaling in and out, trailing logic, time-based invalidation, re-entry suppression ("I already took this setup today"), and break-even stops. None of these are expressible without it.

### 3.3 — `state` — memory across evaluations

The strategy stays pure, but memory flows through it: `context.state` in, `nextState` out. The runner persists it.

**What belongs in state:**
- Counters — scale-ins taken, setups traded today, consecutive losses
- Extremes since a reference point — highest price since entry, for a trailing stop
- Flags — cooldown active, setup already consumed
- A seeded PRNG's current seed, if randomness is used

**What does NOT belong in state:**
- Anything derivable from `bars`. If a moving average can be recomputed from the bars array, recompute it. Do not cache it in state.
- Anything derivable from `position`. Bars held is already provided.
- Large arrays or accumulated history. State is capped (64KB); exceeding it is an error, not a truncation.

**Rules:** state must be plain serializable JSON — no functions, no class instances, no circular references. It survives restarts. It resets on explicit instruction or on a config-change policy declared per instance.

**The test:** run the same bar sequence twice from the same initial state. Outputs and final state must be identical.

### 3.4 — `params` — typed and validated

Parameters come from the instance's YAML config and have been validated against a declared schema before the strategy sees them. Types and ranges are guaranteed. A strategy does not need to defend against a negative period or a string where a number belongs.

Every parameter must be declared with type, default, min, max, and a description. That declaration serves four purposes: config validation at load, UI controls in the configuration phase, bounds for A/B parameter sweeps, and documentation for whoever reads it at 3am.

---

## 4. What a strategy is NOT responsible for

This separation is deliberate and should not be worked around. If a strategy seems to need one of these, that is a signal to raise the question, not to reach across the boundary.

| Concern | Owner | Why not the strategy |
|---|---|---|
| Position sizing | Risk gate | Depends on equity and portfolio state the strategy cannot see |
| Whether the trade is permitted | Risk gate | Account-level limits are global; strategies are local |
| Shortability, SSR, borrow | Risk gate | Broker-level facts, checked once for all instances |
| Order type, limit price, chase | Order manager | Execution is a separate discipline from signal generation |
| Stop and target placement mechanics | Order manager | The strategy declares intent; brackets are constructed downstream |
| Market hours, session phase | Scheduler and rules | Strategies are not evaluated outside their session |
| Retry, reconnection, recovery | Infrastructure | Not the strategy's concern at any level |

**Strategy proposes. Risk gate disposes.** A rejected signal is a normal outcome, logged with the reason, not an error.

---

## 5. Rules — the veto layer

Rules sit between the strategy and the risk gate. They are **veto-only**: a rule may block a signal, never create or permit one.

**Why veto-only:** evaluation order becomes irrelevant to correctness, and a buggy rule can only cause less trading, never more. That is the right direction for a bug to fail.

**Counterfactual logging:** when a rule blocks a signal, the system records the trade that *would* have been taken and shadow-tracks its hypothetical outcome. After a few hundred blocks, "does this rule earn its place?" becomes an answerable question rather than an opinion. Design rules with this in mind — a rule that blocks nothing is noise; a rule that blocks profitable trades should be removed.

Rules are separate files with an enable/disable flag, a version, and a description. **A rule can never influence a risk check.** Rules are strategy filters; the risk gate is account safety. Different subsystems, different files.

---

## 6. The time stop — a safety net, not a strategy feature

Every instance has a configurable `max_bars_in_position` and `max_time_in_position`. Exceeding either forces a target of zero, regardless of what the strategy returns.

**The reasoning:** if the thesis was "this should move within 30 minutes" and it has been 90 minutes going nowhere, the trade is wrong even though the stop has not been hit. Capital is committed to a thesis that failed quietly. Price stops catch moves against you; nothing else catches a move that never happened.

Strategies are encouraged to implement their own time-based exits — they know their thesis and can be smarter about it. The built-in time stop exists because a strategy's exit logic may have a gap, and a forgotten position must not be possible. Time-stopped exits are logged distinctly so they are separable in attribution — a strategy frequently hitting the time stop is telling you something.

---

## 7. Strategy categories

Three categories exist in the config schema. They determine default risk treatment, not logic.

- **`dayTrade`** — positions opened and closed within a session, typically within the first two hours. Higher signal frequency.
- **`swing`** — positions held across sessions, potentially weeks. Overnight gap risk applies; stops must be GTC; overnight exposure limits apply.
- **`wheel`** — options (cash-secured puts, covered calls). **Infrastructure only. Not implemented in the MVP.** Requires options chains, Greeks, assignment handling, and collateral tracking, all of which are post-MVP work.

---

## 8. Validating a strategy before it trades money

Four stages, in order. None is optional and none substitutes for another.

**1. Unit test.** Fabricated bars, asserted outputs. Does the logic do what you think on data you constructed? This is where lookahead bias and off-by-one errors get caught.

**2. PineScript backtest.** Does the *idea* have historical merit? TradingView, 2–3 years. This catches strategies that lose money in every regime, which is most of them.

Limitations to state plainly: fill models differ, bar construction may differ, and it cannot validate that MIDAS implements the strategy correctly. It validates the idea, not the code.

**3. Signal parity check.** Export MIDAS's decision-log signals for a window; compare against TradingView's signal list for the same window. Timestamp divergence indicates an implementation bug — a bar-boundary mismatch, an indicator off-by-one, or lookahead. **If these disagree, stop.** Everything downstream is guesswork until they agree.

**4. Paper forward test.** Real-time, real data, simulated money. This is the primary validation, and it is slow — expect months for statistical meaning.

Two limitations to internalize: paper fills are instant at mid with no partials or rejections, which systematically flatters execution-sensitive strategies. And paper bracket triggers run on simulated fills; live triggers depend on actual exchange execution reports and behave differently in fast markets.

**Then, and only then:** live at minimum size for 2–4 weeks before scaling.

---

## 9. Anti-patterns

**Lookahead bias.** Using data unavailable at the decision moment. The forming bar, an unclosed higher timeframe, a value known only in hindsight. The system prevents the obvious cases; subtle ones remain possible.

**Sizing inside the strategy.** Returning quantities instead of intent. Breaks the risk layer, and breaks the moment equity changes.

**Overfitting.** Tuning parameters until the backtest looks excellent. A strategy with eleven parameters fitted to three years of data has memorized the data. Fewer parameters, wider ranges, and out-of-sample validation.

**Selection bias in variant testing.** Running ten parameter variants and picking the winner on a small sample selects luck. Pre-register the evaluation criteria and the minimum trade count *before* looking at results.

**Caching in state what could be recomputed.** State is for what bars cannot tell you. Everything else is recomputed, every evaluation, from the source of truth.

**Fighting the contract.** If a strategy needs something the contract does not provide, raise it. Do not reach around the boundary — the boundaries are what make replay, testing, and safety work.

---

## 10. Skeleton

```js
// strategies/example.js

module.exports = {
  name: 'example',
  category: 'dayTrade',

  requires: {
    symbols: { trade: ['SPY'], watch: [] },
    timeframes: ['5m', '1h'],
    minBars: { '5m': 200, '1h': 50 },
  },

  parameters: {
    fastMa: { type: 'integer', default: 9, min: 2, max: 100,
              description: 'Fast MA period on the primary timeframe' },
    slowMa: { type: 'integer', default: 21, min: 5, max: 200,
              description: 'Slow MA period on the primary timeframe' },
  },

  /**
   * Pure. No clock, no I/O, no randomness, no side effects.
   * @returns {{ targetPosition: number, nextState: object }}
   */
  evaluate(context) {
    const { bars, position, state, params } = context;

    const primary = bars['SPY']['5m'];
    const higher  = bars['SPY']['1h'];   // last CLOSED 1h bar as of now

    // ... compute indicators from bars, every time, no caching ...

    // Decide what to HOLD, not what to DO.
    let targetPosition = position.quantity;   // default: no change

    // ... logic sets targetPosition to a direction/intent or 0 ...

    return {
      targetPosition,
      nextState: { ...state /* counters, extremes, flags */ },
    };
  },
};
```

---

## 11. Instructions for the future agent

When the strategy-development phase begins:

1. **Read the implementation plan first.** The infrastructure exists. Confirm what is actually built before assuming a capability.
2. **Do not modify the contract to fit a strategy.** If the contract genuinely blocks something, say so explicitly and make the case. Do not work around it.
3. **One strategy at a time, fully validated.** All four stages in §8. Do not build a library of untested strategies.
4. **Start with the simplest thing that could work.** A moving-average cross that proves the plumbing beats a sophisticated strategy that cannot be debugged.
5. **Every strategy ships with unit tests** using fabricated bars, including explicit assertions that higher-timeframe access is not reading a forming bar.
6. **Write the PineScript version alongside the JS version.** Parity checking requires both, and writing them together surfaces ambiguity in the specification early.
7. **Assume it does not work until proven.** Most strategies do not. The system is built so that discovering this costs paper money and time, not real money.

---

## 12. Open questions for future phases

Carried forward deliberately; decide when they become relevant.

- Should a strategy be able to express conviction (full versus half size), or is direction sufficient?
- How are strategy versions handled when parameters change mid-position — reset state, or preserve?
- Should multi-symbol strategies be able to trade more than one symbol from a single evaluation, or is one trade symbol per instance sufficient?
- What is the minimum trade count before a paper forward test is considered conclusive?
- Where does the Wheel's options infrastructure attach to this contract? Assignment creates positions no strategy requested — how does a strategy see and manage that?

---

*v1 — reflects decisions made during MIDAS V2 infrastructure planning. Update as they change.*
