# LIVE_PAPER_UPDATE.md — Pre-Development Review

**For:** Claude Code
**Target:** `LIVE_PAPER_UPDATE.md`

Fourteen items. **Items 1 and 2 are blocking** — development cannot begin correctly without them. The rest are specification depth where a criterion is asserted but not defined.

---

# BLOCKING

## 1 — SQLite cannot do what Phase 1.2 asks

**The problem.** Phase 1.2 says "Add `account_id` to all trading tables." The exit criterion requires `NOT NULL` with a foreign key.

**SQLite's `ALTER TABLE ADD COLUMN` supports neither on a populated table.** It cannot add `NOT NULL` without a default, and it cannot add a foreign key constraint at all.

The only path is a **full table rebuild** — for roughly fifteen tables. That is a different piece of work from what "add a column" implies, and if it is discovered mid-migration on a database with real trade history, it is discovered badly.

**Rewrite Phase 1.2 with the actual procedure:**

```sql
PRAGMA foreign_keys = OFF;
BEGIN TRANSACTION;

-- Per table, repeated ~15 times:

-- 1. New table, full target schema
CREATE TABLE positions_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  -- ... every existing column, unchanged ...
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id)
);

-- 2. Copy, supplying the account
INSERT INTO positions_new (account_id, instance_id, symbol, ...)
  SELECT 'MIGRATION_PLACEHOLDER', instance_id, symbol, ... FROM positions;

-- 3. Verify BEFORE dropping
--    SELECT COUNT(*) FROM positions;
--    SELECT COUNT(*) FROM positions_new;
--    Abort the transaction if they differ.

-- 4. Swap
DROP TABLE positions;
ALTER TABLE positions_new RENAME TO positions;

-- 5. Recreate every index — they do not survive the rebuild
CREATE INDEX idx_positions_account ON positions(account_id);
-- ... and every pre-existing index on this table ...

COMMIT;
PRAGMA foreign_keys = ON;
PRAGMA foreign_key_check;   -- must return zero rows
```

**Add to Phase 1.2:**

- Enumerate **every** table requiring the rebuild, with its complete target schema
- Enumerate **every existing index** per table — a rebuild silently drops them, and a missing index is a performance failure that looks like a code problem
- Row-count verification per table **before** the drop, aborting the transaction on mismatch
- `PRAGMA foreign_key_check` returns zero rows at the end
- **A backup is taken before the migration runs** and the restore is verified

**Revised effort: 6 hours → 12 hours. Phase 1: 3 days → 4 days.**

**Add to exit criteria:**
- [ ] Every table rebuild preserves exact row count, verified before drop
- [ ] Every pre-existing index is recreated — enumerated and confirmed
- [ ] `PRAGMA foreign_key_check` returns zero rows
- [ ] A backup was taken before migration and restore was verified
- [ ] The down migration restores the original schema, indexes included

## 2 — Phase 1 assigns rows to an account that does not exist

**The contradiction.** Phase 1.3 reads "Migration assigning existing rows to paper account." **The paper account does not exist** — it is pending IBKR approval, and Phase 0.10 configures it. Phase 1 cannot reference an `accounts` row that has not been created.

**The fix — a migration placeholder account:**

Phase 1.1 seeds `accounts` with a placeholder before any backfill:

```sql
INSERT INTO accounts (id, type, enabled, display_name, port)
VALUES ('MIGRATION_PLACEHOLDER', 'unassigned', 0, 'Pre-migration data', NULL);
```

All existing rows are assigned to it. Then Phase 0.10, when the paper account arrives, runs a **reassignment migration** moving every placeholder row to the real paper account ID and deleting the placeholder.

**Add to Phase 0.10:**

| # | Deliverable | Hours |
|---|---|---|
| 0.10.6 | Reassign `MIGRATION_PLACEHOLDER` rows to the real paper account ID; delete the placeholder; verify zero placeholder rows remain | 2 |

**Add to Phase 1 exit criteria:**
- [ ] `accounts` contains a `MIGRATION_PLACEHOLDER` row with `enabled = 0`
- [ ] All pre-existing trading rows reference it
- [ ] **No adapter can be instantiated for the placeholder account** — `enabled = 0` is enforced, not decorative

**Add to Gate B:**
- [ ] Zero rows reference `MIGRATION_PLACEHOLDER`; the row is deleted

---

# UNDERSPECIFIED

## 3 — The `accounts` table has no schema

Phase 1.1 lists columns in prose. Give the DDL:

```sql
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,                  -- IBKR account ID: DU1234567 or U7654321
  type TEXT NOT NULL,                   -- paper | live | unassigned
  gateway_host TEXT,
  gateway_port INTEGER,                 -- 4002 paper, 4001 live
  client_id INTEGER,                    -- unique per connection
  enabled INTEGER NOT NULL DEFAULT 0,
  display_name TEXT NOT NULL,
  accent_colour TEXT NOT NULL,          -- UI differentiation
  created_at INTEGER NOT NULL,
  CHECK (type IN ('paper','live','unassigned')),
  CHECK (enabled IN (0,1))
);
CREATE UNIQUE INDEX idx_accounts_client_id ON accounts(client_id)
  WHERE client_id IS NOT NULL;
```

