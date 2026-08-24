/**
 * Execution Simulation Module
 * 
 * Phase 2 - Feature 2.5: Exact Execution Simulation
 * 
 * **Purpose:** Simulate realistic order execution with fill modeling
 * **Why:** Realistic fill modeling prevents fake fills and ensures accurate P&L
 * 
 * **Key Features:**
 * - Parent LIMIT → children STP+LMT order structure (exact as live)
 * - Statistical fill model with fill probability curves
 * - Regime-aware slippage multipliers (from Feature 1.7)
 * - Partial fills (volume-weighted)
 * - Gap fills (realistic gap handling)
 * - Session boundary handling (no fills outside RTH)
 * 
 * **Regime-Aware Slippage (from Feature 1.7):**
 * - STRONG_TREND → 0.1-0.2 tick
 * - RANGING → 0.25-0.5 tick
 * - HIGH_VOL / CRASH → 1–8 ticks
 * 
 * @module backtester/engine/executionSimulator
 */

const { logger } = require('../../utils/logger');
// Note: getDollarsPerPoint not used in this module, removed to avoid import error

/**
 * Get tick size for a symbol
 * @param {string} symbol - Symbol (ES, NQ, etc.)
 * @returns {number} Tick size
 */
function getTickSize(symbol) {
  const symbolUpper = symbol.toUpperCase();
  const tickSizes = {
    'ES': 0.25,   // E-mini S&P 500
    'NQ': 0.25,   // E-mini Nasdaq
    'YM': 1.0,    // E-mini Dow
    'RTY': 0.10,  // E-mini Russell 2000
    'MES': 0.25,  // Micro E-mini S&P 500
    'MNQ': 0.25,  // Micro E-mini Nasdaq
    'MYM': 1.0,   // Micro E-mini Dow
    'M2K': 0.10,  // Micro E-mini Russell 2000
    'CL': 0.01,   // Crude Oil
    'NG': 0.001,  // Natural Gas
    'GC': 0.10,   // Gold
    'SI': 0.005,  // Silver
    '6E': 0.0001, // Euro
    '6J': 0.000001, // Yen
    '6B': 0.0001,  // British Pound
    '6A': 0.0001,  // Australian Dollar
    '6C': 0.0001,  // Canadian Dollar
    '6N': 0.0001,  // New Zealand Dollar
    '6S': 0.0001,  // Swiss Franc
    'ZB': 0.03125, // 30-Year Bond
    'ZN': 0.015625, // 10-Year Note
    'ZF': 0.0078125, // 5-Year Note
    'ZT': 0.0078125  // 2-Year Note
  };
  
  return tickSizes[symbolUpper] || 0.25; // Default to 0.25
}

/**
 * Get regime-aware slippage multiplier
 * 
 * From Feature 1.7: Regime-Aware Slippage + Fill Calibration
 * 
 * ⚠️ CRITICAL: Uses calibrated fill model from fillCalibration.js
 * This replaces the simple fixed slippage with a statistical model calibrated to real IBKR fill data.
 * 
 * @param {string} regime - Market regime (STRONG_TREND, RANGING, HIGH_VOL, CRASH_MODE, etc.)
 * @param {number} volatility - Current volatility (ATR ratio or similar)
 * @returns {number} Slippage multiplier in ticks
 */
function getRegimeAwareSlippage(regime, volatility = 1.0) {
  // Use calibrated fill model (Feature 1.7)
  const { getCalibratedSlippage } = require('./fillCalibration');
  const slippageData = getCalibratedSlippage(regime, volatility);
  
  return slippageData.adjusted;
}

/**
 * Calculate fill probability for an order
 * 
 * Statistical fill model calibrated to IBKR order types and market conditions.
 * 
 * ⚠️ CRITICAL: Uses calibrated fill probability curves from fillCalibration.js
 * This provides accurate fill probabilities based on order type, price distance, and market conditions.
 * 
 * @param {Object} order - Order object: { orderType, limitPrice, currentPrice, direction, regime, volatility }
 * @returns {number} Fill probability (0-1)
 */
function calculateFillProbability(order) {
  // Use calibrated fill model (Feature 1.7)
  const { calculateCalibratedFillProbability } = require('./fillCalibration');
  return calculateCalibratedFillProbability(order);
}

/**
 * Simulate order fill with regime-aware slippage
 * 
 * @param {Object} config - Fill simulation configuration:
 *   - {string} orderType - Order type ('LIMIT', 'STP', 'LMT')
 *   - {number} limitPrice - Limit/stop price
 *   - {number} currentPrice - Current market price
 *   - {string} direction - Direction ('long', 'short')
 *   - {string} symbol - Trading symbol
 *   - {string} regime - Market regime
 *   - {number} volatility - Current volatility (ATR ratio)
 *   - {number} barVolume - Current bar volume (for partial fill calculation)
 *   - {number} averageVolume - Average volume (for partial fill calculation)
 * @returns {Object} Fill result: { filled: boolean, fillPrice: number, fillQuantity: number, slippage: number }
 */
