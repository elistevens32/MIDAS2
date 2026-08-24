# Strategy Passport Ingestion Guide

**Status:** ✅ Complete  
**Last Updated:** December 2024  
**Version:** 1.0

---

## Overview

Strategy Passport ingestion allows MIDAS to import trading strategies discovered by external Python Alpha Miner applications. The Python Alpha Miner exports strategies as JSON "Strategy Passport" files, which MIDAS ingests to recreate strategies for live trading via Signal Gen.

---

## Architecture

```
Python Alpha Miner → Strategy Passport JSON → MIDAS Ingestion → Strategy Registry → Signal Gen → Live Trading
```

### Components

1. **Schema Validator** (`signal-gen/strategy-passport/validator.js`) - Validates Strategy Passport JSON format using Ajv JSON Schema v7
2. **Transformer** (`signal-gen/strategy-passport/transformer.js`) - Maps passport data to MIDAS database schema (handles snake_case → camelCase conversion)
3. **Strategy Mapper** (`signal-gen/strategy-passport/strategyMapper.js`) - Maps passport strategy names to Signal Gen strategy files
4. **Parameter Validator** (`signal-gen/strategy-passport/paramValidator.js`) - Validates parameters against strategy class EXPECTED_PARAMS
5. **Ingester** (`signal-gen/strategy-passport/ingester.js`) - Core ingestion logic with idempotency and error handling
6. **Deployment Creator** (`signal-gen/strategy-passport/deploymentCreator.js`) - Optional automatic deployment creation
7. **API Endpoints** (`routes/signal-gen.js`) - REST API for passport ingestion
8. **CLI Tool** (`scripts/ingest-passport.js`) - Command-line tool for local testing

---

## Ingestion Workflow

### Step 1: Schema Validation

The Strategy Passport JSON is validated against the JSON Schema (`docs/strategy-passport-schema.json`):

- Required field validation
- Type checking (string, number, boolean, object, array)
- Format validation (dates, enums, numeric ranges)
- Version handling (backward/forward compatibility)

**Example Error:**
```json
{
  "valid": false,
  "errors": [
    {
      "field": "key_metrics.sharpe",
      "message": "Expected number, got string"
    }
  ]
}
```

### Step 2: Data Transformation

The passport data is transformed from Strategy Passport format to MIDAS database format:

- Parameter names: `snake_case` → `camelCase` (e.g., `fast_ma` → `fast`)
- Win rate: Percentage → Decimal (e.g., `58.3` → `0.583`)
- Field mapping: Maps passport fields to `strategies` table columns

### Step 3: Strategy File Validation

The system checks if the strategy file exists in the Signal Gen strategies directory:

- Looks for file matching `strategy_name` (e.g., `triple-ma-rsi` → `tripleMaRsi.js`)
- Checks multiple possible file paths
- Validates file is readable

**Example Error:**
```
Strategy file not found: "triple-ma-rsi"
Checked paths:
  - signal-gen/strategies/tripleMaRsi.js
  - signal-gen/strategies/triple-ma-rsi.js
```

### Step 4: Parameter Validation

Parameters are validated against the strategy class `EXPECTED_PARAMS`:

- Checks required parameters exist
- Validates parameter types (number, string, boolean)
- Validates parameter ranges (min/max values)
- Maps parameter names from passport format to strategy format

**Example Error:**
```
Invalid parameters:
  - Parameter "fast_ma" not found in strategy EXPECTED_PARAMS
  - Parameter "rsi_period" value 200 exceeds maximum 100
```

### Step 5: Idempotency Check

The system checks for duplicates using `passport_id`:

- If `passport_id` column exists: Checks for existing strategy with same `passport_id`
- If column doesn't exist: Falls back to `name` check (graceful degradation)
- Handles duplicate scenarios based on options

### Step 6: Database Write

If all validations pass, the strategy is written to the `strategies` table:

- Creates new strategy record
- Or updates existing strategy (if `updateIfExists: true`)
- Handles missing passport columns gracefully (falls back to basic columns)

