/**
 * Weekly Decay Reporter
 * Phase 2.5.6: R-Multiple Decay Detection & Alerting
 * 
 * Automatic weekly decay detection and alerting for all live strategies.
 * Runs every Friday at 18:00 EST.
 * 
 * Detects:
 * - Sharpe decay: Rolling 90-day Sharpe < 75% of original backtest Sharpe
 * - R-Multiple decay: Current avg_r_multiple < 1.7 and was previously > 2.0
 * 
 * Sends alerts via email and Slack when decay is detected.
 */

const pool = require('../../config/dbConfig');
const moment = require('moment-timezone');
const { emailQueue } = require('../queues');
const { logger } = require('../../utils/logger');
const { sendEmail } = require('../../config/email/emailService');
const alertManager = require('../../services/alerting/alert-manager');
const { ELITE_TIER_TARGETS } = require('../../utils/rMultipleTargets');

// Set timezone to EST for all operations
moment.tz.setDefault('America/New_York');

const jobConfig = {
  name: 'weekly-decay-reporter',
  description: 'Phase 2.5.6: Weekly decay detection and alerting for live strategies',
  queue: 'email-queue',
  cron: '0 18 * * 5', // Every Friday at 18:00 EST
  data: {
    type: 'decay-report',
    reportType: 'weekly'
  },
  options: {
    removeOnComplete: 10,
    removeOnFail: 5,
    attempts: 2,
    timeout: 300000, // 5 minutes timeout (may need to process many strategies)
    priority: 3 // Medium priority (important alerts)
  }
};

/**
 * Get all live strategies with their backtest and shadow mode data
 * Phase 2.2 - Check 7: Enhanced to include shadow mode comparisons
 * @returns {Promise<Array>} Array of strategy objects with backtest and shadow mode info
 */
async function getLiveStrategies() {
  try {
    const query = `
      SELECT 
        s.id,
        s.name,
        s.strategy_file,
        s.bar_type,
        s.sharpe as current_sharpe,
        s.avg_r_multiple as current_avg_r_multiple,
        s.r_multiple_distribution as current_r_multiple_distribution,
        s.active,
        s.updated_at,
        -- Get latest backtest run
        br.id as backtest_run_id,
        br.sharpe_ratio as backtest_sharpe,
        br.avg_r_multiple as backtest_avg_r_multiple,
        br.total_trades as backtest_total_trades,
        br.from_date as backtest_start_date,
        br.to_date as backtest_end_date,
        br.created_at as backtest_created_at,
        -- Phase 2.2 - Check 7: Get shadow mode comparison
        sm.id as shadow_mode_id,
        sm.live_total_pnl as shadow_live_pnl,
        sm.backtest_total_pnl as shadow_backtest_pnl,
        sm.pnl_deviation_percent as shadow_pnl_deviation_percent,
        sm.live_trades as shadow_live_trades,
        sm.backtest_trades as shadow_backtest_trades,
        sm.days_tracked as shadow_days_tracked,
        sm.status as shadow_status,
        sm.comparison_start_date as shadow_start_date
      FROM strategies s
      LEFT JOIN LATERAL (
        SELECT *
        FROM backtest_runs
        WHERE strategy_id = s.id
          AND status = 'completed'
        ORDER BY created_at DESC
        LIMIT 1
      ) br ON true
      LEFT JOIN LATERAL (
        SELECT *
        FROM backtest_shadow_mode
        WHERE strategy_id = s.id
          AND status IN ('TRACKING', 'ALERTED')
        ORDER BY created_at DESC
        LIMIT 1
      ) sm ON true
      WHERE s.active = true
      ORDER BY s.name
    `;

    const result = await pool.query(query);
    return result.rows.map(row => ({
      id: row.id,
      name: row.name,
      strategyFile: row.strategy_file,
      symbol: null, // Strategies table doesn't have symbol column
      barType: row.bar_type,
      currentSharpe: row.current_sharpe ? parseFloat(row.current_sharpe) : null,
      currentAvgRMultiple: row.current_avg_r_multiple ? parseFloat(row.current_avg_r_multiple) : null,
      currentRMultipleDistribution: row.current_r_multiple_distribution,
      active: row.active,
      updatedAt: row.updated_at,
      backtest: row.backtest_run_id ? {
        id: row.backtest_run_id,
        sharpe: row.backtest_sharpe ? parseFloat(row.backtest_sharpe) : null,
        avgRMultiple: row.backtest_avg_r_multiple ? parseFloat(row.backtest_avg_r_multiple) : null,
        totalTrades: row.backtest_total_trades,
        startDate: row.backtest_start_date,
        endDate: row.backtest_end_date,
        createdAt: row.backtest_created_at
      } : null,
      // Phase 2.2 - Check 7: Shadow mode comparison data
      shadowMode: row.shadow_mode_id ? {
        id: row.shadow_mode_id,
        livePnL: row.shadow_live_pnl ? parseFloat(row.shadow_live_pnl) : 0,
        backtestPnL: row.shadow_backtest_pnl ? parseFloat(row.shadow_backtest_pnl) : 0,
        pnlDeviationPercent: row.shadow_pnl_deviation_percent ? parseFloat(row.shadow_pnl_deviation_percent) : 0,
        liveTrades: row.shadow_live_trades || 0,
        backtestTrades: row.shadow_backtest_trades || 0,
        daysTracked: row.shadow_days_tracked || 0,
        status: row.shadow_status,
        startDate: row.shadow_start_date
      } : null
    }));
  } catch (error) {
    logger.error('Error fetching live strategies:', error);
    throw error;
  }
}

