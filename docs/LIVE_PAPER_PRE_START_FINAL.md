# LIVE_PAPER_UPDATE.md — Final Pre-Start Instructions

**For:** Claude Code
**Target:** `LIVE_PAPER_UPDATE.md`

Four changes. Then development begins.

---

## 1 — Renumber phases into execution order

**The problem.** The sequence currently executes as:

`0 → 1 → 2 → 2.5 → 3 → 4 → 7A → GATE A → 6 → 7B → 5 → 8 → GATE B → 9 → 10`

The ordering is correct. The **numbering** is not — it retains numbers assigned under the previous live-first sequencing. This plan is executed by saying *"develop Phase N,"* and a sequence that jumps 4 → 7A → 6 → 7B → 5 → 8 invites executing the wrong phase.

**Nothing depends on the current numbers yet.** Renumber now.

| Old | New | Phase |
|---|---|---|
| 0 | **0** | Baseline Remediation — paper |
| 1 | **1** | Account Model |
| 2 | **2** | Adapter Registry — paper only |
| 2.5 | **3** | Strategy Dashboard Shell |
| 3 | **4** | Partition the Safety Layer — paper + test |
| 4 | **5** | Routing and the Live Guard |
| 7A | **6** | Isolation Testing — paper + test |
| — | ⟶ | **GATE A — Isolation Proven** |
| 6 | **7** | Live Account Enablement |
| 7B | **8** | Isolation Testing — paper + live |
| 5 | **9** | Promotion Workflow |
| 8 | **10** | Dual Health Dashboards |
| — | ⟶ | **GATE B — Live Capable** |
| 9 | **11** | Strategy Dashboard |
| 10 | **12** | Control Center |

**Update every cross-reference**, including `Inherits` blocks, `Out of scope` lists, deferred-criteria markers, and migration ranges:

| Phase | Migration range |
|---|---|
| 1 | 200–209 |
| 2 | 210–219 |
| 4 | 220–229 |
| 5 | 230–239 |
| 7 | 240–249 |
| 9 | 250–259 |
| 11 | 260–269 |
| 12 | 270–279 |

**Verify after renumbering:** no reference to a phase number that no longer exists, and no phase referencing one that runs after it.

---

## 2 — Correct the paper account guard

**Change every `startsWith('DU')` check to `startsWith('D')`.**

The confirmed paper account is **`DUR000001`** — `DUR`, not `DU`. It passes a `DU` check by coincidence, but IBKR paper account IDs use several prefixes under `D`, and a narrower pattern is brittle for no benefit.

**Update in:**
- Phase 0.4 sub-phase description and exit criterion
- Phase 5 (was 4) live guard triple verification
- Environment Configuration
- Glossary, if the format is defined there

**Record the confirmed values** in Environment Configuration:

```bash
# Confirmed paper account, verified in Client Portal
IBKR_PAPER_ACCOUNT_ID=DUR000001
IBKR_PAPER_PORT=4002
```

**Add to Phase 0.4 exit criteria:**
- [ ] The account ID returned by `managedAccounts` matches `IBKR_PAPER_ACCOUNT_ID` exactly — a mismatch refuses to start

That last check matters more than the prefix test. A prefix confirms the *shape*; an exact match confirms you are connected to the account you think you are.

---

## 3 — Make the paper balance reset an actual task

**The problem.** The operational note recommends resetting the paper balance to match the intended live balance. **No sub-phase does it and no exit criterion checks it.** Guidance nobody executes is a comment.

The account currently holds **$1,000,000 equity with $4,000,000 buying power** — ten times the intended $100,000 live balance.

**Why it matters concretely.** A strategy sized at 1% of equity risks $10,000 per trade on paper and $1,000 live. The *percentage* is identical, so risk logic tests fine — but the **share counts differ by an order of magnitude**, and paper fills at the displayed price with no slippage simulation. Larger orders filling perfectly is doubly unrepresentative, and paper never exercises the position sizes you will actually trade.

**Add to Phase 0:**

| # | Deliverable | Hours |
|---|---|---|
| 0.11 | **Paper balance reset.** Request via IBKR support that the paper account be reset to match the intended live balance. Confirm the new equity via `reqAccountSummary`. | 2 |

