# LIVE_PAPER_UPDATE.md — Revision: Live-First Connection

**For:** Claude Code
**Target:** `LIVE_PAPER_UPDATE.md`

**Situation:** the paper account has been requested and is pending IBKR approval — up to 24 hours. Rather than wait, Phase 0 proceeds against the **live** account in a broker-enforced read-only mode.

---

## 1 — Likely root cause of the current connection failure

Phase 0.1 asks why the connection is stuck at "Connecting...". **The probable answer is that MIDAS is configured for a paper account that does not exist yet.** The paper account was only requested today.

Verify this first. If confirmed, record it in the phase log and proceed — there may be no code defect in the connection layer at all, only a configuration pointing at nothing.

**The Health Dashboard showing `--` in every field remains a separate, real defect.** A missing connection explains the connection panel. It does not explain Scheduler, Pipeline, or Database fields, which do not depend on IBKR.

---

## 2 — The interim approach: live, read-only

### 2.1 — Why this is safe

**IB Gateway has a Read-Only API setting.** When enabled, the API can query account data, positions, contract details, and market data, but **cannot place, modify, or cancel orders.** This is enforced by IBKR, not by MIDAS.

That means no defect in MIDAS — a routing bug, a rogue instance, a mistake in configuration — can result in a real order. The broker refuses.

This is a stronger guarantee than any code-side check, and it is what makes connecting to a live account before the isolation work is complete acceptable.

### 2.2 — This reverses a Phase −1 item, deliberately

V2Plan2.0's Phase −1 checklist requires **"Read-only API disabled."** For this interim period it is **enabled** on the live Gateway.

**Record this as a deliberate, temporary reversal**, with an explicit item to re-disable it before Gate B. Add to the plan:

> **Interim state — read-only API enabled on live.** Reverses V2Plan2.0
> Phase −1. Must be re-disabled before any live trading, gated at Gate B.
> Until then, no live order can be placed regardless of MIDAS behaviour.

### 2.3 — Three layers of protection during the interim

Belt, braces, and a second belt:

| Layer | Mechanism | Enforced by |
|---|---|---|
| 1 | Read-Only API enabled on the live Gateway | **IBKR** |
| 2 | `MIDAS_NO_TRADE=true` — order submission blocked at the adapter boundary | MIDAS |
| 3 | Zero strategy instances enabled | Configuration |

**Layer 2 is new and must be built.** A hard flag checked at the adapter's `placeOrder` boundary, throwing rather than submitting. It is not a mode, not a config check inside business logic — it is a guard at the last point before the socket.

**Add to `.env`:**

```bash
# INTERIM SAFETY. When true, no order can be submitted on ANY account,
# regardless of mode, instance config, or anything else. Blocks at the
# adapter boundary. Remove only when deliberately enabling trading.
MIDAS_NO_TRADE=true
```

---

## 3 — Revise Phase 0

### 3.1 — Restate the goal

**From:** "One IBKR connection established and stable, and the existing Health Dashboard displaying real data."

**To:** "One IBKR connection established and stable — **live, read-only, while the paper account is pending** — and the existing Health Dashboard displaying real data in every panel."

### 3.2 — Revised sub-phases

| # | Deliverable | Hours |
|---|---|---|
| 0.1 | **Diagnose.** Confirm whether the failure is simply a missing paper account. Report the finding before changing anything. | 2 |
| 0.2 | **Build the `MIDAS_NO_TRADE` guard.** Adapter-boundary block on order submission. Test that it throws. | 3 |
| 0.3 | **Configure the live Gateway read-only.** Enable Read-Only API. Verify an order attempt is rejected by IBKR, not just by MIDAS. | 3 |
| 0.4 | **Establish and hold the live connection.** Reaches `ready`, survives a forced disconnect, recovers unattended. | 4 |
| 0.5 | **Trace the health data path end to end.** Aggregator → endpoint → frontend → render. Report which layer breaks. | 4 |
| 0.6 | **Populate System Vitals.** Real values, updating. | 4 |
| 0.7 | **Populate every panel.** Connection, Scheduler, Pipeline, Database. | 6 |
| 0.8 | **Verify against induced conditions.** Kill Gateway; watch panels change. Restore; watch recovery. | 4 |
| 0.9 | **Audit V2Plan2.0 Phase 15 exit criteria.** Untick anything unverified. Report. | 2 |

**Effort: 4 days → 4.5 days.**

### 3.3 — Revised exit criteria

- [ ] Root cause of the original connection failure diagnosed and reported
- [ ] **`MIDAS_NO_TRADE=true` blocks order submission at the adapter boundary — verified by attempting one**
- [ ] **Read-Only API confirmed active on the live Gateway — verified by an order attempt being rejected by IBKR**
- [ ] Live connection reaches `ready` and holds through a full session
- [ ] Connection survives a forced disconnect and recovers unattended
- [ ] Account ID displayed matches the live account and does **not** begin with `D`
- [ ] Market data confirmed **real-time**, not delayed
- [ ] **No field on the Health Dashboard displays `--` when the system is running**
- [ ] Every panel populated: Connection, Scheduler, Pipeline, Database
- [ ] Killing Gateway visibly changes the dashboard within 10 seconds; restoring recovers
- [ ] Stale-data indicator works
- [ ] SSE or polling confirmed working — state which
- [ ] **Zero strategy instances enabled** — verified
- [ ] V2Plan2.0 Phase 15 audit complete and reported