**That unique partial index is the client-ID collision guard**, enforced by the database rather than by a startup check that could be bypassed.

## 4 — "Structurally impossible" is asserted, not specified

Phase 1's criterion reads *"a query without an account filter is structurally impossible — repository layer rejects unscoped queries."* Nothing says how.

**Specify the mechanism:**

- Account-scoped tables are reachable **only** through `AccountRepository`, constructed with an account ID
- The raw database handle is **not exported** from `db.js` — only the repository factory is
- Every repository method injects the account filter; there is no method that omits it
- A test attempts a direct query against a scoped table and **fails to resolve** — the handle is not importable

**Add:**
- [ ] `db.js` does not export a raw handle; only `getAccountRepository(accountId)`
- [ ] A test importing the raw handle fails at module resolution
- [ ] No repository method exists that queries a scoped table without an account filter — verified by inspection and recorded

## 5 — Effective mode ordering is not defined

Phase 3.4 says "most restrictive across all scopes" without defining the ordering. Two implementers could disagree.

**State it:**

```
normal (0) < reduce_only (1) < wind_down (2) < flatten (3)

effectiveMode(instance) = MAX(
  globalMode,
  accountMode(instance.account),
  symbolMode(instance.symbol),
  instanceMode(instance.id)
)
```

**Add:**
- [ ] The numeric ordering is defined in one constant, imported everywhere
- [ ] A test asserts every combination resolves to the maximum
- [ ] An automated trigger may only **increase** the value; only the operator may decrease it

## 6 — Nothing says how a mode cause gets its scope

Phase 3.3 lists scopes with examples but no assignment rule. When the reconciler raises a break, who decides it is `account` rather than `global`?

**Specify: the raising module declares the scope, and the scope is part of the cause definition, not inferred at raise time.**

A registry mapping cause type to scope:

```yaml
mode_causes:
  reconciliation_break:      { scope: account,  mode: reduce_only }
  connection_lost:           { scope: account,  mode: reduce_only }
  stale_account_data:        { scope: account,  mode: reduce_only }
  stale_market_data:         { scope: symbol,   mode: reduce_only }
  clock_drift:               { scope: global,   mode: reduce_only }
  disk_full:                 { scope: global,   mode: alert }
  routing_mismatch:          { scope: global,   mode: reduce_only }
  circuit_breaker_trip:      { scope: instance, mode: reduce_only }
```

**Why a registry rather than a parameter:** a caller passing the wrong scope is a defect that is invisible until it matters. A declared registry makes scope reviewable in one place, and a cause with no registry entry fails at raise time.

**Add:**
- [ ] Every cause type has a registry entry with scope and mode
- [ ] Raising an unregistered cause type is an error
- [ ] The registry is a config file, reviewable without reading code

## 7 — "Positive expectancy" has no formula

Phase 5.1 requires it. Expectancy has several definitions; pick one and state it.

```
expectancy = (winRate × avgWin) − (lossRate × avgLoss)
```

Computed over closed trades in the qualifying window, in account currency, **net of commission**. Positive means greater than zero, not greater than some threshold.

**Add:**
- [ ] Expectancy is computed net of commission
- [ ] Only closed trades count; open positions are excluded
- [ ] The window is the qualifying sessions, not all history
- [ ] The computed value and its inputs are shown in the promotion UI

## 8 — "Zero unexplained halts" is a human judgment with no mechanism

Phase 5.1 requires it. Nothing defines what makes a halt explained.

**Specify:** a mode cause is *explained* when it was cleared with a recorded reason. `mode_causes.clear_reason` is already required, so the data exists.

```
unexplainedHalts = COUNT(mode_causes
  WHERE raised_at BETWEEN windowStart AND windowEnd
    AND (clear_reason IS NULL OR clear_reason = ''))
```

**Add:**
- [ ] A halt is explained when cleared with a non-empty reason
- [ ] The promotion check counts unexplained causes in the window
- [ ] The promotion UI lists any unexplained cause blocking promotion, with its raised-at and detail

## 9 — "Minimum size" is never defined

Phase 5.2 forces minimum size for N sessions. Nothing says what minimum size is.

**Specify** in per-account risk config:

```yaml
live:
  ramp:
    sessions: 10
    max_position_value_cents: 50000     # $500 notional cap during ramp
    max_shares: 10
```

The ramp cap applies **in addition to** normal sizing — the position is the lesser of what the sizer produces and the ramp cap.

**Add:**
- [ ] Ramp caps are config values, not constants
- [ ] The cap applies as a ceiling on the sizer's output, not a replacement for it
- [ ] A ramping instance's orders never exceed the cap — verified
- [ ] The cap and sessions remaining are visible in the UI and in `/status`

## 10 — Nothing handles a promoted instance that then fails

The plan covers promotion and manual demotion. It does not say what happens when a promoted instance performs badly on live.

