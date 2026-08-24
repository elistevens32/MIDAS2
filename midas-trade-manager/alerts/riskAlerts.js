/**
 * Risk Alerts Module
 * Phase 6.2: Enhanced Alert System Integration for Trade Manager
 * 
 * Provides specialized alert functions for Trade Manager risk metrics:
 * - Portfolio heat alerts
 * - Drawdown alerts
 * - Correlation alerts
 * - Daily loss limit alerts
 * 
 * Features:
 * - Standardized alert types and categories
 * - Alert correlation IDs for grouping related alerts
 * - Actionable alert messages
 * - Alert escalation logic
 * - Integration with existing alert-manager service
 */

const { sendAlert } = require('../../utils/alerting');
const { logger } = require('../../utils/logger');
const alertManager = require('../../services/alerting/alert-manager');
const redis = require('../../config/redisConfig');

// Alert type constants
const ALERT_TYPES = {
  PORTFOLIO_HEAT: 'portfolio-heat',
  PORTFOLIO_HEAT_WARNING: 'portfolio-heat-warning',
  PORTFOLIO_HEAT_CRITICAL: 'portfolio-heat-critical',
  DRAWDOWN: 'drawdown',
  DRAWDOWN_WARNING: 'drawdown-warning',
  DRAWDOWN_CRITICAL: 'drawdown-critical',
  CORRELATION: 'correlation-exposure',
  DAILY_LOSS_LIMIT: 'daily-loss-limit',
  DAILY_LOSS_LIMIT_WARNING: 'daily-loss-limit-warning',
  DAILY_LOSS_LIMIT_CRITICAL: 'daily-loss-limit-critical',
  SECTOR_EXPOSURE: 'sector-exposure',
  RISK_MONITOR_ERROR: 'risk-monitor-error'
};

// Alert category
const ALERT_CATEGORY = 'risk';

// Alert source
const ALERT_SOURCE = 'trade-manager-risk-monitor';

// Correlation ID prefix for grouping related alerts
const CORRELATION_PREFIX = 'risk-monitor';

/**
 * Generate correlation ID for risk alerts
 * Groups alerts by metric type and date
 * @param {string} metricType - Metric type (e.g., 'portfolio-heat', 'drawdown')
 * @returns {string} Correlation ID
 */
function generateCorrelationId(metricType) {
  const date = new Date();
  const dateStr = date.toISOString().split('T')[0]; // YYYY-MM-DD
  return `${CORRELATION_PREFIX}:${metricType}:${dateStr}`;
}

/**
 * Check if alert should be escalated
 * Escalates if same alert type has been active for extended period
 * @param {string} alertType - Alert type
 * @param {number} escalationMinutes - Minutes before escalation (default: 30)
 * @returns {Promise<boolean>} True if should escalate
 */
async function shouldEscalateAlert(alertType, escalationMinutes = 30) {
  try {
    const key = `midas:alert:escalation:${alertType}`;
    const firstAlertTime = await redis.get(key);
    
    if (!firstAlertTime) {
      // First occurrence - set timestamp
      await redis.setex(key, 3600, Date.now().toString()); // 1 hour TTL
      return false;
    }
    
    const timeSinceFirstAlert = Date.now() - parseInt(firstAlertTime, 10);
    const escalationMs = escalationMinutes * 60 * 1000;
    
    return timeSinceFirstAlert >= escalationMs;
  } catch (error) {
    logger.error('Error checking alert escalation', {
      alertType,
      error: error.message
    });
    return false;
  }
}

/**
 * Clear escalation timestamp when alert resolves
 * @param {string} alertType - Alert type
 * @returns {Promise<void>}
 */
async function clearEscalation(alertType) {
  try {
    const key = `midas:alert:escalation:${alertType}`;
    await redis.del(key);
  } catch (error) {
    logger.warn('Error clearing escalation timestamp', {
      alertType,
      error: error.message
    });
  }
}

/**
 * Send portfolio heat alert
 * @param {Object} params - Alert parameters
 * @param {number} params.portfolioHeat - Current portfolio heat (0-1)
 * @param {number} params.threshold - Threshold that was exceeded
 * @param {string} params.action - Action taken ('REDUCE_SIZE', 'HALT_ALL')
 * @param {number} params.dollarRisk - Total dollar risk
 * @param {number} params.equity - Current equity
 * @returns {Promise<Object|null>} Created alert or null
 */