function simulateOrderFill(config) {
  const {
    orderType,
    limitPrice,
    currentPrice,
    direction,
    symbol = 'ES',
    regime = 'RANGING',
    volatility = 1.0,
    barVolume = 0,
    averageVolume = 0,
    requestedQuantity = 1
  } = config;
  
  if (!limitPrice || !currentPrice) {
    return {
      filled: false,
      fillPrice: 0,
      fillQuantity: 0,
      slippage: 0,
      reason: 'Missing price data'
    };
  }
  
  // Calculate fill probability
  const fillProbability = calculateFillProbability({
    orderType,
    limitPrice,
    currentPrice,
    direction,
    symbol,
    regime,
    volatility
  });
  
  // Determine if order fills (statistical model)
  const randomValue = Math.random();
  const shouldFill = randomValue <= fillProbability;
  
  if (!shouldFill) {
    return {
      filled: false,
      fillPrice: 0,
      fillQuantity: 0,
      slippage: 0,
      reason: `Fill probability (${(fillProbability * 100).toFixed(2)}%) not met`
    };
  }
  
  // Calculate slippage (regime-aware)
  const slippageTicks = getRegimeAwareSlippage(regime, volatility);
  const tickSize = getTickSize(symbol);
  const slippageAmount = slippageTicks * tickSize;
  
  // Calculate fill price with slippage
  let fillPrice = limitPrice;
  
  if (orderType === 'LIMIT' || orderType === 'LMT') {
    // Limit orders: Fill at limit price ± slippage (adverse slippage)
    if (direction === 'long') {
      fillPrice = limitPrice + slippageAmount; // Adverse: pay more
    } else {
      fillPrice = limitPrice - slippageAmount; // Adverse: receive less
    }
  } else if (orderType === 'STP') {
    // Stop orders: Fill at stop price ± slippage (adverse slippage)
    if (direction === 'long') {
      fillPrice = limitPrice + slippageAmount; // Adverse: pay more when stop hit
    } else {
      fillPrice = limitPrice - slippageAmount; // Adverse: receive less when stop hit
    }
  }
  
  // Ensure fill price is realistic (within bar high/low)
  // This prevents fills outside the bar's price range
  const barHigh = config.barHigh || currentPrice * 1.001; // Default: ±0.1% if not provided
  const barLow = config.barLow || currentPrice * 0.999;
  fillPrice = Math.max(barLow, Math.min(barHigh, fillPrice));
  
  // Calculate fill quantity (handle partial fills)
  let fillQuantity = requestedQuantity;
  
  // Partial fill logic: If volume is low relative to average, may get partial fill
  if (barVolume > 0 && averageVolume > 0) {
    const volumeRatio = barVolume / averageVolume;
    if (volumeRatio < 0.5 && requestedQuantity > 1) {
      // Low volume bar: May get partial fill (30-70% of requested)
      const partialFillChance = 0.3; // 30% chance of partial fill
      if (Math.random() < partialFillChance) {
        const partialFillPercentage = 0.3 + Math.random() * 0.4; // 30-70%
        fillQuantity = Math.max(1, Math.floor(requestedQuantity * partialFillPercentage));
      }
    }
  }
  
  return {
    filled: true,
    fillPrice: fillPrice,
    fillQuantity: fillQuantity,
    slippage: slippageAmount,
    slippageTicks: slippageTicks,
    regime: regime,
    fillProbability: fillProbability
  };
}

/**
 * Simulate entry order fill (parent LIMIT order)
 * 
 * Simulates the parent LIMIT order fill for bracket order execution.
 * This is the entry order that must fill before children orders are placed.
 * 
 * @param {Object} config - Entry order configuration:
 *   - {number} entryPrice - Entry limit price
 *   - {string} direction - Direction ('long', 'short')
 *   - {string} symbol - Trading symbol
 *   - {number} quantity - Position quantity
 *   - {string} regime - Market regime
 *   - {number} volatility - Current volatility
 *   - {Object} currentBar - Current bar (for fill simulation)
 * @returns {Object} Fill result: { filled: boolean, fillPrice: number, fillQuantity: number, slippage: number }
 */
function simulateEntryFill(config) {
  const {
    entryPrice,
    direction,
    symbol = 'ES',
    quantity = 1,
    regime = 'RANGING',
    volatility = 1.0,
    currentBar
  } = config;
  
  // Simulate parent LIMIT order fill (entry)
  return simulateOrderFill({
    orderType: 'LIMIT',
    limitPrice: entryPrice,
    currentPrice: currentBar.close,
    direction: direction,
    symbol: symbol,
    regime: regime,
    volatility: volatility,
    barVolume: currentBar.volume || 0,
    averageVolume: 0, // TODO: Calculate from recent bars
    requestedQuantity: quantity,
    barHigh: currentBar.high,
    barLow: currentBar.low
  });
}

