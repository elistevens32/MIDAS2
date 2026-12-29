'use strict';

/**
 * Bar Store - Phase 7.2
 *
 * Ring buffer plus SQLite durable storage.
 * `getClosedBarsAsOf()` is the ONLY read path.
 *
 * Key design:
 * - Ring buffer IS the State Store's bar working set (not a second cache)
 * - Forming bar is structurally unreachable
 * - Lookahead prevention: bars with open_time >= asOf are excluded
 * - SQLite fallback for bars outside ring buffer window
 *
 * CRITICAL: A direct read of the underlying store MUST fail to resolve.
 */

const db = require('../core/db');
const clock = require('../core/clock');

// Supported timeframes in minutes
const TIMEFRAMES = Object.freeze({
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 60,
  '1d': 1440
});

// Default ring buffer safety factor
const DEFAULT_BUFFER_SAFETY_FACTOR = 1.5;

// Module state - ring buffers per symbol/timeframe
const ringBuffers = new Map();

// Last bar_store_fallback event per symbol/timeframe
const lastFallbackLogAt = new Map();
const FALLBACK_LOG_INTERVAL_MS = 10 * 60 * 1000;

// Configuration
let config = {
  safetyFactor: DEFAULT_BUFFER_SAFETY_FACTOR,
  maxLookbackBars: 500, // Default, updated by instance registration
  fallbackCount: 0,
  fallbackLogEnabled: true
};

/**
 * Initialize the bar store.
 *
 * @param {Object} options - Options
 * @param {number} [options.maxLookbackBars] - Maximum lookback in bars
 * @param {number} [options.safetyFactor] - Buffer size safety factor
 */
function init(options = {}) {
  if (options.maxLookbackBars) {
    config.maxLookbackBars = options.maxLookbackBars;
    // Buffers that already exist may only grow
    const capacity = Math.ceil(config.maxLookbackBars * config.safetyFactor);
    for (const buffer of ringBuffers.values()) buffer.capacity = Math.max(buffer.capacity, capacity);
  }
  if (options.safetyFactor) {
    config.safetyFactor = options.safetyFactor;
  }
  if (options.fallbackLogEnabled !== undefined) {
    config.fallbackLogEnabled = options.fallbackLogEnabled;
  }
}

/**
 * Reset the bar store (for testing).
 */
function reset() {
  ringBuffers.clear();
  lastFallbackLogAt.clear();
  config = {
    safetyFactor: DEFAULT_BUFFER_SAFETY_FACTOR,
    maxLookbackBars: 500,
    fallbackCount: 0,
    fallbackLogEnabled: true
  };
}

/**
 * Get the ring buffer key.
 */
function getBufferKey(symbol, timeframe) {
  return `${symbol}:${timeframe}`;
}

/**
 * Ensure ring buffer exists for symbol/timeframe.
 */
function ensureBuffer(symbol, timeframe) {
  const key = getBufferKey(symbol, timeframe);
  if (!ringBuffers.has(key)) {
    const capacity = Math.ceil(config.maxLookbackBars * config.safetyFactor);
    ringBuffers.set(key, {
      bars: [],
      capacity,
      symbol,
      timeframe
    });
  }
  return ringBuffers.get(key);
}

/**
 * Store a bar in both ring buffer and SQLite.
 *
 * @param {Object} bar - Bar data
 * @param {string} bar.symbol - Symbol
 * @param {number} bar.conId - Contract ID
 * @param {string} bar.timeframe - Timeframe
 * @param {number} bar.openTime - Bar open time (UTC epoch ms)
 * @param {number} bar.open - Open price in cents
 * @param {number} bar.high - High price in cents
 * @param {number} bar.low - Low price in cents
 * @param {number} bar.close - Close price in cents
 * @param {number} bar.volume - Volume
 * @param {number} [bar.vwap] - VWAP in cents
 * @param {number} [bar.barCount] - Bar count for aggregated bars
 * @param {string} bar.source - Source: live | backfill | aggregated
 * @returns {Object} Result
 */
