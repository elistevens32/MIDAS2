'use strict';

/**
 * Reporting Handlers - Phase 1 TIER 2
 *
 * Handlers for daily summary, weekly report, and metrics.
 *
 * Standing Constraints:
 * - #7: All times UTC via clock.js
 * - #11: Events table is append-only
 */

const clock = require('../../core/clock');
const db = require('../../core/db');
const eventLog = require('../../core/event-log');

/**
 * Daily Summary - generate and send daily trading summary.
 *
 * Runs after market close to summarize the day's activity.
 */
async function dailySummary(context) {
  const { timestamp } = context;

  console.log('[REPORT] Generating daily summary');

  // Calculate day boundaries (UTC)
  const today = new Date(timestamp);
  const startOfDay = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate(),
    0, 0, 0, 0
  );
  const endOfDay = startOfDay + 24 * 60 * 60 * 1000;

  // Query day's orders
  const orders = db.query(`
    SELECT
      COUNT(*) as total_orders,
      SUM(CASE WHEN status = 'filled' THEN 1 ELSE 0 END) as filled,
      SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) as cancelled,
      SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) as rejected
    FROM orders
    WHERE last_updated >= ? AND last_updated < ?
  `, [startOfDay, endOfDay]);

  // Query day's events
  const events = db.query(`
    SELECT type as event_type, COUNT(*) as count
    FROM events
    WHERE created_at >= ? AND created_at < ?
    GROUP BY type
    ORDER BY count DESC
    LIMIT 10
  `, [startOfDay, endOfDay]);

  // Query positions snapshot
  const positions = db.query(`
    SELECT COUNT(*) as position_count, SUM(ABS(quantity)) as total_shares
    FROM positions
    WHERE quantity != 0
  `);

  const summary = {
    date: today.toISOString().split('T')[0],
    timestamp,
    orders: orders[0] || { total_orders: 0, filled: 0, cancelled: 0, rejected: 0 },
    topEvents: events,
    positions: positions[0] || { position_count: 0, total_shares: 0 }
  };

  // Store summary
  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [
    `daily_summary_${summary.date}`,
    JSON.stringify(summary),
    timestamp
  ]);

  eventLog.logEvent('daily_summary', 'scheduler', summary);

  console.log(`[REPORT] Daily summary: ${summary.orders.total_orders} orders, ${summary.positions.position_count} positions`);

  // Telegram Daily Summary topic: per strategy net P&L, trades, open positions.
  const sent = require('../../notifications/trade-messages').notifyDailySummary(timestamp);
  if (!sent.queued) console.log(`[REPORT] Daily summary not sent to Telegram (${sent.reason})`);
}

/**
 * Daily report (src/reports) for the last closed trading day, by email.
 *
 * The email goes out in the background: a slow mail server must not hold up
 * the scheduler tick. sendDaily never rejects and alerts if it gives up. The
 * report page builds the same report from the database at any time.
 */
async function dailyReport(context) {
  const report = require('../../reports/daily-report');
  const email = require('../../reports/daily-email');
  const date = report.lastClosedDay(context.timestamp ?? clock.now());
  email.sendDaily(date).then((r) => {
    console.log(r.sent ? `[REPORT] Daily report for ${date} emailed` : `[REPORT] Daily report for ${date} not emailed (${r.reason})`);
  }).catch(err => console.error(`[REPORT] Daily report failed: ${err.message}`));
  return { date };
}

/**
 * Weekly Report - generate and send weekly trading report.
 *
 * Runs Friday after market close to summarize the week.
 */
async function weeklyReport(context) {
  const { timestamp } = context;

  console.log('[REPORT] Generating weekly report');

  // Calculate week boundaries (last 7 days)
  const weekAgo = timestamp - 7 * 24 * 60 * 60 * 1000;

  // Query week's orders
  const orders = db.query(`
    SELECT
      COUNT(*) as total_orders,
      SUM(CASE WHEN status = 'filled' THEN 1 ELSE 0 END) as filled,
      SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) as cancelled
    FROM orders
    WHERE last_updated >= ?
  `, [weekAgo]);

  // Query week's alerts
  const alerts = db.query(`
    SELECT
      COUNT(*) as total_alerts,
      SUM(CASE WHEN JSON_EXTRACT(detail, '$.acknowledged') = 1 THEN 1 ELSE 0 END) as acknowledged
    FROM events
    WHERE type = 'alert'
    AND created_at >= ?
  `, [weekAgo]);

  // Query scheduler health
  const schedulerHealth = db.query(`
    SELECT
      COUNT(*) as total_ticks,
      SUM(CASE WHEN type = 'scheduler_overrun' THEN 1 ELSE 0 END) as overruns
    FROM events
    WHERE type IN ('heartbeat', 'scheduler_overrun')
    AND created_at >= ?
  `, [weekAgo]);

  const report = {
    weekEnding: new Date(timestamp).toISOString().split('T')[0],
    timestamp,
    orders: orders[0] || { total_orders: 0, filled: 0, cancelled: 0 },
    alerts: alerts[0] || { total_alerts: 0, acknowledged: 0 },
    scheduler: schedulerHealth[0] || { total_ticks: 0, overruns: 0 }
  };

  eventLog.logEvent('weekly_report', 'scheduler', report);

  console.log(`[REPORT] Weekly: ${report.orders.total_orders} orders, ${report.scheduler.total_ticks} ticks, ${report.scheduler.overruns} overruns`);

  // Future: send via Telegram/email
}

