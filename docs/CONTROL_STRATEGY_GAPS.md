# CONTROL_STRATEGY_PLAN.md — Pre-Development Gaps

**For:** Claude Code
**Target:** `CONTROL_STRATEGY_PLAN.md`

Five bugs in the Phase 2.1 state machine, plus two missing behaviours. Two of the bugs produce wrong behaviour silently rather than erroring.

---

# BUG 1 — The PRNG never advances

**Every cycle gets an identical hold duration.**

```js
const prng = new SeededRandom(s.seed);
const holdDuration = 30000 + Math.floor(prng.next() * 30000);
```

`s.seed` is constant, so the PRNG is reconstructed in the same state on every evaluation. `prng.next()` returns the same value every time.

**No error. No crash.** The 30–60 second randomisation simply never happens, and every cycle holds for exactly the same duration.

**Fix — derive per-cycle deterministically:**

```js
const prng = new SeededRandom(`${s.seed}:${s.cycleNumber}`);
const holdDuration = 30000 + Math.floor(prng.next() * 30000);
```

Same seed still reproduces the identical sequence, but each cycle draws a different value.

**Add to exit criteria:**
- [ ] Hold durations vary across cycles — verified over 20 cycles, not all identical
- [ ] The same seed reproduces the same *sequence* of durations
- [ ] The per-cycle derivation is recorded so any cycle's duration can be recomputed

---

# BUG 2 — The flip races through zero

When HOLDING triggers a flip it emits the **new** direction and sets `phase: 'CLOSING'`. The intent translator correctly produces a close-then-reverse sequence — two orders. **Between them the position passes through zero.**

If an evaluation lands in that window, CLOSING reaches:

```js
if (context.position.quantity === 0) {
  // Flat — cycle complete
  return { ...phase: 'IDLE', lastOutcome: 'completed' };
}
```

**The flip is abandoned mid-sequence**, recorded as a normal completed cycle, while the reverse order is still working — producing a position nothing is tracking.

**Fix — a flip must never treat zero as complete:**

```js
if (s.phase === 'CLOSING') {
  if (s.exitType === 'flip') {
    const expectedSign = s.flipDirection === 'long' ? 1 : -1;
    if (Math.sign(context.position.quantity) === expectedSign) {
      // Reverse leg filled — now holding the new direction
      return {
        targetPosition: expectedSign,
        nextState: { ...s, phase: 'HOLDING', direction: s.flipDirection,
                     isFlip: false, exitType: null,
                     entryTimestamp: context.timestamp,
                     holdDurationMs: <re-derive from prng for this leg>,
                     targetPosition: expectedSign }
      };
    }
    // Still flipping — including passing through zero. Keep emitting the target.
    return { targetPosition: expectedSign, nextState: s };
  }

  // Normal close
  if (context.position.quantity === 0) {
    return { targetPosition: 0,
             nextState: { ...s, phase: 'IDLE',
                          lastCycleEndedAt: context.timestamp,
                          lastOutcome: 'completed' } };
  }
  return { targetPosition: 0, nextState: s };
}
```

**Also:** the flip's second leg currently reuses `s.holdDurationMs` from the first leg. Re-derive it so both legs are independently randomised.

**Add to exit criteria:**
- [ ] A flip completes both legs; the pass-through-zero window does not abandon it
- [ ] A flip records as a **single cycle with two positions**, with the schema representing both legs
- [ ] Both legs have independently derived hold durations
- [ ] Ten flips complete correctly across a session

---

# BUG 3 — "Stopped out" conflates three outcomes

```js
if (s.phase === 'HOLDING' && context.position.quantity === 0) {
  // Stop fired — record stopped_out
}
```

A flat position while HOLDING has **three** possible causes:

| Cause | Currently recorded as | Should be |
|---|---|---|
| Stop tripwire fired | `stopped_out` | `stopped_out` — correct |
| **Entry order still working, not yet filled** | `stopped_out` | **not a cycle end at all** |
| **Entry order rejected** | `stopped_out` | **`entry_failed`** |

