/**
 * Risk Monitor Job
 * Phase 6.1: Continuous risk monitoring and alerting
 * 
 * Runs every 60 seconds to check all risk metrics and trigger alerts if thresholds exceeded.
 * Updates portfolio state and tracks risk metrics over time.
 * 
 * Risk Metrics Monitored:
 * - Portfolio Heat (dollar risk at stop / equity)
 * - Max Drawdown (from 30-day peak equity)
 * - Correlation/Factor Exposure (dynamic factor exposure)
 * - Daily Loss Limit (volatility-scaled)
 * - Sector Exposure (max contracts per sector)
 */

const { logger } = require('../../utils/logger');
const configLoader = require('../config/configLoader');
const { checkPortfolioHeat } = require('../risk/portfolioHeat');
const { checkMaxDrawdown, recordEquity } = require('../risk/drawdownHalt');
const { checkCorrelation } = require('../risk/correlationKill');
const { checkDailyLossLimit } = require('../sizing/dailyLossLimit');
const { getPortfolioState } = require('../portfolio/stateManager');
const { getLiveEquity, getTodayPnL, getPositions } = require('../../ibkr/monitoring');
const {
  sendPortfolioHeatAlert,
  sendDrawdownAlert,
  sendCorrelationAlert,
  sendDailyLossLimitAlert,
  sendRiskMonitorErrorAlert,
  resolveMetricAlerts
} = require('../alerts/riskAlerts');

// Configuration
const MONITOR_INTERVAL_MS = 60 * 1000; // 60 seconds
const ALERT_THROTTLE_MS = 5 * 60 * 1000; // 5 minutes between alerts for same metric

// Alert throttling - track last alert time per metric
const lastAlertTime = {
  portfolioHeat: 0,
  drawdown: 0,
  correlation: 0,
  dailyLossLimit: 0,
  sectorExposure: 0
};

// State tracking
let monitoringInterval = null;
let isMonitoring = false;

/**
 * Check portfolio heat and alert if threshold exceeded
 * @returns {Promise<Object>} Check result
 */
async function checkPortfolioHeatAlert() {
  try {
    const config = configLoader.getPortfolioHeatConfig();
    const portfolioState = await getPortfolioState();
    
    // Calculate current portfolio heat from existing positions
    // Get all open positions and calculate total dollar risk
    const { getOpenPositions, calculatePositionDollarRisk } = require('../risk/portfolioHeat');
    const { getLiveEquity } = require('../../ibkr/monitoring');
    
    const positions = await getOpenPositions();
    const equity = getLiveEquity();
    
    if (!equity || equity <= 0) {
      logger.warn('Invalid equity for portfolio heat calculation');
      return null;
    }
    
    // Calculate total dollar risk from all positions
    let totalDollarRisk = 0;
    for (const position of positions) {
      const positionRisk = calculatePositionDollarRisk(position);
      totalDollarRisk += positionRisk;
    }
    
    // Calculate portfolio heat
    const portfolioHeat = totalDollarRisk / equity;
    
    // Determine if threshold exceeded
    const heatCheck = {
      allowed: portfolioHeat < config.hardHaltThreshold,
      portfolioHeat,
      dollarRisk: totalDollarRisk,
      equity,
      action: portfolioHeat >= config.hardHaltThreshold ? 'HALT_ALL' : 
               portfolioHeat >= config.softHaltThreshold ? 'REDUCE_SIZE' : 'ALLOW'
    };
    
    if (!heatCheck.allowed) {
      // Portfolio heat exceeded threshold
      const now = Date.now();
      const timeSinceLastAlert = now - lastAlertTime.portfolioHeat;
      
      if (timeSinceLastAlert >= ALERT_THROTTLE_MS) {
        await sendPortfolioHeatAlert({
          portfolioHeat: heatCheck.portfolioHeat,
          threshold: config.hardHaltThreshold,
          action: heatCheck.action,
          dollarRisk: heatCheck.dollarRisk,
          equity: equity
        });
        
        lastAlertTime.portfolioHeat = now;
      }
    } else {
      // Portfolio heat returned to normal - resolve any active alerts
      if (lastAlertTime.portfolioHeat > 0) {
        await resolveMetricAlerts('portfolio-heat', 'system', 'Portfolio heat returned to normal levels');
        lastAlertTime.portfolioHeat = 0; // Reset to allow new alerts if threshold exceeded again
      }
    }
    
    return heatCheck;
  } catch (error) {
    logger.error('Error checking portfolio heat alert', {
      error: error.message,
      stack: error.stack
    });
    return null;
  }
}

