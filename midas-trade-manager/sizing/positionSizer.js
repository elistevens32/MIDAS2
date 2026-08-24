/**
 * Position Sizer
 * Phase 3.1: Position Sizing & Pyramiding
 * 
 * Dynamic fractional Kelly sizing with volatility scaling and sector exposure limits.
 * 
 * ⚠️ MANDATORY: Dynamic fractional Kelly sizing
 * Fixed % risk per trade is amateur hour. Pros use Kelly criterion with volatility scaling.
 * 
 * Calculates position size based on:
 * - Rolling 60-day win rate & payoff ratio (from positions table)
 * - Fractional Kelly (0.15-0.35 of full Kelly)
 * - Volatility scaling (from Phase 2)
 * - Sector exposure limits
 * - Max contracts per symbol
 */

const { logger } = require('../../utils/logger');
const pool = require('../../config/dbConfig');
const { getDollarsPerPoint } = require('../../ibkr/contracts');
const { getPositionSizingConfig, getSectorExposureLimits } = require('../config/configLoader');
const { getLiveEquity, getPositions } = require('../../ibkr/monitoring');
const { enforceWarmupRule } = require('./warmupEnforcement');

/**
 * Get strategy performance metrics for Kelly calculation
 * Queries positions table for rolling 60-day win rate, avg win, avg loss
 * 
 * @param {string} strategyId - Strategy ID
 * @param {number} lookbackDays - Number of days to look back (default: 60)
 * @returns {Promise<Object>} { winRate, avgWin, avgLoss, totalTrades }
 */
async function getStrategyPerformance(strategyId, lookbackDays = 60) {
  try {
    const lookbackDate = new Date();
    lookbackDate.setDate(lookbackDate.getDate() - lookbackDays);
    
    // Query closed positions for this strategy in the lookback period
    const result = await pool.query(
      `SELECT 
        COUNT(*) as total_trades,
        COUNT(CASE WHEN realized_pnl > 0 THEN 1 END) as winning_trades,
        AVG(CASE WHEN realized_pnl > 0 THEN realized_pnl END) as avg_win,
        AVG(CASE WHEN realized_pnl < 0 THEN ABS(realized_pnl) END) as avg_loss
      FROM positions
      WHERE strategy_id = $1
        AND status = 'CLOSED'
        AND closed_at >= $2
        AND realized_pnl IS NOT NULL`,
      [strategyId, lookbackDate]
    );

    if (result.rows.length === 0 || !result.rows[0]) {
      logger.debug('No strategy performance data found', {
        strategyId,
        lookbackDays
      });
      return {
        winRate: null,
        avgWin: null,
        avgLoss: null,
        totalTrades: 0
      };
    }

    const row = result.rows[0];
    const totalTrades = parseInt(row.total_trades, 10) || 0;
    const winningTrades = parseInt(row.winning_trades, 10) || 0;
    const avgWin = parseFloat(row.avg_win) || null;
    const avgLoss = parseFloat(row.avg_loss) || null;
    
    // Calculate win rate
    const winRate = totalTrades > 0 ? winningTrades / totalTrades : null;

    return {
      winRate,
      avgWin,
      avgLoss,
      totalTrades
    };
  } catch (error) {
    logger.error('Error getting strategy performance', {
      strategyId,
      lookbackDays,
      error: error.message,
      stack: error.stack
    });
    
    // Return null values on error - will use fallback sizing
    return {
      winRate: null,
      avgWin: null,
      avgLoss: null,
      totalTrades: 0
    };
  }
}

/**
 * Calculate fractional Kelly fraction
 * 
 * @param {number} winRate - Win rate (0-1)
 * @param {number} avgWin - Average winning trade amount
 * @param {number} avgLoss - Average losing trade amount
 * @param {Object} config - Position sizing config
 * @returns {number} Fractional Kelly fraction (0.15-0.35)
 */
function calculateFractionalKelly(winRate, avgWin, avgLoss, config) {
  try {
    // Validate inputs
    if (!winRate || winRate <= 0 || winRate >= 1) {
      logger.debug('Invalid win rate for Kelly calculation', { winRate });
      return config.kelly.fractionMin; // Use minimum fraction
    }

    if (!avgWin || !avgLoss || avgWin <= 0 || avgLoss <= 0) {
      logger.debug('Invalid avg win/loss for Kelly calculation', { avgWin, avgLoss });
      return config.kelly.fractionMin; // Use minimum fraction
    }

    // Calculate payoff ratio
    const payoffRatio = avgWin / avgLoss;

    // Kelly formula: f = (p * b - (1 - p)) / b
    // where p = win rate, b = payoff ratio
    const rawKelly = (winRate * payoffRatio - (1 - winRate)) / payoffRatio;

    // Apply Kelly multiplier and clamp to limits
    // If raw Kelly is negative, use minimum fraction
    const kellyFraction = rawKelly > 0
      ? Math.max(
          config.kelly.fractionMin,
          Math.min(config.kelly.fractionMax, rawKelly * config.kelly.multiplier)
        )
      : config.kelly.fractionMin;

    return kellyFraction;
  } catch (error) {
    logger.error('Error calculating fractional Kelly', {
      winRate,
      avgWin,
      avgLoss,
      error: error.message
    });
    return config.kelly.fractionMin; // Fallback to minimum
  }
}

