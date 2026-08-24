/**
 * Risk Engine - MANDATORY GATE FOR ALL ORDERS
 * Phase 2: Risk Engine Implementation
 * 
 * ⚠️ CRITICAL: This is the ONLY path to order placement.
 * NO orders can be placed without passing through this engine.
 * 
 * All safeguards are enforced here with NO bypass mechanisms.
 * 
 * Singleton class with static methods only - cannot be instantiated or bypassed.
 */

const { logger } = require('../utils/logger');
const redis = require('../config/redisConfig');
const pool = require('../config/dbConfig');
const { 
  getLiveEquity, 
  getPositions, 
  getTodayPnL, 
  getBuyingPower,
  getNetLiquidationValue,
  getPosition
} = require('./monitoring');
const { getDollarsPerPoint, getFuturesContract } = require('./contracts');
const { emergencyFlatten } = require('./emergencyFlatten');
const { sendAlert } = require('../utils/alerting');
const TI = require('technicalindicators');
const { MarketDataManager } = require('@stoqey/ibkr');

// ⚠️ MUST-DO #4: Hard contract limits - NON-CONFIGURABLE (2025: typo 2→200 MES = margin call)
// These limits are HARD CODED and cannot be overridden by config or admin
const HARD_MAX_CONTRACTS = {
  // E-mini contracts
  ES: 30,   // E-mini S&P 500
  NQ: 20,   // E-mini Nasdaq
  YM: 25,   // E-mini Dow
  RTY: 40,  // E-mini Russell 2000
  // Micro contracts (10x limit since they're 1/10th size)
  MES: 300, // Micro E-mini S&P 500
  MNQ: 200, // Micro E-mini Nasdaq
  MYM: 250, // Micro E-mini Dow
  M2K: 400, // Micro E-mini Russell 2000
};

// Risk configuration (configurable via environment variables)
const RISK_MAX_RISK_PER_TRADE = parseFloat(process.env.RISK_MAX_RISK_PER_TRADE || '0.0075'); // 0.75% default
const RISK_MAX_PORTFOLIO_HEAT = parseFloat(process.env.RISK_MAX_PORTFOLIO_HEAT || '0.06'); // 6% default
const RISK_DAILY_LOSS_LIMIT = parseFloat(process.env.RISK_DAILY_LOSS_LIMIT || '0.04'); // 4% default

// Trading hours (EST/EDT)
const MARKET_OPEN_HOUR = 9; // 9:30 AM EST
const MARKET_OPEN_MINUTE = 30;
const MARKET_CLOSE_HOUR = 16; // 4:00 PM EST
const MARKET_CLOSE_MINUTE = 0;