**Exit criteria:**
- [ ] Paper account equity matches the intended live balance, confirmed via `reqAccountSummary`
- [ ] The intended live balance is recorded in the plan so promotion sizing is comparable
- [ ] Buying power reflects the reset balance

**Note:** the reset is an IBKR support request, not a self-service setting. Raise it early — it may take a day, and it can proceed in parallel with 0.1 through 0.10.

**Add to Phase 7 (Live Account Enablement) exit criteria:**
- [ ] Live account equity is within a stated tolerance of paper equity — if they diverge materially, promotion sizing is not comparable and that must be recorded

---

## 4 — Reframe Phase 0.1

**The premise is now stale.** 0.1 reads *"Confirm the original failure was the missing paper account."* The paper account now exists, so that diagnosis is largely settled.

**Replace with:**

| # | Deliverable | Hours |
|---|---|---|
| 0.1 | **Verify current configuration.** Report what `.env` currently points at, whether it matches the now-active paper account, and what the connection attempt actually returns. Confirm whether the original failure was the missing account, or whether a second cause exists. | 2 |

**The distinction still matters.** A missing account explains the connection panel. **It does not explain the Scheduler, Pipeline, and Database panels showing `--`** — those do not depend on IBKR. At least one defect is unrelated to the connection, and 0.5 will find it.

**Add to exit criteria:**
- [ ] Report states whether the health-data-path defect is separate from the connection failure

---

## 5 — Update START HERE

Reflect the confirmed state:

```markdown
> **Account change, 2026-12-21:** the paper account is now `DUR000001`. The earlier paper account `DUT000001` was deleted by IBKR when the live account was reactivated. The new account was verified with `scripts/verify-gateway.js` on 2026-12-21 (managedAccounts = DUR000001, port 4002); other checks below were recorded against the old account.

**Current state:** the paper account `DUR000001` is active with $1,000,000
simulated equity. The live account exists but is not configured in MIDAS
and its credentials are not on the machine.

**Sequencing:** the multi-account architecture is built and proven against
the paper account alone, using a test adapter where a second account
context is required. Live is not configured until Phase 7, after isolation
is proven at Gate A.

**Live credentials do not appear on the machine until Phase 7.** Until then
no defect in routing, configuration, or code can reach a real account,
because there is no live connection to reach.
```

---

## 6 — Effort

| Change | Impact |
|---|---|
| Renumbering | None — clerical |
| Guard correction | None |
| Paper balance reset (0.11) | +2h |
| Phase 0.1 reframe | None |

**Phase 0: 4.5 → 5 days. Total: 49.5 → 50 days.**

---

# ASSESSMENT

## Is the plan ready to implement?

**Yes, once these four are applied.** None is structural; the largest is renumbering.

The paper-first restructure did what it needed to. The architecture is proven against paper plus a test adapter before a live connection exists. Gate A now carries the weight — isolation proven repeatably in CI, with `MIDAS_NO_TRADE` removed only after the safety layer has finished being rebuilt. The tracked-states table holds one entry instead of three.

## What I would watch during execution

**Phase 0.5, the health data path.** The dashboard shows `--` in panels that have nothing to do with IBKR. Whatever that turns out to be, it is a defect that shipped past V2Plan2.0's Phase 15 criteria — and 0.9's audit should establish whether the same tick-without-testing pattern exists elsewhere. That answer is worth more than the fix.

**Phase 1's migration.** Fifteen table rebuilds against real trade history, MIDAS stopped, outside market hours. The single thing to insist on: row-count and checksum verification runs **before** the drop, inside the transaction, aborting on mismatch.

**Phase 4's headline test.** A reconciliation break on the test account escalating that account only, with paper continuing at `normal`. If it passes before the scope registry is wired, something is not being tested.

**Phase 6's falsification pass.** Twelve isolation tests deliberately broken, each confirmed to fail, then restored. That log is the deliverable — the passing tests are not evidence on their own.

## Recommendation

Apply these four, then start with Phase 0. It is diagnosis and repair against a paper connection with orders blocked at the adapter — the lowest-risk work in the plan, and it will tell you more about the system's actual state than another review would.
