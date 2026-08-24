/**
 * Trade Hub Watchdog Process
 * Phase 6: Emergency & Monitoring Layer
 * 
 * Separate PM2 process that monitors:
 * - IBKR connection status
 * - Daily loss limit
 * - Account equity changes
 * - Main app heartbeat
 * 
 * If heartbeat missing for 60 seconds → trigger emergency flatten
 */

const redis = require('../config/redisConfig');
const { logger } = require('../utils/logger');
const { sendAlert } = require('../utils/alerting');
const { emergencyFlatten } = require('./emergencyFlatten');
const { getLiveEquity, getTodayPnL } = require('./monitoring');
const { isConnected } = require('./connection');

// Configuration
const HEARTBEAT_INTERVAL = 30000; // 30 seconds
const HEARTBEAT_TIMEOUT = 60000; // 60 seconds
const CHECK_INTERVAL = 10000; // 10 seconds
const DAILY_LOSS_LIMIT_CHECK_INTERVAL = 60000; // 1 minute

// State
let lastMainAppHeartbeat = Date.now();
let accountEquityPeak = 0;
let lastEquityCheck = Date.now();
let lastDailyLossCheck = Date.now();

/**
 * Send heartbeat to Redis
 */
async function sendHeartbeat() {
  try {
    await redis.setex('watchdog:heartbeat', 60, Date.now().toString());
    logger.debug('Watchdog heartbeat sent');
  } catch (error) {
    logger.error('Error sending watchdog heartbeat:', error);
  }
}

/**
 * Check main app heartbeat
 */
async function checkMainAppHeartbeat() {
  try {
    const heartbeat = await redis.get('app:heartbeat');
    
    if (heartbeat) {
      const heartbeatTime = parseInt(heartbeat, 10);
      const timeSinceHeartbeat = Date.now() - heartbeatTime;
      
      if (timeSinceHeartbeat > HEARTBEAT_TIMEOUT) {
        logger.error('⚠️ Main app heartbeat timeout - triggering emergency flatten', {
          timeSinceHeartbeat,
          heartbeatTime
        });
        
        // Trigger emergency flatten
        await emergencyFlatten('WATCHDOG_TIMEOUT');
        
        // Send alert
        await sendAlert({
          type: 'watchdog-timeout',
          category: 'trading',
          severity: 'critical',
          title: 'Watchdog Timeout - Emergency Flatten',
          message: `Main app heartbeat missing for ${Math.round(timeSinceHeartbeat / 1000)} seconds. All positions flattened.`,
          source: 'watchdog',
          context_data: {
            timeSinceHeartbeat,
            heartbeatTime
          }
        });
        
        // Send SMS alert
        const { sendSMS } = require('../utils/smsService');
        await sendSMS(`WATCHDOG TIMEOUT: Main app heartbeat missing. Emergency flatten triggered.`);
        
      } else {
        lastMainAppHeartbeat = heartbeatTime;
      }
    } else {
      // No heartbeat found - could be first run or app not started
      logger.warn('No main app heartbeat found in Redis');
    }
  } catch (error) {
    logger.error('Error checking main app heartbeat:', error);
  }
}

/**
 * Check daily loss limit
 */
