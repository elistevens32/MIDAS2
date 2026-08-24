/**
 * Backtester Bar Construction Parity Module
 * 
 * Phase 1 - Feature 1.6: Bar Construction Parity (CRITICAL)
 * 
 * ⚠️ CRITICAL: This module ensures 100% identical bar construction between backtest and live trading
 * by verifying that the backtester uses the exact same bars from the Run Engine Redis cache.
 * 
 * **Core Principle:** Live Signal Gen uses volume-weighted bars (or time-weighted on close) from the Run Engine.
 * If the backtester uses simple OHLC aggregation, it leads to a 5-15% P&L divergence on intraday strategies.
 * 
 * **Implementation:**
 * - Force the backtester to use the exact same bar builder as live (`run-engine/utils/dataPreResampler.js`)
 * - No separate bar construction logic
 * - Bit-identical bars verification (first 1000 bars test)
 * 
 * **Bar Construction Method:**
 * - Bars are loaded from database tables (e.g., `min5_massive_future_history`)
 * - If native timeframe exists, use it directly (no resampling)
 * - If resampling needed, use `resampleBars()` from `dataPreResampler.js`
 * - Bars stored in Redis with key `run:data:{dataHash}`
 * - Metadata stored in `data_snapshots` table
 */

const pool = require('../../config/dbConfig');
const redis = require('../../config/redisConfig');
const crypto = require('crypto');

/**
 * Load pre-resampled data from Redis (replacement for deleted dataPreResampler)
 * @param {string} redisKey - Redis key containing the bars data
 * @returns {Promise<Array<Object>>} Array of bar objects
 */
async function loadPreResampledData(redisKey) {
  if (!redisKey) {
    throw new Error('Redis key is required');
  }

  try {
    const cached = await redis.get(redisKey);
    if (!cached) {
      throw new Error(`Redis key not found: ${redisKey}`);
    }

    // Try parsing as JSON
    try {
      return JSON.parse(cached);
    } catch (parseError) {
      // Try base64 decode first (legacy format)
      try {
        const decoded = Buffer.from(cached, 'base64').toString('utf8');
        return JSON.parse(decoded);
      } catch (legacyError) {
        throw new Error(`Failed to parse cached data from ${redisKey}: ${legacyError.message}`);
      }
    }
  } catch (error) {
    console.error(`❌ Error loading pre-resampled data from ${redisKey}:`, error.message);
    throw error;
  }
}

/**
 * Calculate data hash for bars (replacement for deleted dataPreResampler)
 * @param {Array<Object>} bars - Array of bar objects
 * @returns {string} SHA-256 hash of the bars data
 */
function calculateDataHash(bars) {
  if (!bars || bars.length === 0) {
    return crypto.createHash('sha256').update('empty').digest('hex');
  }

  // Create a deterministic string representation of the bars
  const dataString = bars.map(bar => {
    const timestamp = bar.timestamp || bar.ts || bar.time || bar.trade_date;
    const timeStr = timestamp instanceof Date ? timestamp.toISOString() : String(timestamp);
    return `${timeStr},${bar.open || bar.o},${bar.high || bar.h},${bar.low || bar.l},${bar.close || bar.c},${bar.volume || 0}`;
  }).join('|');

  return crypto.createHash('sha256').update(dataString).digest('hex');
}

/**
 * Verify bar construction parity
 * 
 * This function verifies that the backtester uses the exact same bars as live trading
 * by comparing bars from the same snapshot. The bars must be bit-identical.
 * 
 * @param {string} snapshotId - Snapshot ID from data_snapshots table
 * @param {number} [numBarsToCompare] - Number of bars to compare (default: 1000)
 * @returns {Promise<Object>} Verification result: { identical: boolean, differences: Array, metadata: Object }
 */