/**
 * Get volatility multiplier for position sizing
 * Stubs to 1.0 if Phase 2 volatility scaling not yet implemented
 * 
 * @param {Object} signal - Signal object
 * @param {Object} portfolioState - Portfolio state (optional)
 * @returns {Promise<number>} Volatility multiplier (default: 1.0)
 */
async function getVolatilityMultiplier(signal, portfolioState = null) {
  try {
    // TODO: Phase 2 - Integrate with volatilityScaling.js when available
    // For now, return 1.0 (no volatility adjustment)
    // This will be replaced with actual volatility scaling calculation
    
    // Check if volatility scaling module exists
    let volatilityScaling;
    try {
      volatilityScaling = require('../risk/volatilityScaling');
    } catch (error) {
      // Module doesn't exist yet - return default multiplier
      logger.debug('Volatility scaling module not available, using default multiplier', {
        symbol: signal.symbol
      });
      return 1.0;
    }

    // If module exists, use it
    if (volatilityScaling && typeof volatilityScaling.scaleByVolatility === 'function') {
      const result = await volatilityScaling.scaleByVolatility(signal, portfolioState);
      return result.volatilityMultiplier || 1.0;
    }

    return 1.0;
  } catch (error) {
    logger.warn('Error getting volatility multiplier, using default', {
      symbol: signal.symbol,
      error: error.message
    });
    return 1.0;
  }
}

/**
 * Get current sector exposure for a symbol
 * 
 * @param {string} symbol - Trading symbol
 * @returns {Promise<number>} Current contracts in this sector
 */
async function getCurrentSectorExposure(symbol) {
  try {
    // Get sector limits config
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
      // Symbol not in any configured sector - return 0
      return 0;
    }

    // Get current positions from IBKR monitoring
    const positions = getPositions();
    
    // Sum contracts in this sector
    let sectorContracts = 0;
    const sectorSymbols = sectorLimits[sector].symbols;
    
    for (const pos of positions || []) {
      // IBKR positions have structure: { contract: { symbol }, position, ... }
      const posSymbol = pos.contract?.symbol?.toUpperCase() || pos.symbol?.toUpperCase();
      if (posSymbol && sectorSymbols.includes(posSymbol)) {
        sectorContracts += Math.abs(pos.position || 0);
      }
    }

    return sectorContracts;
  } catch (error) {
    logger.error('Error getting current sector exposure', {
      symbol,
      error: error.message
    });
    return 0; // Return 0 on error to allow position sizing
  }
}

/**
 * Get current position size for a symbol
 * 
 * @param {string} symbol - Trading symbol
 * @returns {number} Current position quantity (absolute value)
 */
function getCurrentPositionSize(symbol) {
  try {
    const positions = getPositions();
    // IBKR positions have structure: { contract: { symbol }, position, ... }
    const position = positions?.find(p => {
      const posSymbol = p.contract?.symbol?.toUpperCase() || p.symbol?.toUpperCase();
      return posSymbol === symbol.toUpperCase();
    });
    return Math.abs(position?.position || 0);
  } catch (error) {
    logger.warn('Error getting current position size', {
      symbol,
      error: error.message
    });
    return 0;
  }
}

/**
 * Calculate position size using fractional Kelly sizing
 * 
 * @param {Object} signal - Signal object: { strategyId, symbol, direction, stopPrice, entryPrice, ... }
 * @param {Object} portfolioState - Portfolio state: { equity, positions, dailyPnL, peakEquity } (optional)
 * @param {Object} riskRules - Risk rules result from Phase 2 checks (optional)
 * @returns {Promise<Object>} { quantity, riskDollars, stopDistance, kellyFraction }
 */
