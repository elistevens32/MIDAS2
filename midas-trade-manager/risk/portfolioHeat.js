/**
 * Portfolio Heat Check
 * Phase 2.1: Global Risk Rules Implementation
 * 
 * ⚠️ CRITICAL FIX: Uses dollar risk at stop (not notional value)
 * For futures, notional value is meaningless (ES and 6J have wildly different notional).
 * Dollar risk at stop is the only heat metric that actually matters.
 * 
 * ⚠️ TIER-1 FIX #3: Signal MUST include stopPrice or stopDistanceTicks
 * Trade Manager cannot compute true dollar risk without stopPrice → portfolio heat check is fake
 */

const { logger } = require('../../utils/logger');
const { getDollarsPerPoint } = require('../../ibkr/contracts');
const { getLiveEquity, getTodayPnL } = require('../../ibkr/monitoring');
const { getPortfolioHeatConfig } = require('../config/configLoader');
const pool = require('../../config/dbConfig');

/**
 * Calculate dollar risk for a position
 * @param {Object} position - Position object with entry_price, stop_price, quantity, symbol
 * @returns {number} Dollar risk at stop
 */
function calculatePositionDollarRisk(position) {
  try {
    const { symbol, entry_price, stop_price, quantity } = position;
    
    if (!symbol || !entry_price || !stop_price || !quantity) {
      logger.warn('Position missing required fields for dollar risk calculation', {
        symbol,
        hasEntryPrice: !!entry_price,
        hasStopPrice: !!stop_price,
        hasQuantity: !!quantity
      });
      return 0;
    }

    // Calculate stop distance
    const stopDistance = Math.abs(entry_price - stop_price);
    
    // Get dollars per point for symbol
    const dollarsPerPoint = getDollarsPerPoint(symbol);
    
    // Dollar risk = position size × stop distance × $ per point
    const dollarRisk = Math.abs(quantity) * stopDistance * dollarsPerPoint;
    
    return dollarRisk;
  } catch (error) {
    logger.error('Error calculating position dollar risk', {
      position,
      error: error.message
    });
    return 0;
  }
}

/**
 * Calculate dollar risk for a new signal
 * @param {Object} signal - Signal object with stopPrice, entryPrice, symbol, quantity
 * @param {number} quantity - Proposed position quantity
 * @returns {number} Dollar risk at stop for new position
 */
function calculateSignalDollarRisk(signal, quantity) {
  try {
    // ⚠️ TIER-1 FIX #3: Validate signal includes stopPrice or stopDistanceTicks
    if (!signal.stopPrice && !signal.stopDistanceTicks && !signal.stopTicks) {
      throw new Error('Signal missing stopPrice or stopDistanceTicks - cannot compute dollar risk');
    }

    const { symbol, stopPrice, entryPrice, stopTicks, stopDistanceTicks } = signal;
    
    if (!symbol) {
      throw new Error('Signal missing symbol');
    }

    // Calculate stop distance
    let stopDistance;
    
    if (stopPrice && entryPrice) {
      // Preferred: Use absolute stopPrice and entryPrice
      stopDistance = Math.abs(entryPrice - stopPrice);
    } else if (stopPrice && !entryPrice) {
      // If stopPrice is provided but entryPrice is not, we need entryPrice to calculate distance
      // This is a limitation - signal should include entryPrice for accurate risk calculation
      logger.warn('Signal has stopPrice but missing entryPrice - cannot calculate exact stop distance', {
        symbol,
        stopPrice
      });
      throw new Error('Signal missing entryPrice - cannot calculate stop distance from stopPrice');
    } else if (stopTicks || stopDistanceTicks) {
      // Alternative: Calculate stop distance from ticks
      const ticks = stopTicks || stopDistanceTicks;
      const tickSize = getTickSize(symbol);
      stopDistance = ticks * tickSize;
    } else {
      throw new Error('Signal missing stopPrice or stopDistanceTicks');
    }

    // Get dollars per point for symbol
    const dollarsPerPoint = getDollarsPerPoint(symbol);
    
    // Dollar risk = quantity × stop distance × $ per point
    const dollarRisk = Math.abs(quantity) * stopDistance * dollarsPerPoint;
    
    return dollarRisk;
  } catch (error) {
    logger.error('Error calculating signal dollar risk', {
      signal,
      quantity,
      error: error.message
    });
    throw error;
  }
}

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
 * Get current open positions from database
 * @returns {Promise<Array>} Array of position objects
 */