The second and third are **failures being recorded as valid outcomes.** A rejected entry would silently increment the stopped-out counter and the harness would look healthy.

**`context.pendingQuantity` distinguishes them and the strategy currently ignores it.**

**Fix:**

```js
if (s.phase === 'HOLDING' && context.position.quantity === 0) {
  // Entry still working — not flat, just not filled yet
  if (context.pendingQuantity !== 0) {
    return { targetPosition: s.targetPosition, nextState: s };
  }
  // No position and nothing pending. Was there ever a fill?
  const outcome = s.entryFilled ? 'stopped_out' : 'entry_failed';
  return { targetPosition: 0,
           nextState: { ...s, phase: 'IDLE',
                        lastCycleEndedAt: context.timestamp,
                        lastOutcome: outcome } };
}
```

This requires `entryFilled` in state, set when the position first becomes non-zero.

**Add to exit criteria:**
- [ ] `entry_failed` is a distinct outcome in `control_cycles`
- [ ] An entry still working does not end the cycle — verified by delaying a fill
- [ ] A rejected entry records `entry_failed`, not `stopped_out`
- [ ] `pendingQuantity` is used; it is not ignored

---

# BUG 4 — No stuck-state timeouts

Three states can hang indefinitely:

| State | Hangs when | Currently |
|---|---|---|
| CLOSING | The close order never fills | Emits 0 forever |
| HOLDING | Entry fills but the position never updates | Holds forever |
| Flip CLOSING | The reverse leg never fills | Emits the target forever |

**A harness that hangs silently is worse than one that crashes** — it stops producing cycles and the counters simply stop rising, which is easy to miss on a page you glance at.

**Fix — a per-state timeout:**

```js
const stateAge = context.timestamp - s.phaseEnteredAt;
if (stateAge > s.stateTimeoutMs) {
  return { targetPosition: 0,
           nextState: { ...s, phase: 'STUCK',
                        lastOutcome: 'timeout',
                        stuckInPhase: s.phase } };
}
```

Add `phaseEnteredAt` to state, set on every transition.

**A `STUCK` cycle:**
- Records `outcome: 'timeout'` with `failure_stage` set to the phase it hung in
- **Sends a Telegram alert** — this is a real failure
- **Stops the harness.** Do not continue cycling with an unresolved position.
- Is visually unmissable on the diagnostic page

Default timeout: 120 seconds. Config, not hardcoded.

**Add to exit criteria:**
- [ ] Each state has a timeout; exceeding it records `timeout` and halts the harness
- [ ] `failure_stage` records which phase hung
- [ ] A Telegram alert fires on timeout
- [ ] The harness does not continue cycling after a timeout

---

# BUG 5 — No session-end handling

The plan has **no market-session awareness.** A cycle opened at 15:59 with a 60-second hold tries to close after the session ends.

That produces an overnight paper position, a close order that cannot fill until the next open, and a reconciliation state nobody planned for.

**Fix — three session rules:**

```js
// 1. Do not open near the close
if (s.phase === 'IDLE' &&
    context.session.minutesToClose < s.noNewCyclesBeforeCloseMin) {
  return { targetPosition: 0, nextState: { ...s, phase: 'SESSION_END' } };
}

// 2. Force-close an open position approaching the bell
if (s.phase === 'HOLDING' &&
    context.session.minutesToClose < s.forceCloseBeforeCloseMin) {
  return { targetPosition: 0,
           nextState: { ...s, phase: 'CLOSING', exitType: 'session_end' } };
}

// 3. Do not open outside regular hours
if (s.phase === 'IDLE' && context.session.phase !== 'regularHours') {
  return { targetPosition: 0, nextState: s };
}
```

Defaults: stop opening 10 minutes before the close, force-close at 5 minutes.