async function calculatePositionSize(signal, portfolioState = null, riskRules = null) {
  try {
    // Load configuration
    const config = getPositionSizingConfig();
    
    // Get equity (from portfolioState or live from IBKR)
    let equity;
    if (portfolioState && portfolioState.equity) {
      equity = portfolioState.equity;
    } else {
      equity = getLiveEquity();
    }

    if (!equity || equity <= 0) {
      throw new Error(`Invalid equity: ${equity}. Cannot calculate position size.`);
    }

    // ⚠️ TIER-1 FIX #3: Validate signal includes stopPrice
    if (!signal.stopPrice && !signal.stopTicks && !signal.stopDistanceTicks) {
      throw new Error('Signal missing stopPrice or stopDistanceTicks - cannot compute position size');
    }

    // Calculate stop distance
    let stopDistance;
    if (signal.stopPrice && signal.entryPrice) {
      stopDistance = Math.abs(signal.entryPrice - signal.stopPrice);
    } else if (signal.stopPrice && !signal.entryPrice) {
      // If we have stopPrice but no entryPrice, we need entryPrice for accurate sizing
      // Use a conservative estimate or throw error
      logger.warn('Signal has stopPrice but missing entryPrice - using stopPrice as distance estimate', {
        symbol: signal.symbol,
        stopPrice: signal.stopPrice
      });
      // This is not ideal - signal should include entryPrice
      // For now, we'll use a fallback: assume entryPrice is current market price
      // This is a limitation that should be fixed in Signal Generator
      throw new Error('Signal missing entryPrice - cannot calculate accurate stop distance');
    } else if (signal.stopTicks || signal.stopDistanceTicks) {
      // Calculate from ticks
      const ticks = signal.stopTicks || signal.stopDistanceTicks;
      // Get tick size (simplified - may need to enhance)
      const tickSize = getTickSize(signal.symbol);
      stopDistance = ticks * tickSize;
    } else {
      throw new Error('Signal missing stopPrice or stopDistanceTicks');
    }

    if (stopDistance <= 0) {
      throw new Error(`Invalid stop distance: ${stopDistance}. Stop distance must be positive.`);
    }

    // Get dollars per point
    const dollarsPerPoint = getDollarsPerPoint(signal.symbol);
    if (!dollarsPerPoint || dollarsPerPoint <= 0) {
      throw new Error(`Invalid dollars per point for symbol ${signal.symbol}: ${dollarsPerPoint}`);
    }

    // Get strategy performance metrics for Kelly calculation
    const performance = await getStrategyPerformance(
      signal.strategyId,
      config.kelly.winRateLookbackDays
    );

    // Calculate fractional Kelly
    let kellyFraction;
    if (performance.winRate && performance.avgWin && performance.avgLoss && performance.totalTrades >= 10) {
      // Use Kelly calculation if we have sufficient data (at least 10 trades)
      kellyFraction = calculateFractionalKelly(
        performance.winRate,
        performance.avgWin,
        performance.avgLoss,
        config
      );
      
      logger.debug('Using Kelly-based position sizing', {
        strategyId: signal.strategyId,
        winRate: performance.winRate,
        avgWin: performance.avgWin,
        avgLoss: performance.avgLoss,
        totalTrades: performance.totalTrades,
        kellyFraction
      });
    } else {
      // Fallback to base risk per trade if insufficient data
      kellyFraction = config.baseRisk.maxRiskPerTrade;
      
      logger.debug('Using fallback base risk per trade (insufficient performance data)', {
        strategyId: signal.strategyId,
        totalTrades: performance.totalTrades,
        kellyFraction
      });
    }

    // Get volatility multiplier
    const volatilityMultiplier = await getVolatilityMultiplier(signal, portfolioState);
    
    // Apply volatility scaling to Kelly fraction
    let adjustedKelly = kellyFraction * volatilityMultiplier;
    
    // ⚠️ MANDATORY: Feature 5.6 - 63-Day Warm-up Rule Enforcement
    // Enforce 10% max Kelly during warm-up period (NO EXCEPTIONS)
    // This check happens AFTER volatility scaling but BEFORE position size calculation
    // Look up deployment ID from strategy ID if not provided in signal
    let deploymentId = signal.deploymentId;
    if (!deploymentId && signal.strategyId) {
      try {
        const deploymentResult = await pool.query(
          `SELECT id FROM strategy_deployments 
           WHERE strategy_id = $1 AND active = true 
           ORDER BY deployed_at DESC 
           LIMIT 1`,
          [signal.strategyId]
        );
        
        if (deploymentResult.rows.length > 0) {
          deploymentId = deploymentResult.rows[0].id;
        }
      } catch (error) {
        logger.warn('Error looking up deployment ID for warm-up check', {
          strategyId: signal.strategyId,
          error: error.message
        });
      }
    }
    
    if (deploymentId) {
      const warmupEnforcement = await enforceWarmupRule(deploymentId, adjustedKelly);
      adjustedKelly = warmupEnforcement.kellyFraction;
      
      if (warmupEnforcement.wasCapped) {
        logger.info('Kelly fraction capped due to warm-up period', {
          deploymentId: deploymentId,
          strategyId: signal.strategyId,
          originalKelly: kellyFraction * volatilityMultiplier,
          cappedKelly: adjustedKelly,
          daysRemaining: warmupEnforcement.warmupStatus.daysRemaining,
          reason: warmupEnforcement.reason
        });
      }
    }

    // Calculate base position size: (equity * adjustedKelly) / (stopDistance * dollarsPerPoint)
    const riskDollars = equity * adjustedKelly;
    let quantity = Math.floor(riskDollars / (stopDistance * dollarsPerPoint));

    // Apply sector exposure limits
    if (config.volatilityAdjustment?.enabled !== false) {
      const currentSectorExposure = await getCurrentSectorExposure(signal.symbol);
      const sectorLimits = getSectorExposureLimits();
      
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
        const remainingSectorCapacity = maxSectorContracts - currentSectorExposure;
        if (remainingSectorCapacity < quantity) {
          quantity = Math.max(0, remainingSectorCapacity);
          logger.debug('Position size reduced due to sector exposure limit', {
            symbol: signal.symbol,
            sector,
            currentSectorExposure,
            maxSectorContracts,
            requestedQuantity: Math.floor(riskDollars / (stopDistance * dollarsPerPoint)),
            adjustedQuantity: quantity
          });
        }
      }
    }

    // Apply max contracts per symbol limit
    const currentPositionSize = getCurrentPositionSize(signal.symbol);
    const maxContractsPerSymbol = config.maxContractsPerSymbol || 50;
    
    // Calculate new total position size
    const direction = signal.direction === 'long' ? 1 : -1;
    const newTotalPosition = currentPositionSize + (direction * quantity);
    
    if (Math.abs(newTotalPosition) > maxContractsPerSymbol) {
      const maxAllowedQuantity = maxContractsPerSymbol - currentPositionSize;
      quantity = Math.max(0, Math.abs(maxAllowedQuantity));
      
      logger.debug('Position size reduced due to max contracts per symbol limit', {
        symbol: signal.symbol,
        currentPositionSize,
        maxContractsPerSymbol,
        requestedQuantity: Math.floor(riskDollars / (stopDistance * dollarsPerPoint)),
        adjustedQuantity: quantity
      });
    }

    // Ensure minimum 1 contract (if quantity > 0)
    if (quantity > 0 && quantity < 1) {
      quantity = 1;
    }

    // Ensure quantity is non-negative integer
    quantity = Math.max(0, Math.floor(quantity));

    return {
      quantity,
      riskDollars: riskDollars,
      stopDistance,
      kellyFraction: adjustedKelly,
      performance: {
        winRate: performance.winRate,
        avgWin: performance.avgWin,
        avgLoss: performance.avgLoss,
        totalTrades: performance.totalTrades,
        usedKelly: performance.totalTrades >= 10
      },
      volatilityMultiplier
    };
  } catch (error) {
    logger.error('Error calculating position size', {
      signal: {
        strategyId: signal?.strategyId,
        symbol: signal?.symbol,
        direction: signal?.direction
      },
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Helper function to get tick size for a symbol
 * Used when calculating stop distance from ticks
 * 
 * @param {string} symbol - Trading symbol
 * @returns {number} Tick size in price points
 */
function getTickSize(symbol) {
  // Common tick sizes for futures
  const tickSizes = {
    'ES': 0.25,   // E-mini S&P 500: 0.25 points
    'NQ': 0.25,   // E-mini Nasdaq: 0.25 points
    'YM': 1.0,    // E-mini Dow: 1.0 points
    'RTY': 0.10,  // E-mini Russell 2000: 0.10 points
    'MES': 0.25,  // Micro E-mini S&P 500: 0.25 points
    'MNQ': 0.25,  // Micro E-mini Nasdaq: 0.25 points
    'MYM': 1.0,   // Micro E-mini Dow: 1.0 points
    'M2K': 0.10   // Micro E-mini Russell 2000: 0.10 points
  };
  
  return tickSizes[symbol.toUpperCase()] || 0.25; // Default to 0.25
}

module.exports = {
  calculatePositionSize,
  getStrategyPerformance,
  calculateFractionalKelly,
  getVolatilityMultiplier,
  getCurrentSectorExposure,
  getCurrentPositionSize,
  getTickSize
};

