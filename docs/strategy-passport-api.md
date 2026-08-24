# Strategy Passport Ingestion API Documentation

**Last Updated:** December 2024  
**Version:** 1.0

---

## Overview

The Strategy Passport Ingestion API allows you to import trading strategies discovered by external Python Alpha Miner applications. Strategies are imported as JSON "Strategy Passport" files and validated before being written to the MIDAS strategy registry.

**Base URL:** `/api/signal-gen/strategy-passport`

**Authentication:** All endpoints require authentication (user session or API key)

---

## Endpoints

### 1. Validate Strategy Passport

Validates a Strategy Passport JSON without ingesting it (dry-run mode).

**Endpoint:** `POST /api/signal-gen/strategy-passport/validate`

**Request Body:**
```json
{
  "json_schema_version": "1.0",
  "strategy_id": "triple-ma-rsi-es-5min-20251216-v42",
  "symbol": "ES",
  "timeframe": "5min",
  "parameters": {
    "fast_ma": 12,
    "mid_ma": 50,
    "slow_ma": 150,
    "rsi_period": 14,
    "rsi_oversold": 30,
    "rsi_overbought": 70
  },
  "validation_summary": {
    "two_stage_enforced": true,
    "slippage_model": "bar_vwap_microprice",
    "brutal_oos_passed": true
  },
  "key_metrics": {
    "sharpe": 2.45,
    "darkforest_score": 78.3,
    "half_life_months": 14
  }
}
```

**Response (Success):**
```json
{
  "success": true,
  "valid": true,
  "errors": [],
  "warnings": [],
  "preview": {
    "strategyId": "triple-ma-rsi-es-5min-20251216-v42",
    "strategyFile": "tripleMaRsi.js",
    "symbol": "ES",
    "timeframe": "5min",
    "parameters": {
      "fast_ma": 12,
      "mid_ma": 50,
      "slow_ma": 150,
      "rsi_period": 14,
      "rsi_oversold": 30,
      "rsi_overbought": 70
    },
    "transformedData": {
      "name": "triple-ma-rsi-es-5min-20251216-v42",
      "strategy_file": "tripleMaRsi.js",
      "bar_type": "5min",
      "sharpe": 2.45,
      "darkforest_score": 78.3,
      "half_life_months": 14
    }
  }
}
```

**Response (Validation Errors):**
```json
{
  "success": false,
  "valid": false,
  "errors": [
    {
      "field": "slippage_model",
      "message": "Field 'slippage_model' is required",
      "path": "validation_summary.slippage_model"
    },
    {
      "field": "strategy_file",
      "message": "No matching strategy implementation found for 'triple-ma-rsi'. Expected file: signal-gen/strategies/tripleMaRsi.js",
      "path": "strategy_id"
    }
  ],
  "warnings": [
    {
      "field": "regime_performance_breakdown",
      "message": "Optional field 'regime_performance_breakdown' not provided"
    }
  ]
}
```

**Status Codes:**
- `200` - Validation complete (check `valid` field)
- `400` - Invalid request format
- `401` - Unauthorized

---

### 2. Ingest Single Strategy Passport

Ingests a single Strategy Passport JSON and writes it to the strategy registry.

**Endpoint:** `POST /api/signal-gen/strategy-passport/ingest`

**Request Body:** Same as validate endpoint

**Query Parameters:**
- `updateIfExists` (boolean, default: false) - Update existing strategy if name matches
- `skipDuplicates` (boolean, default: false) - Skip if duplicate found
- `failOnDuplicate` (boolean, default: true) - Fail if duplicate found
- `autoCreateDeployment` (boolean, default: false) - Automatically create deployment after ingestion

**Response (Success):**
```json
{
  "success": true,
  "data": {
    "strategyId": 123,
    "strategyName": "triple-ma-rsi-es-5min-20251216-v42",
    "ingested": true,
    "isUpdate": false,
    "warnings": [],
    "deploymentCreated": false
  }
}
```

**Response (Success):**
```json
{
  "success": true,
  "data": {
    "strategyId": 123,
    "status": "ingested",
    "deployment": {
      "id": 456,
      "active": true
    },
    "dryRun": false
  }
}
```

