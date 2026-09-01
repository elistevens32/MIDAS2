# LIVE_PAPER_UPDATE.md — Restructure: Paper First

**For:** Claude Code
**Target:** `LIVE_PAPER_UPDATE.md`

**Decision: no live connection until the multi-account architecture is proven against paper.** Live credentials do not appear on the machine until Phase 6.

---

## 1 — What this changes and why

The plan currently connects to live in Phase 0 under a broker-enforced read-only reversal, because the paper account was pending. It is no longer pending.

**Paper-first is better on three counts:**

- **No reversals to track.** The Read-Only API reversal disappears. Live credentials are simply absent rather than present-but-restrained.
- **The architecture is proven before live exists.** Phases 1 through 4 build the entire multi-account structure. Adding live becomes a bounded configuration-and-verification phase rather than a thread running through everything.
- **The blast radius is zero until Phase 6.** No routing defect, no rogue instance, and no configuration mistake can reach a real account, because there is no live connection to reach.

**What it costs:** nothing, now that the paper account is available.

---

## 2 — The structural insight

**Phases 1 through 4 need one account, not two.**

The account model, the adapter registry, per-account supervision, the partitioned safety layer, and routing all work with a single account configured. That is already a standing constraint — *"a configured account is not a required account."* This restructure makes it the primary path rather than an edge case.

**The one thing that genuinely needs a second account context is isolation testing.** That does not require a second broker. It requires a second account boundary, which a test adapter provides.

---

## 3 — Introduce the test adapter

**New sub-phase 2.8 — Test adapter. 6 hours.**

An in-process adapter implementing the same interface as the IBKR adapter, backed by a simple simulator. Registered as a second account in `accounts` with type `test`.

**What it enables:**

- Every isolation test in Phase 7 runs without a live connection
- Phase 3's partition work is fully verifiable, not deferred
- Cross-account tests run in CI, repeatedly, without a broker

**What it must do:**

- Implement the full adapter interface — connect, disconnect, positions, orders, account summary, subscriptions
- Maintain its own independent position and order state
- Support deliberate failure injection: disconnect, reject, delay, return a mismatch
- **Never touch the network**

**What it must not do:**

- Appear in any production code path. It is instantiated only by tests and only when explicitly configured.
- Be selectable from the UI

**Add to `accounts`:** `type` gains `test` as a permitted value, with `enabled = 0` in production configuration.

**Add a standing constraint:**

> The test adapter exists for isolation verification only. It is never
> instantiated outside tests, never selectable in the UI, and never routed
> to by a strategy instance.

---

## 4 — Phase 0 becomes paper-only

### 4.1 — Restate the goal

**From:** "One IBKR connection established and stable — live, read-only, while the paper account is pending."

**To:** "The paper IBKR connection established and stable, and the Health Dashboard displaying real data in every panel."

### 4.2 — Remove entirely

- All references to connecting to live in Phase 0
- The Read-Only API reversal and every instruction relating to it
- The "what not to do during the interim" list — most items no longer apply
- Sub-phase 0.10 (paper cutover) — **Phase 0 is now the paper setup**, so there is nothing to cut over to
- Sub-phase 0.11 (simultaneous market data test) — **moves to Phase 6**, since it requires both connections

### 4.3 — Revised sub-phases

| # | Deliverable | Hours |
|---|---|---|
| 0.1 | **Diagnose.** Confirm the original failure was the missing paper account. Report before changing anything. | 2 |
| 0.2 | **Build the `MIDAS_NO_TRADE` guard.** Adapter-boundary block. Test that it throws. | 3 |
| 0.3 | **Configure the paper Gateway.** IBC config, systemd unit, port 4002, API enabled, auto-resubmit disabled. | 4 |
| 0.4 | **Establish and hold the paper connection.** Reaches `ready`, survives forced disconnect, recovers unattended. Account ID confirmed to begin with `DU`. Market data confirmed **real-time, not delayed.** | 4 |
| 0.5 | **Trace the health data path end to end.** Report which layer breaks. | 4 |
| 0.6 | **Populate System Vitals.** | 4 |
| 0.7 | **Populate every panel.** | 6 |
| 0.8 | **Verify against induced conditions.** Kill Gateway; watch panels change; restore; watch recovery. | 4 |
| 0.9 | **Audit V2Plan2.0 Phase 15 exit criteria.** Untick anything unverified. Report. | 2 |
| 0.10 | **Safety Status page**, read-only. *(was 0.12)* | 4 |

**Effort: 5 days → 4.5 days.** Simpler, because there is no reversal to manage.