async function sendPortfolioHeatAlert(params) {
  const { portfolioHeat, threshold, action, dollarRisk, equity } = params;
  
  const isCritical = action === 'HALT_ALL';
  const alertType = isCritical ? ALERT_TYPES.PORTFOLIO_HEAT_CRITICAL : ALERT_TYPES.PORTFOLIO_HEAT_WARNING;
  const severity = isCritical ? 'critical' : 'warning';
  
  const title = `Portfolio Heat ${isCritical ? 'Critical' : 'Warning'}`;
  const message = `Portfolio heat is ${(portfolioHeat * 100).toFixed(2)}% (threshold: ${(threshold * 100).toFixed(2)}%). ` +
    `${isCritical ? 'All trading halted.' : 'Position sizes reduced by 50%.'} ` +
    `Total dollar risk: $${dollarRisk.toFixed(2)}. Current equity: $${equity.toFixed(2)}.`;
  
  const correlationId = generateCorrelationId('portfolio-heat');
  
  // Check for escalation
  const shouldEscalate = await shouldEscalateAlert(alertType);
  if (shouldEscalate && isCritical) {
    // Escalate critical alerts after 30 minutes
    const escalatedMessage = `🚨 ESCALATED: ${message} This alert has been active for over 30 minutes. Immediate action required.`;
    
    return await sendAlert({
      type: alertType,
      category: ALERT_CATEGORY,
      severity: 'critical',
      title: `🚨 ESCALATED: ${title}`,
      message: escalatedMessage,
      context_data: {
        portfolioHeat,
        threshold,
        action,
        dollarRisk,
        equity,
        escalated: true,
        escalationMinutes: 30
      },
      source: ALERT_SOURCE,
      correlation_id: correlationId
    });
  }
  
  return await sendAlert({
    type: alertType,
    category: ALERT_CATEGORY,
    severity,
    title,
    message,
    context_data: {
      portfolioHeat,
      threshold,
      action,
      dollarRisk,
      equity,
      escalated: false
    },
    source: ALERT_SOURCE,
    correlation_id: correlationId
  });
}

/**
 * Send drawdown alert
 * @param {Object} params - Alert parameters
 * @param {number} params.drawdownPercent - Current drawdown (0-1)
 * @param {number} params.alertThreshold - Alert threshold
 * @param {number} params.haltThreshold - Halt threshold
 * @param {number} params.peakEquity - Peak equity
 * @param {number} params.currentEquity - Current equity
 * @param {number} params.lookbackDays - Lookback period in days
 * @returns {Promise<Object|null>} Created alert or null
 */
async function sendDrawdownAlert(params) {
  const { drawdownPercent, alertThreshold, haltThreshold, peakEquity, currentEquity, lookbackDays } = params;
  
  const isCritical = drawdownPercent >= haltThreshold;
  const alertType = isCritical ? ALERT_TYPES.DRAWDOWN_CRITICAL : ALERT_TYPES.DRAWDOWN_WARNING;
  const severity = isCritical ? 'critical' : 'warning';
  
  const title = `Drawdown ${isCritical ? 'Critical' : 'Warning'}`;
  const message = `Portfolio drawdown is ${(drawdownPercent * 100).toFixed(2)}% from ${lookbackDays}-day peak equity ` +
    `(alert threshold: ${(alertThreshold * 100).toFixed(2)}%, halt threshold: ${(haltThreshold * 100).toFixed(2)}%). ` +
    `${isCritical ? 'All trading halted.' : 'Monitor closely.'} ` +
    `Peak equity: $${peakEquity.toFixed(2)}, Current equity: $${currentEquity.toFixed(2)}.`;
  
  const correlationId = generateCorrelationId('drawdown');
  
  // Check for escalation
  const shouldEscalate = await shouldEscalateAlert(alertType);
  if (shouldEscalate && isCritical) {
    const escalatedMessage = `🚨 ESCALATED: ${message} This alert has been active for over 30 minutes. Immediate action required.`;
    
    return await sendAlert({
      type: alertType,
      category: ALERT_CATEGORY,
      severity: 'critical',
      title: `🚨 ESCALATED: ${title}`,
      message: escalatedMessage,
      context_data: {
        drawdownPercent,
        alertThreshold,
        haltThreshold,
        peakEquity,
        currentEquity,
        lookbackDays,
        escalated: true,
        escalationMinutes: 30
      },
      source: ALERT_SOURCE,
      correlation_id: correlationId
    });
  }
  
  return await sendAlert({
    type: alertType,
    category: ALERT_CATEGORY,
    severity,
    title,
    message,
    context_data: {
      drawdownPercent,
      alertThreshold,
      haltThreshold,
      peakEquity,
      currentEquity,
      lookbackDays,
      escalated: false
    },
    source: ALERT_SOURCE,
    correlation_id: correlationId
  });
}

