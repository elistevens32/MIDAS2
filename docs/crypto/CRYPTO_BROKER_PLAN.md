# MIDAS2 Crypto Broker Implementation Plan

**Target:** Kraken Derivatives (Crypto Perpetual Futures)
**Version:** 1.6
**Status:** Implementation Plan — Approved to begin Phase 0 and Phase 1
**Prerequisite:** Each phase requires explicit operator approval before proceeding. Approvals are recorded in `docs/kraken/APPROVALS.md`.

---

## Changelog

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | — | Initial plan from source document |
| 1.1 | — | Round 1: Rule 1 rewrite, safety omissions (B1-B7), functional gaps (C1-C5), measurable exit criteria (D1-D4), sequencing (E1-E3), restored non-goals (F1-F2) |
| 1.2 | — | Round 2: Rule 10 (reduce-only), Rule 11 (stale data), leverage pinning, funding in loss limit, position age monitoring, cliOrdId contingency, schedule ownership |
| 1.3 | — | Round 3: Rules 12-13 (decimal types, schema validation), nonce serialization, separate API keys, historical bar persistence, WebSocket challenge auth, L2 book to Non-Goals, listener teardown, Kraken error codes, batch flatten, status polling, event loop lag, process supervision |
| 1.4 | — | Round 4: CI checks for rules (1.8), dead man's switch post-fire posture, soak strategy with lifecycle count, seq field verification, version header |
| 1.5 | — | Round 5: Schedule filled with dates against relocation timeline, stability preconditions, slippage rules, task 3.10 coverage counters, Phase 5 coverage floors (300 lifecycles + 7 categories), Phase 6 coverage floors (200 lifecycles + 60 funding settlements) |
| 1.6 | — | Round 6: Schedule converted from fixed dates to durations; continuity requirements generalized |

**Working files:** For execution, derive per-phase working files (`docs/kraken/PHASE-0.md`, etc.) containing that phase's tasks, exit criteria, and applicable rules. The master plan remains source of truth; divergence between a phase file and master is a defect.

---

## Overview

This plan implements a second broker adapter for MIDAS2, enabling 24/7 crypto perpetual futures trading on Kraken Derivatives. The work runs in parallel with IBKR development to force an honest broker abstraction.

### Why Crypto

**24/7 markets with no expiry roll.** This is the driver for the entire project and justifies Phase 4 being the largest phase. Continuous markets remove every implicit "market is closed, reset state" safety net that equities provide.

### Key Constraints

- **BTC perpetual only** at launch (no altcoins, no spot, no options)
- **Sandbox first** — no production endpoints until Phase 6
- **No venue-specific identifiers or wire formats in core** — Kraken symbols, field names, error codes, auth mechanics stay in adapter; derivatives domain concepts (funding, margin, liquidation) belong in core behind capability flags
- **Halt state never auto-clears** — only explicit operator action clears halts

---

## Non-Goals

Explicitly out of scope. Do not build, scaffold, or add config keys for these:

- **Spot crypto trading** — perpetual futures only
- **Options** (Kraken or otherwise)
- **Smart order routing** or cross-venue arbitrage between IBKR and Kraken
- **Cross-venue portfolio margining**
- **Deposit, withdrawal, or transfer endpoints** — the adapter is read-and-trade only. Code that does not exist cannot be misconfigured into existence.
- **Backtesting** — strategy validation remains in TradingView/PineScript per existing project decisions
- **Altcoin coverage** beyond BTC at launch
- **Maintained L2 order book state** — market data is ticker, trades, and candles. MIDAS trades 5m–1d timeframes; a maintained L2 book is high-rate, high-CPU, memory-resident state whose integrity cannot be verified (Kraken Futures book feed has no CRC32 checksum, unlike Spot v2). If a strategy later requires book depth, it is added deliberately with a stated reason, a re-snapshot integrity schedule, and its own event-loop budget.

---

## Phase 0: Discovery and Blocking Decisions

**Objective:** Produce written findings to resolve blocking questions before any code is written.

### Deliverables

| Document | Contents |
|----------|----------|
| `docs/kraken/ELIGIBILITY.md` | Entity determination (US vs non-US), API surface availability, collateral differences, leverage limits |
| `docs/kraken/API-NOTES.md` | Endpoint inventory, auth scheme (HMAC signing), nonce discipline, rate limits, WebSocket feeds, reconnect semantics |
| `docs/kraken/CORE-GAPS.md` | Every MIDAS2 assumption that breaks for 24/7 markets (session logic, bar boundaries, flatten-at-close, etc.) |

### Tasks

- [ ] **0.1** Determine which Kraken entity the operator can use (US citizenship + non-US residency)
- [ ] **0.2** Verify whether Kraken Derivatives US has programmatic API access
- [ ] **0.3** Document API surface: REST + WebSocket + FIX endpoints, auth requirements
  - Record whether Kraken permits multiple API keys per futures account
  - Record nonce window setting options
  - Record **both rate-limit pools**: `/derivatives` pool (500 tokens / 10 sec) and `/history` pool (100 tokens / 10 min), costs per endpoint, and `apiLimitExceeded` error shape
  - Capture the full result-code list into `API-NOTES.md` for rejection taxonomy grounding
  - **Record, per subscribed feed, whether a sequence number (`seq`) is provided.** The `seq` field is documented on the book feed (now a Non-Goal). Verify whether ticker, trades, and private feeds carry it. If in-scope feeds do not carry `seq`, gap detection in 2.3 must use a different integrity mechanism (periodic REST reconciliation at minimum) — document the alternative.