async function getOpenPositions() {
  try {
    const query = `
      SELECT 
        id,
        strategy_id,
        symbol,
        direction,
        quantity,
        entry_price,
        stop_price,
        target_price,
        status,
        opened_at
      FROM positions
      WHERE status = 'OPEN'
      ORDER BY opened_at DESC
    `;
    
    const result = await pool.query(query);
    return result.rows || [];
  } catch (error) {
    logger.error('Error getting open positions from database', {
      error: error.message
    });
    return [];
  }
}

/**
 * Calculate current portfolio heat
 * @param {Array} positions - Array of open positions
 * @param {number} equity - Current account equity
 * @returns {Object} Portfolio heat metrics
 */
function calculatePortfolioHeat(positions, equity) {
  try {
    if (!equity || equity <= 0) {
      logger.warn('Invalid equity for portfolio heat calculation', { equity });
      return {
        totalDollarRisk: 0,
        portfolioHeat: 0,
        positions: []
      };
    }

    let totalDollarRisk = 0;
    const positionRisks = [];

    for (const position of positions) {
      const dollarRisk = calculatePositionDollarRisk(position);
      totalDollarRisk += dollarRisk;
      
      positionRisks.push({
        symbol: position.symbol,
        quantity: position.quantity,
        dollarRisk
      });
    }

    // Portfolio heat = total dollar risk / equity
    const portfolioHeat = totalDollarRisk / equity;

    return {
      totalDollarRisk,
      portfolioHeat,
      positions: positionRisks
    };
  } catch (error) {
    logger.error('Error calculating portfolio heat', {
      error: error.message,
      positionsCount: positions?.length
    });
    return {
      totalDollarRisk: 0,
      portfolioHeat: 0,
      positions: []
    };
  }
}

/**
 * Check portfolio heat for a new signal
 * 
 * ⚠️ CRITICAL FIX: Uses dollar risk at stop (not notional value)
 * 
 * @param {Object} signal - Signal object (must include stopPrice or stopDistanceTicks)
 * @param {number} quantity - Proposed position quantity
 * @param {Object} [portfolioState] - Optional portfolio state (if not provided, will fetch)
 * @returns {Promise<Object>} Risk check result
 */
