/**
 * Execution Algo Simulation Module
 * 
 * Phase 2 - Feature 2.6: Execution Algo Simulation (Large Size)
 * 
 * **Purpose:** Simulate realistic execution algos for large positions
 * **Why:** For large positions (>50 contracts or >$5M notional), bracket orders are insufficient.
 *          Need TWAP/VWAP/POV execution algos to simulate realistic large-size fills.
 * 
 * **Key Features:**
 * - TWAP (Time-Weighted Average Price) mode
 * - VWAP (Volume-Weighted Average Price) mode
 * - POV (Percentage of Volume) mode
 * - Historical volume curves per symbol & time-of-day
 * - Auto-select execution algo based on position size
 * - Default to bracket orders for small positions
 * 
 * **Position Size Thresholds:**
 * - Small: <50 contracts AND <$5M notional → Bracket orders
 * - Large: ≥50 contracts OR ≥$5M notional → Execution algo (TWAP/VWAP/POV)
 * 
 * @module backtester/engine/executionAlgoSimulator
 */

const { logger } = require('../../utils/logger');
const { getDollarsPerPoint } = require('../../ibkr/contracts');
const { simulateEntryFill, simulateExitFill } = require('./executionSimulator');

// Historical volume curves cache (per symbol & time-of-day)
const volumeCurvesCache = new Map();

/**
 * Get tick size for a symbol (helper function)
 * @param {string} symbol - Symbol
 * @returns {number} Tick size
 */
function getTickSize(symbol) {
  const symbolUpper = symbol.toUpperCase();
  const tickSizes = {
    'ES': 0.25, 'NQ': 0.25, 'YM': 1.0, 'RTY': 0.10,
    'MES': 0.25, 'MNQ': 0.25, 'MYM': 1.0, 'M2K': 0.10
  };
  return tickSizes[symbolUpper] || 0.25;
}

/**
 * Calculate position notional value
 * 
 * @param {string} symbol - Trading symbol
 * @param {number} quantity - Position quantity
 * @param {number} price - Entry price
 * @returns {number} Notional value in dollars
 */
function calculateNotional(symbol, quantity, price) {
  const dollarsPerPoint = getDollarsPerPoint(symbol);
  return Math.abs(quantity) * price * dollarsPerPoint;
}

/**
 * Detect if position is large (requires execution algo)
 * 
 * Large position criteria:
 * - ≥50 contracts OR
 * - ≥$5M notional
 * 
 * @param {string} symbol - Trading symbol
 * @param {number} quantity - Position quantity
 * @param {number} price - Entry price
 * @returns {Object} { isLarge: boolean, reason: string, notional: number }
 */
function detectLargePosition(symbol, quantity, price) {
  const notional = calculateNotional(symbol, quantity, price);
  const isLarge = Math.abs(quantity) >= 50 || notional >= 5000000;
  
  return {
    isLarge,
    reason: isLarge 
      ? (Math.abs(quantity) >= 50 ? 'quantity' : 'notional')
      : 'small',
    notional,
    quantity: Math.abs(quantity)
  };
}

/**
 * Build historical volume curve for a symbol & time-of-day
 * 
 * Analyzes historical bars to build volume distribution by time-of-day.
 * Used for VWAP and POV execution algos.
 * 
 * @param {Array<Object>} bars - Historical bars: [{ timestamp, volume, ... }]
 * @param {string} symbol - Trading symbol (for caching)
 * @returns {Object} Volume curve: { hour: { minute: avgVolume } }
 */
function buildVolumeCurve(bars, symbol) {
  const cacheKey = `volume_curve:${symbol}`;
  
  // Check cache
  if (volumeCurvesCache.has(cacheKey)) {
    return volumeCurvesCache.get(cacheKey);
  }
  
  // Build volume distribution by time-of-day
  const volumeByTime = {}; // { hour: { minute: [volumes] } }
  
  for (const bar of bars) {
    if (!bar.timestamp || !bar.volume) continue;
    
    const date = new Date(bar.timestamp);
    const hour = date.getUTCHours(); // Use UTC for consistency
    const minute = date.getUTCMinutes();
    
    if (!volumeByTime[hour]) {
      volumeByTime[hour] = {};
    }
    if (!volumeByTime[hour][minute]) {
      volumeByTime[hour][minute] = [];
    }
    
    volumeByTime[hour][minute].push(bar.volume || 0);
  }
  
  // Calculate average volume per time slot
  const volumeCurve = {};
  for (const hour in volumeByTime) {
    volumeCurve[hour] = {};
    for (const minute in volumeByTime[hour]) {
      const volumes = volumeByTime[hour][minute];
      const avgVolume = volumes.reduce((sum, v) => sum + v, 0) / volumes.length;
      volumeCurve[hour][minute] = avgVolume;
    }
  }
  
  // Cache result
  volumeCurvesCache.set(cacheKey, volumeCurve);
  
  logger.debug('Volume curve built', {
    symbol,
    timeSlots: Object.keys(volumeCurve).length,
    cacheKey
  });
  
  return volumeCurve;
}