async function checkDailyLossLimit() {
  try {
    const equity = getLiveEquity();
    const dailyPnL = getTodayPnL();
    
    if (equity <= 0) {
      logger.warn('Equity is zero or negative, skipping daily loss limit check');
      return;
    }
    
    const dailyLossLimit = equity * (parseFloat(process.env.RISK_DAILY_LOSS_LIMIT || '0.04'));
    const lossPercentage = (dailyPnL / equity) * 100;
    
    // Check if daily loss limit exceeded
    if (dailyPnL < -dailyLossLimit) {
      logger.error('⚠️ Daily loss limit exceeded - triggering emergency flatten', {
        dailyPnL,
        dailyLossLimit,
        lossPercentage: lossPercentage.toFixed(2) + '%',
        equity
      });
      
      // Trigger emergency flatten
      await emergencyFlatten('DAILY_LOSS_LIMIT');
      
      // Send alert
      await sendAlert({
        type: 'daily-loss-limit',
        category: 'trading',
        severity: 'critical',
        title: 'Daily Loss Limit Exceeded - Emergency Flatten',
        message: `Daily P&L (${formatCurrency(dailyPnL)}) exceeded limit (${formatCurrency(-dailyLossLimit)}). All positions flattened.`,
        source: 'watchdog',
        context_data: {
          dailyPnL,
          dailyLossLimit,
          lossPercentage,
          equity
        }
      });
      
      // Send SMS alert
      const { sendSMS } = require('../../utils/smsService');
      await sendSMS(`DAILY LOSS LIMIT: ${formatCurrency(dailyPnL)} exceeded limit. Emergency flatten triggered.`);
      
    } else if (dailyPnL < -dailyLossLimit * 0.75) {
      // Warning at 75% of limit
      logger.warn('Daily loss limit warning (75% of limit)', {
        dailyPnL,
        dailyLossLimit,
        lossPercentage: lossPercentage.toFixed(2) + '%'
      });
      
      await sendAlert({
        type: 'daily-loss-limit-warning',
        category: 'trading',
        severity: 'warning',
        title: 'Daily Loss Limit Warning',
        message: `Daily P&L (${formatCurrency(dailyPnL)}) is at ${lossPercentage.toFixed(2)}% of limit.`,
        source: 'watchdog',
        context_data: {
          dailyPnL,
          dailyLossLimit,
          lossPercentage
        }
      });
    }
    
    lastDailyLossCheck = Date.now();
    
  } catch (error) {
    logger.error('Error checking daily loss limit:', error);
  }
}

/**
 * Check drawdown
 */
async function checkDrawdown() {
  try {
    const equity = getLiveEquity();
    
    if (equity <= 0) {
      return;
    }
    
    // Update peak if equity is higher
    if (equity > accountEquityPeak) {
      accountEquityPeak = equity;
      await redis.set('watchdog:equity_peak', accountEquityPeak.toString());
      await redis.set('watchdog:equity_peak_date', Date.now().toString());
    } else {
      // Load peak from Redis if not set
      const peakFromRedis = await redis.get('watchdog:equity_peak');
      if (peakFromRedis) {
        accountEquityPeak = parseFloat(peakFromRedis);
      }
    }
    
    if (accountEquityPeak <= 0) {
      accountEquityPeak = equity; // Initialize with current equity
      return;
    }
    
    const drawdown = (accountEquityPeak - equity) / accountEquityPeak;
    const drawdownPercent = drawdown * 100;
    
    // Check drawdown thresholds
    if (drawdown >= 0.04) {
      // 4% drawdown - trigger daily loss limit
      logger.error('⚠️ 4% drawdown detected - triggering daily loss limit', {
        equity,
        peak: accountEquityPeak,
        drawdown: drawdownPercent.toFixed(2) + '%'
      });
      
      await checkDailyLossLimit();
      
    } else if (drawdown >= 0.03) {
      // 3% drawdown - high priority alert
      logger.warn('3% drawdown detected', {
        equity,
        peak: accountEquityPeak,
        drawdown: drawdownPercent.toFixed(2) + '%'
      });
      
      await sendAlert({
        type: 'drawdown-alert-3',
        category: 'trading',
        severity: 'critical',
        title: '3% Drawdown Alert',
        message: `Account drawdown: ${drawdownPercent.toFixed(2)}% (${formatCurrency(equity)} / ${formatCurrency(accountEquityPeak)})`,
        source: 'watchdog',
        context_data: {
          equity,
          peak: accountEquityPeak,
          drawdown: drawdownPercent
        }
      });
      
      const { sendSMS } = require('../../utils/smsService');
      await sendSMS(`3% DRAWDOWN: ${drawdownPercent.toFixed(2)}% (${formatCurrency(equity)} / ${formatCurrency(accountEquityPeak)})`);
      
    } else if (drawdown >= 0.02) {
      // 2% drawdown - warning alert
      logger.warn('2% drawdown detected', {
        equity,
        peak: accountEquityPeak,
        drawdown: drawdownPercent.toFixed(2) + '%'
      });
      
      await sendAlert({
        type: 'drawdown-alert-2',
        category: 'trading',
        severity: 'warning',
        title: '2% Drawdown Alert',
        message: `Account drawdown: ${drawdownPercent.toFixed(2)}% (${formatCurrency(equity)} / ${formatCurrency(accountEquityPeak)})`,
        source: 'watchdog',
        context_data: {
          equity,
          peak: accountEquityPeak,
          drawdown: drawdownPercent
        }
      });
    }
    
    lastEquityCheck = Date.now();
    
  } catch (error) {
    logger.error('Error checking drawdown:', error);
  }
}

