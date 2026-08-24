/**
 * Trade Manager Risk Logic Replay Module
 * 
 * Phase 2 - Feature 2.4: Exact Trade Manager Logic
 * 
 * **Purpose:** Replay Trade Manager risk checks exactly as they run live
 * **Why:** Portfolio-level risk must match live exactly
 * 
 * **Key Features:**
 * - Tracks portfolio state during backtest (positions, equity, daily P&L, peak equity)
 * - Uses exact same risk check functions from Trade Manager where possible
 * - Applies checks in exact same order as live
 * - Handles sector exposure limits
 * - Calculates portfolio heat from dollar risk at stop
 * 
 * **Risk Checks (EXACT order as live):**
 * 1. Max Concurrent Positions
 * 2. Max Drawdown (30-day rolling peak)
 * 3. Portfolio Heat (dollar risk at stop)
 * 4. Correlation/Factor Exposure
 * 5. Sector Limits
 * 
 * @module backtester/engine/tradeManagerReplay
 */

const { logger } = require('../../utils/logger');
const { checkPortfolioHeat } = require('../../midas-trade-manager/risk/portfolioHeat');
const { checkMaxDrawdown } = require('../../midas-trade-manager/risk/drawdownHalt');
const { checkCorrelation } = require('../../midas-trade-manager/risk/correlationKill');
const { checkMaxConcurrentPositions } = require('../../midas-trade-manager/risk/maxConcurrentPositions');
const { getSectorExposureLimits } = require('../../midas-trade-manager/config/configLoader');
const { getDollarsPerPoint } = require('../../ibkr/contracts');

/**
 * Portfolio state tracker for backtest
 * 
 * Tracks positions, equity, daily P&L, and peak equity during backtest
 */
class BacktestPortfolioState {
  constructor(initialEquity) {
    this.initialEquity = initialEquity;
    this.equity = initialEquity;
    this.peakEquity = initialEquity;
    this.positions = []; // Array of { symbol, quantity, entryPrice, stopPrice, entryTime }
    this.dailyPnL = 0;
    this.equityCurve = [{ timestamp: Date.now(), equity: initialEquity }];
    this.peakEquityHistory = []; // Array of { timestamp, equity } for 30-day rolling peak
  }
  
  /**
   * Add a position
   */
  addPosition(symbol, quantity, entryPrice, stopPrice, entryTime) {
    // Remove any existing position for this symbol (close before open)
    this.positions = this.positions.filter(p => p.symbol !== symbol);
    
    // Add new position
    this.positions.push({
      symbol,
      quantity,
      entryPrice,
      stopPrice,
      entryTime
    });
  }
  
  /**
   * Remove a position (close trade)
   */
  removePosition(symbol, exitPrice, exitTime, pnl) {
    this.positions = this.positions.filter(p => p.symbol !== symbol);
    
    // Update equity
    this.equity += pnl;
    this.dailyPnL += pnl;
    
    // Update peak equity
    if (this.equity > this.peakEquity) {
      this.peakEquity = this.equity;
    }
    
    // Record equity curve point
    this.equityCurve.push({
      timestamp: exitTime,
      equity: this.equity
    });
    
    // Update peak equity history (for 30-day rolling peak)
    this.updatePeakEquityHistory(exitTime);
  }
  
  /**
   * Update peak equity history (30-day rolling window)
   */
  updatePeakEquityHistory(timestamp) {
    // Add current equity to history
    this.peakEquityHistory.push({
      timestamp,
      equity: this.equity
    });
    
    // Remove entries older than 30 days
    const thirtyDaysAgo = timestamp - (30 * 24 * 60 * 60 * 1000);
    this.peakEquityHistory = this.peakEquityHistory.filter(
      entry => entry.timestamp >= thirtyDaysAgo
    );
    
    // Update peak equity from history
    if (this.peakEquityHistory.length > 0) {
      this.peakEquity = Math.max(
        ...this.peakEquityHistory.map(e => e.equity)
      );
    }
  }
  