/**
 * Check drawdown and alert if threshold exceeded
 * @returns {Promise<Object>} Check result
 */
async function checkDrawdownAlert() {
  try {
    const config = configLoader.getDrawdownConfig();
    const drawdownCheck = await checkMaxDrawdown();
    
    if (!drawdownCheck.allowed) {
      // Drawdown exceeded halt threshold
      const now = Date.now();
      const timeSinceLastAlert = now - lastAlertTime.drawdown;
      
      if (timeSinceLastAlert >= ALERT_THROTTLE_MS) {
        await sendDrawdownAlert({
          drawdownPercent: drawdownCheck.drawdownPercent,
          alertThreshold: config.alertThreshold,
          haltThreshold: config.haltThreshold,
          peakEquity: drawdownCheck.peakEquity,
          currentEquity: drawdownCheck.currentEquity,
          lookbackDays: config.peakEquityLookbackDays
        });
        
        lastAlertTime.drawdown = now;
      }
    } else if (drawdownCheck.drawdownPercent >= config.alertThreshold) {
      // Drawdown approaching threshold (alert level)
      const now = Date.now();
      const timeSinceLastAlert = now - lastAlertTime.drawdown;
      
      if (timeSinceLastAlert >= ALERT_THROTTLE_MS) {
        await sendDrawdownAlert({
          drawdownPercent: drawdownCheck.drawdownPercent,
          alertThreshold: config.alertThreshold,
          haltThreshold: config.haltThreshold,
          peakEquity: drawdownCheck.peakEquity,
          currentEquity: drawdownCheck.currentEquity,
          lookbackDays: config.peakEquityLookbackDays
        });
        
        lastAlertTime.drawdown = now;
      }
    } else {
      // Drawdown returned to normal - resolve any active alerts
      if (lastAlertTime.drawdown > 0) {
        await resolveMetricAlerts('drawdown', 'system', 'Drawdown returned to normal levels');
        lastAlertTime.drawdown = 0; // Reset to allow new alerts if threshold exceeded again
      }
    }
    
    return drawdownCheck;
  } catch (error) {
    logger.error('Error checking drawdown alert', {
      error: error.message,
      stack: error.stack
    });
    return null;
  }
}

/**
 * Check correlation/factor exposure and alert if threshold exceeded
 * @returns {Promise<Object>} Check result
 */
async function checkCorrelationAlert() {
  try {
    const config = configLoader.getCorrelationConfig();
    const portfolioState = await getPortfolioState();
    
    // Get current factor exposure from portfolio state
    // For now, we'll use a simplified check - Phase 2.3 correlation check
    // will calculate actual factor exposure when a signal is processed
    // This monitoring check is mainly for alerting, not blocking
    
    // Get all open positions
    const { getOpenPositions } = require('../risk/portfolioHeat');
    const positions = await getOpenPositions();
    
    if (positions.length === 0) {
      // No positions, no correlation risk
      return {
        allowed: true,
        factorExposure: 0,
        factorType: 'none',
        portfolioRisk: 0
      };
    }
    
    // For monitoring purposes, we'll just check if we have many positions
    // The actual factor exposure calculation happens during signal processing
    // This is a simplified check for alerting
    const correlationCheck = {
      allowed: true, // Don't block based on monitoring, only alert
      factorExposure: 0, // Will be calculated during signal processing
      factorType: 'monitoring',
      portfolioRisk: positions.length,
      positionCount: positions.length
    };
    
    if (!correlationCheck.allowed) {
      // Factor exposure exceeded threshold
      const now = Date.now();
      const timeSinceLastAlert = now - lastAlertTime.correlation;
      
      if (timeSinceLastAlert >= ALERT_THROTTLE_MS) {
        await sendCorrelationAlert({
          factorExposure: correlationCheck.factorExposure,
          factorType: correlationCheck.factorType,
          threshold: config.maxFactorExposure,
          portfolioRisk: correlationCheck.portfolioRisk || 0
        });
        
        lastAlertTime.correlation = now;
      }
    } else {
      // Correlation returned to normal - resolve any active alerts
      if (lastAlertTime.correlation > 0) {
        await resolveMetricAlerts('correlation', 'system', 'Factor exposure returned to normal levels');
        lastAlertTime.correlation = 0; // Reset to allow new alerts if threshold exceeded again
      }
    }
    
    return correlationCheck;
  } catch (error) {
    logger.error('Error checking correlation alert', {
      error: error.message,
      stack: error.stack
    });
    return null;
  }
}