### Step 7: Deployment Creation (Optional)

If `autoCreateDeployment: true`, a deployment is automatically created:

- Creates `strategy_deployments` record
- Sets deployment parameters from passport
- Optionally sets deployment as active

---

## Usage Methods

### Method 1: REST API

**Endpoint:** `POST /api/signal-gen/strategy-passport/ingest`

**Example:**
```bash
# Using passport file from recommended directory
curl -X POST http://localhost:3000/api/signal-gen/strategy-passport/ingest \
  -H "Content-Type: application/json" \
  -H "Cookie: connect.sid=..." \
  -d @data/passports/triple-ma-rsi-es-5min-20251216-v42.json
```

**With Options:**
```bash
curl -X POST "http://localhost:3000/api/signal-gen/strategy-passport/ingest?autoCreateDeployment=true&deploymentActive=true" \
  -H "Content-Type: application/json" \
  -H "Cookie: connect.sid=..." \
  -d @strategy-passport.json
```

### Method 2: CLI Tool

**Basic Usage:**
```bash
# Using passport file from recommended directory
node scripts/ingest-passport.js --file data/passports/triple-ma-rsi-es-5min-20251216-v42.json
```

**Dry Run (Validate Only):**
```bash
node scripts/ingest-passport.js --file path/to/passport.json --dry-run
```

**With Options:**
```bash
node scripts/ingest-passport.js \
  --file data/passports/triple-ma-rsi-es-5min-20251216-v42.json \
  --update-if-exists \
  --auto-create-deployment \
  --deployment-active \
  --verbose
```