**Add to exit criteria:**
- [ ] No cycle opens within N minutes of the session close
- [ ] An open position force-closes before the bell
- [ ] `session_end` is a distinct outcome
- [ ] The harness does not open outside regular hours
- [ ] **The harness ends a session flat** — verified at the close

---

# MISSING 1 — Cycle-level circuit breaker

The plan says a failed check does not stop the harness — correct for intermittent failures. But **repeated failure means something is genuinely broken**, and continuing produces hundreds of failed cycles that obscure the first one.

**Add:** N consecutive failed cycles (default 3) stops the harness, alerts, and preserves state for diagnosis.

**Distinguish it from the timeout stop** — this is "the pipeline is broken," that is "one cycle hung."

**Add to exit criteria:**
- [ ] N consecutive failures stops the harness with an alert
- [ ] The threshold is config
- [ ] The stop reason is recorded and shown on the diagnostic page

---

# MISSING 2 — The harness must not survive a restart mid-cycle

If MIDAS restarts while a cycle is HOLDING, the strategy state persists and the harness resumes mid-cycle — but `entryTimestamp` now refers to a session that ended, timeouts are miscalculated, and the position may have been reconciled or flattened during recovery.

**Fix:** on startup, any cycle not in IDLE is closed out as `outcome: 'interrupted'`, the harness starts fresh from IDLE, and — **critically** — any open position is verified against the broker before a new cycle opens.

**Add to exit criteria:**
- [ ] A restart mid-cycle records `interrupted` and resumes from IDLE
- [ ] No new cycle opens until reconciliation confirms the position state
- [ ] `interrupted` is distinct from `failed` in the outcome counts

---

# Schema additions

```sql
-- outcome CHECK expands to:
--   'completed' | 'stopped_out' | 'entry_failed' | 'timeout'
--   | 'session_end' | 'interrupted' | 'failed' | 'in_progress'

ALTER TABLE control_cycles ADD COLUMN entry_filled INTEGER DEFAULT 0;
ALTER TABLE control_cycles ADD COLUMN stuck_in_phase TEXT;
ALTER TABLE control_cycles ADD COLUMN flip_leg INTEGER;      -- 1 or 2, null if not a flip
ALTER TABLE control_cycles ADD COLUMN pending_qty_at_check INTEGER;
```

`flip_leg` lets a flip record as one cycle with two positions rather than being forced into a single-position shape.

---

# Diagnostic page additions

Update Phase 5 to surface the new outcomes:

- **Outcome breakdown** must show all eight, not three. `entry_failed` and `timeout` are the ones that matter.
- **A `STUCK` state is unmissable** — a banner, not a table row.
- **Hold duration distribution** — a histogram over cycles. If it is a single bar, Bug 1 is present.
- **`pendingQuantity` at each check** — shows whether an order was working when the check ran.

---

# Priority

| # | Item | Why |
|---|---|---|
| 1 | **Bug 1 — PRNG never advances** | Silent. Randomisation simply never happens. |
| 2 | **Bug 3 — outcome conflation** | Failures recorded as valid outcomes; the harness looks healthy while broken |
| 3 | **Bug 2 — flip races through zero** | Produces an untracked position |
| 4 | **Bug 5 — session-end** | Overnight paper position, unplanned reconciliation state |
| 5 | Bug 4 — stuck-state timeouts | A silent hang is worse than a crash |
| 6 | Missing 1 — circuit breaker | Hundreds of failed cycles obscure the first |
| 7 | Missing 2 — restart handling | Miscalculated timeouts against a stale session |
| 8 | Schema and diagnostic page updates | Surfaces the above |

---

# One test worth adding regardless

**Run the harness with the stop offset set deliberately tight — 0.05% instead of 2%.** Stops will fire constantly.

That exercises the tripwire-fired path, the `stopped_out` outcome, and Bug 3's fix, dozens of times in a session rather than waiting for a volatile day to hit a 2% stop by chance.

Run it once as a scenario, then set the offset back.
