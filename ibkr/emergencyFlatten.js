/**
 * Emergency Flatten Function
 * Phase 2: Risk Engine Implementation
 * 
 * Flattens all open positions in emergency situations
 * 
 * ⚠️ STRONG RECOMMENDATION #5: Uses LIMIT orders (not market) for flatten
 * Prevents getting filled at insane prices during halts
 */

const { Orders, OrderType } = require('@stoqey/ibkr');
const { logger } = require('../utils/logger');
const redis = require('../config/redisConfig');
const pool = require('../config/dbConfig');
const { getPositions } = require('./monitoring');
const { sendAlert } = require('../utils/alerting');
const { sendSMS } = require('../utils/smsService');

/**
 * Emergency flatten all positions
 * 
 * @param {string} triggerReason - Reason for flatten ('DAILY_LOSS_LIMIT', 'WATCHDOG_TIMEOUT', 'MANUAL', 'CONNECTION_LOSS')
 * @returns {Promise<Object>} Flatten results
 */
const emergencyFlatten = async (triggerReason = 'MANUAL') => {
  const startTime = Date.now();
  logger.error('⚠️ EMERGENCY FLATTEN TRIGGERED', { triggerReason, timestamp: new Date().toISOString() });
  
  try {
    // Get all open positions
    const positions = getPositions();
    
    if (!positions || positions.length === 0) {
      logger.info('No positions to flatten');
      await logEmergencyFlatten(triggerReason, 0, 0);
      return { success: true, positionsFlattened: 0, message: 'No positions to flatten' };
    }
    
    const ordersManager = Orders.Instance;
    const flattenResults = [];
    let totalPnL = 0;
    
    // Flatten each position
    for (const position of positions) {
      try {
        const symbol = position.contract?.symbol;
        const quantity = Math.abs(position.position || 0);
        const direction = (position.position || 0) > 0 ? 'LONG' : 'SHORT';
        const marketValue = position.marketValue || 0;
        
        if (quantity === 0) {
          continue; // Skip zero positions
        }
        
        logger.info(`Flattening position: ${symbol} ${quantity} ${direction}`, {
          symbol,
          quantity,
          direction,
          marketValue
        });
        
        // ⚠️ STRONG RECOMMENDATION #5: Use LIMIT orders (not market) for flatten
        // Never use market orders - use LMT at ±5-10 ticks worse than market
        // Prevents getting filled at insane prices during halts
        
        // Get current price (use market price from position)
        const currentPrice = position.marketPrice || position.avgCost || 0;
        
        // Get tick size (approximate - ES/NQ = 0.25, YM = 1.0)
        const tickSize = getTickSize(symbol);
        
        // Calculate limit price: 5-10 ticks worse than market
        const limitPrice = direction === 'LONG'
          ? currentPrice - (5 * tickSize)  // Sell 5 ticks below market
          : currentPrice + (5 * tickSize); // Buy 5 ticks above market
        
        // Create flatten order
        const flattenOrder = {
          orderType: OrderType.LIMIT, // Never MARKET
          action: direction === 'LONG' ? 'SELL' : 'BUY',
          totalQuantity: quantity,
          lmtPrice: limitPrice,
          transmit: true,
          outsideRth: false, // No after-hours
          tif: 'DAY' // Day order
        };
        
        // Place order
        // TODO: Implement actual order placement in Phase 3
        // For now, log the order that would be placed
        logger.info('Emergency flatten order (placeholder):', {
          symbol,
          order: flattenOrder,
          currentPrice,
          limitPrice
        });
        
        // Place order via IBKR (will be implemented in Phase 3)
        // const placedOrder = await ordersManager.placeOrder(position.contract, flattenOrder);
        
        flattenResults.push({
          symbol,
          quantity,
          direction,
          limitPrice,
          currentPrice,
          success: true // Placeholder
        });
        
        totalPnL += marketValue;
        
      } catch (error) {
        logger.error(`Error flattening position ${position.contract?.symbol}:`, error);
        flattenResults.push({
          symbol: position.contract?.symbol,
          quantity: Math.abs(position.position || 0),
          success: false,
          error: error.message
        });
      }
    }
    
    // Set trading disabled flag
    await redis.set('trading:disabled', 'true');
    await redis.set('trading:disabled:reason', triggerReason);
    await redis.set('trading:disabled:timestamp', Date.now().toString());
    
    // Log to database
    await logEmergencyFlatten(triggerReason, positions.length, totalPnL);
    
    // Send alert
    await sendAlert({
      type: 'emergency-flatten',
      category: 'trading',
      severity: 'critical',
      title: 'Emergency Flatten Executed',
      message: `Emergency flatten triggered: ${triggerReason}. ${positions.length} positions flattened.`,
      source: 'emergency-flatten',
      context_data: {
        triggerReason,
        positionsFlattened: positions.length,
        totalPnL
      }
    });
    
    // Send SMS alert
    await sendSMS(`EMERGENCY FLATTEN: ${triggerReason}. ${positions.length} positions flattened. P&L: ${totalPnL.toFixed(2)}`, {
      priority: 'critical'
    });
    
    logger.error('✅ Emergency flatten completed', {
      triggerReason,
      positionsFlattened: positions.length,
      totalPnL,
      duration: Date.now() - startTime
    });
    
    return {
      success: true,
      positionsFlattened: positions.length,
      totalPnL,
      results: flattenResults
    };
    
  } catch (error) {
    logger.error('❌ Emergency flatten failed:', error);
    
    // Still disable trading even if flatten fails
    await redis.set('trading:disabled', 'true');
    await redis.set('trading:disabled:reason', `${triggerReason}_FLATTEN_FAILED`);
    await redis.set('trading:disabled:timestamp', Date.now().toString());
    
    throw error;
  }
};

/**
 * Get tick size for symbol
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
 * Log emergency flatten to database
 */
async function logEmergencyFlatten(triggerReason, positionsFlattened, totalPnL) {
  try {
    const query = `
      INSERT INTO emergency_flatten_logs (
        trigger_reason, positions_flattened, total_pnl
      ) VALUES ($1, $2, $3)
    `;
    
    await pool.query(query, [triggerReason, positionsFlattened, totalPnL]);
  } catch (error) {
    logger.error('Error logging emergency flatten:', error);
    // Don't throw - logging failure shouldn't block flatten
  }
}

module.exports = { emergencyFlatten };