/**
 * Send correlation/factor exposure alert
 * @param {Object} params - Alert parameters
 * @param {number} params.factorExposure - Factor exposure (0-1)
 * @param {string} params.factorType - Factor type ('momentum', 'mean_reversion', 'carry')
 * @param {number} params.threshold - Max factor exposure threshold
 * @param {number} params.portfolioRisk - Total portfolio risk
 * @returns {Promise<Object|null>} Created alert or null
 */
async function sendCorrelationAlert(params) {
  const { factorExposure, factorType, threshold, portfolioRisk } = params;
  
  const title = 'Factor Exposure Exceeded';
  const message = `Factor exposure (${factorType}) is ${(factorExposure * 100).toFixed(2)}% of portfolio risk ` +
    `(max: ${(threshold * 100).toFixed(2)}%). New positions blocked. ` +
    `Total portfolio risk: $${portfolioRisk.toFixed(2)}.`;
  
  const correlationId = generateCorrelationId('correlation');
  
  return await sendAlert({
    type: ALERT_TYPES.CORRELATION,
    category: ALERT_CATEGORY,
    severity: 'warning',
    title,
    message,
    context_data: {
      factorExposure,
      factorType,
      threshold,
      portfolioRisk
    },
    source: ALERT_SOURCE,
    correlation_id: correlationId
  });
}

/**
 * Send daily loss limit alert
 * @param {Object} params - Alert parameters
 * @param {number} params.dailyPnL - Daily P&L
 * @param {number} params.maxDailyLoss - Max daily loss limit
 * @param {number} params.softHaltLimit - Soft halt limit
 * @param {number} params.hardHaltLimit - Hard halt limit
 * @param {number} params.equityATR - Equity ATR (volatility measure)
 * @param {string} params.action - Action taken ('SOFT_HALT', 'HARD_HALT')
 * @returns {Promise<Object|null>} Created alert or null
 */
async function sendDailyLossLimitAlert(params) {
  const { dailyPnL, maxDailyLoss, softHaltLimit, hardHaltLimit, equityATR, action } = params;
  
  const isCritical = action === 'HARD_HALT';
  const alertType = isCritical ? ALERT_TYPES.DAILY_LOSS_LIMIT_CRITICAL : ALERT_TYPES.DAILY_LOSS_LIMIT_WARNING;
  const severity = isCritical ? 'critical' : 'warning';
  
  const title = `Daily Loss Limit ${isCritical ? 'Critical' : 'Warning'}`;
  const message = `Daily P&L is $${dailyPnL.toFixed(2)} ` +
    `(${isCritical ? 'HARD' : 'SOFT'} halt threshold: $${maxDailyLoss.toFixed(2)}). ` +
    `${isCritical ? 'All trading halted.' : 'Position sizes reduced.'} ` +
    `Equity ATR: ${equityATR ? `$${equityATR.toFixed(2)}` : 'N/A'} (volatility-scaled limit).`;
  
  const correlationId = generateCorrelationId('daily-loss-limit');
  
  // Check for escalation
  const shouldEscalate = await shouldEscalateAlert(alertType);
  if (shouldEscalate && isCritical) {
    const escalatedMessage = `🚨 ESCALATED: ${message} This alert has been active for over 30 minutes. Immediate action required.`;
    
    return await sendAlert({
      type: alertType,
      category: ALERT_CATEGORY,
      severity: 'critical',
      title: `🚨 ESCALATED: ${title}`,
      message: escalatedMessage,
      context_data: {
        dailyPnL,
        maxDailyLoss,
        softHaltLimit,
        hardHaltLimit,
        equityATR,
        action,
        escalated: true,
        escalationMinutes: 30
      },
      source: ALERT_SOURCE,
      correlation_id: correlationId
    });
  }
  
  return await sendAlert({
    type: alertType,
    category: ALERT_CATEGORY,
    severity,
    title,
    message,
    context_data: {
      dailyPnL,
      maxDailyLoss,
      softHaltLimit,
      hardHaltLimit,
      equityATR,
      action,
      escalated: false
    },
    source: ALERT_SOURCE,
    correlation_id: correlationId
  });
}