function storeBar(bar) {
  validateBar(bar);

  const now = clock.now();

  // Store in SQLite (durable)
  const result = db.run(`
    INSERT INTO bars (symbol, con_id, timeframe, open_time, open_cents, high_cents, low_cents, close_cents, volume, vwap_cents, bar_count, source, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(symbol, timeframe, open_time) DO UPDATE SET
      open_cents = excluded.open_cents,
      high_cents = excluded.high_cents,
      low_cents = excluded.low_cents,
      close_cents = excluded.close_cents,
      volume = excluded.volume,
      vwap_cents = excluded.vwap_cents,
      bar_count = excluded.bar_count,
      source = excluded.source
  `, [
    bar.symbol,
    bar.conId,
    bar.timeframe,
    bar.openTime,
    bar.open,
    bar.high,
    bar.low,
    bar.close,
    bar.volume,
    bar.vwap || null,
    bar.barCount || null,
    bar.source,
    now
  ]);

  // Store in ring buffer
  const buffer = ensureBuffer(bar.symbol, bar.timeframe);
  addToRingBuffer(buffer, bar);

  return {
    stored: true,
    id: result.lastInsertRowid
  };
}

/**
 * Add bar to ring buffer maintaining sorted order.
 */
function addToRingBuffer(buffer, bar) {
  const normalizedBar = {
    symbol: bar.symbol,
    conId: bar.conId,
    timeframe: bar.timeframe,
    openTime: bar.openTime,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
    vwap: bar.vwap,
    barCount: bar.barCount,
    source: bar.source
  };

  // Check if bar already exists (by openTime)
  let existingIndex = buffer.bars.length - 1; // sorted: newest first is the usual case
  while (existingIndex >= 0 && buffer.bars[existingIndex].openTime > bar.openTime) existingIndex--;
  if (existingIndex >= 0 && buffer.bars[existingIndex].openTime !== bar.openTime) existingIndex = -1;
  if (existingIndex >= 0) {
    // Update existing bar
    buffer.bars[existingIndex] = normalizedBar;
    return;
  }

  // Insert in sorted order (ascending by openTime)
  let insertIndex = buffer.bars.length;
  for (let i = buffer.bars.length - 1; i >= 0; i--) {
    if (buffer.bars[i].openTime < bar.openTime) {
      insertIndex = i + 1;
      break;
    }
    if (i === 0) {
      insertIndex = 0;
    }
  }

  buffer.bars.splice(insertIndex, 0, normalizedBar);

  // Evict oldest if over capacity
  while (buffer.bars.length > buffer.capacity) {
    buffer.bars.shift();
  }
}

/**
 * Get closed bars as of a specific timestamp.
 *
 * THIS IS THE ONLY READ PATH.
 *
 * CRITICAL LOOKAHEAD RULE:
 * - At evaluation timestamped 10:05 on a 5m boundary:
 *   - Last 5m bar returned is 10:00-10:05 (CLOSED)
 *   - Last 1h bar returned is 09:00-10:00, NEVER 10:00-11:00
 * - A bar is "closed" if its open_time + duration <= asOf
 *
 * @param {Object} params - Query parameters
 * @param {string} params.symbol - Symbol
 * @param {string} params.timeframe - Timeframe
 * @param {number} params.asOf - Evaluation timestamp (UTC epoch ms)
 * @param {number} params.count - Number of bars to return
 * @returns {Array<Object>} Closed bars, newest first
 */
function getClosedBarsAsOf({ symbol, timeframe, asOf, count }) {
  if (!symbol || typeof symbol !== 'string') {
    throw new Error('symbol is required');
  }
  if (!timeframe || !TIMEFRAMES[timeframe]) {
    throw new Error(`Invalid timeframe: ${timeframe}`);
  }
  if (!asOf || typeof asOf !== 'number') {
    throw new Error('asOf timestamp is required');
  }
  if (!count || count < 1) {
    throw new Error('count must be at least 1');
  }

  const timeframeMs = TIMEFRAMES[timeframe] * 60 * 1000;

  // A bar is closed if: openTime + duration <= asOf
  // This means the bar's period has completely ended
  const maxOpenTime = asOf - timeframeMs;

  // Try ring buffer first
  const buffer = ringBuffers.get(getBufferKey(symbol, timeframe));
  if (buffer && buffer.bars.length > 0) {
    // The buffer is kept oldest first: find the last closed bar from the end
    // and copy only what was asked for (this runs several times per bar).
    let end = buffer.bars.length;
    while (end > 0 && buffer.bars[end - 1].openTime > maxOpenTime) end--;
    const closedBars = buffer.bars.slice(Math.max(0, end - count), end).reverse(); // Newest first

    if (closedBars.length >= count) {
      return closedBars;
    }

    // Need more bars, fall back to SQLite for older ones
    const oldestInBuffer = closedBars.length > 0
      ? closedBars[closedBars.length - 1].openTime
      : maxOpenTime;

    const remaining = count - closedBars.length;
    const sqliteBars = getClosedBarsFromSqlite({
      symbol,
      timeframe,
      maxOpenTime: oldestInBuffer - 1, // Exclude bars already in buffer
      count: remaining
    });

    logFallback(symbol, timeframe, remaining);

    return [...closedBars, ...sqliteBars];
  }

  // No ring buffer, full SQLite fallback
  logFallback(symbol, timeframe, count);
  return getClosedBarsFromSqlite({ symbol, timeframe, maxOpenTime, count });
}