/**
 * Autonomy Metrics - calculate and record daily autonomy metrics.
 *
 * Measures system autonomy: how often did MIDAS operate without intervention?
 */
async function autonomyMetrics(context) {
  const { timestamp } = context;

  console.log('[METRICS] Calculating autonomy metrics');

  // Calculate day boundaries
  const today = new Date(timestamp);
  const startOfDay = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate(),
    0, 0, 0, 0
  );
  const endOfDay = startOfDay + 24 * 60 * 60 * 1000;

  // Count manual interventions
  const interventions = db.query(`
    SELECT COUNT(*) as count
    FROM events
    WHERE type IN ('manual_override', 'manual_order', 'emergency_stop')
    AND created_at >= ? AND created_at < ?
  `, [startOfDay, endOfDay]);

  // Count mode escalations
  const escalations = db.query(`
    SELECT COUNT(*) as count
    FROM events
    WHERE type = 'mode_escalation'
    AND created_at >= ? AND created_at < ?
  `, [startOfDay, endOfDay]);

  // Count successful heartbeats (proxy for uptime)
  const heartbeats = db.query(`
    SELECT COUNT(*) as count
    FROM events
    WHERE type = 'heartbeat'
    AND created_at >= ? AND created_at < ?
  `, [startOfDay, endOfDay]);

  // Expected heartbeats in a day (1 per minute * 24 hours * 60 minutes)
  const expectedHeartbeats = 24 * 60;
  const actualHeartbeats = heartbeats[0]?.count || 0;
  const uptimePercent = Math.min(100, (actualHeartbeats / expectedHeartbeats) * 100);

  const metrics = {
    date: today.toISOString().split('T')[0],
    timestamp,
    interventions: interventions[0]?.count || 0,
    escalations: escalations[0]?.count || 0,
    heartbeats: actualHeartbeats,
    expectedHeartbeats,
    uptimePercent: Math.round(uptimePercent * 100) / 100,
    autonomyScore: calculateAutonomyScore(interventions[0]?.count || 0, escalations[0]?.count || 0, uptimePercent)
  };

  // Store metrics
  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [
    `autonomy_metrics_${metrics.date}`,
    JSON.stringify(metrics),
    timestamp
  ]);

  eventLog.logEvent('autonomy_metrics', 'scheduler', metrics);

  console.log(`[METRICS] Autonomy score: ${metrics.autonomyScore}% (uptime: ${metrics.uptimePercent}%, interventions: ${metrics.interventions})`);
}

/**
 * Calculate autonomy score (0-100).
 *
 * Formula: starts at 100, deducts for interventions and low uptime.
 */
function calculateAutonomyScore(interventions, escalations, uptimePercent) {
  let score = 100;

  // Deduct for interventions (5 points each)
  score -= interventions * 5;

  // Deduct for escalations (2 points each)
  score -= escalations * 2;

  // Deduct for low uptime (proportional)
  if (uptimePercent < 99) {
    score -= (99 - uptimePercent);
  }

  return Math.max(0, Math.round(score));
}

/**
 * Decision Log Rollup (H6.2) - nightly.
 *
 * Decision-log rows older than the detail retention window (30 days) are
 * summarised into attribution_rollup, one row per instance per run, and
 * marked rolled_up_at. Rows are marked, not deleted (decision_log is
 * append-only).
 * Off when hookup.h6 is false.
 */
async function decisionLogRollup(context) {
  const { timestamp } = context;
  const hookup = require('../../core/hookup');
  if (!hookup.isEnabled('h6')) {
    console.log('[ROLLUP] hookup.h6 is off; skipped');
    return { skipped: 'hookup_off' };
  }

  const rollup = require('../../logging/rollup');
  const result = rollup.run();

  eventLog.logEvent('decision_log_rollup', 'scheduler', {
    timestamp,
    rowsRolled: result.rowsRolled,
    rowsRetained: result.rowsRetained,
    instancesProcessed: result.instancesProcessed || 0,
    cutoff: result.cutoff
  });

  console.log(`[ROLLUP] Rolled up ${result.rowsRolled} decision-log rows (${result.rowsRetained} kept in detail)`);
  return result;
}

module.exports = {
  dailySummary,
  dailyReport,
  weeklyReport,
  autonomyMetrics,
  decisionLogRollup
};
