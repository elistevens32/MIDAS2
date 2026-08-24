/**
 * Signal Gen Exact Replay Module
 * 
 * Phase 2 - Feature 2.2: Exact Signal Gen Replay
 * 
 * **Purpose:** Replay Signal Gen strategies exactly as they run live
 * **Why:** Prevents reimplementation bugs - uses exact same code path
 * 
 * **Key Features:**
 * - Uses exact same strategy factory as live
 * - Calls generateSignal() with exact same parameters
 * - Handles position state exactly as live
 * - Checks max holding time exactly as live
 * - Checks regime validity exactly as live
 * - No reimplementation - uses live code directly
 * 
 * **Exact Replay Process:**
 * 1. Load bars (from Run Engine cache - same as live)
 * 2. Create strategy instance (using strategyFactory - same as live)
 * 3. Prepare position state (exact format as live)
 * 4. Check max holding time (if in position)
 * 5. Check regime validity (strategy-specific)
 * 6. Call generateSignal(bars, positionState) - EXACT same call as live
 * 
 * @module backtester/engine/signalReplay
 */

const { logger } = require('../../utils/logger');
const { createStrategy } = require('../../signal-gen/strategies/strategyFactory');

/**
 * Replay Signal Gen strategy exactly as live
 * 
 * This function mimics the exact process that Signal Gen engine uses:
 * - Same strategy factory
 * - Same position state format
 * - Same generateSignal() call
 * - Same max holding time check
 * - Same regime validity check
 * 
 * @param {Object} config - Replay configuration:
 *   - {Array<Object>} bars - Bars array (full history up to current bar)
 *   - {string} strategyName - Strategy class name
 *   - {Object} parameters - Strategy parameters
 *   - {string} symbol - Trading symbol
 *   - {string} timeframe - Timeframe
 *   - {string} currentPosition - Current position ('flat', 'long', 'short')
 *   - {number} barsSinceEntry - Number of bars since position entry
 *   - {boolean} allowPyramiding - Allow pyramiding (default: false)
 * @returns {Promise<Object|null>} Signal object or null (exact format as live)
 */
async function replaySignalGenStrategy(config) {
  const {
    bars,
    strategyName,
    parameters = {},
    symbol,
    timeframe,
    currentPosition = 'flat',
    barsSinceEntry = 0,
    allowPyramiding = false
  } = config;
  
  if (!bars || bars.length === 0) {
    logger.warn('No bars provided for signal replay', {
      strategyName,
      symbol,
      timeframe
    });
    return null;
  }
  
  // STEP 1: Create deployment object (exact format as live Signal Gen)
  // This is what strategyFactory.createStrategy() expects
  const deployment = {
    id: 'backtest',
    strategy_name: strategyName,
    strategy_file: strategyName,
    parameters: parameters,
    symbol: symbol,
    timeframe: timeframe,
    current_position: currentPosition,
    bars_since_entry: barsSinceEntry
  };
  
  // STEP 2: Create strategy instance (EXACT same as live)
  let strategy;
  try {
    strategy = createStrategy(deployment);
  } catch (error) {
    logger.error('Failed to create strategy instance for replay', {
      strategyName,
      symbol,
      timeframe,
      error: error.message
    });
    throw new Error(`Failed to create strategy ${strategyName}: ${error.message}`);
  }
  
  // STEP 3: Prepare position state (EXACT format as live Signal Gen)
  // Live Signal Gen uses: { currentPosition, barsSinceEntry }
  const positionState = {
    currentPosition: currentPosition,
    barsSinceEntry: barsSinceEntry
  };
  
  // STEP 4: Check position state (EXACT same logic as live)
  // Live Signal Gen blocks new entries if already in position (unless pyramiding allowed)
  if (currentPosition !== 'flat' && !allowPyramiding) {
    logger.debug('Signal replay skipped - already in position', {
      strategyName,
      currentPosition,
      allowPyramiding
    });
    return null; // Already in trade - no new entries (exact same as live)
  }
  
  // STEP 5: Check max holding time (EXACT same as live)
  // Live Signal Gen checks this BEFORE calling generateSignal()
  if (currentPosition !== 'flat') {
    const maxHoldingCheck = strategy.checkMaxHoldingTime(barsSinceEntry);
    if (maxHoldingCheck) {
      // Max holding time exceeded - return EXIT_TIME signal (exact same as live)
      logger.debug('Max holding time reached in replay - generating EXIT signal', {
        strategyName,
        barsSinceEntry,
        currentPosition
      });
      return maxHoldingCheck; // EXIT_TIME signal (exact format as live)
    }
  }
  
  // STEP 6: Check strategy-specific regime validity (EXACT same as live)
  // Live Signal Gen checks this BEFORE calling generateSignal()
  if (!strategy.isRegimeValid(bars)) {
    logger.debug('Signal replay blocked by strategy-specific regime filter', {
      strategyName,
      symbol
    });
    return null; // Regime not valid for this strategy (exact same as live)
  }
  
  // STEP 7: Generate signal (EXACT same call as live Signal Gen)
  // Live Signal Gen calls: strategy.generateSignal(bars, positionState)
  let signal = null;
  try {
    signal = strategy.generateSignal(bars, positionState);
  } catch (error) {
    logger.error('Strategy signal generation error in replay', {
      strategyName,
      symbol,
      timeframe,
      error: error.message,
      stack: error.stack
    });
    return null; // Error in strategy - return null (exact same as live)
  }
  
  // STEP 8: Return signal (exact format as live)
  // Signal format matches live Signal Gen output
  if (!signal) {
    return null; // No signal generated (exact same as live)
  }
  
  // Validate signal structure (optional - for debugging)
  if (!signal.direction) {
    logger.warn('Strategy returned signal without direction', {
      strategyName,
      signal
    });
    return null;
  }
  
  // Return signal (exact format as live Signal Gen)
  return signal;
}