/**
 * Calculate rolling 90-day Sharpe for a strategy
 * This is a simplified version - full implementation would calculate from live trades
 * @param {Object} strategy - Strategy object
 * @returns {Promise<number|null>} Rolling 90-day Sharpe or null if not available
 */
async function calculateRolling90DaySharpe(strategy) {
  // TODO: Implement actual rolling 90-day Sharpe calculation from live trades
  // For now, we'll use the current Sharpe as a proxy
  // In production, this should calculate from strategy_live_pnl table
  // with a 90-day rolling window
  
  try {
    // Query live trades from last 90 days
    const query = `
      SELECT 
        pnl,
        entry_date,
        exit_date
      FROM strategy_live_pnl
      WHERE strategy_id = $1
        AND exit_date >= NOW() - INTERVAL '90 days'
        AND exit_date IS NOT NULL
      ORDER BY exit_date DESC
    `;
    
    const result = await pool.query(query, [strategy.id]);
    
    if (result.rows.length < 10) {
      // Not enough trades for reliable Sharpe calculation
      return null;
    }
    
    // Calculate returns
    const returns = result.rows.map(row => parseFloat(row.pnl) || 0);
    
    // Calculate Sharpe (simplified - assumes daily returns)
    const mean = returns.reduce((sum, r) => sum + r, 0) / returns.length;
    const variance = returns.reduce((sum, r) => sum + Math.pow(r - mean, 2), 0) / returns.length;
    const stdDev = Math.sqrt(variance);
    
    if (stdDev === 0) return null;
    
    // Annualized Sharpe (assuming ~252 trading days)
    const sharpe = (mean / stdDev) * Math.sqrt(252);
    
    return sharpe;
  } catch (error) {
    logger.warn('Error calculating rolling 90-day Sharpe:', error);
    return null;
  }
}

/**
 * Detect R-Multiple decay
 * @param {Object} strategy - Strategy object with current and backtest R-Multiple
 * @returns {Object|null} Decay detection result or null if no decay
 */