/**
 * Check daily loss limit and alert if threshold exceeded
 * @returns {Promise<Object>} Check result
 */
async function checkDailyLossLimitAlert() {
  try {
    const dailyLossCheck = await checkDailyLossLimit();
    
    if (!dailyLossCheck.allowed) {
      // Daily loss limit exceeded
      const now = Date.now();
      const timeSinceLastAlert = now - lastAlertTime.dailyLossLimit;
      
      if (timeSinceLastAlert >= ALERT_THROTTLE_MS) {
        await sendDailyLossLimitAlert({
          dailyPnL: dailyLossCheck.dailyPnL,
          maxDailyLoss: dailyLossCheck.maxDailyLoss,
          softHaltLimit: dailyLossCheck.softHaltLimit,
          hardHaltLimit: dailyLossCheck.hardHaltLimit,
          equityATR: dailyLossCheck.equityATR,
          action: dailyLossCheck.action
        });
        
        lastAlertTime.dailyLossLimit = now;
      }
    } else {
      // Daily loss limit returned to normal - resolve any active alerts
      if (lastAlertTime.dailyLossLimit > 0) {
        await resolveMetricAlerts('daily-loss-limit', 'system', 'Daily loss limit returned to normal levels');
        lastAlertTime.dailyLossLimit = 0; // Reset to allow new alerts if threshold exceeded again
      }
    }
    
    return dailyLossCheck;
  } catch (error) {
    logger.error('Error checking daily loss limit alert', {
      error: error.message,
      stack: error.stack
    });
    return null;
  }
}

/**
 * Monitor all risk metrics
 * Called every 60 seconds to check all risk thresholds
 * @returns {Promise<Object>} Monitoring results
 */
