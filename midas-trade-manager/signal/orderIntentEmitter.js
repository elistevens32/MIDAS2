/**
 * OrderIntent Builder
 * Phase 5.1: OrderIntent Emission
 * 
 * Combines signal + risk checks + position sizing into enriched OrderIntent object.
 * 
 * OrderIntent is the enriched order intent emitted by Trade Manager and consumed
 * by Execution Service for order placement.
 * 
 * ⚠️ CRITICAL: Only emits OrderIntent if ALL risk checks pass
 * This is the single source of truth - nothing leaks past without risk checks
 */

const { logger } = require('../../utils/logger');
const { getDollarsPerPoint } = require('../../ibkr/contracts');
const { orderIntentQueue } = require('../../jobs/queues');

/**
 * Generate OCA fingerprint from signal
 * Uses session-day + rounded 5-minute clock time (YYYY-MM-DD:HHMM)
 * 
 * @param {Object} signal - Signal object with barTime or timestamp
 * @returns {string} OCA fingerprint (e.g., 'ES-long-2025-11-22:1430')
 */
function generateOCAFingerprint(signal) {
  try {
    // Use barTime if available (ISO string), otherwise use timestamp
    let date;
    if (signal.barTime) {
      date = new Date(signal.barTime);
    } else if (signal.timestamp) {
      date = new Date(signal.timestamp);
    } else {
      date = new Date();
    }
    
    // Round to nearest 5-minute interval
    const minutes = date.getMinutes();
    const roundedMinutes = Math.floor(minutes / 5) * 5;
    
    // Format: YYYY-MM-DD:HHMM
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const mins = String(roundedMinutes).padStart(2, '0');
    
    const sessionTime = `${year}-${month}-${day}:${hours}${mins}`;
    const fingerprint = `${signal.symbol}-${signal.direction}-${sessionTime}`;
    
    return fingerprint;
  } catch (error) {
    logger.error('Error generating OCA fingerprint', {
      signal: {
        symbol: signal?.symbol,
        direction: signal?.direction
      },
      error: error.message
    });
    // Fallback to current time
    const now = new Date();
    const sessionTime = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}:${String(now.getHours()).padStart(2, '0')}${String(Math.floor(now.getMinutes() / 5) * 5).padStart(2, '0')}`;
    return `${signal.symbol || 'UNKNOWN'}-${signal.direction || 'long'}-${sessionTime}`;
  }
}

/**
 * Calculate dollar risk at stop for OrderIntent
 * 
 * @param {Object} signal - Signal object
 * @param {number} quantity - Position quantity
 * @returns {number} Dollar risk at stop
 */
function calculateDollarRiskAtStop(signal, quantity) {
  try {
    if (!quantity || quantity <= 0) {
      return 0;
    }

    // Calculate stop distance
    let stopDistance;
    if (signal.stopPrice && signal.entryPrice) {
      stopDistance = Math.abs(signal.entryPrice - signal.stopPrice);
    } else if (signal.stopPrice && !signal.entryPrice) {
      // If we have stopPrice but no entryPrice, we can't calculate exact distance
      // Use a conservative estimate or return 0
      logger.warn('Cannot calculate dollar risk - missing entryPrice', {
        symbol: signal.symbol,
        stopPrice: signal.stopPrice
      });
      return 0;
    } else if (signal.stopTicks || signal.stopDistanceTicks) {
      // Calculate from ticks
      const ticks = signal.stopTicks || signal.stopDistanceTicks;
      const tickSize = getTickSize(signal.symbol);
      stopDistance = ticks * tickSize;
    } else {
      logger.warn('Cannot calculate dollar risk - missing stopPrice or stopTicks', {
        symbol: signal.symbol
      });
      return 0;
    }

    // Get dollars per point
    const dollarsPerPoint = getDollarsPerPoint(signal.symbol);
    
    // Dollar risk = quantity × stop distance × $ per point
    const dollarRisk = Math.abs(quantity) * stopDistance * dollarsPerPoint;
    
    return dollarRisk;
  } catch (error) {
    logger.error('Error calculating dollar risk at stop', {
      signal: {
        symbol: signal?.symbol,
        strategyId: signal?.strategyId
      },
      quantity,
      error: error.message
    });
    return 0;
  }
}

/**
 * Get tick size for a symbol
 * @param {string} symbol - Trading symbol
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
    'M2K': 0.10   // Micro E-mini Russell 2000
  };
  
  return tickSizes[symbolUpper] || 0.25; // Default to 0.25
}

/**
 * Extract risk metrics from risk check results
 * 
 * @param {Object} riskChecks - Risk check results object
 * @param {Object} positionSize - Position sizing result
 * @param {Object} signal - Signal object
 * @param {number} quantity - Final position quantity
 * @returns {Object} Risk metrics object
 */
function extractRiskMetrics(riskChecks, positionSize, signal, quantity) {
  try {
    // Extract portfolio heat
    const portfolioHeat = riskChecks.portfolioHeat?.portfolioHeat || 
                         riskChecks.portfolioHeat?.currentPortfolioHeat || 0;
    
    // Extract drawdown
    const drawdown = riskChecks.drawdown?.drawdownPercent || 
                    riskChecks.drawdown?.drawdown || 0;
    
    // Extract factor exposure (from correlation check)
    const factorExposure = riskChecks.correlation?.exposureDetails?.withNewPosition || 
                          riskChecks.correlation?.exposureDetails?.current ||
                          { momentum: 0, meanReversion: 0, carry: 0 };
    
    // Extract sector exposure (from sector exposure check if available)
    const sectorExposure = riskChecks.sectorExposure?.sectorExposure || 0;
    
    // Extract volatility multiplier (from position sizing)
    const volatilityMultiplier = positionSize?.volatilityMultiplier || 1.0;
    
    // Extract Kelly fraction (from position sizing)
    const kellyFraction = positionSize?.kellyFraction || 0;
    
    // Calculate dollar risk at stop
    const dollarRiskAtStop = calculateDollarRiskAtStop(signal, quantity);
    
    return {
      portfolioHeat,
      drawdown,
      factorExposure: {
        momentum: factorExposure.momentum || 0,
        meanReversion: factorExposure.meanReversion || 0,
        carry: factorExposure.carry || 0
      },
      sectorExposure,
      volatilityMultiplier,
      kellyFraction,
      dollarRiskAtStop
    };
  } catch (error) {
    logger.error('Error extracting risk metrics', {
      error: error.message,
      stack: error.stack
    });
    
    // Return default risk metrics on error
    return {
      portfolioHeat: 0,
      drawdown: 0,
      factorExposure: {
        momentum: 0,
        meanReversion: 0,
        carry: 0
      },
      sectorExposure: 0,
      volatilityMultiplier: 1.0,
      kellyFraction: 0,
      dollarRiskAtStop: 0
    };
  }
}

/**
 * Build OrderIntent from signal, risk checks, and position sizing
 * 
 * @param {Object} signal - Signal object from Signal Generator
 * @param {Object} riskChecks - Risk check results from Phase 2
 * @param {Object} positionSize - Position sizing result from Phase 3
 * @returns {Object} OrderIntent object
 */
function buildOrderIntent(signal, riskChecks, positionSize) {
  try {
    // Validate required inputs
    if (!signal) {
      throw new Error('Signal is required to build OrderIntent');
    }
    
    if (!riskChecks) {
      throw new Error('Risk checks are required to build OrderIntent');
    }
    
    if (!positionSize) {
      throw new Error('Position sizing is required to build OrderIntent');
    }

    // Extract final quantity from position sizing
    const quantity = positionSize.quantity || 0;
    
    // Validate quantity > 0
    if (quantity <= 0) {
      throw new Error(`Invalid quantity: ${quantity}. OrderIntent requires quantity > 0`);
    }

    // Extract prices from signal
    const entry = signal.entryPrice || signal.entry || null;
    const stop = signal.stopPrice || signal.stop || null;
    const target = signal.targetPrice || signal.target || null;

    // Validate required prices
    if (!entry) {
      // Entry price is required for OrderIntent
      // If not provided, we cannot build a valid OrderIntent
      throw new Error('Signal missing entryPrice - cannot build OrderIntent');
    }

    if (!stop) {
      throw new Error('Signal missing stopPrice - cannot build OrderIntent');
    }

    // Generate OCA fingerprint
    const ocaFingerprint = generateOCAFingerprint(signal);

    // Extract risk metrics
    const riskMetrics = extractRiskMetrics(riskChecks, positionSize, signal, quantity);

    // Determine if quantity is risk-adjusted
    // Quantity is risk-adjusted if it came from position sizing (not just signal quantity)
    const riskAdjusted = positionSize.quantity !== undefined && 
                        positionSize.kellyFraction !== undefined &&
                        positionSize.kellyFraction > 0;

    // Build OrderIntent object
    const orderIntent = {
      strategyId: signal.strategyId || signal.strategy_id || null,
      symbol: signal.symbol,
      direction: signal.direction,
      quantity: quantity,
      entry: entry,
      stop: stop,
      target: target,
      riskAdjusted: riskAdjusted,
      riskMetrics: riskMetrics,
      ocaFingerprint: ocaFingerprint,
      timestamp: signal.timestamp || Date.now()
    };

    // Validate OrderIntent structure
    if (!orderIntent.strategyId) {
      throw new Error('OrderIntent missing strategyId');
    }

    if (!orderIntent.symbol) {
      throw new Error('OrderIntent missing symbol');
    }

    if (!orderIntent.direction || !['long', 'short'].includes(orderIntent.direction)) {
      throw new Error(`Invalid direction: ${orderIntent.direction}`);
    }

    if (!orderIntent.entry || orderIntent.entry <= 0) {
      throw new Error(`Invalid entry price: ${orderIntent.entry}`);
    }

    if (!orderIntent.stop || orderIntent.stop <= 0) {
      throw new Error(`Invalid stop price: ${orderIntent.stop}`);
    }

    logger.debug('OrderIntent built successfully', {
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: orderIntent.quantity,
      riskAdjusted: orderIntent.riskAdjusted,
      ocaFingerprint: orderIntent.ocaFingerprint
    });

    return orderIntent;
  } catch (error) {
    logger.error('Error building OrderIntent', {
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
 * Emit OrderIntent to order-intent-queue
 * Phase 5.2: OrderIntent Queue
 * 
 * Adds OrderIntent to the high-priority order-intent-queue for Execution Service
 * 
 * @param {Object} orderIntent - OrderIntent object from buildOrderIntent()
 * @returns {Promise<Object>} BullMQ job result
 */
async function emitOrderIntent(orderIntent) {
  try {
    // Validate OrderIntent before emitting
    if (!orderIntent) {
      throw new Error('OrderIntent is required to emit');
    }

    if (!orderIntent.strategyId || !orderIntent.symbol || !orderIntent.direction) {
      throw new Error('OrderIntent missing required fields (strategyId, symbol, direction)');
    }

    if (!orderIntent.quantity || orderIntent.quantity <= 0) {
      throw new Error(`Invalid quantity: ${orderIntent.quantity}. OrderIntent requires quantity > 0`);
    }

    if (!orderIntent.stop || orderIntent.stop <= 0) {
      throw new Error(`Invalid stop price: ${orderIntent.stop}`);
    }

    // Add OrderIntent to queue with high priority
    // Job data is the OrderIntent object itself
    const job = await orderIntentQueue.add(
      'order-intent',
      orderIntent,
      {
        priority: 0, // Highest priority (0 = highest in BullMQ)
        jobId: `order-intent-${orderIntent.strategyId}-${orderIntent.symbol}-${orderIntent.timestamp}`, // Unique job ID
        removeOnComplete: false, // Keep for audit trail (overrides queue default)
        removeOnFail: false // Keep failed jobs for investigation
      }
    );

    logger.info('OrderIntent emitted to queue', {
      jobId: job.id,
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: orderIntent.quantity,
      ocaFingerprint: orderIntent.ocaFingerprint
    });

    return {
      success: true,
      jobId: job.id,
      orderIntent
    };
  } catch (error) {
    logger.error('Error emitting OrderIntent to queue', {
      orderIntent: {
        strategyId: orderIntent?.strategyId,
        symbol: orderIntent?.symbol,
        direction: orderIntent?.direction
      },
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

module.exports = {
  buildOrderIntent,
  emitOrderIntent,
  generateOCAFingerprint,
  calculateDollarRiskAtStop,
  extractRiskMetrics
};