### 4.4 — Keep `MIDAS_NO_TRADE`

Still valuable, for a different reason. During Phases 1 through 3 the safety layer is being rebuilt — the exposure ledger repartitioned, reconciliation re-instantiated, mode scoping introduced. **Orders should not flow while that is in progress**, even on paper.

It stays until Gate A, not Gate B.

### 4.5 — Reduce the Tracked Reversals table

Only one entry remains, and it is a temporary state rather than a reversal:

| State | Purpose | Removed at | Status |
|---|---|---|---|
| `MIDAS_NO_TRADE=true` | Blocks orders while the safety layer is rebuilt | **Gate A** | Active |

**Add to Gate A:**
- [ ] `MIDAS_NO_TRADE` removed; paper orders can flow
- [ ] The tracked-states table is empty

---

## 5 — Phases 1 through 4: paper only

**Add to each phase's `Out of scope`:**

> **No live connection.** This phase is built and verified with the paper
> account configured and, where a second account context is required, the
> test adapter. Live is enabled in Phase 6.

### Phase 1

`MIGRATION_PLACEHOLDER` is still correct — existing rows predate the account model. But it is now resolved **within Phase 1**, since the paper account exists:

| # | Deliverable | Hours |
|---|---|---|
| 1.8 | Reassign `MIGRATION_PLACEHOLDER` rows to the paper account; delete the placeholder; verify zero remain | 2 |

**The chicken-and-egg is gone.** The paper account row can be created in 1.1 with its real ID.

### Phase 2

**Configures the paper adapter only.** The registry, per-account supervision, and per-account dispatch are all built — with one account registered.

**Revised 2.7:**

| # | Deliverable | Hours |
|---|---|---|
| 2.7 | Paper connection verified live and visible; the registry correctly handles a single registered account | 4 |

**Add to exit criteria:**
- [ ] The system runs correctly with exactly **one** account registered
- [ ] The adapter registry returns a clear error for an unregistered account, not undefined
- [ ] Per-account health, listener counts, and timer counts are correct for one account
- [ ] **No code path assumes two accounts exist** — verified

**Remove** 2.5 (second Gateway configuration) — it moves to Phase 6.

### Phase 3

Built with paper plus the test adapter. **Every partition test is now fully verifiable rather than deferred.**

**Revise the headline test:**

> A reconciliation break on the **test account** escalates the test account
> only. **Paper continues at `normal`.** Same property, verified without a
> live connection.

**Add:**
- [ ] All partition tests pass with paper plus the test adapter
- [ ] The test adapter is never instantiated outside tests — verified

### Phase 4

Routing and the live guard, built and tested against paper plus test.

**The guard's live branch is built but untested against a real live account** — it becomes a Phase 6 criterion. Mark it `[deferred → Phase 6]`.

---

## 6 — New PHASE 6 — Live Account Enablement

**Insert as Phase 6.** Renumber the current Phase 6 (Dual Health Dashboards) to 7, and shift the rest.

**Goal:** The live connection is configured, established, and verified alongside paper — with the architecture already proven.

**Effort: 2.5 days (20 hours).**

| # | Deliverable | Hours |
|---|---|---|
| 6.1 | Live IBC config and systemd unit; restart staggered 30+ minutes from paper | 4 |
| 6.2 | `.env` live variables; `IBKR_LIVE_ENABLED=true`; live account registered in `accounts` | 2 |
| 6.3 | Live connection reaches `ready` and holds; account ID confirmed **not** to begin with `D` | 4 |
| 6.4 | **Simultaneous market data test** — both Gateways hold real-time data concurrently for 15+ minutes *(was 0.11)* | 2 |
| 6.5 | Both connections verified visible: topbar, shared connection panel, per-account health | 4 |
| 6.6 | Verify the Phase 4 live-guard branch against the real live account | 2 |
| 6.7 | Independence verified: killing one leaves the other at `ready`, visibly | 2 |

### Exit criteria

- [ ] Live connection reaches `ready` and holds for a full session
- [ ] Live account ID confirmed, does **not** begin with `D`
- [ ] **Both Gateways hold real-time market data simultaneously for 15+ minutes.** If either degrades, stop and report — a second market data subscription may be required.
- [ ] Killing paper leaves live at `ready`, visibly in the UI
- [ ] Killing live leaves paper at `ready`, visibly in the UI
- [ ] Listener and timer counts asserted per account across ten reconnect cycles each
- [ ] Client ID collision between the two is impossible — enforced by the unique index
- [ ] The Phase 4 live-guard branch verified against the real account; every `[deferred → Phase 6]` criterion closed
- [ ] **No live order is placed in this phase.** Read-only is not required, because no instance is assigned to live and `promotable` remains false on every instance.

