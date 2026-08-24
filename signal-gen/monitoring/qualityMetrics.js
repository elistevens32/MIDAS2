/**
 * Signal Quality Metrics
 * 
 * Phase 10.1: Signal Quality Metrics
 * 
 * Calculates quality metrics for signal generation deployments:
 * - Signal generation rate (signals per bar)
 * - Signal-to-fill rate (% of signals that fill)
 * - Average confidence score
 * - Win rate (if fills tracked)
 * 
 * Detects anomalies:
 * - Too many signals (spam)
 * - Too few signals (broken)
 * - Low fill rate (signals not actionable)
 * - Declining confidence (strategy degrading)
 */

const pool = require('../../config/dbConfig');
const configLoader = require('../config/configLoader');
const { logger } = require('../../utils/logger');

/**
 * Parse time window string to milliseconds
 * 
 * @param {string} timeWindow - Time window string ('1h', '24h', '7d')
 * @returns {number} Milliseconds
 */
function parseTimeWindow(timeWindow) {
  if (!timeWindow || typeof timeWindow !== 'string') {
    throw new Error('Invalid time window format');
  }

  const match = timeWindow.match(/^(\d+)([hd])$/);
  if (!match) {
    throw new Error(`Invalid time window format: ${timeWindow}. Expected format: '1h', '24h', '7d'`);
  }

  const value = parseInt(match[1], 10);
  const unit = match[2];

  if (unit === 'h') {
    return value * 60 * 60 * 1000; // hours to milliseconds
  } else if (unit === 'd') {
    return value * 24 * 60 * 60 * 1000; // days to milliseconds
  }

  throw new Error(`Unsupported time unit: ${unit}`);
}

/**
 * Calculate time boundary for time window
 * 
 * @param {string} timeWindow - Time window string ('1h', '24h', '7d')
 * @returns {Date} Start time (now - timeWindow)
 */
function getTimeWindowStart(timeWindow) {
  const now = new Date();
  const windowMs = parseTimeWindow(timeWindow);
  return new Date(now.getTime() - windowMs);
}

/**
 * Estimate number of bars in time window based on deployment timeframe
 * 
 * @param {string} timeframe - Deployment timeframe ('1m', '5m', '15m', '1h', 'daily')
 * @param {string} timeWindow - Time window string ('1h', '24h', '7d')
 * @returns {number} Estimated number of bars
 */
function estimateBarsInWindow(timeframe, timeWindow) {
  const windowMs = parseTimeWindow(timeWindow);
  
  // Convert timeframe to milliseconds per bar
  const timeframeMs = {
    '1m': 60 * 1000,
    '5m': 5 * 60 * 1000,
    '15m': 15 * 60 * 1000,
    '1h': 60 * 60 * 1000,
    'daily': 24 * 60 * 60 * 1000
  };

  const barMs = timeframeMs[timeframe] || timeframeMs['5m']; // Default to 5m
  
  // Estimate bars (accounting for market hours: ~6.5 hours per day for intraday)
  if (timeframe === 'daily') {
    // For daily bars, count trading days
    const days = windowMs / (24 * 60 * 60 * 1000);
    return Math.floor(days * 0.71); // ~252 trading days / 365 calendar days
  } else {
    // For intraday bars, assume 6.5 hours of trading per day
    const tradingHoursPerDay = 6.5;
    const totalHours = windowMs / (60 * 60 * 1000);
    const tradingHours = totalHours * (tradingHoursPerDay / 24);
    return Math.floor(tradingHours * (60 * 60 * 1000 / barMs));
  }
}

/**
 * Calculate signal quality metrics for a deployment
 * 
 * @param {number} deploymentId - Deployment ID
 * @param {string} [timeWindow] - Time window ('1h', '24h', '7d'). Defaults to config default (24h)
 * @returns {Promise<Object>} Quality metrics object
 */