**Response (Validation Error - Phase 4.4 Enhanced):**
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
  "errorCount": 2,
  "strategyId": null
}
```

**Response (File Not Found - Phase 4.4 Enhanced):**
```json
{
  "success": false,
  "error": "Strategy file not found: \"triple-ma-rsi\".\n\nChecked paths:\n  - signal-gen/strategies/tripleMaRsi.js\n  - signal-gen/strategies/triple-ma-rsi.js\n\nAction: Ensure the strategy file exists in the strategies directory with the correct name.",
  "errors": [
    "Strategy file not found: \"triple-ma-rsi\"..."
  ],
  "status": "file_not_found",
  "errorCategory": "file_not_found",
  "attemptedPaths": [
    "signal-gen/strategies/tripleMaRsi.js",
    "signal-gen/strategies/triple-ma-rsi.js"
  ],
  "strategyId": null
}
```

**Response (Duplicate Found):**
```json
{
  "success": false,
  "error": "Strategy already exists with this passport_id: triple-ma-rsi-es-5min-20251216-v42",
  "errors": [
    "Strategy already exists. Use updateIfExists=true to update, or skipDuplicates=true to skip."
  ],
  "status": "duplicate",
  "errorCategory": "duplicate",
  "strategyId": 123
}
```

**Response (Database Error - Phase 4.4 Enhanced):**
```json
{
  "success": false,
  "error": "Ingestion error: Database connection failed",
  "errorCategory": "database_connection",
  "errorCode": "ECONNREFUSED"
}
```

**Status Codes:**
- `200` - Ingestion successful
- `400` - Validation error or invalid request (validation_failed, file_not_found, parameter_validation_failed)
- `409` - Duplicate strategy (if `updateIfExists: false` and `skipDuplicates: false`)
- `401` - Unauthorized
- `500` - Server error (schema_mismatch, data_range, foreign_key, unknown errors)
- `503` - Service unavailable (database_connection errors)

---

### 3. Ingest Multiple Strategy Passports (Batch)

Ingests multiple Strategy Passport JSON files in a single request.

**Endpoint:** `POST /api/signal-gen/strategy-passport/ingest-batch`

**Request Body:**
```json
{
  "passports": [
    {
      "json_schema_version": "1.0",
      "strategy_id": "strategy-1",
      ...
    },
    {
      "json_schema_version": "1.0",
      "strategy_id": "strategy-2",
      ...
    }
  ],
  "options": {
    "updateIfExists": false,
    "skipDuplicates": true,
    "autoCreateDeployment": false
  }
}
```

**Response:**
```json
{
  "success": true,
  "data": {
    "total": 10,
    "successful": 8,
    "failed": 2,
    "results": [
      {
        "strategy_id": "strategy-1",
        "status": "success",
        "strategyId": 123,
        "warnings": []
      },
      {
        "strategy_id": "strategy-2",
        "status": "error",
        "error": "Missing slippage_model",
        "errors": [
          {
            "field": "slippage_model",
            "message": "Field 'slippage_model' is required"
          }
        ]
      }
    ]
  }
}
```

**Status Codes:**
- `200` - Batch processing complete (check individual results)
- `400` - Invalid request format
- `401` - Unauthorized

---

### 4. Ingest Strategy Passport from File Upload

Ingests a Strategy Passport from an uploaded JSON file.

**Endpoint:** `POST /api/signal-gen/strategy-passport/ingest-file`

**Request:** `multipart/form-data`

**Form Fields:**
- `passport` (file, required) - Strategy Passport JSON file
- `updateIfExists` (boolean, optional) - Update existing strategy
- `autoCreateDeployment` (boolean, optional) - Auto-create deployment

**Response:** Same as single ingestion endpoint

**Status Codes:**
- `200` - Ingestion successful
- `400` - Invalid file format or validation error
- `401` - Unauthorized

---


## Error Handling (Phase 4.4 Enhanced)

### Error Categories

The API categorizes errors for better debugging and monitoring:

| Category | Description | HTTP Status | Actionable Guidance |
|----------|-------------|-------------|---------------------|
| `validation` | Schema validation failed | 400 | Check passport JSON structure and required fields |
| `file_not_found` | Strategy file not found | 400 | Ensure strategy file exists in `signal-gen/strategies/` directory |
| `parameter_validation_failed` | Parameter validation failed | 400 | Check parameter names and values match strategy EXPECTED_PARAMS |
| `duplicate` | Duplicate strategy found | 409 | Use `updateIfExists=true` to update or `skipDuplicates=true` to skip |
| `database_connection` | Database connection error | 503 | Check PostgreSQL is running and connection settings |
| `schema_mismatch` | Database columns missing | 500 | Run migration: `db/migrations/add-strategy-passport-columns.js` |
| `data_range` | Numeric value out of range | 400 | Check numeric values (win_rate, sharpe) are within valid ranges |
| `foreign_key` | Referenced resource doesn't exist | 400 | Ensure all referenced resources exist |
| `data_format` | Data format error | 400 | Ensure passport is valid JSON |
| `file_system` | File system error | 500 | Check file permissions and accessibility |

### Error Response Format

All error responses include:

```json
{
  "success": false,
  "error": "Human-readable error message",
  "errors": [
    "Detailed error message 1",
    "Detailed error message 2"
  ],
  "status": "error_category",
  "errorCategory": "validation|file_not_found|parameter_validation_failed|duplicate|database_connection|schema_mismatch|data_range|foreign_key|data_format|file_system|unknown",
  "errorCode": "PostgreSQL error code or system error code",
  "errorCount": 2,
  "strategyId": null,
  "attemptedPaths": ["path1", "path2"]  // Only for file_not_found errors
}
```

### Common Error Scenarios

#### 1. Schema Validation Error

**Request:**
```json
{
  "strategy_id": "test-123",
  "symbol": "ES",
  "key_metrics": {
    "sharpe": "2.45"  // String instead of number
  }
}
```

**Response:**
```json
{
  "success": false,
  "error": "Invalid Strategy Passport - 1 error(s): key_metrics.sharpe: Expected number, got string",
  "errors": [
    "key_metrics.sharpe: Expected number, got string"
  ],
  "status": "validation_failed",
  "errorCategory": "validation",
  "errorCount": 1
}
```

#### 2. Strategy File Not Found

**Response:**
```json
{
  "success": false,
  "error": "Strategy file not found: \"triple-ma-rsi\".\n\nChecked paths:\n  - signal-gen/strategies/tripleMaRsi.js\n  - signal-gen/strategies/triple-ma-rsi.js\n\nAction: Ensure the strategy file exists in the strategies directory with the correct name.",
  "status": "file_not_found",
  "errorCategory": "file_not_found",
  "attemptedPaths": [
    "signal-gen/strategies/tripleMaRsi.js",
    "signal-gen/strategies/triple-ma-rsi.js"
  ]
}
```

#### 3. Database Connection Error

**Response:**
```json
{
  "success": false,
  "error": "Ingestion error: Database connection failed",
  "errorCategory": "database_connection",
  "errorCode": "ECONNREFUSED"
}
```

**Action:** Check PostgreSQL is running and connection settings in `.env` file.

#### 4. Schema Mismatch (Migration Needed)

**Response:**
```json
{
  "success": false,
  "error": "Database column does not exist: passport_id",
  "errorCategory": "schema_mismatch",
  "errorCode": "42703"
}
```

**Action:** Run migration: `node db/migrations/add-strategy-passport-columns.js`

---

## Request/Response Examples

### Example 1: Validate Before Ingestion

```bash
curl -X POST http://localhost:3000/api/signal-gen/strategy-passport/validate \
  -H "Content-Type: application/json" \
  -H "Cookie: connect.sid=..." \
  -d @strategy-passport.json