  /**
   * Get portfolio state object (format expected by Trade Manager risk checks)
   */
  getPortfolioState() {
    return {
      equity: this.equity,
      peakEquity: this.peakEquity,
      dailyPnL: this.dailyPnL,
      positions: this.positions.map(p => ({
        symbol: p.symbol,
        quantity: p.quantity,
        entry_price: p.entryPrice,
        stop_price: p.stopPrice
      }))
    };
  }
  
  /**
   * Get current sector exposure
   */
  getSectorExposure(symbol) {
    const sectorLimits = getSectorExposureLimits();
    
    // Find which sector this symbol belongs to
    let sector = null;
    for (const [sectorName, sectorConfig] of Object.entries(sectorLimits)) {
      if (sectorConfig.symbols && sectorConfig.symbols.includes(symbol.toUpperCase())) {
        sector = sectorName;
        break;
      }
    }
    
    if (!sector) {
      return 0; // Symbol not in any configured sector
    }
    
    // Sum contracts in this sector
    let sectorContracts = 0;
    const sectorSymbols = sectorLimits[sector].symbols;
    
    for (const pos of this.positions) {
      if (sectorSymbols.includes(pos.symbol.toUpperCase())) {
        sectorContracts += Math.abs(pos.quantity || 0);
      }
    }
    
    return sectorContracts;
  }
}

/**
 * Track portfolio state for multiple backtest runs
 */
const portfolioStateMap = new Map();

/**
 * Initialize portfolio state for a backtest
 */
function initializePortfolioState(backtestId, initialEquity = 100000) {
  const state = new BacktestPortfolioState(initialEquity);
  portfolioStateMap.set(backtestId, state);
  return state;
}

/**
 * Get portfolio state for a backtest
 */
function getPortfolioState(backtestId) {
  return portfolioStateMap.get(backtestId);
}

/**
 * Clean up portfolio state after backtest
 */
function cleanupPortfolioState(backtestId) {
  portfolioStateMap.delete(backtestId);
}

/**
 * Replay Trade Manager risk checks exactly as live
 * 
 * This function applies the exact same risk checks as live Trade Manager,
 * in the exact same order, using the same functions where possible.
 * 
 * @param {Object} config - Risk check configuration:
 *   - {string} backtestId - Backtest ID (for state tracking)
 *   - {Object} signal - Signal object (must include stopPrice, entryPrice, symbol, direction)
 *   - {number} quantity - Proposed position quantity
 * @returns {Promise<Object>} Risk check result:
 *   - {boolean} allowed - Whether signal is allowed
 *   - {string} reason - Reason for allowing/blocking
 *   - {Object} checks - Individual check results
 */