async function calculateSignalQuality(deploymentId, timeWindow = null) {
  try {
    const config = configLoader.loadConfig();
    const defaultWindow = config.monitoring?.qualityMetricsWindows?.[1] || '24h';
    const window = timeWindow || defaultWindow;

    // Validate time window is in available windows
    const availableWindows = config.monitoring?.qualityMetricsWindows || ['1h', '24h', '7d'];
    if (!availableWindows.includes(window)) {
      throw new Error(`Time window ${window} not in available windows: ${availableWindows.join(', ')}`);
    }

    // Get deployment info to determine timeframe
    const deploymentResult = await pool.query(
      `SELECT id, symbol, timeframe FROM strategy_deployments WHERE id = $1`,
      [deploymentId]
    );

    if (deploymentResult.rows.length === 0) {
      throw new Error(`Deployment ${deploymentId} not found`);
    }

    const deployment = deploymentResult.rows[0];
    const timeframe = deployment.timeframe || '5m'; // Default to 5m

    // Calculate time boundary
    const startTime = getTimeWindowStart(window);

    // Query signals for deployment in time window
    const signalsResult = await pool.query(
      `SELECT 
        id,
        signal_id,
        status,
        confidence,
        created_at,
        blocked_by_tsn
      FROM trade_signals
      WHERE deployment_id = $1
        AND created_at >= $2
        AND created_at <= NOW()
      ORDER BY created_at DESC`,
      [deploymentId, startTime]
    );

    const signals = signalsResult.rows;
    const totalSignals = signals.length;

    // Calculate metrics
    const signalsGenerated = totalSignals;
    const signalsFilled = signals.filter(s => s.status === 'FILLED').length;
    const signalsBlocked = signals.filter(s => s.blocked_by_tsn === true).length;
    const signalsPending = signals.filter(s => s.status === 'PENDING').length;
    const signalsProcessed = signals.filter(s => s.status === 'PROCESSED').length;

    // Fill rate: % of non-blocked signals that fill
    // Only count signals that weren't blocked by TSN filters
    const actionableSignals = signals.filter(s => s.blocked_by_tsn === false);
    const fillRate = actionableSignals.length > 0
      ? signalsFilled / actionableSignals.length
      : 0;

    // Average confidence score
    const confidenceScores = signals
      .filter(s => s.confidence !== null && s.confidence !== undefined)
      .map(s => s.confidence);
    const avgConfidence = confidenceScores.length > 0
      ? confidenceScores.reduce((sum, c) => sum + c, 0) / confidenceScores.length
      : null;

    // Signal generation rate (signals per bar)
    const estimatedBars = estimateBarsInWindow(timeframe, window);
    const signalRate = estimatedBars > 0
      ? signalsGenerated / estimatedBars
      : 0;

    // Win rate calculation (if fills tracked)
    // For now, we'll need to link to positions table to calculate win rate
    // This is optional and may not be available immediately
    let winRate = null;
    try {
      // Try to calculate win rate from positions table
      // Link via deployment_id and check realized_pnl
      const positionsResult = await pool.query(
        `SELECT 
          COUNT(*) as total_positions,
          COUNT(CASE WHEN realized_pnl > 0 THEN 1 END) as winning_positions
        FROM positions
        WHERE strategy_id IN (
          SELECT strategy_id FROM strategy_deployments WHERE id = $1
        )
        AND opened_at >= $2
        AND status = 'CLOSED'`,
        [deploymentId, startTime]
      );

      if (positionsResult.rows.length > 0) {
        const row = positionsResult.rows[0];
        const totalPositions = parseInt(row.total_positions, 10);
        const winningPositions = parseInt(row.winning_positions, 10);
        
        if (totalPositions > 0) {
          winRate = winningPositions / totalPositions;
        }
      }
    } catch (error) {
      // Win rate calculation is optional - don't fail if positions table doesn't exist or query fails
      logger.debug('Could not calculate win rate', {
        deploymentId,
        error: error.message
      });
    }

    return {
      deploymentId,
      timeWindow: window,
      signalsGenerated,
      signalsFilled,
      signalsBlocked,
      signalsPending,
      signalsProcessed,
      fillRate,
      avgConfidence,
      signalRate,
      winRate,
      estimatedBars,
      calculatedAt: new Date()
    };

  } catch (error) {
    logger.error('Error calculating signal quality metrics', {
      deploymentId,
      timeWindow,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Detect anomalies in signal quality metrics
 * 
 * @param {Object} metrics - Quality metrics object from calculateSignalQuality()
 * @returns {Object} Anomaly flags object
 */
function detectAnomalies(metrics) {
  const anomalies = {
    tooManySignals: false,
    tooFewSignals: false,
    lowFillRate: false,
    decliningConfidence: false,
    noSignals: false
  };

  if (!metrics) {
    return anomalies;
  }

  // Anomaly 1: Too many signals (spam)
  // Threshold: > 0.5 signals per bar (more than 1 signal every 2 bars)
  if (metrics.signalRate > 0.5) {
    anomalies.tooManySignals = true;
  }

  // Anomaly 2: Too few signals (broken)
  // Threshold: < 0.01 signals per bar (less than 1 signal per 100 bars)
  // But only if we expect signals (estimated bars > 50)
  if (metrics.estimatedBars > 50 && metrics.signalRate < 0.01) {
    anomalies.tooFewSignals = true;
  }

  // Anomaly 3: No signals at all
  if (metrics.signalsGenerated === 0 && metrics.estimatedBars > 20) {
    anomalies.noSignals = true;
  }

  // Anomaly 4: Low fill rate (signals not actionable)
  // Threshold: < 10% fill rate (if we have actionable signals)
  const actionableSignals = metrics.signalsGenerated - metrics.signalsBlocked;
  if (actionableSignals > 10 && metrics.fillRate < 0.1) {
    anomalies.lowFillRate = true;
  }

  // Anomaly 5: Declining confidence
  // This requires historical comparison, so we'll check if confidence is very low
  // Threshold: < 30 average confidence (very low)
  if (metrics.avgConfidence !== null && metrics.avgConfidence < 30) {
    anomalies.decliningConfidence = true;
  }

  // Calculate overall anomaly score
  const anomalyCount = Object.values(anomalies).filter(v => v === true).length;
  const hasAnomalies = anomalyCount > 0;

  return {
    ...anomalies,
    hasAnomalies,
    anomalyCount
  };
}

module.exports = {
  calculateSignalQuality,
  detectAnomalies,
  parseTimeWindow,
  getTimeWindowStart,
  estimateBarsInWindow
};