/**
 * Get closed bars from SQLite (fallback path).
 */
function getClosedBarsFromSqlite({ symbol, timeframe, maxOpenTime, count }) {
  const rows = db.query(`
    SELECT symbol, con_id, timeframe, open_time, open_cents, high_cents, low_cents, close_cents, volume, vwap_cents, bar_count, source
    FROM bars
    WHERE symbol = ? AND timeframe = ? AND open_time <= ?
    ORDER BY open_time DESC
    LIMIT ?
  `, [symbol, timeframe, maxOpenTime, count]);

  return rows.map(row => ({
    symbol: row.symbol,
    conId: row.con_id,
    timeframe: row.timeframe,
    openTime: row.open_time,
    open: row.open_cents,
    high: row.high_cents,
    low: row.low_cents,
    close: row.close_cents,
    volume: row.volume,
    vwap: row.vwap_cents,
    barCount: row.bar_count,
    source: row.source
  }));
}

/**
 * Log fallback to SQLite.
 */
function logFallback(symbol, timeframe, count) {
  config.fallbackCount++;

  // One event per symbol and timeframe every 10 minutes: strategies read their
  // look-back every 5 seconds, and a short history would flood the events table.
  const key = getBufferKey(symbol, timeframe);
  const now = clock.now();
  const last = lastFallbackLogAt.get(key);
  if (last !== undefined && now >= last && now - last < FALLBACK_LOG_INTERVAL_MS) return;

  if (config.fallbackLogEnabled) {
    lastFallbackLogAt.set(key, now);
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      'bar_store_fallback',
      'bar-store',
      JSON.stringify({ symbol, timeframe, count, totalFallbacks: config.fallbackCount }),
      now
    ]);
  }
}

/**
 * Validate bar data.
 */
function validateBar(bar) {
  if (!bar.symbol || typeof bar.symbol !== 'string') {
    throw new Error('bar.symbol is required');
  }
  if (!bar.conId || typeof bar.conId !== 'number') {
    throw new Error('bar.conId is required and must be a number');
  }
  if (!bar.timeframe || !TIMEFRAMES[bar.timeframe]) {
    throw new Error(`Invalid bar.timeframe: ${bar.timeframe}`);
  }
  if (!bar.openTime || typeof bar.openTime !== 'number') {
    throw new Error('bar.openTime is required and must be a number');
  }
  if (typeof bar.open !== 'number') {
    throw new Error('bar.open is required and must be a number');
  }
  if (typeof bar.high !== 'number') {
    throw new Error('bar.high is required and must be a number');
  }
  if (typeof bar.low !== 'number') {
    throw new Error('bar.low is required and must be a number');
  }
  if (typeof bar.close !== 'number') {
    throw new Error('bar.close is required and must be a number');
  }
  if (typeof bar.volume !== 'number') {
    throw new Error('bar.volume is required and must be a number');
  }
  if (!bar.source || !['live', 'backfill', 'aggregated'].includes(bar.source)) {
    throw new Error(`Invalid bar.source: ${bar.source}`);
  }
}

/**
 * Get the latest closed bar for a symbol/timeframe.
 *
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @returns {Object|null} Latest closed bar or null
 */
function getLatestClosedBar(symbol, timeframe) {
  const asOf = clock.now();
  const bars = getClosedBarsAsOf({ symbol, timeframe, asOf, count: 1 });
  return bars.length > 0 ? bars[0] : null;
}

/**
 * Check if a bar exists for the given open time.
 *
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {number} openTime - Bar open time
 * @returns {boolean} True if bar exists
 */
function hasBar(symbol, timeframe, openTime) {
  // Check ring buffer first
  const buffer = ringBuffers.get(getBufferKey(symbol, timeframe));
  if (buffer) {
    const found = buffer.bars.some(b => b.openTime === openTime);
    if (found) return true;
  }

  // Check SQLite
  const row = db.queryOne(`
    SELECT 1 FROM bars WHERE symbol = ? AND timeframe = ? AND open_time = ?
  `, [symbol, timeframe, openTime]);

  return row !== null && row !== undefined;
}

/**
 * Mark a bar as consumed by an evaluation.
 *
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {number} openTime - Bar open time
 * @returns {boolean} True if bar was marked
 */