function detectRMultipleDecay(strategy) {
  const currentR = strategy.currentAvgRMultiple;
  const backtestR = strategy.backtest?.avgRMultiple;
  
  // Need both values to detect decay
  if (currentR === null || currentR === undefined || backtestR === null || backtestR === undefined) {
    return null;
  }
  
  // Decay condition: current R < high severity threshold AND was previously > backtest minimum
  // Uses centralized targets from utils/rMultipleTargets.js
  if (currentR < ELITE_TIER_TARGETS.DECAY.HIGH_SEVERITY_THRESHOLD && 
      backtestR > ELITE_TIER_TARGETS.DECAY.HIGH_SEVERITY_BACKTEST_MIN) {
    return {
      type: 'R_MULTIPLE_DECAY',
      severity: 'high',
      currentR: currentR,
      backtestR: backtestR,
      decay: backtestR - currentR,
      decayPercent: ((backtestR - currentR) / backtestR) * 100,
      message: `R-Multiple decay detected: Current ${currentR.toFixed(2)} < ${ELITE_TIER_TARGETS.DECAY.HIGH_SEVERITY_THRESHOLD} (was ${backtestR.toFixed(2)})`
    };
  }
  
  // Warning condition: current R < warning percentage * backtest R
  // Uses centralized targets from utils/rMultipleTargets.js
  if (currentR < ELITE_TIER_TARGETS.DECAY.WARNING_PERCENTAGE * backtestR) {
    return {
      type: 'R_MULTIPLE_DECAY',
      severity: 'warning',
      currentR: currentR,
      backtestR: backtestR,
      decay: backtestR - currentR,
      decayPercent: ((backtestR - currentR) / backtestR) * 100,
      message: `R-Multiple decay warning: Current ${currentR.toFixed(2)} is ${((1 - currentR / backtestR) * 100).toFixed(1)}% below backtest ${backtestR.toFixed(2)}`
    };
  }
  
  return null;
}

/**
 * Detect Sharpe decay
 * @param {Object} strategy - Strategy object with current and backtest Sharpe
 * @param {number|null} rollingSharpe - Rolling 90-day Sharpe
 * @returns {Object|null} Decay detection result or null if no decay
 */
function detectSharpeDecay(strategy, rollingSharpe) {
  const backtestSharpe = strategy.backtest?.sharpe;
  
  // Use rolling Sharpe if available, otherwise use current Sharpe
  const currentSharpe = rollingSharpe !== null ? rollingSharpe : strategy.currentSharpe;
  
  if (currentSharpe === null || currentSharpe === undefined || backtestSharpe === null || backtestSharpe === undefined) {
    return null;
  }
  
  // Decay condition: current Sharpe < 75% of backtest Sharpe
  if (currentSharpe < 0.75 * backtestSharpe) {
    return {
      type: 'SHARPE_DECAY',
      severity: 'high',
      currentSharpe: currentSharpe,
      backtestSharpe: backtestSharpe,
      decay: backtestSharpe - currentSharpe,
      decayPercent: ((backtestSharpe - currentSharpe) / backtestSharpe) * 100,
      message: `Sharpe decay detected: Current ${currentSharpe.toFixed(2)} < 75% of backtest ${backtestSharpe.toFixed(2)}`
    };
  }
  
  return null;
}

/**
 * Phase 2.2 - Check 7: Detect shadow mode deviation
 * Compares live vs shadow vs original backtest performance
 * @param {Object} strategy - Strategy object with shadow mode data
 * @returns {Object|null} Shadow mode deviation result or null if no deviation
 */
function detectShadowModeDeviation(strategy) {
  const shadowMode = strategy.shadowMode;
  
  // Need shadow mode data to detect deviation
  if (!shadowMode || shadowMode.daysTracked < 7) {
    return null; // Need at least 7 days of tracking
  }
  
  // Deviation threshold: 3% (from shadow mode alert threshold)
  const threshold = 3.0;
  
  // Check if deviation exceeds threshold
  if (Math.abs(shadowMode.pnlDeviationPercent) > threshold) {
    return {
      type: 'SHADOW_MODE_DEVIATION',
      severity: Math.abs(shadowMode.pnlDeviationPercent) > 5.0 ? 'high' : 'warning',
      livePnL: shadowMode.livePnL,
      shadowBacktestPnL: shadowMode.backtestPnL,
      originalBacktestPnL: strategy.backtest?.totalPnL || null,
      deviationPercent: shadowMode.pnlDeviationPercent,
      daysTracked: shadowMode.daysTracked,
      liveTrades: shadowMode.liveTrades,
      shadowBacktestTrades: shadowMode.backtestTrades,
      message: `Shadow mode deviation: Live P&L ($${shadowMode.livePnL.toFixed(2)}) differs from shadow backtest ($${shadowMode.backtestPnL.toFixed(2)}) by ${Math.abs(shadowMode.pnlDeviationPercent).toFixed(2)}%`
    };
  }
  
  return null;
}

