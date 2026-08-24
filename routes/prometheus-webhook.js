/**
 * Prometheus Webhook Receiver
 * Phase 9.2: Prometheus Metrics Integration
 * 
 * Receives Prometheus alerts and forwards them to MIDAS alert system
 */

const express = require('express');
const router = express.Router();
const { sendAlert } = require('../utils/alerting');
const { logger } = require('../utils/logger');

/**
 * POST /api/prometheus-webhook
 * Receive Prometheus alerts and forward to MIDAS alert system
 * 
 * Prometheus Alertmanager sends alerts in this format:
 * {
 *   "alerts": [
 *     {
 *       "labels": { "alertname": "...", "severity": "critical|warning|info" },
 *       "annotations": { "summary": "...", "description": "...", "midas_alert_type": "...", "midas_alert_category": "..." },
 *       "status": "firing|resolved",
 *       "startsAt": "2024-01-01T00:00:00Z",
 *       "endsAt": "2024-01-01T00:00:00Z"
 *     }
 *   ]
 * }
 */
router.post('/prometheus-webhook', async (req, res) => {
  try {
    const alerts = req.body.alerts || [];
    
    if (!Array.isArray(alerts) || alerts.length === 0) {
      logger.warn('Prometheus webhook received empty or invalid alerts array', {
        body: req.body
      });
      return res.json({ status: 'ok', message: 'No alerts to process' });
    }

    logger.info('Prometheus webhook received alerts', {
      alertCount: alerts.length
    });

    // Map Prometheus severity to MIDAS severity
    const severityMap = {
      'critical': 'critical',
      'warning': 'warning',
      'info': 'info'
    };

    // Process each alert
    const results = [];
    for (const alert of alerts) {
      try {
        const severity = severityMap[alert.labels?.severity] || 'warning';
        const alertType = alert.annotations?.midas_alert_type || 'prometheus_alert';
        const alertCategory = alert.annotations?.midas_alert_category || 'monitoring';
        const title = alert.annotations?.summary || alert.labels?.alertname || 'Prometheus Alert';
        const message = alert.annotations?.description || '';

        // Only process firing alerts (ignore resolved)
        if (alert.status === 'firing') {
          const midasAlert = await sendAlert({
            type: alertType,
            category: alertCategory,
            severity: severity,
            title: title,
            message: message,
            context_data: {
              prometheus_labels: alert.labels || {},
              prometheus_annotations: alert.annotations || {},
              status: alert.status,
              startsAt: alert.startsAt,
              endsAt: alert.endsAt
            },
            source: 'prometheus'
          });

          results.push({
            alertname: alert.labels?.alertname,
            status: 'sent',
            alertId: midasAlert?.id
          });

          logger.info('Prometheus alert forwarded to MIDAS alert system', {
            alertname: alert.labels?.alertname,
            severity: severity,
            alertId: midasAlert?.id
          });
        } else {
          logger.debug('Prometheus alert resolved, skipping', {
            alertname: alert.labels?.alertname,
            status: alert.status
          });
          results.push({
            alertname: alert.labels?.alertname,
            status: 'skipped',
            reason: 'alert_resolved'
          });
        }
      } catch (alertError) {
        logger.error('Error processing Prometheus alert', {
          error: alertError.message,
          alert: alert.labels?.alertname
        });
        results.push({
          alertname: alert.labels?.alertname,
          status: 'error',
          error: alertError.message
        });
      }
    }

    res.json({
      status: 'ok',
      processed: results.length,
      results: results
    });

  } catch (error) {
    logger.error('Error processing Prometheus webhook', {
      error: error.message,
      stack: error.stack
    });
    res.status(500).json({
      status: 'error',
      error: error.message
    });
  }
});

module.exports = router;