async function checkPortfolioHeat(signal, quantity, portfolioState = null) {
  try {
    // ⚠️ TIER-1 FIX #3: Validate signal includes stopPrice or stopDistanceTicks
    if (!signal.stopPrice && !signal.stopDistanceTicks && !signal.stopTicks) {
      return {
        allowed: false,
        reason: 'Signal missing stopPrice or stopDistanceTicks - cannot compute dollar risk (TIER-1 FIX #3)',
        action: 'BLOCK',
        dollarRisk: 0,
        portfolioHeat: 0
      };
    }

    // Get configuration
    const config = getPortfolioHeatConfig();
    const softHaltThreshold = config.softHaltThreshold || 0.02; // 2%
    const hardHaltThreshold = config.hardHaltThreshold || 0.04; // 4%

    // Get portfolio state (equity, positions, daily P&L)
    let equity, dailyPnL, positions;
    
    if (portfolioState) {
      equity = portfolioState.equity;
      dailyPnL = portfolioState.dailyPnL;
      positions = portfolioState.positions || [];
    } else {
      // Fetch from IBKR and database
      equity = getLiveEquity();
      dailyPnL = getTodayPnL();
      positions = await getOpenPositions();
    }

    if (!equity || equity <= 0) {
      logger.warn('Invalid equity for portfolio heat check', { equity });
      return {
        allowed: false,
        reason: 'Invalid account equity - cannot perform portfolio heat check',
        action: 'BLOCK',
        dollarRisk: 0,
        portfolioHeat: 0
      };
    }

    // Calculate current portfolio heat
    const currentHeat = calculatePortfolioHeat(positions, equity);
    
    // Calculate dollar risk for new signal
    let newPositionDollarRisk;
    try {
      newPositionDollarRisk = calculateSignalDollarRisk(signal, quantity);
    } catch (error) {
      return {
        allowed: false,
        reason: `Error calculating signal dollar risk: ${error.message}`,
        action: 'BLOCK',
        dollarRisk: 0,
        portfolioHeat: currentHeat.portfolioHeat
      };
    }

    // Calculate new portfolio heat with new position
    const newTotalDollarRisk = currentHeat.totalDollarRisk + newPositionDollarRisk;
    const newPortfolioHeat = newTotalDollarRisk / equity;

    // Check daily P&L for halt condition
    // Halt everything if: Daily P&L < -2% of equity
    const dailyPnLPercent = dailyPnL / equity;
    if (dailyPnLPercent < -softHaltThreshold) {
      return {
        allowed: false,
        reason: `Daily P&L (${(dailyPnLPercent * 100).toFixed(2)}%) below soft halt threshold (-${(softHaltThreshold * 100).toFixed(2)}%)`,
        action: 'HALT_ALL',
        dollarRisk: newPositionDollarRisk,
        portfolioHeat: newPortfolioHeat,
        currentPortfolioHeat: currentHeat.portfolioHeat,
        dailyPnL,
        dailyPnLPercent
      };
    }

    // Check hard halt threshold (4%)
    if (newPortfolioHeat > hardHaltThreshold) {
      return {
        allowed: false,
        reason: `Portfolio heat (${(newPortfolioHeat * 100).toFixed(2)}%) exceeds hard halt threshold (${(hardHaltThreshold * 100).toFixed(2)}%)`,
        action: 'HALT_ALL',
        dollarRisk: newPositionDollarRisk,
        portfolioHeat: newPortfolioHeat,
        currentPortfolioHeat: currentHeat.portfolioHeat
      };
    }

    // Check soft halt threshold (2%)
    if (newPortfolioHeat > softHaltThreshold) {
      return {
        allowed: true,
        reason: `Portfolio heat (${(newPortfolioHeat * 100).toFixed(2)}%) exceeds soft halt threshold (${(softHaltThreshold * 100).toFixed(2)}%) - position size should be reduced by 50%`,
        action: 'REDUCE_SIZE',
        dollarRisk: newPositionDollarRisk,
        portfolioHeat: newPortfolioHeat,
        currentPortfolioHeat: currentHeat.portfolioHeat,
        suggestedQuantity: Math.floor(quantity * 0.5) // Suggest 50% reduction
      };
    }

    // All checks passed
    return {
      allowed: true,
      reason: `Portfolio heat (${(newPortfolioHeat * 100).toFixed(2)}%) within limits`,
      action: 'ALLOW',
      dollarRisk: newPositionDollarRisk,
      portfolioHeat: newPortfolioHeat,
      currentPortfolioHeat: currentHeat.portfolioHeat
    };

  } catch (error) {
    logger.error('Error checking portfolio heat', {
      signal,
      quantity,
      error: error.message,
      stack: error.stack
    });
    
    // Fail-safe: block on error
    return {
      allowed: false,
      reason: `Error checking portfolio heat: ${error.message}`,
      action: 'BLOCK',
      dollarRisk: 0,
      portfolioHeat: 0
    };
  }
}

module.exports = {
  checkPortfolioHeat,
  calculatePortfolioHeat,
  calculatePositionDollarRisk,
  calculateSignalDollarRisk,
  getOpenPositions,
  getTickSize
};