- [ ] **0.4** Confirm current sandbox URLs (`demo-futures.kraken.com` REST and WS)
- [ ] **0.5** Capture BTC perp contract specs: symbol format (`PF_XBTUSD`), min order size, tick size, contract value, funding interval, margin modes, liquidation methodology, **and size denomination** (how quantity is expressed — contracts, base currency units, or quote currency units)
- [ ] **0.6** Audit MIDAS2 core for equities assumptions -> populate `CORE-GAPS.md`
- [ ] **0.7** Verify dead man's switch endpoint: exact path, parameter semantics, maximum timeout value, and whether available in sandbox
- [ ] **0.8** Verify order query/cancel/edit semantics by `cliOrdId` specifically, including behavior when the client ID was never acknowledged. **If lookup by client ID is unavailable or unreliable for unacknowledged orders, escalate to operator before Phase 3** — the recovery design changes.

### Exit Criteria

- All three documents committed to `docs/kraken/`
- Operator has made explicit go/no-go decision on target entity
- Dead man's switch and `cliOrdId` query capabilities confirmed
- Sequence number availability documented per in-scope feed
- Phase durations reviewed and a start date set for Phase 1
- Continuity requirements for Phases 5 and 6 reviewed and accepted by operator
- **Send the Kraken entity/API inquiry on day one** — it has external latency and gates 0.1/0.2
- **Default if entity unresolved:** Build against non-US `futures.kraken.com` v3 API (has working sandbox)

---

## Phase 1: Broker Interface Extraction

**Objective:** Extract a venue-neutral broker interface from actual IBKR needs, then verify it works for Kraken.

### Tasks

- [ ] **1.1** Define instrument model with capability flags:
  - `leveraged`, `hasFunding`, `hasExpiry`, `fractionalSize`
  - `supportsReduceOnly`, `supportsPostOnly`
  - `hasLiquidation`, `hasMarginHealth`
  - `tradingCalendar: 'session' | 'continuous'`
  - **Require:** Every capability-gated branch in core has a test proving it takes the non-perp path for an equities instrument

- [ ] **1.2** Define order model covering intersection + optional capabilities:
  - Common: market, limit, stop, stop-limit, side, quantity, clientOrderId, TIF
  - Optional (capability-gated): reduce-only, post-only, leverage, margin mode
  - **Explicit decision required:** Does MIDAS use venue-native brackets (with OCO semantics) or manage exits client-side? Document the trade-off:
    - Native brackets survive MIDAS outage (critical for 24/7)
    - But they are venue-specific and can be rejected at trigger for margin (see 4.7)
    - **Native brackets do NOT survive the dead man's switch** — the switch cancels all resting orders including venue-side brackets. If MIDAS dies with an open position, the switch cancels the protective stop and leaves the position unprotected. Native brackets are not an outage backstop; they only help if MIDAS is degraded but still refreshing the switch.
    - Likely answer: both — native brackets as survivability layer for degraded operation, client-side logic as authoritative control
  - If native brackets are used, add `triggerSignal` selection (last/mark/index) to order model as capability-gated field

- [ ] **1.3** Define broker interface with minimum verbs:
  ```
  connect() / disconnect()
  describeInstrument(symbol)
  subscribeMarketData(symbol, timeframe)
  getPositions() / getBalances()
  placeOrder(order) / cancelOrder(clientId) / getOrder(clientId)
  getOpenOrders()
  flatten(symbol)  // Real implementation, not a stub
  ```

- [ ] **1.4** Implement symbol mapping layer (canonical <-> venue-specific)
  - Kraken uses `XBT` not `BTC`
  - Perps: `PF_XBTUSD`, fixed-maturity: `FF_XBTUSD_YYMMDD`

- [ ] **1.5** Refactor existing IBKR adapter behind the new interface
  - **Coordination requirement:** Either IBKR feature work pauses for the duration of 1.5, OR 1.5 happens on a branch with a defined cut-over point and IBKR changes land behind the interface afterwards. **Name which approach in writing before starting.**

- [ ] **1.6** Generalize position sizing for fractional units (not whole shares)
  - Instrument descriptor must carry size denomination
  - **Round-trip test required:** target risk in USD converts to order size and back to expected notional, verified against venue's own reported position value
  - **Test must fail if any intermediate value in the sizing path is a JS `Number`** — all values must be decimal types per Rule 12

- [ ] **1.7** Create null/mock adapter for testing core in isolation

- [ ] **1.8** Encode statically-checkable rules as CI checks that fail the build:
  - **Rule 1:** Dependency rule forbidding any import from `adapters/**` into `core/**`, plus grep gate on Kraken-specific identifiers (`PF_`, `XBT`, `cliOrdId`, `signed_challenge`, `sendorder`) appearing anywhere under `core/`
  - **Rule 12:** Lint rule banning arithmetic operators on values typed as `number` inside money-handling modules. Define a branded `Decimal` type that `number` cannot satisfy — the compiler enforces it.
  - **Rule 13:** Ban `any` and unchecked type assertions at adapter export surface; every adapter→core return type traces to a validated schema
  - A rule that only a reviewer enforces is a rule that survives until the first tired commit.

### Exit Criteria