/**
 * Get expected volume for a time-of-day
 * 
 * @param {Object} volumeCurve - Volume curve from buildVolumeCurve()
 * @param {number} timestamp - Unix timestamp (ms)
 * @returns {number} Expected volume
 */
function getExpectedVolume(volumeCurve, timestamp) {
  const date = new Date(timestamp);
  const hour = date.getUTCHours();
  const minute = date.getUTCMinutes();
  
  if (volumeCurve[hour] && volumeCurve[hour][minute]) {
    return volumeCurve[hour][minute];
  }
  
  // Fallback: average of all time slots
  let totalVolume = 0;
  let count = 0;
  for (const h in volumeCurve) {
    for (const m in volumeCurve[h]) {
      totalVolume += volumeCurve[h][m];
      count++;
    }
  }
  
  return count > 0 ? totalVolume / count : 0;
}

/**
 * Simulate TWAP (Time-Weighted Average Price) execution
 * 
 * Splits order evenly over time periods. Each period gets equal quantity.
 * 
 * @param {Object} config - TWAP configuration:
 *   - {number} totalQuantity - Total quantity to fill
 *   - {number} entryPrice - Entry price
 *   - {string} direction - Direction ('long', 'short')
 *   - {string} symbol - Trading symbol
 *   - {Array<Object>} bars - Bars to execute over
 *   - {number} durationMinutes - Duration in minutes (default: 30)
 *   - {string} regime - Market regime
 *   - {number} volatility - Current volatility
 * @returns {Array<Object>} Fill results: [{ fillPrice, fillQuantity, timestamp, barIndex }]
 */
function simulateTWAP(config) {
  const {
    totalQuantity,
    entryPrice,
    direction,
    symbol,
    bars,
    durationMinutes = 30,
    regime = 'RANGING',
    volatility = 1.0
  } = config;
  
  if (!bars || bars.length === 0) {
    return [];
  }
  
  // Calculate number of periods (one per bar, up to durationMinutes)
  const startTime = bars[0].timestamp;
  const endTime = startTime + (durationMinutes * 60 * 1000);
  const relevantBars = bars.filter(bar => bar.timestamp >= startTime && bar.timestamp <= endTime);
  
  if (relevantBars.length === 0) {
    return [];
  }
  
  // Split quantity evenly across bars
  const quantityPerBar = Math.floor(totalQuantity / relevantBars.length);
  const remainingQuantity = totalQuantity % relevantBars.length;
  
  const fills = [];
  
  for (let i = 0; i < relevantBars.length; i++) {
    const bar = relevantBars[i];
    const fillQuantity = quantityPerBar + (i < remainingQuantity ? 1 : 0);
    
    if (fillQuantity <= 0) continue;
    
    // Simulate fill at bar's VWAP (or close if VWAP not available)
    const fillPrice = bar.vw || bar.close;
    
    // Apply slippage (regime-aware)
    const { getRegimeAwareSlippage } = require('./executionSimulator');
    const slippageTicks = getRegimeAwareSlippage(regime, volatility);
    const tickSize = getTickSize(symbol);
    const slippageAmount = slippageTicks * tickSize;
    
    const adjustedFillPrice = direction === 'long'
      ? fillPrice + slippageAmount // Adverse: pay more
      : fillPrice - slippageAmount; // Adverse: receive less
    
    fills.push({
      fillPrice: adjustedFillPrice,
      fillQuantity: fillQuantity,
      timestamp: bar.timestamp,
      barIndex: bars.indexOf(bar),
      algo: 'TWAP',
      slippage: slippageAmount
    });
  }
  
  return fills;
}

