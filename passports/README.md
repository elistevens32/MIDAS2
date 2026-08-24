# Strategy Passport Files Directory

**Purpose:** Storage location for Strategy Passport JSON files

---

## Overview

This directory is the recommended location for storing Strategy Passport JSON files that have been exported from the Python Alpha Miner or created manually.

---

## Directory Structure

```
data/passports/
  ├── README.md                    # This file
  ├── example-strategy-passport.json  # Example template (optional)
  └── [strategy-id].json          # Your passport files
```

---

## Naming Convention

**Recommended:** Use the `strategy_id` from the passport as the filename:

```
triple-ma-rsi-es-5min-20251216-v42.json
```

**Format:** `{strategy-name}-{symbol}-{timeframe}-{date}-v{version}.json`

---

## Usage

### Using CLI Tool

```bash
# From project root
node scripts/ingest-passport.js --file data/passports/triple-ma-rsi-es-5min-20251216-v42.json

# Or with options
node scripts/ingest-passport.js \
  --file data/passports/triple-ma-rsi-es-5min-20251216-v42.json \
  --auto-create-deployment \
  --deployment-active
```

### Using API

```bash
curl -X POST http://localhost:3000/api/signal-gen/strategy-passport/ingest \
  -H "Content-Type: application/json" \
  -H "Cookie: connect.sid=..." \
  -d @data/passports/triple-ma-rsi-es-5min-20251216-v42.json
```

---

## File Organization

### Option 1: Flat Structure (Recommended)

Store all passport files directly in `data/passports/`:

```
data/passports/
  ├── triple-ma-rsi-es-5min-20251216-v42.json
  ├── mean-reversion-volume-nq-15min-20251217-v1.json
  └── breakout-momentum-es-1hour-20251218-v5.json
```

### Option 2: Organized by Strategy Type

Create subdirectories by strategy type:

```
data/passports/
  ├── triple-ma-rsi/
  │   ├── triple-ma-rsi-es-5min-20251216-v42.json
  │   └── triple-ma-rsi-nq-15min-20251216-v43.json
  ├── mean-reversion/
  │   └── mean-reversion-volume-nq-15min-20251217-v1.json
  └── breakout/
      └── breakout-momentum-es-1hour-20251218-v5.json
```

### Option 3: Organized by Symbol

Create subdirectories by trading symbol:

```
data/passports/
  ├── ES/
  │   ├── triple-ma-rsi-es-5min-20251216-v42.json
  │   └── breakout-momentum-es-1hour-20251218-v5.json
  └── NQ/
      └── mean-reversion-volume-nq-15min-20251217-v1.json
```

---

## Best Practices

1. **Use descriptive filenames** - Include strategy name, symbol, timeframe, and version
2. **Keep original exports** - Don't modify passport files after export (they're immutable)
3. **Version control** - Consider committing passport files to git for audit trail
4. **Backup important files** - Keep backups of critical strategy passports
5. **Document changes** - If you need to modify a passport, create a new version

---

## Example Passport File

See `docs/templates/example-passport-and-strategy/example-strategy-passport.json` for a complete example.

---

## Related Documentation

- **Ingestion Guide:** `docs/strategy-passport-ingestion.md`
- **API Documentation:** `docs/strategy-passport-api.md`
- **CLI Tool:** `scripts/ingest-passport.js`
- **Example Template:** `docs/templates/example-passport-and-strategy/`

---

## Notes

- Passport files are **read-only** after export from Python Alpha Miner
- The ingestion system validates and transforms passport data before storing in database
- Original passport JSON is stored in the `strategies.raw_passport_json` column for reference
- You can delete passport files after successful ingestion (they're stored in the database)

---

**Last Updated:** December 2024