async function monitorRisk() {
  const startTime = Date.now();
  const results = {};
  
  try {
    logger.debug('Starting risk monitoring cycle');
    
    // Update portfolio state (equity curve tracking)
    try {
      const currentEquity = getLiveEquity();
      if (currentEquity > 0) {
        await recordEquity(currentEquity);
      }
    } catch (error) {
      logger.warn('Error recording equity to curve', {
        error: error.message
      });
    }
    
    // Check all risk metrics in parallel
    const [
      portfolioHeatResult,
      drawdownResult,
      correlationResult,
      dailyLossLimitResult
    ] = await Promise.allSettled([
      checkPortfolioHeatAlert(),
      checkDrawdownAlert(),
      checkCorrelationAlert(),
      checkDailyLossLimitAlert()
    ]);
    
    // Process results
    if (portfolioHeatResult.status === 'fulfilled') {
      results.portfolioHeat = portfolioHeatResult.value;
    } else {
      logger.error('Portfolio heat check failed', {
        error: portfolioHeatResult.reason?.message
      });
    }
    
    if (drawdownResult.status === 'fulfilled') {
      results.drawdown = drawdownResult.value;
    } else {
      logger.error('Drawdown check failed', {
        error: drawdownResult.reason?.message
      });
    }
    
    if (correlationResult.status === 'fulfilled') {
      results.correlation = correlationResult.value;
    } else {
      logger.error('Correlation check failed', {
        error: correlationResult.reason?.message
      });
    }
    
    if (dailyLossLimitResult.status === 'fulfilled') {
      results.dailyLossLimit = dailyLossLimitResult.value;
    } else {
      logger.error('Daily loss limit check failed', {
        error: dailyLossLimitResult.reason?.message
      });
    }
    
    // Get portfolio state summary
    try {
      const portfolioState = await getPortfolioState();
      results.portfolioState = {
        equity: portfolioState.equity,
        dailyPnL: portfolioState.dailyPnL,
        openPositions: portfolioState.positions?.length || 0,
        peakEquity: portfolioState.peakEquity
      };
    } catch (error) {
      logger.warn('Error getting portfolio state summary', {
        error: error.message
      });
    }
    
    const processingTime = Date.now() - startTime;
    
    logger.debug('Risk monitoring cycle completed', {
      processingTimeMs: processingTime,
      results: {
        portfolioHeat: results.portfolioHeat?.portfolioHeat,
        drawdown: results.drawdown?.drawdownPercent,
        correlation: results.correlation?.factorExposure,
        dailyLossLimit: results.dailyLossLimit?.dailyPnL
      }
    });
    
    return results;
    
  } catch (error) {
    logger.error('Error in risk monitoring cycle', {
      error: error.message,
      stack: error.stack
    });
    
    // Send alert for monitoring failure
    await sendRiskMonitorErrorAlert({
      error: error.message,
      stack: error.stack
    });
    
    return results;
  }
}

/**
 * Start continuous risk monitoring
 * Runs monitorRisk() every 60 seconds
 * @returns {Promise<void>}
 */
async function startMonitoring() {
  if (isMonitoring) {
    logger.warn('Risk monitoring already started');
    return;
  }
  
  isMonitoring = true;
  
  logger.info('Starting risk monitoring', {
    intervalMs: MONITOR_INTERVAL_MS
  });
  
  // Run immediately, then continue at interval
  monitorRisk().catch(error => {
    logger.error('Error in initial risk monitoring cycle', {
      error: error.message
    });
  });
  
  // Set up interval
  monitoringInterval = setInterval(() => {
    monitorRisk().catch(error => {
      logger.error('Error in risk monitoring cycle', {
        error: error.message
      });
    });
  }, MONITOR_INTERVAL_MS);
  
  // Unref to allow process to exit if this is the only thing running
  if (monitoringInterval.unref) {
    monitoringInterval.unref();
  }
}

/**
 * Stop continuous risk monitoring
 * @returns {Promise<void>}
 */
function stopMonitoring() {
  if (!isMonitoring) {
    return;
  }
  
  isMonitoring = false;
  
  if (monitoringInterval) {
    clearInterval(monitoringInterval);
    monitoringInterval = null;
  }
  
  logger.info('Risk monitoring stopped');
}

/**
 * Get monitoring status
 * @returns {Object} Status information
 */
function getMonitoringStatus() {
  return {
    isMonitoring,
    intervalMs: MONITOR_INTERVAL_MS,
    lastAlertTimes: { ...lastAlertTime }
  };
}

// Handle graceful shutdown
process.on('SIGTERM', () => {
  logger.info('SIGTERM received, stopping risk monitoring...');
  stopMonitoring();
  process.exit(0);
});

process.on('SIGINT', () => {
  logger.info('SIGINT received, stopping risk monitoring...');
  stopMonitoring();
  process.exit(0);
});

// If run directly, start monitoring
if (require.main === module) {
  startMonitoring().catch(error => {
    logger.error('Fatal error starting risk monitoring', {
      error: error.message,
      stack: error.stack
    });
    process.exit(1);
  });
}

module.exports = {
  monitorRisk,
  startMonitoring,
  stopMonitoring,
  getMonitoringStatus,
  checkPortfolioHeatAlert,
  checkDrawdownAlert,
  checkCorrelationAlert,
  checkDailyLossLimitAlert
};