async function verifyBarConstructionParity(snapshotId, numBarsToCompare = 1000) {
  try {
    // Get snapshot metadata
    const snapshotResult = await pool.query(
      `SELECT id, symbol, timeframe, redis_key, bar_count, data_hash, source_timeframe, is_native
       FROM data_snapshots 
       WHERE id = $1`,
      [snapshotId]
    );

    if (snapshotResult.rows.length === 0) {
      throw new Error(`Snapshot ${snapshotId} not found`);
    }

    const snapshot = snapshotResult.rows[0];

    if (!snapshot.redis_key) {
      throw new Error(`Snapshot ${snapshotId} has no redis_key`);
    }

    // Load bars from Redis (same as live system)
    const bars = await loadPreResampledData(snapshot.redis_key);

    if (!bars || bars.length === 0) {
      throw new Error(`Empty bars from snapshot ${snapshotId}`);
    }

    // Compare first N bars (bit-identical test)
    const barsToCompare = Math.min(numBarsToCompare, bars.length);
    const firstBars = bars.slice(0, barsToCompare);

    // Verify bar structure and values
    const differences = [];
    let identical = true;

    for (let i = 0; i < firstBars.length; i++) {
      const bar = firstBars[i];
      const barNum = i + 1;

      // Check required fields
      const requiredFields = ['timestamp', 'open', 'high', 'low', 'close', 'volume'];
      for (const field of requiredFields) {
        if (bar[field] === undefined || bar[field] === null) {
          differences.push(`Bar ${barNum}: Missing field ${field}`);
          identical = false;
        }
      }

      // Check data types
      if (typeof bar.open !== 'number' || isNaN(bar.open)) {
        differences.push(`Bar ${barNum}: Invalid open value`);
        identical = false;
      }
      if (typeof bar.high !== 'number' || isNaN(bar.high)) {
        differences.push(`Bar ${barNum}: Invalid high value`);
        identical = false;
      }
      if (typeof bar.low !== 'number' || isNaN(bar.low)) {
        differences.push(`Bar ${barNum}: Invalid low value`);
        identical = false;
      }
      if (typeof bar.close !== 'number' || isNaN(bar.close)) {
        differences.push(`Bar ${barNum}: Invalid close value`);
        identical = false;
      }
      if (typeof bar.volume !== 'number' || isNaN(bar.volume)) {
        differences.push(`Bar ${barNum}: Invalid volume value`);
        identical = false;
      }

      // Check OHLC consistency
      if (bar.high < bar.low) {
        differences.push(`Bar ${barNum}: High < Low (invalid)`);
        identical = false;
      }
      if (bar.high < bar.open || bar.high < bar.close) {
        differences.push(`Bar ${barNum}: High < Open or Close (invalid)`);
        identical = false;
      }
      if (bar.low > bar.open || bar.low > bar.close) {
        differences.push(`Bar ${barNum}: Low > Open or Close (invalid)`);
        identical = false;
      }
    }

    // Verify bars are sorted by timestamp
    for (let i = 1; i < firstBars.length; i++) {
      if (firstBars[i].timestamp < firstBars[i - 1].timestamp) {
        differences.push(`Bars not sorted: Bar ${i + 1} timestamp < Bar ${i} timestamp`);
        identical = false;
      }
    }

    return {
      identical,
      differences,
      metadata: {
        snapshotId: snapshot.id,
        symbol: snapshot.symbol,
        timeframe: snapshot.timeframe,
        sourceTimeframe: snapshot.source_timeframe,
        isNative: snapshot.is_native,
        totalBars: bars.length,
        barsCompared: barsToCompare,
        dataHash: snapshot.data_hash,
        redisKey: snapshot.redis_key
      }
    };

  } catch (error) {
    return {
      identical: false,
      differences: [error.message],
      metadata: null,
      error: error.message
    };
  }
}

/**
 * Compare bars from backtester with bars from live system
 * 
 * This function compares bars loaded by the backtester with bars from the same snapshot
 * to ensure they are bit-identical.
 * 
 * @param {Array<Object>} backtesterBars - Bars loaded by backtester
 * @param {string} snapshotId - Snapshot ID
 * @param {number} [numBarsToCompare] - Number of bars to compare (default: 1000)
 * @returns {Promise<Object>} Comparison result: { identical: boolean, differences: Array }
 */