/**
 * Generate decay report email HTML
 * Phase 2.2 - Check 7: Enhanced to include shadow mode comparisons
 * @param {Array} decayAlerts - Array of decay detection results
 * @param {Date} reportDate - Report date
 * @returns {string} HTML email content
 */
function generateDecayReportEmail(decayAlerts, reportDate) {
  const alertCount = decayAlerts.length;
  const highSeverityCount = decayAlerts.filter(a => a.severity === 'high').length;
  
  let html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
        .header { background-color: #dc3545; color: white; padding: 20px; text-align: center; }
        .content { padding: 20px; }
        .alert { border-left: 4px solid #dc3545; padding: 15px; margin: 15px 0; background-color: #f8f9fa; }
        .alert.high { border-left-color: #dc3545; background-color: #fff5f5; }
        .alert.warning { border-left-color: #ffc107; background-color: #fffbf0; }
        .strategy-name { font-size: 18px; font-weight: bold; color: #dc3545; margin-bottom: 10px; }
        .metric { margin: 10px 0; }
        .metric-label { font-weight: bold; }
        .metric-value { color: #666; }
        .footer { text-align: center; padding: 20px; color: #666; font-size: 12px; }
      </style>
    </head>
    <body>
      <div class="header">
        <h1>🚨 URGENT: Strategy Decay Alert</h1>
        <p>${alertCount} strategy${alertCount !== 1 ? 'ies' : ''} showing decay signs</p>
      </div>
      <div class="content">
        <p><strong>Report Date:</strong> ${moment(reportDate).format('MMMM DD, YYYY [at] h:mm A [EST]')}</p>
        <p><strong>High Severity Alerts:</strong> ${highSeverityCount}</p>
        <p><strong>Total Alerts:</strong> ${alertCount}</p>
        
        <h2>Decay Alerts</h2>
  `;
  
  decayAlerts.forEach((alert, index) => {
    const severityClass = alert.severity === 'high' ? 'high' : 'warning';
    html += `
      <div class="alert ${severityClass}">
        <div class="strategy-name">${index + 1}. ${alert.strategy.name}</div>
        <div class="metric">
          <span class="metric-label">Alert Type:</span>
          <span class="metric-value">${alert.decayType === 'R_MULTIPLE_DECAY' ? 'R-Multiple Decay' : alert.decayType === 'SHADOW_MODE_DEVIATION' ? 'Shadow Mode Deviation' : 'Sharpe Decay'}</span>
        </div>
        <div class="metric">
          <span class="metric-label">Severity:</span>
          <span class="metric-value">${alert.severity.toUpperCase()}</span>
        </div>
        <div class="metric">
          <span class="metric-label">Message:</span>
          <span class="metric-value">${alert.message}</span>
        </div>
        ${alert.decayType === 'R_MULTIPLE_DECAY' ? `
          <div class="metric">
            <span class="metric-label">Current R-Multiple:</span>
            <span class="metric-value">${alert.currentR.toFixed(2)}</span>
          </div>
          <div class="metric">
            <span class="metric-label">Backtest R-Multiple:</span>
            <span class="metric-value">${alert.backtestR.toFixed(2)}</span>
          </div>
          <div class="metric">
            <span class="metric-label">Decay:</span>
            <span class="metric-value">${alert.decay.toFixed(2)} (${alert.decayPercent.toFixed(1)}%)</span>
          </div>
        ` : alert.decayType === 'SHADOW_MODE_DEVIATION' ? `
          <div class="metric">
            <span class="metric-label">Live P&L:</span>
            <span class="metric-value">$${alert.livePnL.toFixed(2)}</span>
          </div>
          <div class="metric">
            <span class="metric-label">Shadow Backtest P&L:</span>
            <span class="metric-value">$${alert.shadowBacktestPnL.toFixed(2)}</span>
          </div>
          ${alert.originalBacktestPnL !== null ? `
          <div class="metric">
            <span class="metric-label">Original Backtest P&L:</span>
            <span class="metric-value">$${alert.originalBacktestPnL.toFixed(2)}</span>
          </div>
          ` : ''}
          <div class="metric">
            <span class="metric-label">Deviation:</span>
            <span class="metric-value">${Math.abs(alert.deviationPercent).toFixed(2)}%</span>
          </div>
          <div class="metric">
            <span class="metric-label">Days Tracked:</span>
            <span class="metric-value">${alert.daysTracked}</span>
          </div>
          <div class="metric">
            <span class="metric-label">Live Trades:</span>
            <span class="metric-value">${alert.liveTrades} | Shadow Backtest Trades: ${alert.shadowBacktestTrades}</span>
          </div>
        ` : `
          <div class="metric">
            <span class="metric-label">Current Sharpe:</span>
            <span class="metric-value">${alert.currentSharpe.toFixed(2)}</span>
          </div>
          <div class="metric">
            <span class="metric-label">Backtest Sharpe:</span>
            <span class="metric-value">${alert.backtestSharpe.toFixed(2)}</span>
          </div>
          <div class="metric">
            <span class="metric-label">Decay:</span>
            <span class="metric-value">${alert.decay.toFixed(2)} (${alert.decayPercent.toFixed(1)}%)</span>
          </div>
        `}
        <div class="metric">
          <span class="metric-label">Strategy File:</span>
          <span class="metric-value">${alert.strategy.strategyFile}</span>
        </div>
        <div class="metric">
          <span class="metric-label">Symbol:</span>
          <span class="metric-value">${alert.strategy.symbol || 'N/A'}</span>
        </div>
      </div>
    `;
  });
  
  html += `
        <p><strong>Action Required:</strong> Review these strategies immediately and consider pausing or adjusting them.</p>
      </div>
      <div class="footer">
        <p>This is an automated alert from MIDAS Decay Radar System</p>
        <p>Generated on ${moment().format('MMMM DD, YYYY [at] h:mm A [EST]')}</p>
      </div>
    </body>
    </html>
  `;
  
  return html;
}

/**
 * Process the weekly decay report job
 * @param {Object} job - BullMQ job object
 * @returns {Promise<Object>} Job result
 */
async function processJob(job) {
  const reportDate = moment.tz('America/New_York');
  
  logger.info('🔍 Starting Weekly Decay Reporter', {
    type: 'weekly_decay_reporter_start',
    jobId: job.id,
    reportDate: reportDate.toISOString()
  });

  try {
    // Step 1: Get all live strategies
    logger.info('📋 Step 1: Fetching live strategies...');
    const strategies = await getLiveStrategies();
    
    logger.info(`✅ Found ${strategies.length} live strategies`, {
      type: 'live_strategies_fetched',
      count: strategies.length
    });

    if (strategies.length === 0) {
      logger.info('No live strategies found, skipping decay report');
      return {
        success: true,
        message: 'No live strategies to check',
        decayAlerts: []
      };
    }

    // Step 2: Detect decay for each strategy
    logger.info('📋 Step 2: Detecting decay for each strategy...');
    const decayAlerts = [];
    
    for (const strategy of strategies) {
      try {
        // Detect R-Multiple decay (Phase 2.5.6)
        const rMultipleDecay = detectRMultipleDecay(strategy);
        if (rMultipleDecay) {
          decayAlerts.push({
            ...rMultipleDecay,
            strategy: strategy,
            decayType: 'R_MULTIPLE_DECAY'
          });
          
          logger.warn('R-Multiple decay detected', {
            type: 'r_multiple_decay_detected',
            strategyId: strategy.id,
            strategyName: strategy.name,
            currentR: rMultipleDecay.currentR,
            backtestR: rMultipleDecay.backtestR
          });
        }
        
        // Detect Sharpe decay
        const rollingSharpe = await calculateRolling90DaySharpe(strategy);
        const sharpeDecay = detectSharpeDecay(strategy, rollingSharpe);
        if (sharpeDecay) {
          decayAlerts.push({
            ...sharpeDecay,
            strategy: strategy,
            decayType: 'SHARPE_DECAY'
          });
          
          logger.warn('Sharpe decay detected', {
            type: 'sharpe_decay_detected',
            strategyId: strategy.id,
            strategyName: strategy.name,
            currentSharpe: sharpeDecay.currentSharpe,
            backtestSharpe: sharpeDecay.backtestSharpe
          });
        }
        
        // Phase 2.2 - Check 7: Detect shadow mode deviation
        const shadowDeviation = detectShadowModeDeviation(strategy);
        if (shadowDeviation) {
          decayAlerts.push({
            ...shadowDeviation,
            strategy: strategy,
            decayType: 'SHADOW_MODE_DEVIATION'
          });
          
          logger.warn('Shadow mode deviation detected', {
            type: 'shadow_mode_deviation_detected',
            strategyId: strategy.id,
            strategyName: strategy.name,
            deviationPercent: shadowDeviation.deviationPercent,
            daysTracked: shadowDeviation.daysTracked
          });
        }
      } catch (error) {
        logger.error('Error detecting decay for strategy', {
          type: 'decay_detection_error',
          strategyId: strategy.id,
          strategyName: strategy.name,
          error: error.message
        });
      }
    }
    
    logger.info(`✅ Decay detection complete: ${decayAlerts.length} alert${decayAlerts.length !== 1 ? 's' : ''} found`, {
      type: 'decay_detection_complete',
      alertCount: decayAlerts.length
    });

    // Step 3: Send alerts if any decay detected
    if (decayAlerts.length > 0) {
      logger.info('📋 Step 3: Sending decay alerts...');
      
      // Generate email
      const emailHtml = generateDecayReportEmail(decayAlerts, reportDate.toDate());
      const emailSubject = `🚨 URGENT: ${decayAlerts.length} Strategy${decayAlerts.length !== 1 ? 'ies' : ''} Decaying – Action Required`;
      
      // Send email
      try {
        const emailResult = await sendEmail({
          subject: emailSubject,
          html: emailHtml,
          emailType: 'email-notification'
        });
        
        logger.info('✅ Decay alert email sent', {
          type: 'decay_alert_email_sent',
          messageId: emailResult.messageId,
          alertCount: decayAlerts.length
        });
      } catch (emailError) {
        logger.error('Failed to send decay alert email', {
          type: 'decay_alert_email_failed',
          error: emailError.message
        });
      }
      
      // Send Slack notification (if configured)
      try {
        for (const alert of decayAlerts) {
          await alertManager.sendAlert({
            type: 'strategy-decay-detected',
            category: 'risk',
            severity: alert.severity,
            title: `Strategy Decay: ${alert.strategy.name}`,
            message: alert.message,
            context_data: {
              strategyId: alert.strategy.id,
              strategyName: alert.strategy.name,
              decayType: alert.decayType,
              ...(alert.decayType === 'R_MULTIPLE_DECAY' ? {
                currentR: alert.currentR,
                backtestR: alert.backtestR,
                decay: alert.decay,
                decayPercent: alert.decayPercent
              } : {
                currentSharpe: alert.currentSharpe,
                backtestSharpe: alert.backtestSharpe,
                decay: alert.decay,
                decayPercent: alert.decayPercent
              })
            },
            source: 'weekly-decay-reporter'
          });
        }
        
        logger.info('✅ Decay alerts sent to Slack', {
          type: 'decay_alert_slack_sent',
          alertCount: decayAlerts.length
        });
      } catch (slackError) {
        logger.error('Failed to send decay alerts to Slack', {
          type: 'decay_alert_slack_failed',
          error: slackError.message
        });
      }
    } else {
      logger.info('✅ No decay detected - all strategies healthy', {
        type: 'no_decay_detected'
      });
    }

    return {
      success: true,
      message: `Decay report complete: ${decayAlerts.length} alert${decayAlerts.length !== 1 ? 's' : ''} found`,
      strategiesChecked: strategies.length,
      decayAlerts: decayAlerts.length
    };
  } catch (error) {
    logger.error('Error processing weekly decay report', {
      type: 'weekly_decay_reporter_error',
      error: error.message,
      stack: error.stack
    });
    
    throw error;
  }
}

module.exports = {
  jobConfig,
  processJob,
  getLiveStrategies,
  detectRMultipleDecay,
  detectSharpeDecay,
  detectShadowModeDeviation,
  calculateRolling90DaySharpe
};