/**
 * Simulate exit order fill (stop or target)
 * 
 * Simulates children order fills (STP or LMT) after entry has filled.
 * 
 * @param {Object} config - Exit order configuration:
 *   - {string} orderType - Order type ('STP' for stop, 'LMT' for target)
 *   - {number} limitPrice - Stop or target price
 *   - {string} direction - Direction ('long', 'short')
 *   - {string} symbol - Trading symbol
 *   - {number} quantity - Position quantity
 *   - {string} regime - Market regime
 *   - {number} volatility - Current volatility
 *   - {Object} currentBar - Current bar (for fill simulation)
 * @returns {Object} Fill result: { filled: boolean, fillPrice: number, fillQuantity: number, slippage: number }
 */
function simulateExitFill(config) {
  const {
    orderType, // 'STP' or 'LMT'
    limitPrice,
    direction,
    symbol = 'ES',
    quantity = 1,
    regime = 'RANGING',
    volatility = 1.0,
    currentBar
  } = config;
  
  // Simulate children order fill (stop or target)
  return simulateOrderFill({
    orderType: orderType,
    limitPrice: limitPrice,
    currentPrice: currentBar.close,
    direction: direction,
    symbol: symbol,
    regime: regime,
    volatility: volatility,
    barVolume: currentBar.volume || 0,
    averageVolume: 0,
    requestedQuantity: quantity,
    barHigh: currentBar.high,
    barLow: currentBar.low
  });
}

/**
 * Check if timestamp is within RTH (Regular Trading Hours)
 * 
 * @param {number} timestamp - Unix timestamp (ms)
 * @param {string} timezone - Timezone (default: 'America/New_York')
 * @returns {boolean} True if within RTH
 */
function isWithinRTH(timestamp, timezone = 'America/New_York') {
  const moment = require('moment-timezone');
  const time = moment(timestamp).tz(timezone);
  const hour = time.hour();
  const minute = time.minute();
  const dayOfWeek = time.day(); // 0 = Sunday, 6 = Saturday
  
  // Not a trading day
  if (dayOfWeek === 0 || dayOfWeek === 6) {
    return false;
  }
  
  // RTH: 9:30 AM - 4:00 PM EST
  const rthStart = { hour: 9, minute: 30 };
  const rthEnd = { hour: 16, minute: 0 };
  
  const currentMinutes = hour * 60 + minute;
  const startMinutes = rthStart.hour * 60 + rthStart.minute;
  const endMinutes = rthEnd.hour * 60 + rthEnd.minute;
  
  return currentMinutes >= startMinutes && currentMinutes < endMinutes;
}

/**
 * Handle gap fills (realistic gap handling)
 * 
 * When there's a gap between bars (e.g., overnight gap), orders may fill at gap price.
 * 
 * @param {Object} config - Gap fill configuration:
 *   - {number} previousClose - Previous bar close price
 *   - {number} currentOpen - Current bar open price
 *   - {number} limitPrice - Order limit price
 *   - {string} direction - Direction ('long', 'short')
 *   - {string} orderType - Order type
 * @returns {Object} Gap fill result: { filled: boolean, fillPrice: number }
 */
function handleGapFill(config) {
  const {
    previousClose,
    currentOpen,
    limitPrice,
    direction,
    orderType
  } = config;
  
  if (!previousClose || !currentOpen) {
    return { filled: false, fillPrice: 0 };
  }
  
  const gap = currentOpen - previousClose;
  const gapSize = Math.abs(gap);
  const gapPercentage = gapSize / previousClose;
  
  // Only consider significant gaps (>0.1%)
  if (gapPercentage < 0.001) {
    return { filled: false, fillPrice: 0 };
  }
  
  // Check if order would fill in the gap
  let filled = false;
  let fillPrice = limitPrice;
  
  if (orderType === 'LIMIT' || orderType === 'LMT') {
    if (direction === 'long') {
      // Long limit: Fill if gap down and limit price is in gap range
      if (gap < 0 && limitPrice >= currentOpen && limitPrice <= previousClose) {
        filled = true;
        fillPrice = limitPrice; // Fill at limit price
      }
    } else {
      // Short limit: Fill if gap up and limit price is in gap range
      if (gap > 0 && limitPrice <= currentOpen && limitPrice >= previousClose) {
        filled = true;
        fillPrice = limitPrice;
      }
    }
  } else if (orderType === 'STP') {
    // Stop orders: Fill if gap crosses stop price
    if (direction === 'long') {
      // Long stop: Fill if gap down crosses stop
      if (gap < 0 && currentOpen <= limitPrice) {
        filled = true;
        fillPrice = currentOpen; // Fill at gap open (slippage already in gap)
      }
    } else {
      // Short stop: Fill if gap up crosses stop
      if (gap > 0 && currentOpen >= limitPrice) {
        filled = true;
        fillPrice = currentOpen;
      }
    }
  }
  
  return { filled, fillPrice };
}

module.exports = {
  simulateOrderFill,
  simulateEntryFill,
  simulateExitFill,
  getRegimeAwareSlippage,
  calculateFillProbability,
  isWithinRTH,
  handleGapFill
};

