'use strict';

/**
 * Alert Routes - Phase 3
 *
 * API endpoints for the alert system:
 * - GET /alerts - List alerts with pagination and filters
 * - GET /alerts/unread - Get unread alert count and recent unread alerts
 * - POST /alerts/:id/read - Mark an alert as read
 * - POST /alerts/read-all - Mark all alerts as read
 * - GET /alerts/stats - Get alert statistics
 */

const express = require('express');
const router = express.Router();
const db = require('../src/core/db');
const clock = require('../src/core/clock');

/**
 * GET /alerts - List alerts with pagination and filters
 *
 * Query params:
 * - page: Page number (default: 1)
 * - limit: Items per page (default: 50, max: 200)
 * - severity: Filter by severity (info, warning, error, critical)
 * - channel: Filter by channel (telegram, email, etc.)
 * - unread: If 'true', only show unread alerts
 * - since: Start timestamp (ms)
 * - until: End timestamp (ms)
 */
router.get('/', (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit) || 50));
    const offset = (page - 1) * limit;

    const severity = req.query.severity;
    const channelFilter = req.query.channel;
    const unreadOnly = req.query.unread === 'true';
    const since = parseInt(req.query.since) || 0;
    const until = parseInt(req.query.until) || clock.now();

    // Build query
    let whereConditions = ['created_at >= ?', 'created_at <= ?'];
    let params = [since, until];

    if (severity) {
      whereConditions.push('severity = ?');
      params.push(severity);
    }

    if (channelFilter) {
      whereConditions.push('channel = ?');
      params.push(channelFilter);
    }

    if (unreadOnly) {
      whereConditions.push('read_at IS NULL');
    }

    const whereClause = whereConditions.join(' AND ');

    // Get total count
    const countQuery = `SELECT COUNT(*) as total FROM notification_log WHERE ${whereClause}`;
    const { total } = db.queryFirst(countQuery, params);

    // Get alerts
    const alertsQuery = `
      SELECT
        id,
        alert_key,
        severity,
        channel,
        created_at,
        sent_at,
        delivered_at,
        read_at,
        suppressed_count
      FROM notification_log
      WHERE ${whereClause}
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?
    `;

    const alerts = db.query(alertsQuery, [...params, limit, offset]);

    // Format alerts
    const formattedAlerts = alerts.map(formatAlert);

    res.json({
      alerts: formattedAlerts,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    });
  } catch (err) {
    console.error('[Alerts] List error:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /alerts/unread - Get unread count and recent unread alerts
 *
 * Returns the count of unread alerts and the first 5 unread alerts
 * for the topbar dropdown.
 */
router.get('/unread', (req, res) => {
  try {
    // Get unread count
    const countResult = db.queryFirst(`
      SELECT COUNT(*) as count
      FROM notification_log
      WHERE read_at IS NULL
        AND sent_at IS NOT NULL
    `);

    const unreadCount = countResult?.count || 0;

    // Get 5 most recent unread alerts
    const recentAlerts = db.query(`
      SELECT
        id,
        alert_key,
        severity,
        channel,
        created_at,
        sent_at,
        delivered_at,
        suppressed_count
      FROM notification_log
      WHERE read_at IS NULL
        AND sent_at IS NOT NULL
      ORDER BY created_at DESC
      LIMIT 5
    `);

    const formattedAlerts = recentAlerts.map(formatAlert);

    res.json({
      unreadCount,
      alerts: formattedAlerts
    });
  } catch (err) {
    console.error('[Alerts] Unread error:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /alerts/:id/read - Mark an alert as read
 */
router.post('/:id/read', (req, res) => {
  try {
    const { id } = req.params;
    const now = clock.now();

    const result = db.run(`
      UPDATE notification_log
      SET read_at = ?
      WHERE id = ? AND read_at IS NULL
    `, [now, id]);

    if (result.changes === 0) {
      return res.status(404).json({ error: 'Alert not found or already read' });
    }

    res.json({ success: true, readAt: now });
  } catch (err) {
    console.error('[Alerts] Mark read error:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /alerts/read-all - Mark all alerts as read
 */
router.post('/read-all', (req, res) => {
  try {
    const now = clock.now();
    const severity = req.body.severity; // Optional: only mark specific severity

    let query = 'UPDATE notification_log SET read_at = ? WHERE read_at IS NULL';
    const params = [now];

    if (severity) {
      query += ' AND severity = ?';
      params.push(severity);
    }

    const result = db.run(query, params);

    res.json({
      success: true,
      markedRead: result.changes,
      readAt: now
    });
  } catch (err) {
    console.error('[Alerts] Mark all read error:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /alerts/stats - Get alert statistics
 */
router.get('/stats', (req, res) => {
  try {
    const now = clock.now();
    const last24h = now - (24 * 60 * 60 * 1000);
    const last7d = now - (7 * 24 * 60 * 60 * 1000);

    // Counts by severity (last 24h)
    const severityCounts = db.query(`
      SELECT
        severity,
        COUNT(*) as count
      FROM notification_log
      WHERE created_at >= ?
      GROUP BY severity
    `, [last24h]);

    // Unread count
    const unreadResult = db.queryFirst(`
      SELECT COUNT(*) as count
      FROM notification_log
      WHERE read_at IS NULL AND sent_at IS NOT NULL
    `);

    // Total sent last 24h
    const sentResult = db.queryFirst(`
      SELECT COUNT(*) as count
      FROM notification_log
      WHERE sent_at IS NOT NULL AND created_at >= ?
    `, [last24h]);

    // Total suppressed last 24h
    const suppressedResult = db.queryFirst(`
      SELECT SUM(suppressed_count) as total
      FROM notification_log
      WHERE created_at >= ?
    `, [last24h]);

    // Delivery rate (last 7 days)
    const deliveryStats = db.queryFirst(`
      SELECT
        COUNT(CASE WHEN delivered_at IS NOT NULL THEN 1 END) as delivered,
        COUNT(CASE WHEN sent_at IS NOT NULL THEN 1 END) as sent
      FROM notification_log
      WHERE created_at >= ?
    `, [last7d]);

    const deliveryRate = deliveryStats.sent > 0
      ? ((deliveryStats.delivered / deliveryStats.sent) * 100).toFixed(1)
      : 100;

    res.json({
      unreadCount: unreadResult?.count || 0,
      last24h: {
        sent: sentResult?.count || 0,
        suppressed: suppressedResult?.total || 0,
        bySeverity: severityCounts.reduce((acc, row) => {
          acc[row.severity] = row.count;
          return acc;
        }, {})
      },
      last7d: {
        delivered: deliveryStats.delivered,
        sent: deliveryStats.sent,
        deliveryRate: parseFloat(deliveryRate)
      }
    });
  } catch (err) {
    console.error('[Alerts] Stats error:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /alerts/dashboard - Alert Dashboard page
 */
router.get('/dashboard', (req, res) => {
  try {
    res.render('pages/alerts/dashboard', {
      title: 'Alert Dashboard - MIDAS'
    });
  } catch (err) {
    console.error('[Alerts] Dashboard error:', err);
    res.status(500).render('pages/404', {
      title: 'Error - MIDAS',
      error: err.message
    });
  }
});

/**
 * Format an alert for API response.
 */
function formatAlert(alert) {
  return {
    id: alert.id,
    alertKey: alert.alert_key,
    severity: alert.severity,
    channel: alert.channel,
    createdAt: alert.created_at,
    sentAt: alert.sent_at,
    deliveredAt: alert.delivered_at,
    readAt: alert.read_at,
    suppressedCount: alert.suppressed_count || 0,
    // Format for display
    timeAgo: formatTimeAgo(alert.created_at),
    isUnread: !alert.read_at,
    severityColor: getSeverityColor(alert.severity),
    severityIcon: getSeverityIcon(alert.severity)
  };
}

/**
 * Format timestamp as relative time.
 */
function formatTimeAgo(timestamp) {
  const now = clock.now();
  const diff = now - timestamp;

  const seconds = Math.floor(diff / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) return `${days}d ago`;
  if (hours > 0) return `${hours}h ago`;
  if (minutes > 0) return `${minutes}m ago`;
  return 'just now';
}

/**
 * Get color for severity level.
 */
function getSeverityColor(severity) {
  const colors = {
    info: '#17a2b8',
    warning: '#ffc107',
    error: '#dc3545',
    critical: '#721c24'
  };
  return colors[severity] || colors.info;
}

/**
 * Get icon for severity level.
 */
function getSeverityIcon(severity) {
  const icons = {
    info: 'fa-info-circle',
    warning: 'fa-exclamation-triangle',
    error: 'fa-times-circle',
    critical: 'fa-skull-crossbones'
  };
  return icons[severity] || icons.info;
}

module.exports = router;