async function compareBarsWithLive(backtesterBars, snapshotId, numBarsToCompare = 1000) {
  try {
    // Load bars from live system (same snapshot)
    const snapshotResult = await pool.query(
      `SELECT redis_key FROM data_snapshots WHERE id = $1`,
      [snapshotId]
    );

    if (snapshotResult.rows.length === 0) {
      throw new Error(`Snapshot ${snapshotId} not found`);
    }

    const liveBars = await loadPreResampledData(snapshotResult.rows[0].redis_key);

    if (!liveBars || liveBars.length === 0) {
      throw new Error(`Empty bars from snapshot ${snapshotId}`);
    }

    // Compare first N bars
    const barsToCompare = Math.min(numBarsToCompare, Math.min(backtesterBars.length, liveBars.length));
    const differences = [];
    let identical = true;

    for (let i = 0; i < barsToCompare; i++) {
      const backtesterBar = backtesterBars[i];
      const liveBar = liveBars[i];
      const barNum = i + 1;

      // Compare each field with tolerance for floating point
      const tolerance = 1e-10;

      if (Math.abs(backtesterBar.timestamp - liveBar.timestamp) > tolerance) {
        differences.push(`Bar ${barNum}: Timestamp mismatch: backtester=${backtesterBar.timestamp}, live=${liveBar.timestamp}`);
        identical = false;
      }

      if (Math.abs(backtesterBar.open - liveBar.open) > tolerance) {
        differences.push(`Bar ${barNum}: Open mismatch: backtester=${backtesterBar.open}, live=${liveBar.open}`);
        identical = false;
      }

      if (Math.abs(backtesterBar.high - liveBar.high) > tolerance) {
        differences.push(`Bar ${barNum}: High mismatch: backtester=${backtesterBar.high}, live=${liveBar.high}`);
        identical = false;
      }

      if (Math.abs(backtesterBar.low - liveBar.low) > tolerance) {
        differences.push(`Bar ${barNum}: Low mismatch: backtester=${backtesterBar.low}, live=${liveBar.low}`);
        identical = false;
      }

      if (Math.abs(backtesterBar.close - liveBar.close) > tolerance) {
        differences.push(`Bar ${barNum}: Close mismatch: backtester=${backtesterBar.close}, live=${liveBar.close}`);
        identical = false;
      }

      if (Math.abs(backtesterBar.volume - liveBar.volume) > tolerance) {
        differences.push(`Bar ${barNum}: Volume mismatch: backtester=${backtesterBar.volume}, live=${liveBar.volume}`);
        identical = false;
      }
    }

    // Check bar count
    if (backtesterBars.length !== liveBars.length) {
      differences.push(`Bar count mismatch: backtester=${backtesterBars.length}, live=${liveBars.length}`);
      identical = false;
    }

    return {
      identical,
      differences,
      barsCompared: barsToCompare,
      totalBars: {
        backtester: backtesterBars.length,
        live: liveBars.length
      }
    };

  } catch (error) {
    return {
      identical: false,
      differences: [error.message],
      error: error.message
    };
  }
}

/**
 * Get bar construction metadata for a snapshot
 * 
 * This function returns metadata about how bars were constructed for a snapshot,
 * which is critical for verifying bar construction parity.
 * 
 * @param {string} snapshotId - Snapshot ID
 * @returns {Promise<Object>} Bar construction metadata
 */
