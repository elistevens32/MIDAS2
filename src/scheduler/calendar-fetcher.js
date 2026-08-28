'use strict';

/**
 * Calendar fetcher - autonomous fetch with per-source validation.
 *
 * Standing Constraints applied:
 * - #7: All times UTC via clock.js
 * - #20: Exchange calendar fails CLOSED; market events fail OPEN
 *
 * CRITICAL: Corrupted source data must FAIL validation and leave cached
 * data INTACT. This is a safety requirement.
 *
 * Fail postures:
 * - trading_calendar: fails CLOSED (assume market is closed if unknown)
 * - market_events: fails OPEN (assume no events if unknown)
 *
 * Validation rules:
 * - Calendar data must have valid dates
 * - Dates must be in expected format
 * - Required fields must be present
 * - Status values must be from allowed enum
 * - No duplicate date/exchange pairs
 * - Open/close times must be valid if present
 */

const db = require('../core/db');
const clock = require('../core/clock');

// Source providers (injectable for testing)
const sourceProviders = new Map();

// Validation error log
const validationErrors = [];

/**
 * Register a source provider.
 *
 * @param {string} sourceName - Unique source identifier
 * @param {object} provider - Provider with fetch() method
 */
function registerSource(sourceName, provider) {
  if (typeof provider.fetch !== 'function') {
    throw new Error(`Provider ${sourceName} must implement fetch()`);
  }
  sourceProviders.set(sourceName, provider);
}

/**
 * Get registered sources.
 *
 * @returns {Array} Array of source names
 */
function getRegisteredSources() {
  return Array.from(sourceProviders.keys());
}

/**
 * Clear all sources (for testing).
 */
function clearSources() {
  sourceProviders.clear();
}

/**
 * Validate a single calendar entry.
 *
 * @param {object} entry - Calendar entry to validate
 * @returns {object} { valid: boolean, errors: string[] }
 */
function validateCalendarEntry(entry) {
  const errors = [];

  // Required fields
  if (!entry.date) {
    errors.push('Missing required field: date');
  } else if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) {
    errors.push(`Invalid date format: ${entry.date} (expected YYYY-MM-DD)`);
  }

  if (!entry.exchange) {
    errors.push('Missing required field: exchange');
  }

  if (!entry.status) {
    errors.push('Missing required field: status');
  } else if (!['open', 'early_close', 'closed'].includes(entry.status)) {
    errors.push(`Invalid status: ${entry.status} (expected open|early_close|closed)`);
  }

  // Conditional validation
  if (entry.status === 'open' || entry.status === 'early_close') {
    if (entry.open_time && !/^\d{2}:\d{2}$/.test(entry.open_time)) {
      errors.push(`Invalid open_time format: ${entry.open_time} (expected HH:MM)`);
    }
    if (entry.close_time && !/^\d{2}:\d{2}$/.test(entry.close_time)) {
      errors.push(`Invalid close_time format: ${entry.close_time} (expected HH:MM)`);
    }
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * Validate a batch of calendar entries.
 *
 * @param {Array} entries - Array of calendar entries
 * @param {string} source - Source name for error reporting
 * @returns {object} { valid: boolean, errors: string[], validCount: number }
 */
function validateCalendarBatch(entries, source) {
  const errors = [];

  if (!Array.isArray(entries)) {
    return {
      valid: false,
      errors: [`${source}: Expected array, got ${typeof entries}`],
      validCount: 0
    };
  }

  if (entries.length === 0) {
    return {
      valid: false,
      errors: [`${source}: Empty calendar data`],
      validCount: 0
    };
  }

  // Check for duplicates
  const seen = new Set();
  let validCount = 0;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const entryResult = validateCalendarEntry(entry);

    if (!entryResult.valid) {
      for (const err of entryResult.errors) {
        errors.push(`${source}[${i}]: ${err}`);
      }
    } else {
      validCount++;

      // Check for duplicates
      const key = `${entry.date}:${entry.exchange}`;
      if (seen.has(key)) {
        errors.push(`${source}[${i}]: Duplicate entry for ${key}`);
      } else {
        seen.add(key);
      }
    }
  }

  // If more than 20% of entries are invalid, reject the whole batch
  const invalidRatio = (entries.length - validCount) / entries.length;
  if (invalidRatio > 0.2) {
    errors.push(`${source}: Too many invalid entries (${Math.round(invalidRatio * 100)}%)`);
  }

  return {
    valid: errors.length === 0,
    errors,
    validCount
  };
}