**Specify auto-demotion triggers**, per account config:

```yaml
live:
  auto_demote:
    consecutive_losses: 5
    daily_loss_pct: 2
    circuit_trips_in_window: 2
```

Auto-demotion sets the instance to paper, closes or hands off the open position per policy, and sends a Telegram alert. **It is not reversible by the same automated path** — re-promotion requires the full criteria again.

**Add:**
- [ ] Auto-demotion triggers are configurable per account
- [ ] Auto-demotion closes or hands off the position per a declared policy
- [ ] An auto-demoted instance requires full re-qualification to promote again
- [ ] Telegram alert on auto-demotion naming the trigger

---

# MISSING

## 11 — No git branch strategy

V2Plan2.0 required one branch per phase, merged on gate passage. This plan does not state it — and Phase 1 rebuilds fifteen tables, which is exactly when a clean rollback point matters.

**Add to "How this document works":**

> One git branch per phase — `mult-01-account-model` and so on. Merged to
> `main` only when exit criteria and the hardening block are complete.
> Migrations are additive within a branch; never renumber a merged migration.

**Migration number ranges:** Phase 1 → 200–209 · Phase 2 → 210–219 · Phase 3 → 220–229 · Phase 4 → 230–239 · Phase 5 → 240–249 · Phase 8 → 250–259 · Phase 9 → 260–269.

## 12 — Nothing says whether MIDAS keeps running during migration

Phase 1 rebuilds fifteen tables. The plan does not state whether this happens against a running system.

**Specify:**

> **MIDAS is stopped for the Phase 1 migration.** Fifteen table rebuilds
> cannot run safely against an active writer. Procedure: stop MIDAS → verify
> Litestream replica is current → take a `VACUUM INTO` snapshot → run the
> migration → verify → restart → reconcile against the broker.
>
> Expected downtime: under ten minutes. **Run it outside market hours** so no
> position is open and no bar is missed.

**Add:**
- [ ] The migration runs with MIDAS stopped, outside market hours
- [ ] A verified snapshot exists before the migration
- [ ] On restart, reconciliation runs before trading is enabled

## 13 — The plan assumes both adapters exist

Phases 2 and 3 are written as though both connections are configured. During the interim, only live exists.

**Add to Phase 2:**
- [ ] Running with **one** adapter configured works fully — the second is absent, not broken
- [ ] Per-account panels render an explained empty state for an unconfigured account
- [ ] The effective-mode calculation handles an absent account without error
- [ ] Reconciliation for an unconfigured account is skipped, not failed

**Add a standing constraint:**

> A configured account is not a required account. Every per-account
> component operates correctly with one, two, or zero accounts configured.

## 14 — Data migration has no validation beyond row counts

Row counts confirm nothing was dropped. They do not confirm nothing was corrupted.

**Add to Phase 1:**

- [ ] Checksum verification: a hash of each table's contents before and after, excluding the new column
- [ ] Spot-check ten rows per table against a pre-migration snapshot
- [ ] Every foreign key resolves — `PRAGMA foreign_key_check` returns zero rows
- [ ] Sum of `quantity` per symbol in `positions` is unchanged
- [ ] Sum of `commission` in `fills` is unchanged

**Those last two matter most.** They verify the *numbers* survived, not just the rows.

---

# Summary of changes

| # | Item | Phase | Effort |
|---|---|---|---|
| 1 | Table rebuild procedure with index recreation | 1 | +6h |
| 2 | Placeholder account; reassignment in 0.10 | 1, 0 | +2h |
| 3 | `accounts` DDL with the client-ID unique index | 1 | included |
| 4 | Repository enforcement mechanism | 1 | +2h |
| 5 | Effective mode ordering constant | 3 | included |
| 6 | Mode cause scope registry | 3 | +3h |
| 7 | Expectancy formula | 5 | included |
| 8 | Unexplained halt definition | 5 | included |
| 9 | Ramp cap config | 5 | +2h |
| 10 | Auto-demotion | 5 | +4h |
| 11 | Git branches and migration ranges | — | — |
| 12 | Migration downtime procedure | 1 | +1h |
| 13 | Single-adapter operation | 2 | +2h |
| 14 | Migration data validation | 1 | +3h |

**Phase 1: 3 → 4.5 days. Phase 2: 5 → 5.5. Phase 3: 5 → 5.5. Phase 5: 4 → 5.**

**Total: 42.5 → 45.5 days.**

---

# Priority

| # | Item | Why |
|---|---|---|
| 1 | **Table rebuild procedure** | Phase 1 cannot be built as currently written |
| 2 | **Placeholder account** | Phase 1 references an account that does not exist |
| 3 | Migration validation and downtime | Fifteen table rebuilds against real trade history |
| 4 | Repository enforcement mechanism | The isolation guarantee rests on it |
| 5 | Mode cause scope registry | A wrong scope is invisible until it matters |
| 6 | Single-adapter operation | The interim state requires it |
| 7 | Auto-demotion | The only unhandled failure path in promotion |
| 8 | The remaining definitions | Prevents two implementers disagreeing |