### What this phase does not do

- Assign any instance to live
- Promote anything
- Place any live order

**It establishes and verifies a connection. Nothing more.**

---

## 7 — Phase 7, Isolation Testing: two passes

Split into what runs without live and what requires it.

**7A — against paper plus test adapter.** All twelve isolation tests plus the falsification pass. Runs after Phase 4, before live exists. **This is where the isolation property is actually proven.**

**7B — against paper plus live.** A subset re-run once live is connected: connection isolation, routing isolation, mode isolation, reconciliation isolation. Confirms the property holds against two real brokers.

**Revised sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 7A.1 | Twelve isolation tests against paper + test adapter | 8 |
| 7A.2 | Falsification — break each partition, confirm the test fails | 8 |
| 7A.3 | Repo-wide search for account-type conditionals | 4 |
| 7B.1 | Re-run the four connection-dependent tests against paper + live | 4 |
| 7B.2 | Ten-cycle reconnect resource test per real account | 2 |
| 7B.3 | 24-hour soak, both real connections: flat heap, no leakage | 2 |

**7A runs after Phase 4. 7B runs after Phase 6.**

**The value:** the isolation property is proven in CI, repeatably, before a live connection exists. 7B confirms it holds in reality rather than discovering it there.

---

## 8 — Revised sequence

| # | Phase | Days | Gate |
|---|---|---|---|
| 0 | Baseline Remediation — **paper** | 4.5 | |
| ⟶ | **GATE 0** | | Paper connection established; dashboard displays real data |
| 1 | Account Model | 5 | |
| 2 | Adapter Registry — **paper only** | 5 | |
| 2.5 | Strategy Dashboard Shell | 1.5 | |
| 3 | Partition the Safety Layer — **paper + test** | 5.5 | |
| 4 | Routing and the Live Guard | 3 | |
| 7A | Isolation Testing — **paper + test** | 2.5 | |
| ⟶ | **GATE A** | | Isolation proven; `MIDAS_NO_TRADE` removed |
| **6** | **Live Account Enablement** | **2.5** | |
| 7B | Isolation Testing — **paper + live** | 1 | |
| 5 | Promotion Workflow | 5 | |
| 8 | Dual Health Dashboards | 5 | |
| ⟶ | **GATE B** | | Both connections verified; promotion complete |
| 9 | Strategy Dashboard | 5 | |
| 10 | Control Center | 4 | |

**Total: 47.5 → 49.5 days.** Two days more, and the architecture is proven before a live connection exists.

**Note the reordering:** isolation testing moves *before* live enablement. Promotion moves *after* it, since promotion is meaningless without a live account to promote to.

---

## 9 — Revise Gate A

**Gate A becomes the significant gate**, and it now happens before live exists.

- [ ] All twelve isolation tests pass against paper plus the test adapter
- [ ] All twelve verified to fail when the partition is deliberately broken
- [ ] No account-type conditional exists in any shared module
- [ ] The system runs correctly with one account registered
- [ ] `MIDAS_NO_TRADE` removed; paper orders can flow
- [ ] The tracked-states table is empty

**What you can do after passing:** the full multi-account architecture, proven, with paper trading enabled and no live connection anywhere.

---

## 10 — Update START HERE

```markdown
**Sequencing:** the multi-account architecture is built and proven against
the **paper account alone**, using a test adapter where a second account
context is needed. The live connection is not configured until Phase 6,
after isolation is proven at Gate A.

**Live credentials do not appear on the machine until Phase 6.** Until then,
no defect in routing, configuration, or code can reach a real account —
because there is no live connection to reach.
```

---

## Priority

| # | Change | Why |
|---|---|---|
| 1 | Phase 0 becomes paper-only; remove the live reversal | Removes the interim risk entirely |
| 2 | Test adapter (2.8) | Makes Phase 3 and 7A fully verifiable without live |
| 3 | New Phase 6, Live Account Enablement | Bounds live to one phase instead of threading it throughout |
| 4 | Phase 7 splits into 7A and 7B | Isolation proven before live exists |
| 5 | Resequence: isolation before live, promotion after | Matches the dependency reality |
| 6 | Phase 1.8 resolves the placeholder immediately | The chicken-and-egg is gone |
| 7 | Reduce the tracked-states table to one entry | Only `MIDAS_NO_TRADE` remains, removed at Gate A |