/**
 * Validate a single market event entry.
 *
 * @param {object} entry - Market event to validate
 * @returns {object} { valid: boolean, errors: string[] }
 */
function validateMarketEventEntry(entry) {
  const errors = [];

  if (!entry.date) {
    errors.push('Missing required field: date');
  } else if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) {
    errors.push(`Invalid date format: ${entry.date} (expected YYYY-MM-DD)`);
  }

  if (!entry.type) {
    errors.push('Missing required field: type');
  }

  if (!entry.name) {
    errors.push('Missing required field: name');
  }

  // Optional time validation
  if (entry.event_time && !/^\d{2}:\d{2}$/.test(entry.event_time)) {
    errors.push(`Invalid event_time format: ${entry.event_time} (expected HH:MM)`);
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * Validate a batch of market events.
 *
 * @param {Array} entries - Array of market events
 * @param {string} source - Source name for error reporting
 * @returns {object} { valid: boolean, errors: string[], validCount: number }
 */
function validateMarketEventBatch(entries, source) {
  const errors = [];

  if (!Array.isArray(entries)) {
    return {
      valid: false,
      errors: [`${source}: Expected array, got ${typeof entries}`],
      validCount: 0
    };
  }

  // Empty market events are OK (fail open)
  if (entries.length === 0) {
    return {
      valid: true,
      errors: [],
      validCount: 0
    };
  }

  const seen = new Set();
  let validCount = 0;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const entryResult = validateMarketEventEntry(entry);

    if (!entryResult.valid) {
      for (const err of entryResult.errors) {
        errors.push(`${source}[${i}]: ${err}`);
      }
    } else {
      validCount++;

      // Check for duplicates
      const key = `${entry.date}:${entry.type}`;
      if (seen.has(key)) {
        errors.push(`${source}[${i}]: Duplicate entry for ${key}`);
      } else {
        seen.add(key);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    validCount
  };
}

/**
 * Record a fetch attempt.
 *
 * @param {string} source - Source name
 * @param {string} result - success|validation_failed|fetch_error
 * @param {string|null} validationOutcome - Validation result details
 * @param {number|null} recordsReturned - Number of records if successful
 * @param {number} consecutiveFailures - Current failure count
 */
function recordFetchAttempt(source, result, validationOutcome, recordsReturned, consecutiveFailures) {
  const now = clock.now();

  db.run(
    `INSERT INTO calendar_fetches
     (source, attempted_at, result, validation_outcome, records_returned, consecutive_failures)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [source, now, result, validationOutcome, recordsReturned, consecutiveFailures]
  );
}

/**
 * Get consecutive failure count for a source.
 *
 * @param {string} source - Source name
 * @returns {number} Consecutive failure count
 */
function getConsecutiveFailures(source) {
  const row = db.queryOne(
    `SELECT consecutive_failures FROM calendar_fetches
     WHERE source = ?
     ORDER BY id DESC
     LIMIT 1`,
    [source]
  );

  return row?.consecutive_failures ?? 0;
}

/**
 * Get cached calendar data for an exchange.
 *
 * @param {string} exchange - Exchange code
 * @param {string} [startDate] - Start date (YYYY-MM-DD)
 * @param {string} [endDate] - End date (YYYY-MM-DD)
 * @returns {Array} Array of calendar entries
 */
function getCachedCalendar(exchange, startDate, endDate) {
  let sql = 'SELECT * FROM trading_calendar WHERE exchange = ?';
  const params = [exchange];

  if (startDate) {
    sql += ' AND date >= ?';
    params.push(startDate);
  }
  if (endDate) {
    sql += ' AND date <= ?';
    params.push(endDate);
  }

  sql += ' ORDER BY date';

  return db.query(sql, params);
}

/**
 * Get cached market events.
 *
 * @param {string} [startDate] - Start date (YYYY-MM-DD)
 * @param {string} [endDate] - End date (YYYY-MM-DD)
 * @returns {Array} Array of market event entries
 */
function getCachedMarketEvents(startDate, endDate) {
  let sql = 'SELECT * FROM market_events WHERE 1=1';
  const params = [];

  if (startDate) {
    sql += ' AND date >= ?';
    params.push(startDate);
  }
  if (endDate) {
    sql += ' AND date <= ?';
    params.push(endDate);
  }

  sql += ' ORDER BY date';

  return db.query(sql, params);
}

/**
 * Store validated calendar entries.
 *
 * @param {Array} entries - Validated calendar entries
 * @param {string} source - Source name
 * @returns {number} Number of entries stored
 */
function storeCalendarEntries(entries, source) {
  const now = clock.now();
  let stored = 0;

  db.transaction(() => {
    for (const entry of entries) {
      // Upsert: update existing or insert new
      db.run(
        `INSERT INTO trading_calendar (date, exchange, status, open_time, close_time, source, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(date, exchange) DO UPDATE SET
           status = excluded.status,
           open_time = excluded.open_time,
           close_time = excluded.close_time,
           source = excluded.source,
           fetched_at = excluded.fetched_at`,
        [entry.date, entry.exchange, entry.status, entry.open_time || null, entry.close_time || null, source, now]
      );
      stored++;
    }
  });

  return stored;
}

/**
 * Store validated market events.
 *
 * @param {Array} entries - Validated market events
 * @param {string} source - Source name
 * @returns {number} Number of entries stored
 */
function storeMarketEvents(entries, source) {
  const now = clock.now();
  let stored = 0;

  db.transaction(() => {
    for (const entry of entries) {
      db.run(
        `INSERT INTO market_events (date, type, name, event_time, impact, source, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(date, type) DO UPDATE SET
           name = excluded.name,
           event_time = excluded.event_time,
           impact = excluded.impact,
           source = excluded.source,
           fetched_at = excluded.fetched_at`,
        [entry.date, entry.type, entry.name, entry.event_time || null, entry.impact || null, source, now]
      );
      stored++;
    }
  });

  return stored;
}

/**
 * Fetch and validate calendar data from a source.
 * CRITICAL: If validation fails, cached data remains intact.
 *
 * @param {string} sourceName - Source to fetch from
 * @param {object} options - Fetch options (exchange, dateRange, etc.)
 * @returns {object} { success: boolean, stored: number, errors: string[] }
 */
async function fetchCalendar(sourceName, options = {}) {
  const provider = sourceProviders.get(sourceName);
  if (!provider) {
    return {
      success: false,
      stored: 0,
      errors: [`Unknown source: ${sourceName}`]
    };
  }

  let consecutiveFailures = getConsecutiveFailures(sourceName);
  let fetchedData;

  // Step 1: Fetch from source
  try {
    fetchedData = await provider.fetch({ type: 'calendar', ...options });
  } catch (err) {
    consecutiveFailures++;
    recordFetchAttempt(sourceName, 'fetch_error', err.message, null, consecutiveFailures);

    return {
      success: false,
      stored: 0,
      errors: [`Fetch error: ${err.message}`]
    };
  }

  // Step 2: Validate the data
  const validation = validateCalendarBatch(fetchedData, sourceName);

  if (!validation.valid) {
    // CRITICAL: Validation failed - do NOT update cache
    consecutiveFailures++;
    const errorSummary = validation.errors.slice(0, 5).join('; ');
    recordFetchAttempt(sourceName, 'validation_failed', errorSummary, null, consecutiveFailures);

    // Store validation errors for inspection
    validationErrors.push({
      source: sourceName,
      timestamp: clock.now(),
      errors: validation.errors
    });

    return {
      success: false,
      stored: 0,
      errors: validation.errors
    };
  }

  // Step 3: Store validated data
  const stored = storeCalendarEntries(fetchedData, sourceName);

  // Reset failure count on success
  recordFetchAttempt(sourceName, 'success', null, stored, 0);

  return {
    success: true,
    stored,
    errors: []
  };
}

/**
 * Fetch and validate market events from a source.
 * Market events fail OPEN - missing data is not a failure.
 *
 * @param {string} sourceName - Source to fetch from
 * @param {object} options - Fetch options
 * @returns {object} { success: boolean, stored: number, errors: string[] }
 */
async function fetchMarketEvents(sourceName, options = {}) {
  const provider = sourceProviders.get(sourceName);
  if (!provider) {
    return {
      success: false,
      stored: 0,
      errors: [`Unknown source: ${sourceName}`]
    };
  }

  let consecutiveFailures = getConsecutiveFailures(sourceName);
  let fetchedData;

  try {
    fetchedData = await provider.fetch({ type: 'market_events', ...options });
  } catch (err) {
    // Market events fail OPEN - log but don't fail
    consecutiveFailures++;
    recordFetchAttempt(sourceName, 'fetch_error', err.message, null, consecutiveFailures);

    // This is not a hard failure - we continue with existing cache
    return {
      success: true,  // Fail open means success
      stored: 0,
      errors: [`Fetch error (fail open): ${err.message}`],
      failedOpen: true
    };
  }

  const validation = validateMarketEventBatch(fetchedData, sourceName);

  if (!validation.valid) {
    consecutiveFailures++;
    const errorSummary = validation.errors.slice(0, 5).join('; ');
    recordFetchAttempt(sourceName, 'validation_failed', errorSummary, null, consecutiveFailures);

    validationErrors.push({
      source: sourceName,
      timestamp: clock.now(),
      errors: validation.errors
    });

    // Market events fail OPEN - validation failure is logged but not fatal
    return {
      success: true,  // Fail open
      stored: 0,
      errors: validation.errors,
      failedOpen: true
    };
  }

  const stored = storeMarketEvents(fetchedData, sourceName);
  recordFetchAttempt(sourceName, 'success', null, stored, 0);

  return {
    success: true,
    stored,
    errors: []
  };
}

/**
 * Record a discrepancy between IBKR and cached data.
 *
 * @param {object} discrepancy - Discrepancy details
 */
function recordDiscrepancy(discrepancy) {
  const { date, instrument, ibkrValue, otherValue, otherSource, resolution } = discrepancy;
  const now = clock.now();

  db.run(
    `INSERT INTO calendar_discrepancies
     (date, instrument, ibkr_value, other_value, other_source, resolution, logged_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [date, instrument || null, ibkrValue, otherValue, otherSource, resolution, now]
  );
}

/**
 * Get validation errors from this session.
 *
 * @param {number} [limit] - Maximum errors to return
 * @returns {Array} Array of validation error records
 */
function getValidationErrors(limit) {
  if (limit) {
    return validationErrors.slice(-limit);
  }
  return [...validationErrors];
}

/**
 * Clear validation errors (for testing).
 */
function clearValidationErrors() {
  validationErrors.length = 0;
}

/**
 * Get calendar status for a specific date.
 * Implements fail CLOSED - unknown dates return 'closed'.
 *
 * @param {string} exchange - Exchange code
 * @param {string} date - Date (YYYY-MM-DD)
 * @returns {object} { status, open_time, close_time, source, stale }
 */
function getCalendarStatus(exchange, date) {
  const row = db.queryOne(
    'SELECT * FROM trading_calendar WHERE exchange = ? AND date = ?',
    [exchange, date]
  );

  if (!row) {
    // Fail CLOSED: unknown date treated as closed
    return {
      status: 'closed',
      open_time: null,
      close_time: null,
      source: 'fail_closed',
      stale: true
    };
  }

  // Check if data is stale (older than 7 days)
  const staleThreshold = 7 * 24 * 60 * 60 * 1000;
  const isStale = (clock.now() - row.fetched_at) > staleThreshold;

  return {
    status: row.status,
    open_time: row.open_time,
    close_time: row.close_time,
    source: row.source,
    stale: isStale
  };
}

/**
 * Get market events for a specific date.
 * Implements fail OPEN - unknown dates return empty array.
 *
 * @param {string} date - Date (YYYY-MM-DD)
 * @returns {Array} Array of market events (empty if none/unknown)
 */
function getMarketEventsForDate(date) {
  return db.query(
    'SELECT * FROM market_events WHERE date = ? ORDER BY event_time',
    [date]
  );
}

module.exports = {
  registerSource,
  getRegisteredSources,
  clearSources,
  validateCalendarEntry,
  validateCalendarBatch,
  validateMarketEventEntry,
  validateMarketEventBatch,
  recordFetchAttempt,
  getConsecutiveFailures,
  getCachedCalendar,
  getCachedMarketEvents,
  storeCalendarEntries,
  storeMarketEvents,
  fetchCalendar,
  fetchMarketEvents,
  recordDiscrepancy,
  getValidationErrors,
  clearValidationErrors,
  getCalendarStatus,
  getMarketEventsForDate
};