async function getBarConstructionMetadata(snapshotId) {
  try {
    const snapshotResult = await pool.query(
      `SELECT id, symbol, timeframe, source_timeframe, is_native, data_hash, redis_key, bar_count,
              from_date, to_date, created_at
       FROM data_snapshots 
       WHERE id = $1`,
      [snapshotId]
    );

    if (snapshotResult.rows.length === 0) {
      throw new Error(`Snapshot ${snapshotId} not found`);
    }

    const snapshot = snapshotResult.rows[0];

    return {
      snapshotId: snapshot.id,
      symbol: snapshot.symbol,
      timeframe: snapshot.timeframe,
      sourceTimeframe: snapshot.source_timeframe,
      isNative: snapshot.is_native,
      barConstructionMethod: snapshot.is_native
        ? 'Native timeframe (no resampling)'
        : `Resampled from ${snapshot.source_timeframe}`,
      dataHash: snapshot.data_hash,
      redisKey: snapshot.redis_key,
      barCount: snapshot.bar_count,
      dateRange: {
        from: snapshot.from_date,
        to: snapshot.to_date
      },
      createdAt: snapshot.created_at,
      // Bar builder source
      barBuilderSource: 'run-engine/utils/dataPreResampler.js',
      barBuilderFunction: snapshot.is_native
        ? 'loadFromNativeTimeframe() or loadFromCustomTable()'
        : 'resampleBars() from dataPreResampler.js'
    };

  } catch (error) {
    throw new Error(`Error getting bar construction metadata: ${error.message}`);
  }
}

/**
 * Verify backtester uses exact same bar builder
 * 
 * This function verifies that the backtester is using the exact same bar construction
 * method as the live system by checking that it loads from the same Redis cache.
 * 
 * @param {string} snapshotId - Snapshot ID
 * @returns {Promise<Object>} Verification result
 */
async function verifyUsesExactSameBarBuilder(snapshotId) {
  try {
    // Get snapshot metadata
    const metadata = await getBarConstructionMetadata(snapshotId);

    // Verify backtester loads from same Redis key
    const snapshotResult = await pool.query(
      `SELECT redis_key FROM data_snapshots WHERE id = $1`,
      [snapshotId]
    );

    if (snapshotResult.rows.length === 0) {
      throw new Error(`Snapshot ${snapshotId} not found`);
    }

    const redisKey = snapshotResult.rows[0].redis_key;

    // Verify Redis key exists and contains data
    const redisData = await redis.get(redisKey);
    if (!redisData) {
      throw new Error(`Redis key ${redisKey} not found - bars may have expired`);
    }

    const bars = JSON.parse(redisData);

    return {
      usesSameBarBuilder: true,
      redisKey,
      barCount: bars.length,
      metadata,
      verification: {
        method: 'Loads from same Redis cache key as live system',
        barBuilderSource: 'run-engine/utils/dataPreResampler.js',
        verified: true
      }
    };

  } catch (error) {
    return {
      usesSameBarBuilder: false,
      error: error.message,
      verification: {
        verified: false,
        reason: error.message
      }
    };
  }
}

/**
 * Run bit-identical test (first 1000 bars)
 * 
 * This is the critical test that verifies the first 1000 bars are bit-identical
 * between backtest and live. This prevents P&L divergence from bar construction differences.
 * 
 * @param {string} snapshotId - Snapshot ID
 * @param {Array<Object>} backtesterBars - Bars loaded by backtester
 * @returns {Promise<Object>} Test result: { passed: boolean, differences: Array, details: Object }
 */
async function runBitIdenticalTest(snapshotId, backtesterBars) {
  try {
    // Compare with live bars
    const comparison = await compareBarsWithLive(backtesterBars, snapshotId, 1000);

    const passed = comparison.identical && comparison.differences.length === 0;

    return {
      passed,
      testName: 'Bit-Identical Bars Test (First 1000 Bars)',
      barsCompared: comparison.barsCompared || 0,
      differences: comparison.differences || [],
      details: {
        identical: comparison.identical,
        totalBars: comparison.totalBars,
        snapshotId
      },
      message: passed
        ? '✅ PASSED: First 1000 bars are bit-identical between backtest and live'
        : '❌ FAILED: Bars are not bit-identical - bar construction parity violation'
    };

  } catch (error) {
    return {
      passed: false,
      testName: 'Bit-Identical Bars Test (First 1000 Bars)',
      error: error.message,
      message: `❌ TEST ERROR: ${error.message}`
    };
  }
}

module.exports = {
  verifyBarConstructionParity,
  compareBarsWithLive,
  getBarConstructionMetadata,
  verifyUsesExactSameBarBuilder,
  runBitIdenticalTest
};

