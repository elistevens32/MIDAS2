/**
 * Bar Update Mechanism
 * 
 * Updates live bars in the exact same Redis cache key as Run Engine snapshot
 * Ensures 100% identical bar source between backtest and live trading
 * 
 * ⚠️ TIER-2 FIX #7: Bar Timestamp Validation - Catches stale feeds instantly
 */

const configLoader = require('../config/configLoader');
const redis = require('../../config/redisConfig');
const pool = require('../../config/dbConfig');
const { getActiveSnapshot } = require('./dataLoader');
const { updateBarCache } = require('../cache');

/**
 * Validate bar timestamp to detect stale feeds (TIER-2 FIX #7)
 * 
 * Checks if bar timestamp is within expected timeframe window.
 * Rejects bars that are too old to prevent generating signals from stale data.
 * 
 * @param {Object} bar - Bar object with timestamp property
 * @param {string} expectedTimeframe - Expected timeframe (e.g., '1m', '5m', '15m', '1h', 'daily', 'weekly')
 * @returns {Object} Validation result: { valid: boolean, reason: string, ageSeconds?: number }
 */
function validateBarTimestamp(bar, expectedTimeframe) {
  const config = configLoader.loadConfig();
  
  // Get max age threshold for timeframe (in seconds)
  const maxAgeSeconds = config.barValidation.maxAge[expectedTimeframe];
  
  if (!maxAgeSeconds) {
    return {
      valid: false,
      reason: `Unknown timeframe: ${expectedTimeframe}`
    };
  }

  // Get bar timestamp (handle different formats)
  let barTimestamp;
  if (typeof bar.timestamp === 'number') {
    barTimestamp = bar.timestamp;
  } else if (bar.timestamp instanceof Date) {
    barTimestamp = bar.timestamp.getTime();
  } else if (typeof bar.timestamp === 'string') {
    const dateObj = new Date(bar.timestamp);
    if (isNaN(dateObj.getTime())) {
      return {
        valid: false,
        reason: 'Bar timestamp is invalid date string'
      };
    }
    barTimestamp = dateObj.getTime();
  } else {
    return {
      valid: false,
      reason: 'Bar timestamp is missing or invalid format'
    };
  }

  // Validate timestamp is a valid number
  if (isNaN(barTimestamp) || barTimestamp <= 0) {
    return {
      valid: false,
      reason: 'Bar timestamp is not a valid number'
    };
  }

  // Calculate age of bar
  const now = Date.now();
  const ageMs = now - barTimestamp;
  const ageSeconds = Math.floor(ageMs / 1000);

  // Check if bar is too old
  if (ageSeconds > maxAgeSeconds) {
    return {
      valid: false,
      reason: `Bar timestamp is too old: ${ageSeconds}s (max: ${maxAgeSeconds}s for ${expectedTimeframe})`,
      ageSeconds
    };
  }

  // Bar is fresh
  return {
    valid: true,
    reason: 'Bar timestamp is valid',
    ageSeconds
  };
}

/**
 * Pause deployments affected by stale bars
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @param {string} reason - Reason for pausing
 * @returns {Promise<number>} Number of deployments paused
 */
async function pauseDeploymentsForStaleBars(symbol, timeframe, reason) {
  try {
    const result = await pool.query(
      `UPDATE strategy_deployments 
       SET status = 'paused', 
           pause_reason = $1,
           paused_at = NOW()
       WHERE symbol = $2 
         AND timeframe = $3 
         AND status = 'active'`,
      [reason, symbol, timeframe]
    );

    const pausedCount = result.rowCount || 0;
    
    if (pausedCount > 0) {
      console.warn(
        `⚠️  Paused ${pausedCount} deployment(s) for ${symbol} ${timeframe} due to stale bars: ${reason}`
      );
    }

    return pausedCount;
  } catch (error) {
    console.error(`❌ Error pausing deployments for stale bars:`, error.message);
    return 0;
  }
}

/**
 * Update live bar in snapshot cache (MANDATORY: Uses exact same Redis key)
 * 
 * Called when new bar completes (every timeframe).
 * Updates the exact same Redis cache key as Run Engine snapshot to ensure
 * 100% identical bar source between backtest and live trading.
 * 
 * ⚠️ CRITICAL: Never uses IBKR raw bars — always updates the snapshot cache key
 * 
 * @param {string} symbol - Trading symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '5m', '15m', '1h')
 * @param {Object} newBar - New bar object {timestamp, open, high, low, close, volume}
 * @returns {Promise<Object>} Update result: { success: boolean, barsUpdated: number, error?: string }
 */