/**
 * Simulate VWAP (Volume-Weighted Average Price) execution
 * 
 * Splits order based on volume distribution. Higher volume periods get more quantity.
 * 
 * @param {Object} config - VWAP configuration:
 *   - {number} totalQuantity - Total quantity to fill
 *   - {number} entryPrice - Entry price
 *   - {string} direction - Direction ('long', 'short')
 *   - {string} symbol - Trading symbol
 *   - {Array<Object>} bars - Bars to execute over
 *   - {Object} volumeCurve - Volume curve from buildVolumeCurve()
 *   - {number} durationMinutes - Duration in minutes (default: 30)
 *   - {string} regime - Market regime
 *   - {number} volatility - Current volatility
 * @returns {Array<Object>} Fill results: [{ fillPrice, fillQuantity, timestamp, barIndex }]
 */
function simulateVWAP(config) {
  const {
    totalQuantity,
    entryPrice,
    direction,
    symbol,
    bars,
    volumeCurve,
    durationMinutes = 30,
    regime = 'RANGING',
    volatility = 1.0
  } = config;
  
  if (!bars || bars.length === 0) {
    return [];
  }
  
  // Calculate total expected volume over duration
  const startTime = bars[0].timestamp;
  const endTime = startTime + (durationMinutes * 60 * 1000);
  const relevantBars = bars.filter(bar => bar.timestamp >= startTime && bar.timestamp <= endTime);
  
  if (relevantBars.length === 0) {
    return [];
  }
  
  // Calculate volume weights for each bar
  let totalExpectedVolume = 0;
  const barWeights = [];
  
  for (const bar of relevantBars) {
    const expectedVolume = volumeCurve 
      ? getExpectedVolume(volumeCurve, bar.timestamp)
      : (bar.volume || 0);
    
    totalExpectedVolume += expectedVolume;
    barWeights.push({
      bar,
      expectedVolume,
      weight: 0 // Will be calculated below
    });
  }
  
  // Calculate weights (proportional to expected volume)
  if (totalExpectedVolume > 0) {
    for (const item of barWeights) {
      item.weight = item.expectedVolume / totalExpectedVolume;
    }
  } else {
    // Equal weights if no volume data
    const equalWeight = 1 / barWeights.length;
    for (const item of barWeights) {
      item.weight = equalWeight;
    }
  }
  
  // Allocate quantity based on weights
  const fills = [];
  let remainingQuantity = totalQuantity;
  
  for (let i = 0; i < barWeights.length; i++) {
    const item = barWeights[i];
    const allocatedQuantity = Math.floor(totalQuantity * item.weight);
    const fillQuantity = Math.min(allocatedQuantity, remainingQuantity);
    
    if (fillQuantity <= 0) continue;
    
    remainingQuantity -= fillQuantity;
    
    // Simulate fill at bar's VWAP (or close if VWAP not available)
    const fillPrice = item.bar.vw || item.bar.close;
    
    // Apply slippage (regime-aware)
    const { getRegimeAwareSlippage } = require('./executionSimulator');
    const slippageTicks = getRegimeAwareSlippage(regime, volatility);
    const tickSize = getTickSize(symbol);
    const slippageAmount = slippageTicks * tickSize;
    
    const adjustedFillPrice = direction === 'long'
      ? fillPrice + slippageAmount
      : fillPrice - slippageAmount;
    
    fills.push({
      fillPrice: adjustedFillPrice,
      fillQuantity: fillQuantity,
      timestamp: item.bar.timestamp,
      barIndex: bars.indexOf(item.bar),
      algo: 'VWAP',
      slippage: slippageAmount,
      volumeWeight: item.weight
    });
  }
  
  // Fill any remaining quantity in last bar
  if (remainingQuantity > 0 && fills.length > 0) {
    const lastFill = fills[fills.length - 1];
    lastFill.fillQuantity += remainingQuantity;
  }
  
  return fills;
}