/**
 * Check IBKR connection status
 */
async function checkIBKRConnection() {
  try {
    const connected = isConnected();
    
    if (!connected) {
      logger.warn('IBKR connection check: Not connected');
      
      // Check if trading is disabled due to disconnection
      const tradingDisabled = await redis.get('trading:disabled');
      const tradingDisabledReason = await redis.get('trading:disabled:reason');
      
      if (tradingDisabled === 'true' && tradingDisabledReason === 'IBKR_DISCONNECTED') {
        // Already handled by connection module
        return;
      }
      
      // If not already disabled, send alert
      await sendAlert({
        type: 'ibkr-connection-lost',
        category: 'trading',
        severity: 'critical',
        title: 'IBKR Connection Lost',
        message: 'IBKR connection is not active. Trading may be disabled.',
        source: 'watchdog'
      });
    }
    
  } catch (error) {
    logger.error('Error checking IBKR connection:', error);
  }
}

/**
 * Main watchdog loop
 */
async function runWatchdog() {
  logger.info('Watchdog process started', {
    heartbeatInterval: HEARTBEAT_INTERVAL,
    heartbeatTimeout: HEARTBEAT_TIMEOUT,
    checkInterval: CHECK_INTERVAL
  });
  
  // Load equity peak from Redis
  try {
    const peakFromRedis = await redis.get('watchdog:equity_peak');
    if (peakFromRedis) {
      accountEquityPeak = parseFloat(peakFromRedis);
      logger.info('Loaded equity peak from Redis', { peak: accountEquityPeak });
    }
  } catch (error) {
    logger.error('Error loading equity peak from Redis:', error);
  }
  
  // Send initial heartbeat
  await sendHeartbeat();
  
  // Main loop
  setInterval(async () => {
    try {
      // Send heartbeat
      await sendHeartbeat();
      
      // Check main app heartbeat
      await checkMainAppHeartbeat();
      
      // Check IBKR connection
      await checkIBKRConnection();
      
      // Check drawdown (every check)
      await checkDrawdown();
      
      // Check daily loss limit (every minute)
      if (Date.now() - lastDailyLossCheck >= DAILY_LOSS_LIMIT_CHECK_INTERVAL) {
        await checkDailyLossLimit();
      }
      
    } catch (error) {
      logger.error('Error in watchdog loop:', error);
    }
  }, CHECK_INTERVAL);
  
  // Send heartbeat on interval
  setInterval(async () => {
    await sendHeartbeat();
  }, HEARTBEAT_INTERVAL);
}

/**
 * Format currency
 */
function formatCurrency(value) {
  if (value === null || value === undefined) return 'N/A';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(value);
}

// Start watchdog
if (require.main === module) {
  runWatchdog().catch(error => {
    logger.error('Fatal error in watchdog process:', error);
    process.exit(1);
  });
}

module.exports = {
  runWatchdog,
  checkDailyLossLimit,
  checkDrawdown,
  checkMainAppHeartbeat
};