function markConsumed(symbol, timeframe, openTime) {
  const now = clock.now();

  const result = db.run(`
    UPDATE bars
    SET consumed_at = ?
    WHERE symbol = ? AND timeframe = ? AND open_time = ? AND consumed_at IS NULL
  `, [now, symbol, timeframe, openTime]);

  return result.changes > 0;
}

/**
 * Check if a bar has been consumed.
 *
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {number} openTime - Bar open time
 * @returns {boolean} True if consumed
 */
function isConsumed(symbol, timeframe, openTime) {
  const row = db.queryOne(`
    SELECT consumed_at FROM bars WHERE symbol = ? AND timeframe = ? AND open_time = ?
  `, [symbol, timeframe, openTime]);

  return row !== null && row !== undefined && row.consumed_at !== null;
}

/**
 * Get ring buffer statistics.
 *
 * @returns {Object} Buffer stats
 */
function getBufferStats() {
  const stats = {
    bufferCount: ringBuffers.size,
    totalBars: 0,
    buffers: [],
    fallbackCount: config.fallbackCount,
    memoryEstimateBytes: 0
  };

  for (const [key, buffer] of ringBuffers) {
    const barCount = buffer.bars.length;
    stats.totalBars += barCount;
    stats.buffers.push({
      key,
      symbol: buffer.symbol,
      timeframe: buffer.timeframe,
      barCount,
      capacity: buffer.capacity,
      utilizationPct: Math.round((barCount / buffer.capacity) * 100)
    });
  }

  // Rough memory estimate: ~200 bytes per bar object
  stats.memoryEstimateBytes = stats.totalBars * 200;

  return stats;
}

/**
 * Update ring buffer capacity based on instance requirements.
 *
 * @param {number} maxLookback - Maximum lookback bars required
 */
function updateCapacity(maxLookback) {
  if (maxLookback > config.maxLookbackBars) {
    config.maxLookbackBars = maxLookback;

    // Update existing buffer capacities
    const newCapacity = Math.ceil(maxLookback * config.safetyFactor);
    for (const buffer of ringBuffers.values()) {
      buffer.capacity = newCapacity;
    }
  }
}

/**
 * Load bars from SQLite into ring buffer (for warm-up).
 *
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {number} count - Number of bars to load
 */
function warmBuffer(symbol, timeframe, count) {
  const buffer = ensureBuffer(symbol, timeframe);

  const rows = db.query(`
    SELECT symbol, con_id, timeframe, open_time, open_cents, high_cents, low_cents, close_cents, volume, vwap_cents, bar_count, source
    FROM bars
    WHERE symbol = ? AND timeframe = ?
    ORDER BY open_time DESC
    LIMIT ?
  `, [symbol, timeframe, count]);

  // Insert in reverse order (oldest first) to maintain sorted order
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    addToRingBuffer(buffer, {
      symbol: row.symbol,
      conId: row.con_id,
      timeframe: row.timeframe,
      openTime: row.open_time,
      open: row.open_cents,
      high: row.high_cents,
      low: row.low_cents,
      close: row.close_cents,
      volume: row.volume,
      vwap: row.vwap_cents,
      barCount: row.bar_count,
      source: row.source
    });
  }

  return { loaded: rows.length };
}

/**
 * Get the timeframe duration in milliseconds.
 *
 * @param {string} timeframe - Timeframe
 * @returns {number} Duration in ms
 */
function getTimeframeMs(timeframe) {
  if (!TIMEFRAMES[timeframe]) {
    throw new Error(`Invalid timeframe: ${timeframe}`);
  }
  return TIMEFRAMES[timeframe] * 60 * 1000;
}

/**
 * Compute bar open time for a given timestamp and timeframe.
 *
 * @param {number} timestamp - Timestamp (UTC epoch ms)
 * @param {string} timeframe - Timeframe
 * @returns {number} Bar open time
 */
function getBarOpenTime(timestamp, timeframe) {
  const tfMs = getTimeframeMs(timeframe);
  return Math.floor(timestamp / tfMs) * tfMs;
}

module.exports = {
  // Lifecycle
  init,
  reset,

  // Storage
  storeBar,

  // THE ONLY READ PATH
  getClosedBarsAsOf,

  // Utilities
  getLatestClosedBar,
  hasBar,
  markConsumed,
  isConsumed,
  warmBuffer,
  updateCapacity,

  // Stats
  getBufferStats,

  // Helpers
  getTimeframeMs,
  getBarOpenTime,

  // Constants
  TIMEFRAMES
};