/**
 * Simulate POV (Percentage of Volume) execution
 * 
 * Executes a fixed percentage of each bar's volume.
 * 
 * @param {Object} config - POV configuration:
 *   - {number} totalQuantity - Total quantity to fill
 *   - {number} entryPrice - Entry price
 *   - {string} direction - Direction ('long', 'short')
 *   - {string} symbol - Trading symbol
 *   - {Array<Object>} bars - Bars to execute over
 *   - {number} povPercentage - Percentage of volume (default: 10%)
 *   - {string} regime - Market regime
 *   - {number} volatility - Current volatility
 * @returns {Array<Object>} Fill results: [{ fillPrice, fillQuantity, timestamp, barIndex }]
 */
function simulatePOV(config) {
  const {
    totalQuantity,
    entryPrice,
    direction,
    symbol,
    bars,
    povPercentage = 10, // 10% of volume
    regime = 'RANGING',
    volatility = 1.0
  } = config;
  
  if (!bars || bars.length === 0) {
    return [];
  }
  
  const fills = [];
  let remainingQuantity = totalQuantity;
  
  for (const bar of bars) {
    if (remainingQuantity <= 0) break;
    
    const barVolume = bar.volume || 0;
    const maxFillQuantity = Math.floor(barVolume * (povPercentage / 100));
    const fillQuantity = Math.min(maxFillQuantity, remainingQuantity);
    
    if (fillQuantity <= 0) continue;
    
    remainingQuantity -= fillQuantity;
    
    // Simulate fill at bar's VWAP (or close if VWAP not available)
    const fillPrice = bar.vw || bar.close;
    
    // Apply slippage (regime-aware)
    const { getRegimeAwareSlippage } = require('./executionSimulator');
    const slippageTicks = getRegimeAwareSlippage(regime, volatility);
    const tickSize = getTickSize(symbol);
    const slippageAmount = slippageTicks * tickSize;
    
    const adjustedFillPrice = direction === 'long'
      ? fillPrice + slippageAmount
      : fillPrice - slippageAmount;
    
    fills.push({
      fillPrice: adjustedFillPrice,
      fillQuantity: fillQuantity,
      timestamp: bar.timestamp,
      barIndex: bars.indexOf(bar),
      algo: 'POV',
      slippage: slippageAmount,
      povPercentage: povPercentage,
      barVolume: barVolume
    });
  }
  
  return fills;
}

/**
 * Auto-select execution algo based on position size and preferences
 * 
 * Selection logic:
 * - Small positions (<50 contracts AND <$5M notional) → Bracket orders (handled by executionSimulator)
 * - Large positions (≥50 contracts OR ≥$5M notional) → Execution algo:
 *   - Default: VWAP (best balance of market impact and execution speed)
 *   - Can be overridden with preferredAlgo parameter
 * 
 * @param {string} symbol - Trading symbol
 * @param {number} quantity - Position quantity
 * @param {number} price - Entry price
 * @param {string} preferredAlgo - Preferred algo ('TWAP', 'VWAP', 'POV', or null for auto)
 * @returns {Object} { algo: string, reason: string, isLarge: boolean }
 */
function selectExecutionAlgo(symbol, quantity, price, preferredAlgo = null) {
  const positionInfo = detectLargePosition(symbol, quantity, price);
  
  if (!positionInfo.isLarge) {
    return {
      algo: 'BRACKET', // Use bracket orders for small positions
      reason: 'small_position',
      isLarge: false,
      notional: positionInfo.notional
    };
  }
  
  // Large position - use execution algo
  if (preferredAlgo && ['TWAP', 'VWAP', 'POV'].includes(preferredAlgo)) {
    return {
      algo: preferredAlgo,
      reason: 'user_preference',
      isLarge: true,
      notional: positionInfo.notional
    };
  }
  
  // Auto-select: Default to VWAP (best balance)
  return {
    algo: 'VWAP',
    reason: 'auto_selected',
    isLarge: true,
    notional: positionInfo.notional
  };
}

/**
 * Simulate large position execution using selected algo
 * 
 * This is the main entry point for execution algo simulation.
 * It auto-selects the appropriate algo and simulates fills.
 * 
 * @param {Object} config - Execution configuration:
 *   - {string} symbol - Trading symbol
 *   - {number} quantity - Position quantity
 *   - {number} entryPrice - Entry price
 *   - {string} direction - Direction ('long', 'short')
 *   - {Array<Object>} bars - Bars to execute over
 *   - {string} preferredAlgo - Preferred algo ('TWAP', 'VWAP', 'POV', or null for auto)
 *   - {string} regime - Market regime
 *   - {number} volatility - Current volatility
 *   - {Object} volumeCurve - Volume curve (optional, built if not provided)
 * @returns {Object} Execution result: { algo, fills, totalFilled, avgFillPrice, executionTime }
 */