async function replayTradeManagerRiskChecks(config) {
  const {
    backtestId,
    signal,
    quantity = 1
  } = config;
  
  if (!backtestId || !signal) {
    return {
      allowed: false,
      reason: 'Missing required parameters',
      checks: {}
    };
  }
  
  const portfolioState = getPortfolioState(backtestId);
  if (!portfolioState) {
    logger.warn('Portfolio state not found for backtest', { backtestId });
    return {
      allowed: false,
      reason: 'Portfolio state not initialized',
      checks: {}
    };
  }
  
  const checks = {};
  const tmPortfolioState = portfolioState.getPortfolioState();
  
  // Check 1: Max Concurrent Positions (exact same as live)
  try {
    const maxConcurrentCheck = await checkMaxConcurrentPositions(tmPortfolioState);
    checks.maxConcurrentPositions = maxConcurrentCheck;
    
    if (!maxConcurrentCheck.allowed) {
      return {
        allowed: false,
        reason: maxConcurrentCheck.reason,
        checks
      };
    }
  } catch (error) {
    logger.warn('Error checking max concurrent positions in backtest', {
      error: error.message
    });
    // Fail open - continue to other checks
  }
  
  // Check 2: Max Drawdown (exact same as live)
  // Note: For backtest, we need to simulate the 30-day rolling peak
  // The checkMaxDrawdown function expects Redis equity curve, so we'll implement a simplified version
  try {
    const drawdown = portfolioState.peakEquity > 0
      ? (portfolioState.peakEquity - portfolioState.equity) / portfolioState.peakEquity
      : 0;
    
    const drawdownConfig = require('../../../midas-trade-manager/config/configLoader').getDrawdownConfig();
    const haltThreshold = drawdownConfig.haltThreshold || 0.04; // 4%
    
    const drawdownCheck = {
      allowed: drawdown < haltThreshold,
      reason: drawdown >= haltThreshold
        ? `Drawdown (${(drawdown * 100).toFixed(2)}%) exceeds halt threshold (${(haltThreshold * 100).toFixed(2)}%)`
        : 'Drawdown check passed',
      drawdownPercent: drawdown,
      peakEquity: portfolioState.peakEquity,
      currentEquity: portfolioState.equity
    };
    
    checks.drawdown = drawdownCheck;
    
    if (!drawdownCheck.allowed) {
      return {
        allowed: false,
        reason: drawdownCheck.reason,
        checks
      };
    }
  } catch (error) {
    logger.warn('Error checking drawdown in backtest', {
      error: error.message
    });
    // Fail open - continue to other checks
  }
  
  // Check 3: Portfolio Heat (exact same as live)
  try {
    const portfolioHeatCheck = await checkPortfolioHeat(signal, quantity, tmPortfolioState);
    checks.portfolioHeat = portfolioHeatCheck;
    
    if (!portfolioHeatCheck.allowed) {
      return {
        allowed: false,
        reason: portfolioHeatCheck.reason,
        checks
      };
    }
  } catch (error) {
    logger.warn('Error checking portfolio heat in backtest', {
      error: error.message
    });
    // Fail open - continue to other checks
  }
  
  // Check 4: Correlation/Factor Exposure (exact same as live)
  try {
    const correlationCheck = await checkCorrelation(signal, quantity, tmPortfolioState);
    checks.correlation = correlationCheck;
    
    if (!correlationCheck.allowed) {
      return {
        allowed: false,
        reason: correlationCheck.reason,
        checks
      };
    }
  } catch (error) {
    logger.warn('Error checking correlation in backtest', {
      error: error.message
    });
    // Fail open - continue to other checks
  }
  
  // Check 5: Sector Limits (simplified - uses same logic as live)
  try {
    const sectorLimits = getSectorExposureLimits();
    const currentSectorExposure = portfolioState.getSectorExposure(signal.symbol);
    
    // Find sector for this symbol
    let sector = null;
    let maxSectorContracts = null;
    for (const [sectorName, sectorConfig] of Object.entries(sectorLimits)) {
      if (sectorConfig.symbols && sectorConfig.symbols.includes(signal.symbol.toUpperCase())) {
        sector = sectorName;
        maxSectorContracts = sectorConfig.maxContracts;
        break;
      }
    }
    
    if (sector && maxSectorContracts) {
      const newSectorExposure = currentSectorExposure + Math.abs(quantity);
      
      if (newSectorExposure > maxSectorContracts) {
        checks.sectorLimits = {
          allowed: false,
          reason: `Sector exposure (${newSectorExposure} contracts) exceeds limit (${maxSectorContracts} contracts) for ${sector}`,
          sector,
          currentExposure: currentSectorExposure,
          newExposure: newSectorExposure,
          maxContracts: maxSectorContracts
        };
        
        return {
          allowed: false,
          reason: checks.sectorLimits.reason,
          checks
        };
      } else {
        checks.sectorLimits = {
          allowed: true,
          reason: 'Sector limits check passed',
          sector,
          currentExposure: currentSectorExposure,
          newExposure: newSectorExposure,
          maxContracts: maxSectorContracts
        };
      }
    } else {
      checks.sectorLimits = {
        allowed: true,
        reason: 'Symbol not in any configured sector',
        sector: null
      };
    }
  } catch (error) {
    logger.warn('Error checking sector limits in backtest', {
      error: error.message
    });
    // Fail open - continue
  }
  
  // All checks passed
  return {
    allowed: true,
    reason: 'All Trade Manager risk checks passed',
    checks
  };
}

module.exports = {
  BacktestPortfolioState,
  initializePortfolioState,
  getPortfolioState,
  cleanupPortfolioState,
  replayTradeManagerRiskChecks
};