```

### Example 2: Ingest with Auto-Deployment

```bash
curl -X POST "http://localhost:3000/api/signal-gen/strategy-passport/ingest?autoCreateDeployment=true" \
  -H "Content-Type: application/json" \
  -H "Cookie: connect.sid=..." \
  -d @strategy-passport.json
```

### Example 3: Batch Ingestion

```bash
curl -X POST http://localhost:3000/api/signal-gen/strategy-passport/ingest-batch \
  -H "Content-Type: application/json" \
  -H "Cookie: connect.sid=..." \
  -d '{
    "passports": [...],
    "options": {
      "skipDuplicates": true
    }
  }'
```

### Example 4: File Upload

```bash
curl -X POST http://localhost:3000/api/signal-gen/strategy-passport/ingest-file \
  -H "Cookie: connect.sid=..." \
  -F "passport=@strategy-passport.json" \
  -F "autoCreateDeployment=true"
```

---

## Rate Limiting

- **Validate endpoint:** 100 requests/minute
- **Ingest endpoints:** 10 requests/minute
- **Batch endpoint:** 5 requests/minute

Rate limit headers:
- `X-RateLimit-Limit` - Request limit per window
- `X-RateLimit-Remaining` - Remaining requests
- `X-RateLimit-Reset` - Reset time (Unix timestamp)

---

## Related Documentation

- **Strategy Passport Ingestion Guide:** `docs/strategy-passport-ingestion.md`
- **Python to MIDAS Porting:** `docs/python-to-midas-porting.md`
- **Strategy Passport Schema:** `docs/strategy-passport-schema.json`
- **Signal Gen API:** `cursor_ref/signal_gen/SIGNAL_GEN_API.md`

---

**Last Updated:** December 2024
