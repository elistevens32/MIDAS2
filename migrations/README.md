# MIDAS v2 Migrations

## Migration Format

Each migration file is named `NNN_description.sql` where NNN is a zero-padded sequence number.

Files contain two sections:
- `-- UP` — SQL to apply the migration
- `-- DOWN` — SQL to roll back the migration

## Running Migrations

```javascript
const { migrateUp, migrateDown } = require('./src/core/migrations');

// Apply all pending migrations
migrateUp('./migrations');

// Roll back the last migration
migrateDown('./migrations', 1);

// Roll back all migrations
migrateDownAll('./migrations');
```

## Contract Identity Convention (Standing Constraint #27)

**Every table that references a tradeable instrument carries:**
- `con_id INTEGER NOT NULL` — IBKR contract ID, the true identity
- `symbol TEXT NOT NULL` — Display label only, never a key

**Rules:**
1. **Uniqueness constraints are on `con_id`, never on `symbol`**
2. **No lookup, join, or WHERE clause resolves by `symbol`**
3. **Symbol is for logging and display only**

**Tables with contract identity:**
- `instruments` — primary definition
- `bars` — market data
- `signals` — trading signals
- `orders` — order records
- `positions` — position tracking
- `expected_position_changes` — reconciliation

## Money Convention (Standing Constraint #6)

All monetary values are stored as **integer cents** (`*_cents` columns):
- `price_cents INTEGER` — $123.45 stored as 12345
- No floating point ever touches money

## Timestamp Convention (Standing Constraint #7)

All timestamps are **UTC epoch milliseconds** (`INTEGER`):
- `created_at INTEGER NOT NULL`
- `updated_at INTEGER NOT NULL`

## Signed Quantity Convention (Standing Constraint #9)

Quantity is always signed:
- Positive = long position
- Negative = short position
- No separate `direction` field needed
