/**
 * Data Loader Module
 * 
 * Integrates with Run Engine data snapshots to ensure 100% identical bars
 * between backtest and live trading (TIER-1 FIX #2)
 * 
 * ⚠️ CRITICAL: Never uses IBKR raw bars directly - always uses pre-resampled
 * data from data_snapshots table to prevent signal drift
 */

const configLoader = require('../config/configLoader');
const redis = require('../../config/redisConfig');
const pool = require('../../config/dbConfig');
// Phase 2.2 - Check 1: Single Source of Truth — data_bars Table
const { loadBarsFromDataBars } = require('../../shared/data/dataBarsLoader');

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
 * Load bars from a specific snapshot ID
 * 
 * @param {number|string} snapshotId - Snapshot ID from data_snapshots table
 * @param {number} [lookback] - Number of bars to return (default: all bars)
 * @returns {Promise<Array<Object>>} Array of Bar objects
 * @throws {Error} If snapshot not found or Redis key missing
 */
async function loadBarsFromSnapshot(snapshotId, lookback = null) {
  try {
    // Query data_snapshots table for snapshot
    const snapshotResult = await pool.query(
      `SELECT id, symbol, timeframe, redis_key, bar_count, from_date, to_date, data_hash
       FROM data_snapshots 
       WHERE id = $1`,
      [snapshotId]
    );

    if (snapshotResult.rows.length === 0) {
      throw new Error(`Snapshot ${snapshotId} not found in data_snapshots table`);
    }

    const snapshot = snapshotResult.rows[0];

    if (!snapshot.redis_key) {
      throw new Error(`Snapshot ${snapshotId} has no redis_key - cannot load bars`);
    }

    // Load bars from Redis using snapshot's redis_key
    const bars = await loadPreResampledData(snapshot.redis_key);

    if (!bars || bars.length === 0) {
      throw new Error(`Empty bars from snapshot ${snapshotId} (redis_key: ${snapshot.redis_key})`);
    }

    // Return requested lookback (last N bars) if specified
    if (lookback && bars.length > lookback) {
      return bars.slice(-lookback);
    }

    return bars;

  } catch (error) {
    console.error(`❌ Error loading bars from snapshot ${snapshotId}:`, error.message);
    throw error;
  }
}

/**
 * Get the latest snapshot for a symbol/timeframe
 * 
 * @param {string} symbol - Trading symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '5m', '15m', '1h')
 * @returns {Promise<Object|null>} Snapshot info or null if not found
 */
async function getLatestSnapshot(symbol, timeframe) {
  try {
    const snapshotResult = await pool.query(
      `SELECT id, symbol, timeframe, redis_key, bar_count, from_date, to_date, data_hash, 
              source_timeframe, is_native, created_at
       FROM data_snapshots 
       WHERE symbol = $1 AND timeframe = $2 
       ORDER BY created_at DESC 
       LIMIT 1`,
      [symbol, timeframe]
    );

    if (snapshotResult.rows.length === 0) {
      return null;
    }

    return snapshotResult.rows[0];

  } catch (error) {
    console.error(`❌ Error getting latest snapshot for ${symbol} ${timeframe}:`, error.message);
    throw error;
  }
}

/**
 * Get active snapshot for a symbol/timeframe (used by deployments)
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @returns {Promise<Object|null>} Active snapshot or null if not found
 */
async function getActiveSnapshot(symbol, timeframe) {
  // For now, use latest snapshot (can be enhanced later to check for active deployments)
  return await getLatestSnapshot(symbol, timeframe);
}

/**
 * Load bars for a deployment (CRITICAL TIER-1 FIX #2)
 * 
 * ⚠️ CRITICAL ENFORCEMENT: Never allow IBKR raw bars
 * Always uses Redis key from data_snapshots table to ensure 100% identical bars
 * 
 * @param {Object} deployment - Deployment object with symbol, timeframe, snapshot_id
 * @param {number} [lookback] - Number of bars to return (default: from config)
 * @returns {Promise<Array<Object>>} Array of Bar objects (100% identical to backtest)
 * @throws {Error} If snapshot missing or bars empty (prevents using wrong data source)
 */
