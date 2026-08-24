/**
 * Alert API Routes
 * Phase 2.5: Alert system endpoints
 */

const express = require('express');
const router = express.Router();
const alertManager = require('../services/alerting/alert-manager');
const { userAuth } = require('../config/authConfig');

// All routes require authentication
router.use(userAuth);

/**
 * GET /api/alerts/unread-count
 * Get count of unread alerts (for badge)
 */
router.get('/unread-count', async (req, res) => {
  try {
    const count = await alertManager.getUnreadCount();
    res.json({ success: true, count });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/alerts/recent
 * Get recent alerts (for dropdown)
 * Query params: limit (default: 20), unreadOnly (default: false)
 */
router.get('/recent', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit, 10) || 20;
    const unreadOnly = req.query.unreadOnly === 'true';
    
    const alerts = await alertManager.getRecentAlerts({ limit, unreadOnly });
    res.json({ success: true, alerts });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/alerts
 * Create a new alert (internal use - requires authentication)
 */
router.post('/', async (req, res) => {
  try {
    const alert = await alertManager.createAlert(req.body);
    res.json({ success: true, alert });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/alerts/:id/acknowledge
 * Acknowledge an alert
 */
router.post('/:id/acknowledge', async (req, res) => {
  try {
    const alertId = parseInt(req.params.id, 10);
    const acknowledgedBy = req.user?.username || req.user?.inductee || 'system';
    
    const alert = await alertManager.acknowledgeAlert(alertId, acknowledgedBy);
    res.json({ success: true, alert });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/alerts/:id/resolve
 * Resolve an alert
 */
router.post('/:id/resolve', async (req, res) => {
  try {
    const alertId = parseInt(req.params.id, 10);
    const resolvedBy = req.user?.username || req.user?.inductee || 'system';
    const resolutionNotes = req.body.notes || null;
    
    const alert = await alertManager.resolveAlert(alertId, resolvedBy, resolutionNotes);
    res.json({ success: true, alert });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/alerts/:id
 * Get alert by ID
 */
router.get('/:id', async (req, res) => {
  try {
    const alertId = parseInt(req.params.id, 10);
    const alert = await alertManager.getAlertById(alertId);
    
    if (!alert) {
      return res.status(404).json({ success: false, error: 'Alert not found' });
    }
    
    res.json({ success: true, alert });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * Phase 2.6: POST /api/alerts/bulk-acknowledge
 * Acknowledge multiple alerts by IDs
 */
router.post('/bulk-acknowledge', async (req, res) => {
  try {
    const { alertIds } = req.body;
    const acknowledgedBy = req.user?.username || req.user?.inductee || 'system';

    if (!Array.isArray(alertIds) || alertIds.length === 0) {
      return res.status(400).json({ 
        success: false, 
        error: 'alertIds must be a non-empty array' 
      });
    }

    const count = await alertManager.acknowledgeMultipleAlerts(alertIds, acknowledgedBy);
    res.json({ success: true, count });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * Phase 2.6: POST /api/alerts/acknowledge-all
 * Acknowledge all unacknowledged alerts
 */
router.post('/acknowledge-all', async (req, res) => {
  try {
    const acknowledgedBy = req.user?.username || req.user?.inductee || 'system';
    const count = await alertManager.acknowledgeAllAlerts(acknowledgedBy);
    res.json({ success: true, count });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * Phase 2.6: DELETE /api/alerts/clear-all
 * Delete all alerts from database
 */
router.delete('/clear-all', async (req, res) => {
  try {
    const count = await alertManager.clearAllAlerts();
    res.json({ success: true, count, message: `Cleared ${count} alerts` });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * Phase 2.6: GET /api/alerts
 * Get alerts with pagination and sorting
 * Query params: page, limit, sortBy, sortOrder, unacknowledgedFirst
 */
router.get('/', async (req, res) => {
  try {
    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 50;
    const sortBy = req.query.sortBy || 'created_at';
    const sortOrder = req.query.sortOrder || 'DESC';
    const unacknowledgedFirst = req.query.unacknowledgedFirst !== 'false';

    const result = await alertManager.getAlertsPaginated({
      page,
      limit,
      sortBy,
      sortOrder,
      unacknowledgedFirst
    });

    res.json({ success: true, ...result });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

module.exports = router;