/**
 * Send sector exposure alert
 * @param {Object} params - Alert parameters
 * @param {string} params.sector - Sector name
 * @param {number} params.exposure - Current exposure (contracts)
 * @param {number} params.limit - Max exposure limit
 * @param {Array} params.symbols - Symbols in sector
 * @returns {Promise<Object|null>} Created alert or null
 */
async function sendSectorExposureAlert(params) {
  const { sector, exposure, limit, symbols } = params;
  
  const title = 'Sector Exposure Exceeded';
  const message = `Sector exposure (${sector}) is ${exposure} contracts (max: ${limit}). ` +
    `New positions blocked. Symbols: ${symbols.join(', ')}.`;
  
  const correlationId = generateCorrelationId('sector-exposure');
  
  return await sendAlert({
    type: ALERT_TYPES.SECTOR_EXPOSURE,
    category: ALERT_CATEGORY,
    severity: 'warning',
    title,
    message,
    context_data: {
      sector,
      exposure,
      limit,
      symbols
    },
    source: ALERT_SOURCE,
    correlation_id: correlationId
  });
}

/**
 * Resolve all alerts for a metric type
 * Called when risk metric returns to normal levels
 * @param {string} metricType - Metric type (e.g., 'portfolio-heat', 'drawdown')
 * @param {string} resolvedBy - Who resolved (default: 'system')
 * @param {string} resolutionNotes - Optional resolution notes
 * @returns {Promise<number>} Number of alerts resolved
 */
async function resolveMetricAlerts(metricType, resolvedBy = 'system', resolutionNotes = null) {
  try {
    const correlationId = generateCorrelationId(metricType);
    
    // Get all unresolved alerts for this correlation ID
    const unresolvedAlerts = await alertManager.getUnresolvedAlertsByCorrelationId(correlationId);
    
    if (unresolvedAlerts.length === 0) {
      return 0;
    }
    
    // Resolve all alerts
    const alertIds = unresolvedAlerts.map(alert => alert.id);
    const resolvedCount = await alertManager.resolveMultipleAlerts(
      alertIds,
      resolvedBy,
      resolutionNotes || `Risk metric ${metricType} returned to normal levels`
    );
    
    // Clear escalation timestamp
    await clearEscalation(metricType);
    
    logger.info('Resolved metric alerts', {
      metricType,
      resolvedCount,
      resolvedBy
    });
    
    return resolvedCount;
  } catch (error) {
    logger.error('Error resolving metric alerts', {
      metricType,
      error: error.message
    });
    return 0;
  }
}

/**
 * Send risk monitor error alert
 * @param {Object} params - Error parameters
 * @param {string} params.error - Error message
 * @param {string} params.stack - Error stack trace
 * @param {string} params.metric - Metric that failed (optional)
 * @returns {Promise<Object|null>} Created alert or null
 */
async function sendRiskMonitorErrorAlert(params) {
  const { error, stack, metric } = params;
  
  const title = 'Risk Monitor Error';
  const message = `Risk monitoring cycle failed${metric ? ` while checking ${metric}` : ''}: ${error}`;
  
  return await sendAlert({
    type: ALERT_TYPES.RISK_MONITOR_ERROR,
    category: 'system',
    severity: 'warning',
    title,
    message,
    context_data: {
      error,
      stack,
      metric
    },
    source: ALERT_SOURCE
  });
}

module.exports = {
  ALERT_TYPES,
  ALERT_CATEGORY,
  ALERT_SOURCE,
  sendPortfolioHeatAlert,
  sendDrawdownAlert,
  sendCorrelationAlert,
  sendDailyLossLimitAlert,
  sendSectorExposureAlert,
  sendRiskMonitorErrorAlert,
  resolveMetricAlerts,
  generateCorrelationId,
  shouldEscalateAlert,
  clearEscalation
};