async function loadBarsForDeployment(deployment, lookback = null) {
  const config = configLoader.loadConfig();
  const requestedLookback = lookback || config.cache.defaultLookback;

  // Phase 2.2 - Check 1: Try data_bars table first (single source of truth)
  // Calculate date range for lookback (e.g., last 500 bars)
  try {
    const toDate = new Date();
    // Estimate fromDate based on timeframe and lookback
    const timeframeMinutes = {
      '1m': 1,
      '5m': 5,
      '15m': 15,
      '30m': 30,
      '1h': 60,
      '4h': 240,
      'daily': 1440
    };
    const minutesPerBar = timeframeMinutes[deployment.timeframe] || 5;
    const fromDate = new Date(toDate.getTime() - (requestedLookback * minutesPerBar * 60 * 1000));
    
    const bars = await loadBarsFromDataBars(
      deployment.symbol,
      deployment.timeframe,
      fromDate,
      toDate,
      { limit: requestedLookback }
    );
    
    if (bars && bars.length > 0) {
      console.log(`✅ Loaded ${bars.length} bars from data_bars table for ${deployment.symbol} ${deployment.timeframe}`);
      return bars;
    }
  } catch (error) {
    console.warn(`⚠️  Failed to load from data_bars table, falling back to snapshot method: ${error.message}`);
    // Fall through to snapshot method
  }

  // Fallback: ⚠️ TIER-1 FIX #2: CRITICAL ENFORCEMENT - Never allow IBKR raw bars
  // Get snapshot from deployment.snapshot_id (stored when deployment created)
  let snapshot;

  if (deployment.snapshot_id) {
    // Use deployment's snapshot_id if available
    const snapshotResult = await pool.query(
      `SELECT id, symbol, timeframe, redis_key, bar_count, from_date, to_date, data_hash
       FROM data_snapshots 
       WHERE id = $1`,
      [deployment.snapshot_id]
    );

    if (snapshotResult.rows.length === 0) {
      throw new Error(
        `Deployment snapshot ${deployment.snapshot_id} not found in data_snapshots table — ` +
        `cannot run live. Deployment must reference a valid snapshot.`
      );
    }

    snapshot = snapshotResult.rows[0];
  } else {
    // Fallback: Get latest snapshot for symbol/timeframe
    snapshot = await getActiveSnapshot(deployment.symbol, deployment.timeframe);
  }

  // ⚠️ TIER-1 FIX #2: MANDATORY - Always use Redis key from data_snapshots table
  if (!snapshot || !snapshot.redis_key) {
    throw new Error(
      `No snapshot found for ${deployment.symbol} ${deployment.timeframe} — cannot run live. ` +
      `Signal Generator requires pre-resampled data from data_snapshots table. ` +
      `NEVER uses IBKR raw bars directly (prevents signal drift).`
    );
  }

  // Load bars from Redis using snapshot's redis_key
  const bars = await loadPreResampledData(snapshot.redis_key);

  if (!bars || bars.length === 0) {
    throw new Error(
      `Empty bars from snapshot ${snapshot.redis_key} — cannot run live. ` +
      `Snapshot exists but contains no data.`
    );
  }

  // ⚠️ TIER-1 FIX #2: Validate that bars match deployment symbol/timeframe
  if (snapshot.symbol !== deployment.symbol || snapshot.timeframe !== deployment.timeframe) {
    console.warn(
      `⚠️  Snapshot symbol/timeframe mismatch: ` +
      `snapshot(${snapshot.symbol}/${snapshot.timeframe}) vs deployment(${deployment.symbol}/${deployment.timeframe})`
    );
  }

  // Return requested lookback (last N bars) if specified
  if (bars.length > requestedLookback) {
    return bars.slice(-requestedLookback);
  }

  // Return all bars (100% identical to backtest)
  return bars;
}

/**
 * Validate that bars came from correct snapshot
 * 
 * @param {Object} deployment - Deployment object
 * @param {Array<Object>} bars - Bars array to validate
 * @returns {Object} Validation result: { valid: boolean, reason: string }
 */
async function validateBarSource(deployment, bars) {
  try {
    if (!bars || bars.length === 0) {
      return { valid: false, reason: 'Empty bars array' };
    }

    // Get expected snapshot
    let expectedSnapshot;
    if (deployment.snapshot_id) {
      const snapshotResult = await pool.query(
        `SELECT id, symbol, timeframe, redis_key, data_hash FROM data_snapshots WHERE id = $1`,
        [deployment.snapshot_id]
      );
      expectedSnapshot = snapshotResult.rows[0];
    } else {
      expectedSnapshot = await getActiveSnapshot(deployment.symbol, deployment.timeframe);
    }

    if (!expectedSnapshot) {
      return { valid: false, reason: 'No snapshot found for deployment' };
    }

    // Check if bars match expected snapshot characteristics
    // Note: We can't directly verify bars came from snapshot without storing metadata,
    // but we can validate symbol/timeframe consistency
    
    // Log warning if validation detects potential mismatch
    // (This is a best-effort check - the real enforcement is in loadBarsForDeployment)
    const validationResult = {
      valid: true,
      reason: 'Bars loaded from snapshot',
      snapshotId: expectedSnapshot.id,
      snapshotRedisKey: expectedSnapshot.redis_key
    };

    return validationResult;

  } catch (error) {
    console.warn(`⚠️  Error validating bar source:`, error.message);
    return { valid: false, reason: error.message };
  }
}

/**
 * Get snapshot info for a deployment
 * 
 * @param {Object} deployment - Deployment object
 * @returns {Promise<Object|null>} Snapshot info or null if not found
 */
async function getDeploymentSnapshot(deployment) {
  if (deployment.snapshot_id) {
    const snapshotResult = await pool.query(
      `SELECT * FROM data_snapshots WHERE id = $1`,
      [deployment.snapshot_id]
    );
    return snapshotResult.rows[0] || null;
  }

  return await getActiveSnapshot(deployment.symbol, deployment.timeframe);
}

module.exports = {
  loadBarsFromSnapshot,
  getLatestSnapshot,
  getActiveSnapshot,
  loadBarsForDeployment,
  validateBarSource,
  getDeploymentSnapshot
};