- IBKR adapter passes existing tests through new interface (no behavioral change)
- Mock adapter exists and is used by core tests
- Interface documented with rationale for each verb
- Bracket order decision documented with rationale (including dead man's switch interaction)
- IBKR coordination approach documented
- CI checks for Rules 1, 12, 13 implemented and passing
- **Note:** Interface may churn through Phase 3; freezes at end of Phase 5

---

## Phase 2: Kraken Adapter (Read-Only)

**Objective:** Connect to Kraken sandbox, fetch data, monitor state. **No order code exists.**

### Tasks

- [ ] **2.1** Build REST client:
  - HMAC auth signing (SHA-256 hash, HMAC-SHA-512 signature, base64 encoding)
  - **Nonce serialization:**
    - Private REST calls **serialized through a single in-process queue** — one request in flight per API key at a time; next request dispatched only after previous response returns
    - Nonce source is monotonic and **survives process restart** — a nonce cannot be reset downward for a key, ever (restart reading clock backwards permanently damages the key)
  - **Separate API keys per concern:**
    - One read-only key for market data and account polling
    - One trade-permitted key for order operations
    - Eliminates contention between polling and order path; limits blast radius if key leaks
    - Read-only key permission-asserted at startup per secrets requirement below
  - Rate-limit handling with backoff (aware of both `/derivatives` and `/history` pools)
  - Typed error responses
  - **Clock discipline:** Host runs time synchronization; MIDAS checks clock offset at startup and periodically; offset beyond threshold is startup failure and runtime halt condition
  - **Secrets handling:**
    - Keys loaded from environment or secrets store, never committed
    - Demo and production credentials structurally distinguishable (a demo key cannot silently be used against production or vice versa)
    - Key permissions asserted at startup; key with more than trade permission causes refusal to start
    - No withdrawal permission on keys, ever
  - **Library choice:** Do not adopt a general multi-exchange abstraction library. MIDAS is building the abstraction; a second one underneath adds translation layers whose failure modes are uncontrolled and whose error semantics cannot map to the 3.5 taxonomy.

- [ ] **2.2** Fetch `/instruments` at startup -> populate instrument descriptors
  - Fail loudly if configured symbol missing or suspended

- [ ] **2.3** Build WebSocket client:
  - **Use `ws` library** (dependency-free RFC 6455 implementation; Kraken's own Node examples use it). **Do not use socket.io** — it implements its own protocol and will not connect to a plain WebSocket server.
  - **Per-connection challenge/response auth** (different from REST HMAC, different from Kraken Spot WebSocket token):
    - Connect -> request challenge with API key -> sign challenge (SHA-256 the challenge, base64-decode the secret, HMAC-SHA-512, base64-encode) -> include both `original_challenge` and `signed_challenge` in every private subscribe message
    - Challenge is bound to connection; reconnect must obtain fresh challenge before any private resubscribe
  - Application-level ping at least every 60 seconds or connection is closed
  - **Sequence-gap detection:** Use `seq` field if available per 0.3 findings. If in-scope feeds lack `seq`, implement periodic REST reconciliation as the integrity mechanism instead.
  - **Explicit ordered reconnect sequence:** connect -> challenge -> sign -> resubscribe public -> resubscribe private -> **full state resync from REST before any intent is emitted** -> resume
  - **Test:** Verify private feeds actually re-authenticate on reconnect rather than silently reconnecting public-only (failure looks healthy in logs)
  - **Listener teardown:** Every reconnect explicitly destroys the previous socket and removes its listeners before constructing a replacement. One socket object per connection attempt, never reused.
  - **Reconnect backoff:** Exponential backoff with jitter, capped, with bounded attempt count before escalating to halt-and-alert (not retrying forever)
  - **Liveness measured by last-message-received, not socket state** — stale-connection case (socket open, no data) is only detectable this way; 60-second ping is a keepalive obligation, not a health check

- [ ] **2.4** Normalize market data (ticker, trades) into MIDAS bar/tick model
  - Define bar boundary convention: **UTC, daily boundary at 00:00 UTC**
  - Match TradingView convention or document divergence
  - Note: L2 order book is a Non-Goal unless explicitly justified

- [ ] **2.5** Fetch account state: wallets, positions, margin, funding rate, next funding time

- [ ] **2.6** Build reconciliation harness:
  - Compare venue state vs internal model continuously
  - Write every divergence to persistent log with required classification: `benign-timing`, `venue-lag`, `midas-bug`, `unknown`
  - Every `benign-timing` entry must link to a written explanation

- [ ] **2.7** Historical candle fetch and warm-up gate:
  - **Persist historical bars locally** and incrementally extend; never re-fetch wholesale. Restart backfills only the gap since last stored bar.
  - **Backfill scheduler aware of `/history` pool budget** (100 tokens / 10 min) — pace against it rather than retrying on error
  - **Cold start (empty store) is a distinct, slow, operator-visible operation** — not something that happens inside a normal restart
  - Startup asserts stored history is contiguous and matches venue at boundary before warm-up gate opens
  - Handle gaps explicitly — decide and document whether missing candles are forward-filled or treated as data fault (do not leave implicit)
  - **Warm-up gate:** Strategies emit no order intents until required bar count is loaded and validated. Gate enforced in core and tested.
  - If strategy's lookback exceeds available history (perpetual history begins at listing), that is startup refusal, not warning

### Exit Criteria

- MIDAS runs against `demo-futures` for **72 continuous hours**
- Survives forced disconnects of each type:
  - [ ] Clean socket close
  - [ ] Abrupt TCP drop
  - [ ] Network partition of at least one funding interval duration
  - [ ] Stale connection (socket open but stops delivering data)
- Zero divergences classified `midas-bug` or `unknown`
- Every `benign-timing` divergence has recorded explanation
- Bar boundaries verified against independent source
- Restart mid-session reaches warm-up and resumes without emitting signal from partial data
- **Memory assertion:** Heap size and listener counts sampled; must be **flat across the 72-hour run** (a leak that takes 72 hours to show will otherwise surface in Phase 5 or 6)

---

## Phase 3: Order Lifecycle (Sandbox)

**Objective:** Implement full order placement and management on sandbox.

### Critical Note

Kraken `/sendorder` uses **form-encoded parameters, not JSON**. Do not assume JSON.

### Tasks

- [ ] **3.1** Implement `placeOrder`:
  - Form-encoded request body
  - Client order ID via `cliOrdId`
  - **Persist client ID before sending request**
  - **Exit orders must set reduce-only flag** where instrument supports it (see Rule 10)

- [ ] **3.2** Implement cancel, modify, query-by-client-ID

- [ ] **3.3** Build order lifecycle state machine:
  ```
  submitted -> acknowledged -> partially_filled -> filled
                            \-> cancelled
                            \-> rejected
                            \-> expired
  ```
  - Every transition observable and tested

- [ ] **3.4** Handle fills:
  - Partial fills, multiple fills per order
  - Out-of-order event delivery
  - **Fees included in fill record**

- [ ] **3.5** Classify rejections using **Kraken's actual result codes**:
  - **Retryable:**
    - `apiLimitExceeded` — rate budget exhausted; retryable with backoff, but repeated occurrence means request pacing is wrong and should escalate
    - HTTP 429, HTTP 503 — transport-level throttling/unavailability (distinct from application rejections)
  - **Fatal (halt-and-reduce):**
    - `insufficientAvailableFunds` — margin check failed. **This is the code that appears when a protective stop is rejected at trigger per 4.7.** Routes to halt-and-reduce path, not generic retry.
  - **Fatal (MIDAS bug — halt and reconcile):**
    - `wouldNotReducePosition` — reduce-only order would not reduce position. The position model disagrees with venue. Do not resubmit without reduce-only.
  - **Fatal (never retry):**
    - `invalidArgument` — parameter or encoding error. Kraken is strict about form encoding.
    - Price collar rejection (limit outside 20% of mark)
  - **Ambiguous:** trigger state query, not retry

- [ ] **3.6** Implement `flatten()` — real implementation, tested against open positions

- [ ] **3.7** Implement reconnect recovery:
  - Query by client ID to resolve unknown-state orders
  - Do this **before** any other action on reconnect
  - **Contingency if `cliOrdId` lookup unavailable for unacknowledged orders (per 0.8 finding):**
    - Recovery falls back to reconciling recent orders and fills by instrument, timestamp window, and size against the local intent log
    - Ambiguous-response window is treated as halt requiring operator resolution, not automatic recovery
    - Note: This fallback is materially weaker. If this contingency is triggered, reconsider the venue-native bracket decision in 1.2 — native brackets become more valuable when client-side recovery is degraded.

- [ ] **3.8** Implement dead man's switch:
  - Refresh interval set to fraction of timeout with margin for latency
  - Refresh failure is a halt condition — if MIDAS cannot refresh, it cannot assume orders are protected
  - Test by killing process and confirming exchange cancels resting orders
  - **Document the post-fire risk posture explicitly:**
    - Switch cancels **all** resting orders, including protective stops and venue-native brackets
    - An open position after switch fires is **completely unprotected on the venue**
    - There is nothing between that position and liquidation except the operator responding to an alert
    - **Operator's expected first action:** Manually flatten or protect the position before investigating the outage cause
  - This event ("dead man's switch fired with open position") is the highest-severity alert the system produces — see 4.8.

- [ ] **3.9** Implement and test kill switch (rollback procedure):
  - Flatten and disable venue in one operator action
  - **Use batch order endpoint** where available (costs 9 + batch size vs individual calls; faster and more atomic under stress)
  - **Record measured wall-clock time** of a full flatten in tested procedure — "one operator action" should have a known duration (that duration is the window during which market can move against a position you have decided to exit)
  - Tested on sandbox
  - Documented procedure committed to repo

- [ ] **3.10** Instrument lifecycle and coverage counters:
  - The system emits and persists counts of:
    - Complete order lifecycles (entry fill → exit fill)
    - Partial fills
    - Cancels of resting orders
    - Rejections by taxonomy class (each class in 3.5)
    - Reconnects with an open order outstanding
    - Funding settlements crossed with an open position
  - Counters survive restart and are queryable as a coverage report
  - **An exit criterion that cannot be measured is not an exit criterion. This must exist before Phase 5 begins.**

### Exit Criteria

**Required tests** (each must exist and pass):

- [ ] Acknowledgement lost after send; recovery resolves state without duplicate order
- [ ] Process killed between persist and send
- [ ] Process killed between send and acknowledgement
- [ ] Partial fill followed by cancel of remainder
- [ ] Multiple fills against single order, delivered out of order
- [ ] Rejection of each class in 3.5 taxonomy (using actual Kraken result codes)
- [ ] Duplicate `cliOrdId` submission refused locally before reaching venue
- [ ] `flatten()` against partially filled position with resting order outstanding
- [ ] Dead man's switch: process killed, exchange cancels resting orders
- [ ] Kill switch: one action flattens and disables venue; measured duration recorded
- [ ] **Exit order sized larger than open position closes the position and does not reverse it** (reduce-only enforcement)
- [ ] **Coverage report produces correct counts**, verified against the required-test runs

---

## Phase 4: Perpetual and 24/7 Semantics

**Objective:** Handle crypto-specific and continuous-market behavior. This is where the real complexity lives.

### Tasks

- [ ] **4.1** Funding accrual as distinct P&L stream:
  - 8-hour settlement cycle (verify exact times from Phase 0)
  - **Not commingled** with realized trading PnL in reporting
  - **Funding stream feeds the risk layer** — funding cost affects risk calculations, not just reporting
  - Note: account-log endpoint unavailable in sandbox; full validation deferred to Phase 6

- [ ] **4.2** Margin and leverage:
  - Margin mode selection
  - Track initial vs maintenance margin
  - Margin health as monitored metric with halt threshold
  - **Leverage pinning:**
    - Maximum leverage is pinned in config
    - Asserted against venue at startup and on every reconnect
    - Venue-reported leverage that does not match config is a **halt condition** — MIDAS does not silently write the value it expects
    - Sizing calculations derive from the config value, never from whatever the venue currently reports

- [ ] **4.3** Liquidation monitoring:
  - Compute distance-to-liquidation continuously
  - Approaching liquidation = halt-and-alert condition
  - **Never rely on exchange liquidation engine as risk control**

- [ ] **4.4** Mark price vs last price:
  - Liquidation/margin use mark price
  - Stop logic uses configurable price type (explicit in config)

- [ ] **4.5** Close every item from `CORE-GAPS.md`:
  - [ ] Halt state persists across restarts/reconnects, cleared only by operator
  - [ ] No flatten-at-close for continuous instruments
  - [ ] **Venue outage behavior defined concretely:**
    - During outage, positions cannot be flattened
    - MIDAS attempts reconnection with exponential backoff up to maximum interval
    - Position-risk posture while blind: no new orders, existing positions held
    - Alert escalation at defined duration threshold (e.g., 15 minutes)
    - On reconnection: full reconciliation (Rule 5) completes before any new intent
    - **Poll venue status source** (`status.kraken.com`) on low frequency; treat declared maintenance window as distinct state from unexplained disconnect. Scheduled maintenance is not an incident and should not page operator at 3am; unexplained disconnect should.
  - [ ] Daily rollover jobs (reporting, logs, risk reset) have defined UTC boundary, safe while positions open
  - [ ] **Absolute-time scheduling:** `setInterval` drifts over long runs. Anything anchored to wall-clock time (funding settlement at 8-hour boundaries, UTC daily rollover, bar close) must be scheduled against absolute timestamps and recomputed each cycle, not accumulated from an interval. Over 30 days the accumulated error is not small.

- [ ] **4.6** Implement notional and exposure caps:
  - Enforced in core
  - Per-venue and per-instrument
  - Independent of exchange-side limits

- [ ] **4.7** Treat exchange-side stops as convenience, never as risk control:
  - **Kraken does not reserve margin for stops** — margin check happens at trigger time; if insufficient margin at that moment, stop is rejected
  - MIDAS maintains its own exit logic firing independently of resting exchange stops
  - Continuously compute whether sufficient margin exists for resting stop to execute at current mark
  - Insufficient margin is **halt-and-reduce** condition, not warning
  - **Test explicitly:** Place stop, drive sandbox account's margin down, trigger stop, confirm rejection detected and MIDAS's own exit path fires

- [ ] **4.8** Implement out-of-band alerting:
  - Delivery path independent of MIDAS host (halt caused by host failure must still alert)
  - **Severity tiers:**
    - **CRITICAL (highest):** Dead man's switch fired with open position — position is unprotected on venue, operator must act immediately
    - **HALT:** System halted for any other reason
    - **URGENT:** Margin breach, approaching liquidation
    - **WARNING:** Reconciliation divergence, connection loss exceeding threshold
  - Include heartbeat so silence is distinguishable from health
  - **Deliverability test as exit criterion** — alert path verified by actually receiving alerts, not by unit test
  - **Event loop lag as health metric:** In a single-threaded runtime, sustained lag means market data processed late, invalidating freshness assumption (Rule 11). Lag beyond threshold is a halt condition.
  - Export heap size, listener counts, and reconnect frequency alongside trading metrics

- [ ] **4.9** Position age monitoring:
  - Every open position carries an opened-at timestamp
  - Position exceeding configured maximum age raises an alert
  - Position open with no corresponding active strategy is a **halt condition**
  - **Test:** Disable a strategy while it holds a position; confirm halt is triggered

- [ ] **4.10** Process supervision:
  - Process supervised under `systemd` or equivalent with automatic restart
  - **Explicit interaction with Rule 4:** Supervisor that restarts a halted process is fine only because halt state is persisted and survives restart. Make this dependency explicit so nobody "fixes" halt persistence later without realizing supervisor relies on it.
  - Restart loops must be bounded — a process crash-looping every two seconds against a live position is worse than one that stays down and alerts

### Exit Criteria

- Each item independently tested
- `CORE-GAPS.md` fully closed with each gap linked to resolving commit
- Alert delivery verified by receiving actual test alerts, including CRITICAL tier
- Stop margin rejection scenario tested and handled
- Position age monitoring tested with orphaned position scenario
- Event loop lag halt condition tested

---

## Phase 5: Parity and Paper Validation

**Objective:** Run both adapters simultaneously, verify equivalent behavior, extended soak test.

### Dependencies

**Explicit dependency:** Phase 5.1 requires working IBKR paper connection.

**Fallback if IBKR not ready:** If IBKR paper is not operational when Kraken reaches Phase 5:
- Parity is run against the mock adapter instead
- Soak proceeds on Kraken alone
- **Interface freeze is deferred** until true two-adapter parity is demonstrated
- Soak must not be skipped for missing dependency; freeze must not happen without it

### Tasks

- [ ] **5.1** Run both adapters simultaneously:
  - IBKR paper for equities
  - Kraken demo for BTC perp
  - Same core driving both

- [ ] **5.2** Verify signal -> order intent equivalence:
  - Any divergence must be explainable by declared capability difference
  - Not by code path difference

- [ ] **5.3** Confirm signal parity against TradingView/PineScript for crypto instrument

- [ ] **5.4** Extended soak test:
  - **Minimum 2 weeks continuous**
  - Must include at least one weekend (crypto trades, equities don't)
  - Exercises continuous-vs-session logic
  - **Dedicated soak strategy:** Purpose is exercising the execution path, not making money:
    - Minimum order size, symmetric long and short
    - Entries on a 5m signal with a deliberate mix of market and limit orders
    - Exits both by target and by stop
    - Scheduled injection of orders designed to be rejected or cancelled
  - **Minimum coverage floors** — all must be met alongside the 14-day duration:
    - **≥ 300 complete order lifecycles** (entry fill → exit fill)
    - **≥ 50 partial fills**
    - **≥ 50 cancels of resting orders**
    - **≥ 5 occurrences of each rejection class in the 3.5 taxonomy.** Some will not occur naturally and must be induced — in particular `insufficientAvailableFunds` at stop trigger (4.7) and `wouldNotReducePosition` (Rule 10). A taxonomy branch never exercised during the soak is untested code shipping to Phase 6.
    - **≥ 20 reconnects with at least one open order outstanding**
    - **≥ 30 funding settlements crossed with an open position**
    - **≥ 10 complete lifecycles spanning a 00:00 UTC day boundary**
    - **≥ 5 positions held longer than 24 hours** (exercises position age monitoring, 4.9)

- [ ] **5.5** **Freeze the broker interface** (only if true two-adapter parity demonstrated)

### Exit Criteria

- Two-week soak with:
  - Zero divergences classified `midas-bug` or `unknown`
  - Zero stuck orders
  - Zero position mismatches
  - **All coverage floors met** (see 5.4)
- **Counts are floors, not targets.** Reaching the coverage minimum does not end the soak early, and completing the duration without the coverage does not pass it. If the duration completes and coverage has not, the soak extends until coverage is met — which is itself a finding worth recording, because it means the soak strategy was under-specified.
- **Operator sign-off required** (recorded in `APPROVALS.md`)

---

## Phase 6: Live Trading (Minimum Size)

**Objective:** First live trades with strict risk limits and full reconciliation.

### Tasks

- [ ] **6.1** Resolve entity question definitively:
  - Fund account on chosen entity
  - If US entity API differs from what was built, scope delta here

- [ ] **6.2** Production credentials:
  - IP allowlisting where supported
  - **Trade-only permissions — no withdrawal permission on key, ever**
  - Re-verify key permission assertion from 2.1

- [ ] **6.3** Apply strict limits:
  - Single instrument (`PF_XBTUSD`)
  - Minimum order size
  - Hard notional cap
  - **Hard daily loss limit — inclusive of funding cost** (funding is a real cost; a position bleeding through funding while trading PnL looks flat must still breach the limit)
  - **Per-position cumulative funding threshold** that triggers an alert (distinct from daily loss limit; catches a single position accruing outsized funding)

- [ ] **6.4** Verify funding accrual against real account statements
  - This is the reconciliation sandbox couldn't provide

- [ ] **6.5** Re-verify kill switch against production account:
  - Procedure already tested on sandbox in 3.9
  - Confirm it works with production credentials and state
  - **Record measured flatten duration and compare against the sandbox figure from 3.9**

### Exit Criteria

- **30 days at minimum size** with clean reconciliation
- **Minimum coverage floors** — all must be met alongside the 30-day duration:
  - **≥ 200 complete order lifecycles** at minimum size
  - **≥ 60 funding settlements crossed with an open position**, each reconciled against the real account statement. This is the specific validation the sandbox could not provide (6.4), so it is the criterion that matters most in this phase.
  - **≥ 5 positions held across 24 hours or more**, accumulating multiple funding events on a single position
  - **≥ 1 position held across a full week**, exercising position age monitoring at realistic duration
  - **≥ 1 kill-switch exercise against the live account** at a point of the operator's choosing mid-period, with measured flatten duration recorded
- **Counts are floors, not targets.** Same rule as Phase 5: duration without coverage does not pass.
- Phase 6 counts are lower than Phase 5's because the purpose differs: Phase 5 is order-path coverage on a free sandbox, Phase 6 is funding and reconciliation fidelity with real money.
- No size increase until this completes
- Recorded in `APPROVALS.md`

---

## Schedule and Ownership

### Phase Durations

Durations are working estimates measured from each phase's approved start. The plan is gated, not dated: a phase begins when the prior phase's exit criteria are met and the operator records approval in `APPROVALS.md`.

| Phase | Duration | Owner | Notes |
|-------|----------|-------|-------|
| 0 | 2 weeks | Operator | Documentation only. **Send the Kraken entity/API inquiry on day one** — it has external latency and gates 0.1 and 0.2. Most of this phase is waiting. |
| 1 | 4 weeks | Operator | Largest pure-code phase: interface extraction, IBKR refactor, CI checks. No live dependency. |
| 2 | 3 weeks | Operator | Build plus a 72-hour continuous soak at the end. |
| 3 | 4 weeks | Operator | Most test-heavy phase. Chaos testing, full order lifecycle, coverage instrumentation. |
| 4 | 4 weeks | Operator | Largest phase by scope. Perpetual and 24/7 semantics, `CORE-GAPS.md` closure. |
| 5 | 3 weeks | Operator | Setup, then a **14-day continuous soak**, then wrap. The soak itself is indivisible. |
| 6 | 5 weeks | Operator | Setup, then **30 days continuous live** at minimum size, then wrap. The live period is indivisible. |

Total active work: roughly 25 weeks, assuming no phase repeats. Phases 0–4 can absorb interruption without penalty — they are build and test work, and a pause costs schedule but not correctness. Phases 5 and 6 cannot.

### Continuity Requirements for Phases 5 and 6

Phases 5 and 6 contain continuous-run periods that must not be interrupted. Before either phase is approved, confirm and record in `APPROVALS.md`:

- **A confirmed uninterrupted window** covering the full phase duration plus one week of buffer at each end.
- **Stable infrastructure** for that entire window: a machine that will not be moved, reliable network with a tested fallback path, and power.
- **Alerting verified on the day the phase starts.** Out-of-band alerting (4.8) must deliver to a device the operator has with them, confirmed by receiving a live test alert at the start of this phase — not carried over from a previous phase's test.
- **Monitoring coverage named.** Who watches, and what happens when they cannot. If nobody can monitor, the system is halted and flat, not left running unattended.

**If a continuity requirement fails mid-phase**, the system is halted and flat per Rule 4, and **the continuous period restarts from zero.** A 14-day soak with a 3-day gap in the middle is not a 14-day soak, and a 30-day live period with an unmonitored week did not validate anything.

### Slippage

- **Phases 0–4 may slip freely.** A phase that runs long pushes the ones after it and nothing else changes.
- **Phases 5 and 6 are never shortened to fit a window.** If the available window is shorter than the phase plus buffer, the phase waits. Compressing a soak or a live validation period defeats its only purpose.
- **A phase that fails its exit criteria repeats from the start of that phase**, not from the point of failure. Partial credit on an exit criterion is not credit.
- **Do not start Phase 6 without a confirmed window for its full duration plus buffer.** The first live-money period is the single worst thing to run into an uncertain schedule.

---

## Rules of Engagement

These rules apply to ALL phases. Violations are blocking, not style notes.

**Rules 1, 12, and 13 are enforced by CI checks (see task 1.8).**

1. **No venue-specific identifiers or wire formats leak into core.** Kraken symbols (`PF_XBTUSD`), field names (`cliOrdId`), error codes, auth mechanics, and request encodings stay inside `adapters/kraken/`. Derivatives *domain* concepts — funding, margin, liquidation, mark price, leverage — are venue-neutral and belong in core, reached through instrument capability flags, never through a venue check. Core must never branch on which adapter is active.

2. **No hardcoded contract specs** — fetch from venue at startup, cache

3. **Every order carries client-generated ID** — created and persisted before request sent

4. **Halt state never auto-clears** — no timer, no reconnect, no restart; only operator action

5. **Exchange is source of truth for positions** — rebuild from venue on reconnect, mismatch = halt

6. **Sandbox first** — no production endpoints until Phase 6; default config points to demo

7. **Fees in fill accounting from day one** — fill record without fees is incomplete

8. **Every phase produces regression tests** — especially order execution coverage

9. **Clock synchronization required** — offset beyond threshold is startup failure and runtime halt

10. **Every order whose intent is to reduce or close a position is submitted reduce-only where the instrument supports it.** Core marks order intent as opening or closing; the adapter maps closing intent to the venue's reduce-only flag. An instrument that reports `supportsReduceOnly: false` cannot be traded by a strategy that relies on protective exits until an equivalent guarantee is implemented client-side.

11. **No order intent is emitted from stale market data.** Every price and bar carries a receipt timestamp. Data older than a configured freshness threshold blocks intent generation, and exceeding a larger threshold is a halt condition. The thresholds are per-timeframe and defined in config.

12. **No floating-point arithmetic on prices, quantities, or monetary amounts.** All such values are carried as decimal types (`decimal.js` or equivalent) or as strings, from the moment they are parsed to the moment they are formatted for a request. Numeric fields are extracted from the raw response text where the API provides them as strings, rather than round-tripped through `JSON.parse` into `Number`. Rounding to the venue's tick size and quantity precision happens exactly once, at the adapter boundary, using values from `/instruments`. Float64 drift is silent and cumulative; in a 24/7 system with no daily settlement boundary, it never gets reconciled away.

13. **All venue responses are validated at the adapter boundary against an explicit schema before entering core.** No `any` crosses from adapter to core. A response field that is missing or the wrong type is a typed error, not `undefined` propagating into a sizing calculation.

---

## Venue-Specific Gotchas

| Issue | Detail |
|-------|--------|
| Form-encoded orders | `/sendorder` takes form params, **not JSON** |
| Symbol convention | `XBT` not `BTC`; perps are `PF_XBTUSD` |
| Dynamic specs | Pull `minOrderSize`, precision from `/instruments`; Kraken changes them |
| Size denomination | Linear vs inverse contracts are not sized the same way — verify units |
| Production URL | Demo and prod differ only in base URL. Require **explicit config flag** for production |
| Sandbox limitation | Account-log endpoint unavailable on demo |
| Separate ecosystems | Spot and Futures APIs are different; don't mix documentation. **No official Node.js Futures reference** — use Python futures samples for auth/challenge semantics, Node spot sample for transport idiom only. |
| Nonce discipline | Must be strictly increasing per key; **serialize private REST calls per key**; nonce must survive restart |
| **Stops don't reserve margin** | Margin checked at trigger time; if insufficient, stop is rejected at the moment it fires |
| **20% price collar** | Limit price outside 20% of mark is rejected; indicates price computation is far off |
| **Leverage is mutable** | Can be changed outside MIDAS (web UI, venue default change); must be pinned and asserted |
| **WebSocket auth is per-connection challenge** | Different from REST HMAC, different from Spot token; challenge bound to connection |
| **`/history` rate limit pool** | Separate from `/derivatives` pool; 100 tokens / 10 min — naive re-fetch on every restart will exhaust budget |
| **No L2 book checksum** | Futures book feed has `seq` but no CRC32 (unlike Spot v2); integrity requires periodic re-snapshot |
| **Dead man's switch cancels brackets** | Switch cancels ALL resting orders including venue-side protective stops/brackets — position is unprotected after switch fires |

---

## Repository Structure

```
src/
  core/
    instruments/      # capability-bearing descriptors, canonical symbols
    orders/           # venue-neutral order model + lifecycle state machine
    risk/             # sizing, exposure caps, halt state, liquidation monitor
    brokers/
      Broker.ts       # the interface
  adapters/
    ibkr/
    kraken/
      rest/
      ws/
      mapping/        # symbol + order translation, both directions
      specs/          # instrument fetch + cache
docs/
  kraken/
    ELIGIBILITY.md
    API-NOTES.md
    CORE-GAPS.md
    APPROVALS.md      # dated entry per phase gate
    PHASE-0.md        # (recommended) working file for execution
    PHASE-1.md        # etc.
```

---

## Risk Summary

| Risk | Mitigation |
|------|------------|
| Entity unresolved (US API may differ) | Phase 0 finding is blocking; keep transport thin behind adapter boundary |
| Abstraction built on unproven IBKR reference | Interface churn accepted; explicit freeze gate at Phase 5 |
| Two unproven execution paths debugged simultaneously | Mock adapter mandatory for isolating core |
| 24/7 operation with no operator present | Halt-by-default on any divergence or margin breach; soak ownership documented |
| Sandbox doesn't cover funding reconciliation | Phase 6 runs minimum size for 30 days with 60 funding settlement reconciliations |
| Scope creep (altcoins, spot) | Non-goals are binding; BTC perp only until Phase 6 completes |
| Stops rejected at trigger due to margin | MIDAS maintains independent exit logic; margin monitored continuously |
| Unattended outage | Dead man's switch cancels orders; out-of-band alerting reaches operator |
| Exit order reverses position instead of closing | Reduce-only flag enforced on all closing orders (Rule 10) |
| Forgotten position accrues funding indefinitely | Position age monitoring with halt on orphaned positions (4.9) |
| Signal computed on stale data | Freshness gate blocks intent generation (Rule 11) |
| Float64 drift corrupts sizing/PnL | Decimal types end-to-end; no JS `Number` for money (Rule 12) |
| Nonce contention causes invalid-nonce bans | Private REST serialized per key; separate read/trade keys (2.1) |
| Warm-up exhausts `/history` budget | Bars persisted locally; backfill paced against pool (2.7) |
| WebSocket listener leak over months | Explicit teardown on reconnect; memory flat over 72h soak (2.3) |
| Rules violated in tired commits | Rules 1, 12, 13 enforced by CI checks (1.8) |
| Dead man's switch leaves position unprotected | CRITICAL alert tier; operator first action documented (3.8) |
| Soak passes without exercising order path | Coverage floors enforced: 300 lifecycles + 7 category minimums (5.4) |
| Phase 5/6 run across unstable period | Stability preconditions required; slippage rules prevent compression |

---

## Definition of Done

MIDAS2 trades a single BTC perpetual futures contract on Kraken, live, at minimum size, 24/7, driven by the same core and signal pipeline as IBKR equities, with:

- No venue-specific identifiers or wire formats in core; derivatives domain concepts in core behind capability flags
- Real emergency flatten implementation
- Halt state that never self-clears
- Dead man's switch active with documented post-fire posture
- Out-of-band alerting verified including CRITICAL tier
- Reduce-only enforcement on all exit orders
- Stale data gating on all intent generation
- Decimal arithmetic for all prices, quantities, and monetary amounts
- Schema validation at adapter boundary
- CI enforcement of Rules 1, 12, 13
- 30 days of clean reconciliation with ≥200 order lifecycles and ≥60 reconciled funding settlements
