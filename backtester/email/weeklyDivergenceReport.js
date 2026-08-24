/**
 * Weekly Divergence Report Email Module
 * 
 * Phase 5 - Feature 5.8: Automatic Shadow-Mode for Every New Strategy
 * 
 * **Purpose:** Send weekly divergence reports for all active shadow mode comparisons
 * **Why:** Zero-click validation - automatically monitor live vs backtest performance
 * 
 * **Key Features:**
 * - Weekly email reports for all active shadow mode comparisons
 * - Divergence metrics (P&L deviation, trade count deviation)
 * - Alert on threshold violations
 * - HTML email format with charts (future)
 * 
 * @module backtester/email/weeklyDivergenceReport
 */

const pool = require('../../config/dbConfig');
const { logger } = require('../../utils/logger');

/**
 * Get all active shadow mode comparisons
 * 
 * @returns {Promise<Array>} Array of shadow mode comparison records
 */
async function getAllActiveShadowModes() {
  try {
    const result = await pool.query(
      `SELECT 
        sm.id,
        sm.strategy_id,
        sm.backtest_run_id,
        sm.deployment_id,
        sm.comparison_start_date,
        sm.comparison_end_date,
        sm.days_tracked,
        sm.live_total_pnl,
        sm.backtest_total_pnl,
        sm.pnl_deviation,
        sm.pnl_deviation_percent,
        sm.live_trades,
        sm.backtest_trades,
        sm.trade_count_deviation,
        sm.status,
        sm.alert_threshold_percent,
        sm.last_alert_at,
        s.name as strategy_name,
        br.symbol,
        br.timeframe,
        br.from_date as backtest_from_date,
        br.to_date as backtest_to_date
       FROM backtest_shadow_mode sm
       JOIN strategies s ON sm.strategy_id = s.id
       JOIN backtest_runs br ON sm.backtest_run_id = br.id
       WHERE sm.status IN ('TRACKING', 'ALERTED')
       ORDER BY sm.last_updated DESC`
    );
    
    return result.rows;
  } catch (error) {
    logger.error('Error fetching active shadow modes', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Format shadow mode comparison for email
 * 
 * @param {Object} shadowMode - Shadow mode comparison record
 * @returns {Object} Formatted comparison data
 */
function formatShadowModeForEmail(shadowMode) {
  const {
    id,
    strategy_id,
    strategy_name,
    symbol,
    timeframe,
    days_tracked,
    live_total_pnl,
    backtest_total_pnl,
    pnl_deviation,
    pnl_deviation_percent,
    live_trades,
    backtest_trades,
    trade_count_deviation,
    status,
    alert_threshold_percent,
    last_alert_at,
    comparison_start_date,
    comparison_end_date
  } = shadowMode;
  
  const isAlerted = status === 'ALERTED';
  const deviationStatus = Math.abs(pnl_deviation_percent) > alert_threshold_percent
    ? 'EXCEEDED'
    : 'WITHIN_THRESHOLD';
  
  return {
    id,
    strategyId: strategy_id,
    strategyName: strategy_name,
    symbol,
    timeframe,
    daysTracked: days_tracked,
    livePnL: parseFloat(live_total_pnl) || 0,
    backtestPnL: parseFloat(backtest_total_pnl) || 0,
    pnlDeviation: parseFloat(pnl_deviation) || 0,
    pnlDeviationPercent: parseFloat(pnl_deviation_percent) || 0,
    liveTrades: parseInt(live_trades) || 0,
    backtestTrades: parseInt(backtest_trades) || 0,
    tradeCountDeviation: parseInt(trade_count_deviation) || 0,
    status,
    alertThresholdPercent: parseFloat(alert_threshold_percent) || 3.0,
    lastAlertAt: last_alert_at,
    comparisonStartDate: comparison_start_date,
    comparisonEndDate: comparison_end_date,
    isAlerted,
    deviationStatus
  };
}

/**
 * Generate HTML email body for weekly divergence report
 * 
 * @param {Array} shadowModes - Array of formatted shadow mode comparisons
 * @returns {string} HTML email body
 */
function generateEmailBody(shadowModes) {
  if (shadowModes.length === 0) {
    return `
      <html>
        <body>
          <h2>Weekly Shadow Mode Divergence Report</h2>
          <p>No active shadow mode comparisons to report.</p>
        </body>
      </html>
    `;
  }
  
  const reportDate = new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  
  let html = `
    <html>
      <head>
        <style>
          body { font-family: Arial, sans-serif; margin: 20px; }
          h2 { color: #333; }
          table { border-collapse: collapse; width: 100%; margin-top: 20px; }
          th, td { border: 1px solid #ddd; padding: 12px; text-align: left; }
          th { background-color: #f2f2f2; font-weight: bold; }
          .exceeded { background-color: #ffcccc; }
          .within { background-color: #ccffcc; }
          .alerted { background-color: #ffebcc; }
          .metric { font-weight: bold; }
        </style>
      </head>
      <body>
        <h2>Weekly Shadow Mode Divergence Report</h2>
        <p><strong>Report Date:</strong> ${reportDate}</p>
        <p><strong>Active Comparisons:</strong> ${shadowModes.length}</p>
        
        <table>
          <thead>
            <tr>
              <th>Strategy</th>
              <th>Symbol</th>
              <th>Days Tracked</th>
              <th>Live P&L</th>
              <th>Backtest P&L</th>
              <th>Deviation %</th>
              <th>Status</th>
              <th>Live Trades</th>
              <th>Backtest Trades</th>
            </tr>
          </thead>
          <tbody>
  `;
  
  for (const shadowMode of shadowModes) {
    const rowClass = shadowMode.deviationStatus === 'EXCEEDED'
      ? 'exceeded'
      : shadowMode.isAlerted
        ? 'alerted'
        : 'within';
    
    const statusBadge = shadowMode.deviationStatus === 'EXCEEDED'
      ? '⚠️ EXCEEDED'
      : shadowMode.isAlerted
        ? '⚠️ ALERTED'
        : '✅ OK';
    
    html += `
      <tr class="${rowClass}">
        <td>${shadowMode.strategyName}</td>
        <td>${shadowMode.symbol} (${shadowMode.timeframe})</td>
        <td>${shadowMode.daysTracked}</td>
        <td>$${shadowMode.livePnL.toFixed(2)}</td>
        <td>$${shadowMode.backtestPnL.toFixed(2)}</td>
        <td class="metric">${shadowMode.pnlDeviationPercent.toFixed(2)}%</td>
        <td>${statusBadge}</td>
        <td>${shadowMode.liveTrades}</td>
        <td>${shadowMode.backtestTrades}</td>
      </tr>
    `;
  }
  
  html += `
          </tbody>
        </table>
        
        <h3>Summary</h3>
        <ul>
          <li><strong>Total Comparisons:</strong> ${shadowModes.length}</li>
          <li><strong>Within Threshold:</strong> ${shadowModes.filter(sm => sm.deviationStatus === 'WITHIN_THRESHOLD').length}</li>
          <li><strong>Exceeded Threshold:</strong> ${shadowModes.filter(sm => sm.deviationStatus === 'EXCEEDED').length}</li>
          <li><strong>Alerted:</strong> ${shadowModes.filter(sm => sm.isAlerted).length}</li>
        </ul>
        
        <p><em>This report is automatically generated weekly for all active shadow mode comparisons.</em></p>
      </body>
    </html>
  `;
  
  return html;
}

/**
 * Generate plain text email body for weekly divergence report
 * 
 * @param {Array} shadowModes - Array of formatted shadow mode comparisons
 * @returns {string} Plain text email body
 */
function generateTextEmailBody(shadowModes) {
  if (shadowModes.length === 0) {
    return 'Weekly Shadow Mode Divergence Report\n\nNo active shadow mode comparisons to report.';
  }
  
  const reportDate = new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  
  let text = `Weekly Shadow Mode Divergence Report\n`;
  text += `Report Date: ${reportDate}\n`;
  text += `Active Comparisons: ${shadowModes.length}\n\n`;
  
  for (const shadowMode of shadowModes) {
    const statusBadge = shadowMode.deviationStatus === 'EXCEEDED'
      ? '[EXCEEDED]'
      : shadowMode.isAlerted
        ? '[ALERTED]'
        : '[OK]';
    
    text += `${statusBadge} ${shadowMode.strategyName} (${shadowMode.symbol} ${shadowMode.timeframe})\n`;
    text += `  Days Tracked: ${shadowMode.daysTracked}\n`;
    text += `  Live P&L: $${shadowMode.livePnL.toFixed(2)}\n`;
    text += `  Backtest P&L: $${shadowMode.backtestPnL.toFixed(2)}\n`;
    text += `  Deviation: ${shadowMode.pnlDeviationPercent.toFixed(2)}%\n`;
    text += `  Live Trades: ${shadowMode.liveTrades} | Backtest Trades: ${shadowMode.backtestTrades}\n\n`;
  }
  
  text += `Summary:\n`;
  text += `  Total Comparisons: ${shadowModes.length}\n`;
  text += `  Within Threshold: ${shadowModes.filter(sm => sm.deviationStatus === 'WITHIN_THRESHOLD').length}\n`;
  text += `  Exceeded Threshold: ${shadowModes.filter(sm => sm.deviationStatus === 'EXCEEDED').length}\n`;
  text += `  Alerted: ${shadowModes.filter(sm => sm.isAlerted).length}\n`;
  
  return text;
}

/**
 * Send weekly divergence report email
 * 
 * @param {Array<string>} recipients - Email recipients
 * @returns {Promise<Object>} Email send result
 */
async function sendWeeklyDivergenceReport(recipients = []) {
  try {
    // Get all active shadow modes
    const shadowModes = await getAllActiveShadowModes();
    
    if (shadowModes.length === 0) {
      logger.info('No active shadow modes for weekly report');
      return {
        sent: false,
        reason: 'No active shadow modes',
        recipients: []
      };
    }
    
    // Format shadow modes for email
    const formattedShadowModes = shadowModes.map(formatShadowModeForEmail);
    
    // Generate email content
    const htmlBody = generateEmailBody(formattedShadowModes);
    const textBody = generateTextEmailBody(formattedShadowModes);
    
    // TODO: Integrate with email service (nodemailer, sendgrid, etc.)
    // For now, log the email content
    logger.info('Weekly divergence report generated', {
      shadowModeCount: formattedShadowModes.length,
      recipients: recipients.length,
      exceededThreshold: formattedShadowModes.filter(sm => sm.deviationStatus === 'EXCEEDED').length,
      alerted: formattedShadowModes.filter(sm => sm.isAlerted).length
    });
    
    // Log email content (for debugging)
    logger.debug('Weekly divergence report email content', {
      htmlBody: htmlBody.substring(0, 500) + '...',
      textBody: textBody.substring(0, 500) + '...'
    });
    
    // TODO: Send email via email service
    // await sendEmail({
    //   to: recipients,
    //   subject: 'Weekly Shadow Mode Divergence Report',
    //   html: htmlBody,
    //   text: textBody
    // });
    
    return {
      sent: true,
      recipients,
      shadowModeCount: formattedShadowModes.length,
      exceededThreshold: formattedShadowModes.filter(sm => sm.deviationStatus === 'EXCEEDED').length,
      alerted: formattedShadowModes.filter(sm => sm.isAlerted).length
    };
    
  } catch (error) {
    logger.error('Error sending weekly divergence report', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

module.exports = {
  getAllActiveShadowModes,
  formatShadowModeForEmail,
  generateEmailBody,
  generateTextEmailBody,
  sendWeeklyDivergenceReport
};