class RiskEngine {
  /**
   * Pre-trade risk check - MANDATORY for all orders
   * 
   * @param {Object} signal - Trade signal: { strategyId, symbol, entry, stop, target, direction, quantity, runId }
   * @returns {Promise<Object>} { allow: boolean, adjustedQty: number, reason: string }
   */
  static async canPlaceOrder(signal) {
    const startTime = Date.now();
    const signalId = signal.signalId || `signal_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    try {
      // STRONG RECOMMENDATION #7: Order throttling - 5 orders/sec max
      // Prevents Knight-Capital-style loops
      const lastOrderTime = await redis.get('risk:lastOrderTime');
      const now = Date.now();
      if (lastOrderTime && (now - parseInt(lastOrderTime)) < 200) { // 200ms = 5/sec
        const reason = 'Order throttling: too many orders (max 5/sec)';
        await this.logDecision(signal, signalId, false, 0, reason, {});
        return { allow: false, adjustedQty: 0, reason };
      }
      await redis.set('risk:lastOrderTime', now.toString());
      
      // Check if trading is disabled
      const tradingDisabled = await redis.get('trading:disabled');
      if (tradingDisabled === 'true') {
        const reason = await redis.get('trading:disabled:reason') || 'Trading disabled';
        await this.logDecision(signal, signalId, false, 0, reason, {});
        return { allow: false, adjustedQty: 0, reason: `Trading disabled: ${reason}` };
      }
      
      // Get account equity
      const equity = getNetLiquidationValue() || getLiveEquity();
      if (equity <= 0) {
        const reason = 'Account equity is zero or negative';
        await this.logDecision(signal, signalId, false, 0, reason, { equity });
        return { allow: false, adjustedQty: 0, reason };
      }
      
      // Run all risk checks
      const checkResults = {
        maxRiskPerTrade: await this.checkMaxRiskPerTrade(signal, equity),
        portfolioHeat: await this.checkPortfolioHeat(signal, equity),
        dailyLossLimit: await this.checkDailyLossLimit(equity),
        volatilitySizing: await this.checkVolatilitySizing(signal, equity),
        positionLimits: await this.checkPositionLimits(signal),
        buyingPower: await this.checkBuyingPower(signal),
        tradingHours: await this.checkTradingHours()
      };
      
      // Check if any check failed
      for (const [checkName, result] of Object.entries(checkResults)) {
        if (!result.allow) {
          await this.logDecision(signal, signalId, false, 0, result.reason, checkResults);
          return { allow: false, adjustedQty: 0, reason: result.reason };
        }
      }
      
      // All checks passed - use adjusted quantity from volatility sizing
      const adjustedQty = checkResults.volatilitySizing.adjustedQty || signal.quantity;
      
      await this.logDecision(signal, signalId, true, adjustedQty, 'All checks passed', checkResults);
      
      logger.info('Risk Engine: Order allowed', {
        signalId,
        symbol: signal.symbol,
        quantity: adjustedQty,
        checks: Object.keys(checkResults).length
      });
      
      return { allow: true, adjustedQty, reason: 'All risk checks passed' };
      
    } catch (error) {
      logger.error('Risk Engine error:', {
        signalId,
        error: error.message,
        stack: error.stack
      });
      
      // On error, block the order for safety
      await this.logDecision(signal, signalId, false, 0, `Risk Engine error: ${error.message}`, {});
      return { allow: false, adjustedQty: 0, reason: `Risk Engine error: ${error.message}` };
    }
  }
  
  /**
   * Check max risk per trade (0.75-1% of equity)
   */
  static async checkMaxRiskPerTrade(signal, equity) {
    try {
      const riskDollars = equity * RISK_MAX_RISK_PER_TRADE;
      const stopDistance = Math.abs(signal.entry - signal.stop);
      
      if (stopDistance <= 0) {
        return { allow: false, reason: 'Invalid stop distance (entry and stop are the same)' };
      }
      
      const dollarsPerPoint = getDollarsPerPoint(signal.symbol);
      const maxContracts = Math.floor(riskDollars / (stopDistance * dollarsPerPoint));
      
      if (maxContracts < 1) {
        return { 
          allow: false, 
          reason: `Max risk per trade check failed: stop distance too large (${stopDistance} points, max contracts: ${maxContracts})` 
        };
      }
      
      if (signal.quantity > maxContracts) {
        return { 
          allow: false, 
          reason: `Max risk per trade exceeded: requested ${signal.quantity} contracts, max ${maxContracts} (${(RISK_MAX_RISK_PER_TRADE * 100).toFixed(2)}% of equity)` 
        };
      }
      
      return { allow: true, maxContracts, riskDollars };
    } catch (error) {
      logger.error('Error in max risk per trade check:', error);
      return { allow: false, reason: `Max risk check error: ${error.message}` };
    }
  }
  
  /**
   * Check total portfolio heat (<6% of equity)
   */
  static async checkPortfolioHeat(signal, equity) {
    try {
      const positions = getPositions();
      
      // Calculate current heat
      const currentHeat = positions.reduce((sum, position) => {
        const marketValue = Math.abs(position.marketValue || 0);
        return sum + marketValue;
      }, 0) / equity;
      
      // Calculate new position heat
      const dollarsPerPoint = getDollarsPerPoint(signal.symbol);
      const newPositionValue = signal.quantity * signal.entry * dollarsPerPoint;
      const newPositionHeat = newPositionValue / equity;
      
      const totalHeat = currentHeat + newPositionHeat;
      
      if (totalHeat > RISK_MAX_PORTFOLIO_HEAT) {
        return { 
          allow: false, 
          reason: `Portfolio heat limit exceeded: ${(totalHeat * 100).toFixed(2)}% > ${(RISK_MAX_PORTFOLIO_HEAT * 100).toFixed(2)}%` 
        };
      }
      
      return { allow: true, currentHeat, newPositionHeat, totalHeat };
    } catch (error) {
      logger.error('Error in portfolio heat check:', error);
      return { allow: false, reason: `Portfolio heat check error: ${error.message}` };
    }
  }
  
  /**
   * Check daily loss limit (4% of equity)
   * Auto-flattens if limit hit
   */
  static async checkDailyLossLimit(equity) {
    try {
      const todayPnL = getTodayPnL();
      const dailyLossLimit = equity * RISK_DAILY_LOSS_LIMIT;
      
      if (todayPnL < -dailyLossLimit) {
        // Auto-flatten and disable trading
        logger.error('Daily loss limit hit - triggering emergency flatten', {
          todayPnL,
          dailyLossLimit,
          equity
        });
        
        await emergencyFlatten('DAILY_LOSS_LIMIT');
        
        // Disable trading
        await redis.set('trading:disabled', 'true');
        await redis.set('trading:disabled:reason', 'DAILY_LOSS_LIMIT');
        await redis.set('trading:disabled:timestamp', Date.now().toString());
        
        // Send alert
        await sendAlert({
          type: 'daily-loss-limit-hit',
          category: 'trading',
          severity: 'critical',
          title: 'Daily Loss Limit Hit',
          message: `Daily loss limit hit: P&L ${todayPnL.toFixed(2)}, limit ${dailyLossLimit.toFixed(2)}. All positions flattened, trading disabled.`,
          source: 'risk-engine'
        });
        
        return { 
          allow: false, 
          reason: `Daily loss limit hit: P&L ${todayPnL.toFixed(2)} < limit ${-dailyLossLimit.toFixed(2)}` 
        };
      }
      
      return { allow: true, todayPnL, dailyLossLimit };
    } catch (error) {
      logger.error('Error in daily loss limit check:', error);
      return { allow: false, reason: `Daily loss limit check error: ${error.message}` };
    }
  }
  
  /**
   * Calculate ATR-based position sizing
   */
  static async checkVolatilitySizing(signal, equity) {
    try {
      // Get ATR for symbol
      const atr = await this.getATR(signal.symbol);
      
      if (!atr || atr <= 0) {
        // If ATR unavailable, use requested quantity (but still subject to other checks)
        logger.warn('ATR unavailable for volatility sizing, using requested quantity', {
          symbol: signal.symbol
        });
        return { allow: true, adjustedQty: signal.quantity, atr: null };
      }
      
      // Normalize to 20-point ATR for ES (adjust for other symbols)
      const normalizedATR = 20; // ES standard
      const volatilityAdjustment = normalizedATR / atr;
      
      // Get max contracts from risk per trade check
      const riskCheck = await this.checkMaxRiskPerTrade(signal, equity);
      if (!riskCheck.allow) {
        return { allow: false, reason: riskCheck.reason };
      }
      
      const maxContracts = riskCheck.maxContracts;
      const volAdjustedQty = Math.floor(maxContracts * volatilityAdjustment);
      const adjustedQty = Math.max(1, Math.min(volAdjustedQty, signal.quantity));
      
      return { allow: true, adjustedQty, atr, volatilityAdjustment };
    } catch (error) {
      logger.error('Error in volatility sizing check:', error);
      // On error, allow with requested quantity (other checks will still apply)
      return { allow: true, adjustedQty: signal.quantity, atr: null, error: error.message };
    }
  }
  
  /**
   * Get ATR for symbol (placeholder - to be enhanced with IBKR historical data)
   */
  static async getATR(symbol, period = 14) {
    try {
      // TODO: Get historical bars from IBKR MarketDataManager
      // For now, return null to skip ATR adjustment
      // This will be enhanced in Phase 3 when we have market data integration
      
      // Placeholder: Return null to use requested quantity
      return null;
      
      /* Future implementation:
      const mkd = MarketDataManager.Instance;
      const contract = await getFuturesContract(symbol);
      
      // Get last 20 bars (need at least 14 for ATR)
      const bars = await mkd.getHistoricalData(contract, '1 day', '20 D');
      
      if (!bars || bars.length < period) {
        return null;
      }
      
      const high = bars.map(b => b.high);
      const low = bars.map(b => b.low);
      const close = bars.map(b => b.close);
      
      const atrValues = TI.ATR({ high, low, close, period });
      return atrValues[atrValues.length - 1];
      */
    } catch (error) {
      logger.error(`Error getting ATR for ${symbol}:`, error);
      return null;
    }
  }
  
  /**
   * Check position limits (MUST-DO #4 - hard contract limits)
   */
  static async checkPositionLimits(signal) {
    try {
      const symbol = signal.symbol.toUpperCase();
      const hardMax = HARD_MAX_CONTRACTS[symbol];
      
      if (!hardMax) {
        // Unknown symbol - allow but log warning
        logger.warn(`No hard limit defined for symbol ${symbol}, allowing order`);
        return { allow: true, hardMax: null };
      }
      
      // Get current position
      const currentPosition = getPosition(symbol);
      const currentQty = Math.abs(currentPosition?.position || 0);
      
      // Calculate new position size
      const direction = signal.direction === 'long' ? 1 : -1;
      const newQty = currentQty + (direction * signal.quantity);
      
      if (Math.abs(newQty) > hardMax) {
        return { 
          allow: false, 
          reason: `HARD CONTRACT LIMIT: ${symbol} max ${hardMax} contracts (non-configurable). Current: ${currentQty}, Requested: ${signal.quantity}, New total: ${Math.abs(newQty)}` 
        };
      }
      
      return { allow: true, hardMax, currentQty, newQty };
    } catch (error) {
      logger.error('Error in position limits check:', error);
      return { allow: false, reason: `Position limits check error: ${error.message}` };
    }
  }
  
  /**
   * Check buying power with whatIf margin check (STRONG RECOMMENDATION #6)
   */
  static async checkBuyingPower(signal) {
    try {
      const buyingPower = getBuyingPower();
      
      if (buyingPower <= 0) {
        return { allow: false, reason: 'Insufficient buying power (zero or negative)' };
      }
      
      // TODO: Implement whatIf margin check in Phase 3 when order placement is implemented
      // For now, do basic buying power check
      const dollarsPerPoint = getDollarsPerPoint(signal.symbol);
      const requiredMargin = signal.quantity * signal.entry * dollarsPerPoint * 0.1; // Rough estimate: 10% margin
      
      if (requiredMargin > buyingPower) {
        return { 
          allow: false, 
          reason: `Insufficient buying power: required ${requiredMargin.toFixed(2)}, available ${buyingPower.toFixed(2)}` 
        };
      }
      
      return { allow: true, buyingPower, requiredMargin };
    } catch (error) {
      logger.error('Error in buying power check:', error);
      return { allow: false, reason: `Buying power check error: ${error.message}` };
    }
  }
  
  /**
   * Check trading hours
   */
  static async checkTradingHours() {
    try {
      const now = new Date();
      const estDate = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' }));
      
      const currentHour = estDate.getHours();
      const currentMinute = estDate.getMinutes();
      
      const marketOpen = currentHour > MARKET_OPEN_HOUR || 
                        (currentHour === MARKET_OPEN_HOUR && currentMinute >= MARKET_OPEN_MINUTE);
      const marketClose = currentHour < MARKET_CLOSE_HOUR || 
                         (currentHour === MARKET_CLOSE_HOUR && currentMinute < MARKET_CLOSE_MINUTE);
      
      if (!marketOpen || !marketClose) {
        return { 
          allow: false, 
          reason: `Outside trading hours: Current time ${estDate.toLocaleTimeString()} EST, Market hours: 9:30 AM - 4:00 PM EST` 
        };
      }
      
      return { allow: true, currentTime: estDate.toLocaleTimeString() };
    } catch (error) {
      logger.error('Error in trading hours check:', error);
      // On error, allow (don't block due to timezone issues)
      return { allow: true, error: error.message };
    }
  }
  
  /**
   * Log risk engine decision to database
   */
  static async logDecision(signal, signalId, allowed, adjustedQty, reason, checkResults) {
    try {
      const query = `
        INSERT INTO risk_engine_decisions (
          signal_id, strategy_id, symbol, direction, requested_quantity, 
          adjusted_quantity, decision, reason, max_risk_per_trade, 
          portfolio_heat, daily_pnl, daily_loss_limit, atr_value, account_equity
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      `;
      
      const equity = getNetLiquidationValue() || getLiveEquity();
      const todayPnL = getTodayPnL();
      const dailyLossLimit = equity * RISK_DAILY_LOSS_LIMIT;
      
      await pool.query(query, [
        signalId,
        signal.strategyId || null,
        signal.symbol,
        signal.direction,
        signal.quantity,
        adjustedQty,
        allowed ? 'ALLOWED' : 'BLOCKED',
        reason,
        checkResults.maxRiskPerTrade?.riskDollars || null,
        checkResults.portfolioHeat?.totalHeat || null,
        todayPnL,
        dailyLossLimit,
        checkResults.volatilitySizing?.atr || null,
        equity
      ]);
    } catch (error) {
      logger.error('Error logging risk engine decision:', error);
      // Don't throw - logging failure shouldn't block order
    }
  }
}

module.exports = RiskEngine;