async function updateLiveBar(symbol, timeframe, newBar) {
  try {
    // ⚠️ TIER-2 FIX #7: Validate bar timestamp first
    const timestampValidation = validateBarTimestamp(newBar, timeframe);
    
    if (!timestampValidation.valid) {
      console.error(
        `❌ Rejecting stale bar for ${symbol} ${timeframe}: ${timestampValidation.reason}`
      );
      
      // Pause affected deployments
      await pauseDeploymentsForStaleBars(
        symbol,
        timeframe,
        `STALE_BARS: ${timestampValidation.reason}`
      );
      
      return {
        success: false,
        barsUpdated: 0,
        error: timestampValidation.reason,
        validation: timestampValidation
      };
    }

    // ⚠️ MANDATORY: Get active snapshot to use exact same Redis key
    const snapshot = await getActiveSnapshot(symbol, timeframe);
    
    if (!snapshot || !snapshot.redis_key) {
      throw new Error(
        `No snapshot found for ${symbol} ${timeframe} — cannot update live bar. ` +
        `Snapshot must exist before live updates can be applied.`
      );
    }

    // Load existing bars from snapshot's Redis key
    const existingBarsData = await redis.get(snapshot.redis_key);
    
    if (!existingBarsData) {
      throw new Error(
        `Snapshot Redis key ${snapshot.redis_key} not found — cannot update live bar. ` +
        `Snapshot data may have expired or been cleared.`
      );
    }

    const existingBars = JSON.parse(existingBarsData);

    // Check if bar already exists (prevent duplicates)
    const lastBar = existingBars[existingBars.length - 1];
    if (lastBar && lastBar.timestamp === newBar.timestamp) {
      // Bar already exists - update it instead of adding duplicate
      existingBars[existingBars.length - 1] = newBar;
      console.log(`🔄 Updated existing bar for ${symbol} ${timeframe} at ${new Date(newBar.timestamp).toISOString()}`);
    } else {
      // Add new bar
      existingBars.push(newBar);
      console.log(`✅ Added new bar for ${symbol} ${timeframe} at ${new Date(newBar.timestamp).toISOString()}`);
    }

    // ⚠️ MANDATORY: Update the exact same Redis cache key as Run Engine snapshot
    // This ensures 100% identical bar source to backtest
    await redis.set(snapshot.redis_key, JSON.stringify(existingBars));

    // Also update Signal Gen's bar cache (for fast access)
    await updateBarCache(symbol, timeframe, newBar);

    // Update snapshot bar_count in database
    await pool.query(
      `UPDATE data_snapshots 
       SET bar_count = $1, updated_at = NOW()
       WHERE id = $2`,
      [existingBars.length, snapshot.id]
    );

    console.log(
      `✅ Updated live bar for ${symbol} ${timeframe} ` +
      `(snapshot: ${snapshot.id}, total bars: ${existingBars.length}, age: ${timestampValidation.ageSeconds}s)`
    );

    // TODO: Trigger signal generation for affected deployments
    // This will be implemented in Phase 4 when signal engine is created
    // await triggerSignalGeneration(symbol, timeframe);

    return {
      success: true,
      barsUpdated: existingBars.length,
      snapshotId: snapshot.id,
      redisKey: snapshot.redis_key,
      validation: timestampValidation
    };

  } catch (error) {
    console.error(`❌ Error updating live bar for ${symbol} ${timeframe}:`, error.message);
    
    // Pause deployments if update fails
    await pauseDeploymentsForStaleBars(
      symbol,
      timeframe,
      `UPDATE_FAILED: ${error.message}`
    );
    
    return {
      success: false,
      barsUpdated: 0,
      error: error.message
    };
  }
}

/**
 * Get affected deployments for a symbol/timeframe
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @returns {Promise<Array>} Array of deployment IDs
 */
async function getAffectedDeployments(symbol, timeframe) {
  try {
    const result = await pool.query(
      `SELECT id FROM strategy_deployments 
       WHERE symbol = $1 AND timeframe = $2 AND status = 'active'`,
      [symbol, timeframe]
    );

    return result.rows.map(row => row.id);
  } catch (error) {
    console.error(`❌ Error getting affected deployments:`, error.message);
    return [];
  }
}

/**
 * Check if bar is duplicate (already exists in snapshot)
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @param {Object} bar - Bar object to check
 * @returns {Promise<boolean>} True if bar already exists
 */
async function isBarDuplicate(symbol, timeframe, bar) {
  try {
    const snapshot = await getActiveSnapshot(symbol, timeframe);
    
    if (!snapshot || !snapshot.redis_key) {
      return false;
    }

    const existingBarsData = await redis.get(snapshot.redis_key);
    
    if (!existingBarsData) {
      return false;
    }

    const existingBars = JSON.parse(existingBarsData);
    const lastBar = existingBars[existingBars.length - 1];
    
    return lastBar && lastBar.timestamp === bar.timestamp;
  } catch (error) {
    console.error(`❌ Error checking bar duplicate:`, error.message);
    return false;
  }
}

module.exports = {
  updateLiveBar,
  validateBarTimestamp,
  pauseDeploymentsForStaleBars,
  getAffectedDeployments,
  isBarDuplicate
};