**CLI Options:**
- `--file <path>` - Path to Strategy Passport JSON file (required)
- `--dry-run` - Validate and transform but don't write to database
- `--update-if-exists` - Update existing strategy if duplicate found
- `--skip-duplicates` - Skip if duplicate found (don't fail)
- `--auto-create-deployment` - Automatically create deployment after ingestion
- `--deployment-active` - Set deployment as active (requires `--auto-create-deployment`)
- `--verbose` - Show detailed output
- `--help` - Show help message

### Method 3: JavaScript API

```javascript
const ingester = require('./signal-gen/strategy-passport/ingester');

const passportJson = {
  json_schema_version: "1.0",
  strategy_id: "triple-ma-rsi-es-5min-20251216-v42",
  // ... rest of passport
};

const result = await ingester.ingestStrategyPassport(passportJson, {
  dryRun: false,
  updateIfExists: false,
  skipDuplicates: false,
  autoCreateDeployment: true,
  deploymentActive: true
});

if (result.errors && result.errors.length > 0) {
  console.error('Ingestion failed:', result.errors);
} else {
  console.log('Strategy ingested:', result.strategyId);
}
```

---

## Ingestion Options

### Duplicate Handling

| Option | Behavior |
|--------|----------|
| `updateIfExists: true` | Updates existing strategy with new data |
| `skipDuplicates: true` | Skips ingestion if duplicate found (returns `status: 'skipped'`) |
| Both `false` (default) | Fails with error if duplicate found |

### Dry Run Mode

- Validates passport against schema
- Transforms data to MIDAS format
- Checks strategy file exists
- Validates parameters
- **Does NOT write to database**

Useful for:
- Testing passport format before ingestion
- Validating parameter mappings
- Debugging transformation issues

### Deployment Creation

- `autoCreateDeployment: true` - Creates deployment automatically after ingestion
- `deploymentActive: true` - Sets deployment as active (requires `autoCreateDeployment`)

---

## Error Handling

### Error Categories

The ingestion system categorizes errors for better debugging:

| Category | Description | HTTP Status |
|----------|-------------|-------------|
| `validation` | Schema validation failed | 400 |
| `file_not_found` | Strategy file not found | 400 |
| `parameter_validation_failed` | Parameter validation failed | 400 |
| `duplicate` | Duplicate strategy found | 409 |
| `database_connection` | Database connection error | 503 |
| `schema_mismatch` | Database columns missing (migration needed) | 500 |
| `data_range` | Numeric value out of range | 400 |
| `foreign_key` | Referenced resource doesn't exist | 400 |

### Error Response Format

```json
{
  "success": false,
  "error": "Invalid Strategy Passport - 2 error(s): key_metrics.sharpe: Expected number, got string",
  "errors": [
    "key_metrics.sharpe: Expected number, got string",
    "parameters.fast_ma: Value must be at least 1"
  ],
  "status": "validation_failed",
  "errorCategory": "validation",
  "errorCount": 2
}
```

### Common Errors and Solutions

**1. Schema Validation Error**
```
Error: Invalid Strategy Passport - Missing required field: slippage_model
Solution: Ensure all required fields are present in the passport JSON
```

**2. Strategy File Not Found**
```
Error: Strategy file not found: "triple-ma-rsi"
Solution: Ensure the strategy file exists in signal-gen/strategies/ directory
```

**3. Parameter Validation Error**
```
Error: Invalid parameters - Parameter "fast_ma" not found in strategy EXPECTED_PARAMS
Solution: Check parameter name mapping (snake_case → camelCase) or update strategy EXPECTED_PARAMS
```

**4. Database Column Missing**
```
Error: Database column does not exist: passport_id
Solution: Run migration: db/migrations/add-strategy-passport-columns.js
```

**5. Duplicate Strategy**
```
Error: Strategy with passport_id "triple-ma-rsi-es-5min-20251216-v42" already exists
Solution: Use updateIfExists=true to update, or skipDuplicates=true to skip
```

---

## Example Passport Files

### Recommended Storage Location

**`data/passports/`** - Recommended directory for storing Strategy Passport JSON files

- See `data/passports/README.md` for directory structure and usage guidelines
- Example file: `data/passports/example-strategy-passport.json`

### Template Examples

See `docs/templates/example-passport-and-strategy/` for complete examples:

- `example-strategy-passport.json` - Complete Strategy Passport example
- `exampleTripleMaRsi.js` - Corresponding Signal Gen strategy file
- `README.md` - Explanation of the example

---

## Best Practices

1. **Always validate before ingesting** - Use `/validate` endpoint or `--dry-run` flag
2. **Check strategy file exists** - Ensure strategy file is in `signal-gen/strategies/` directory
3. **Use `passport_id` for idempotency** - Unique `passport_id` ensures duplicate detection
4. **Handle duplicates explicitly** - Use `updateIfExists` or `skipDuplicates` options
5. **Monitor ingestion metrics** - Check Prometheus metrics for ingestion success/failure rates
6. **Review error logs** - Check structured logs for detailed error context

---

## Related Documentation

- **API Documentation:** `docs/strategy-passport-api.md`
- **Schema Reference:** `docs/strategy-passport-schema.json`
- **Python Porting Guide:** `docs/python-to-midas-porting.md`
- **Strategy Development:** `cursor_ref/signal_gen/SIGNAL_GEN_STRATEGY_DEVELOPMENT.md`
- **Implementation Plan:** `cursor_ref/MIDAS_UPDATES_DEC.md` Phase 1

---

## Troubleshooting

### Strategy File Not Found

1. Check strategy file exists in `signal-gen/strategies/` directory
2. Verify file name matches strategy name (case-sensitive)
3. Check file permissions (must be readable)

### Parameter Validation Fails

1. Check parameter names match strategy `EXPECTED_PARAMS` (after snake_case → camelCase conversion)
2. Verify parameter types and ranges match strategy requirements
3. Review strategy file `EXPECTED_PARAMS` definition

### Database Errors

1. Check database connection (PostgreSQL running)
2. Verify database migrations are applied (`db/migrations/add-strategy-passport-columns.js`)
3. Check database user permissions

### Duplicate Detection Not Working

1. Verify `passport_id` column exists (run migration if needed)
2. Check `passport_id` is unique in passport JSON
3. Review idempotency logic in `ingester.js`

---

**Last Updated:** December 2024  
**Version:** 1.0