function simulateLargePositionExecution(config) {
  const {
    symbol,
    quantity,
    entryPrice,
    direction,
    bars,
    preferredAlgo = null,
    regime = 'RANGING',
    volatility = 1.0,
    volumeCurve = null
  } = config;
  
  // Auto-select execution algo
  const algoSelection = selectExecutionAlgo(symbol, quantity, entryPrice, preferredAlgo);
  
  if (algoSelection.algo === 'BRACKET') {
    // Small position - use bracket orders (handled by executionSimulator)
    // This function should not be called for small positions, but handle gracefully
    logger.warn('simulateLargePositionExecution called for small position, using bracket orders', {
      symbol,
      quantity,
      notional: algoSelection.notional
    });
    
    // Fallback to single fill (bracket order simulation)
    if (bars.length > 0) {
      const bar = bars[0];
      const fill = simulateEntryFill({
        entryPrice: entryPrice,
        direction: direction,
        symbol: symbol,
        quantity: quantity,
        regime: regime,
        volatility: volatility,
        currentBar: bar
      });
      
      return {
        algo: 'BRACKET',
        fills: fill.filled ? [{
          fillPrice: fill.fillPrice,
          fillQuantity: fill.fillQuantity,
          timestamp: bar.timestamp,
          barIndex: 0,
          algo: 'BRACKET'
        }] : [],
        totalFilled: fill.filled ? fill.fillQuantity : 0,
        avgFillPrice: fill.filled ? fill.fillPrice : 0,
        executionTime: 0
      };
    }
    
    return {
      algo: 'BRACKET',
      fills: [],
      totalFilled: 0,
      avgFillPrice: 0,
      executionTime: 0
    };
  }
  
  // Large position - use execution algo
  const startTime = Date.now();
  let fills = [];
  
  // Build volume curve if not provided (for VWAP)
  let finalVolumeCurve = volumeCurve;
  if (!finalVolumeCurve && algoSelection.algo === 'VWAP') {
    finalVolumeCurve = buildVolumeCurve(bars, symbol);
  }
  
  // Simulate execution based on selected algo
  if (algoSelection.algo === 'TWAP') {
    fills = simulateTWAP({
      totalQuantity: Math.abs(quantity),
      entryPrice: entryPrice,
      direction: direction,
      symbol: symbol,
      bars: bars,
      regime: regime,
      volatility: volatility
    });
  } else if (algoSelection.algo === 'VWAP') {
    fills = simulateVWAP({
      totalQuantity: Math.abs(quantity),
      entryPrice: entryPrice,
      direction: direction,
      symbol: symbol,
      bars: bars,
      volumeCurve: finalVolumeCurve,
      regime: regime,
      volatility: volatility
    });
  } else if (algoSelection.algo === 'POV') {
    fills = simulatePOV({
      totalQuantity: Math.abs(quantity),
      entryPrice: entryPrice,
      direction: direction,
      symbol: symbol,
      bars: bars,
      regime: regime,
      volatility: volatility
    });
  }
  
  // Calculate totals
  const totalFilled = fills.reduce((sum, fill) => sum + fill.fillQuantity, 0);
  const totalValue = fills.reduce((sum, fill) => sum + (fill.fillPrice * fill.fillQuantity), 0);
  const avgFillPrice = totalFilled > 0 ? totalValue / totalFilled : 0;
  const executionTime = Date.now() - startTime;
  
  logger.debug('Large position execution simulated', {
    symbol,
    quantity,
    algo: algoSelection.algo,
    totalFilled,
    avgFillPrice,
    numFills: fills.length,
    executionTime
  });
  
  return {
    algo: algoSelection.algo,
    fills: fills,
    totalFilled: totalFilled,
    avgFillPrice: avgFillPrice,
    executionTime: executionTime,
    notional: algoSelection.notional
  };
}

module.exports = {
  detectLargePosition,
  selectExecutionAlgo,
  simulateLargePositionExecution,
  simulateTWAP,
  simulateVWAP,
  simulatePOV,
  buildVolumeCurve,
  getExpectedVolume,
  calculateNotional
};