### 3.4 — Out of scope for Phase 0, stated explicitly

- Any order submission, on any account, for any reason
- Enabling any strategy instance
- Multi-account work
- Disabling Read-Only API

---

## 4 — New sub-phase: the paper cutover

Add **Phase 0.10 — Paper account cutover**, executed when IBKR activates the paper account. May be days after the rest of Phase 0.

| # | Deliverable | Hours |
|---|---|---|
| 0.10 | Configure the paper Gateway and adapter; re-run every Phase 0 criterion against the paper connection | 4 |

**Sub-tasks:**

1. Create `~/ibc/config-paper.ini` with the paper username, password, and `TradingMode=paper`
2. Add the paper Gateway systemd unit, restart time staggered at least 30 minutes from live
3. Populate `IBKR_PAPER_ACCOUNT_ID` from Client Portal — it begins with `DU`
4. Switch MIDAS's primary connection from live to paper
5. **Re-run every Phase 0 exit criterion against the paper connection.** They were verified against live; they must hold against paper.
6. Confirm the paper account ID begins with `D` and market data is real-time, not delayed
7. **Run the simultaneous market data test** — §5 below

**Exit criteria:**
- [ ] Paper connection reaches `ready` and holds
- [ ] Paper account ID begins with `DU`
- [ ] Paper market data confirmed real-time
- [ ] Every Phase 0 criterion re-verified against paper
- [ ] Both Gateways can run simultaneously (see §5)

---

## 5 — New: simultaneous market data test

**Add as sub-phase 0.11, or as a prerequisite to Phase 2.** This is a dependency the entire dual-connection design rests on, and it is currently untested.

**The question:** market data subscriptions are username-specific. Paper "sharing" means the paper username borrows the live entitlement. **Whether IBKR permits two concurrent sessions both consuming that entitlement is unverified.**

If it does not, one connection silently degrades to delayed data — and the plan's market-data-type check would immediately escalate that account to `reduce_only`. Better to find out now than during Phase 2.

**The test:**

1. Start the paper Gateway on 4002, log in, confirm a real-time quote on a traded symbol
2. Leave it running
3. Start the live Gateway on 4001, log in, confirm a real-time quote
4. **Return to the paper session and confirm it is still real-time**
5. Leave both running 15 minutes; re-check both

**Exit criteria:**
- [ ] Both Gateways hold real-time market data simultaneously for at least 15 minutes
- [ ] Neither degrades to delayed when the other connects
- [ ] `reqMarketDataType` returns live (type 1) on both

**If either degrades:** stop and report. A second market data subscription for the paper username may be required, which is a cost decision. **Do not proceed to Phase 2 until this is resolved** — the dual-connection design assumes both have live data.

---

## 6 — Revise Gate 0

**Add:**

- [ ] `MIDAS_NO_TRADE=true` is active and verified to block orders
- [ ] Read-Only API is confirmed active on the live Gateway
- [ ] Zero strategy instances are enabled
- [ ] The interim state is documented, with re-disabling Read-Only tracked to Gate B

**Add to "What you can do after passing":**

> The Health Dashboard shows what MIDAS is actually doing against a real
> IBKR connection. Kill Gateway and watch it notice. **Nothing can trade** —
> the broker itself refuses orders, MIDAS blocks at the adapter, and no
> instance is enabled.

---

## 7 — Track the interim state to Gate B

Add a tracked-reversals table near the top of the plan:

| Reversal | Reverses | Restore by | Status |
|---|---|---|---|
| Read-Only API enabled on live | V2Plan2.0 Phase −1 | **Gate B** | Active |
| `MIDAS_NO_TRADE=true` | — | Gate B | Active |
| Live connection before isolation is proven | This plan's Phase 4 sequencing | Gate B | Active |

**Add to Gate B:**

- [ ] Read-Only API disabled on the live Gateway
- [ ] `MIDAS_NO_TRADE` removed from `.env`
- [ ] Every entry in the tracked-reversals table restored, and the table is empty

**This table is the mechanism that stops a temporary safety measure from being forgotten.** An interim state that nothing tracks becomes permanent by accident — usually noticed only when it stops something you wanted to work.

---

## 8 — What not to do during the interim

State these explicitly in Phase 0:

- **Do not disable Read-Only API to "test order placement."** There is no order placement in Phase 0.
- **Do not enable any strategy instance**, including the Control Strategy. Its live guard would correctly refuse to load against a live account — that is the guard working, not a bug to work around.
- **Do not build the account model, dual adapters, or routing.** Those are Phases 1 through 4 and they require the paper account.
- **Do not remove `MIDAS_NO_TRADE` when paper arrives.** It stays until Gate B.

---

## Priority

| # | Item | Why |
|---|---|---|
| 1 | `MIDAS_NO_TRADE` adapter-boundary guard | Second layer beneath the broker's read-only |
| 2 | Read-Only API on live, verified by a rejected order attempt | Broker-enforced; the reason this is safe |
| 3 | Revised Phase 0 against the live connection | Unblocks the work while paper is pending |
| 4 | Phase 0.10 paper cutover | Re-verifies everything against paper |
| 5 | Phase 0.11 simultaneous market data test | The dual-connection design depends on it |
| 6 | Tracked-reversals table | Stops the interim state becoming permanent |