/**
 * Replay Signal Gen strategy for a specific bar index
 * 
 * This function replays the strategy at a specific point in time,
 * using only bars up to that index (no lookahead).
 * 
 * @param {Object} config - Replay configuration:
 *   - {Array<Object>} bars - Full bars array
 *   - {number} barIndex - Current bar index (0-based)
 *   - {string} strategyName - Strategy class name
 *   - {Object} parameters - Strategy parameters
 *   - {string} symbol - Trading symbol
 *   - {string} timeframe - Timeframe
 *   - {string} currentPosition - Current position
 *   - {number} barsSinceEntry - Bars since entry
 *   - {boolean} allowPyramiding - Allow pyramiding
 * @returns {Promise<Object|null>} Signal object or null
 */
async function replaySignalGenAtBarIndex(config) {
  const {
    bars,
    barIndex,
    strategyName,
    parameters = {},
    symbol,
    timeframe,
    currentPosition = 'flat',
    barsSinceEntry = 0,
    allowPyramiding = false
  } = config;
  
  if (!bars || bars.length === 0) {
    return null;
  }
  
  if (barIndex < 0 || barIndex >= bars.length) {
    logger.warn('Invalid bar index for signal replay', {
      barIndex,
      barCount: bars.length
    });
    return null;
  }
  
  // CRITICAL: Only use bars up to current index (no lookahead)
  // This is exactly how live Signal Gen works - it only sees bars up to current time
  const barsUpToNow = bars.slice(0, barIndex + 1);
  
  // Replay strategy with bars up to current index
  return await replaySignalGenStrategy({
    bars: barsUpToNow,
    strategyName,
    parameters,
    symbol,
    timeframe,
    currentPosition,
    barsSinceEntry,
    allowPyramiding
  });
}

/**
 * Verify signal replay matches live Signal Gen
 * 
 * This function compares a replayed signal with a live signal to ensure
 * they match exactly. Used for validation and testing.
 * 
 * @param {Object} replayedSignal - Signal from replay
 * @param {Object} liveSignal - Signal from live Signal Gen
 * @returns {Object} Verification result: { matches: boolean, differences: Array<string> }
 */
function verifySignalMatch(replayedSignal, liveSignal) {
  const differences = [];
  
  // Both null - match
  if (!replayedSignal && !liveSignal) {
    return { matches: true, differences: [] };
  }
  
  // One null, one not - mismatch
  if (!replayedSignal || !liveSignal) {
    differences.push(`One signal is null: replayed=${!!replayedSignal}, live=${!!liveSignal}`);
    return { matches: false, differences };
  }
  
  // Compare key fields
  const fieldsToCompare = [
    'direction',
    'entryPrice',
    'stopPrice',
    'targetPrice',
    'signalType',
    'confidence',
    'reason'
  ];
  
  for (const field of fieldsToCompare) {
    const replayedValue = replayedSignal[field];
    const liveValue = liveSignal[field];
    
    // Handle floating point comparison
    if (typeof replayedValue === 'number' && typeof liveValue === 'number') {
      const diff = Math.abs(replayedValue - liveValue);
      if (diff > 0.0001) { // Allow small floating point differences
        differences.push(`${field}: replayed=${replayedValue}, live=${liveValue}, diff=${diff}`);
      }
    } else if (replayedValue !== liveValue) {
      differences.push(`${field}: replayed=${replayedValue}, live=${liveValue}`);
    }
  }
  
  return {
    matches: differences.length === 0,
    differences
  };
}

module.exports = {
  replaySignalGenStrategy,
  replaySignalGenAtBarIndex,
  verifySignalMatch
};

