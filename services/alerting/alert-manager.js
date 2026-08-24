/**
 * Alert Manager Service
 * Phase 2.5: Core alert management functionality
 */

const pool = require('../../config/dbConfig');
const { logger } = require('../../utils/logger');

class AlertManager {
  /**
   * Create a new alert
   * @param {Object} alertData - Alert data
   * @param {string} alertData.type - Alert type (e.g., 'validation', 'flow-recurrence')
   * @param {string} alertData.category - Alert category (e.g., 'validation', 'system')
   * @param {string} alertData.severity - Severity level ('info', 'warning', 'critical')
   * @param {string} alertData.title - Short alert title
   * @param {string} alertData.message - Detailed message
   * @param {Object} alertData.context_data - Additional context (optional)
   * @param {string} alertData.source - Source of alert (e.g., 'data-validation-check')
   * @param {string} alertData.correlation_id - Correlation ID for grouping (optional)
   * @returns {Promise<Object>} Created alert
   */
  async createAlert(alertData) {
    try {
      const {
        type,
        category,
        severity = 'info',
        title,
        message,
        context_data = {},
        source,
        correlation_id
      } = alertData;

      // Validate required fields
      if (!type || !severity || !title || !message) {
        throw new Error('Missing required alert fields: type, severity, title, message');
      }

      const query = `
        INSERT INTO alerts (
          type, category, severity, title, message, context_data, source, correlation_id
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
      `;

      const result = await pool.query(query, [
        type,
        category || null,
        severity,
        title,
        message,
        JSON.stringify(context_data),
        source || null,
        correlation_id || null
      ]);

      const alert = result.rows[0];
      logger.info('Alert created', { alertId: alert.id, type, severity, source });

      return alert;
    } catch (error) {
      logger.error('Error creating alert', { error: error.message, alertData });
      throw error;
    }
  }

  /**
   * Get unread alerts count (for badge)
   * @returns {Promise<number>} Count of unread alerts
   */
  async getUnreadCount() {
    try {
      const query = `
        SELECT COUNT(*) as count
        FROM alerts
        WHERE acknowledged = FALSE AND resolved = FALSE
      `;
      const result = await pool.query(query);
      return parseInt(result.rows[0].count, 10);
    } catch (error) {
      logger.error('Error getting unread count', { error: error.message });
      return 0;
    }
  }

  /**
   * Get recent alerts (for dropdown)
   * @param {Object} options - Query options
   * @param {number} options.limit - Number of alerts to return (default: 20)
   * @param {boolean} options.unreadOnly - Only return unread alerts (default: false)
   * @returns {Promise<Array>} Array of alerts
   */
  async getRecentAlerts(options = {}) {
    try {
      const { limit = 20, unreadOnly = false } = options;

      let query = `
        SELECT *
        FROM alerts
        WHERE 1=1
      `;

      const params = [];
      let paramIndex = 1;

      if (unreadOnly) {
        query += ` AND acknowledged = FALSE AND resolved = FALSE`;
      }

      query += ` ORDER BY created_at DESC LIMIT $${paramIndex}`;
      params.push(limit);

      const result = await pool.query(query, params);
      return result.rows;
    } catch (error) {
      logger.error('Error getting recent alerts', { error: error.message });
      return [];
    }
  }

  /**
   * Acknowledge an alert
   * @param {number} alertId - Alert ID
   * @param {string} acknowledgedBy - Username who acknowledged
   * @returns {Promise<Object>} Updated alert
   */
  async acknowledgeAlert(alertId, acknowledgedBy) {
    try {
      const query = `
        UPDATE alerts
        SET acknowledged = TRUE,
            acknowledged_by = $1,
            acknowledged_at = NOW()
        WHERE id = $2
        RETURNING *
      `;

      const result = await pool.query(query, [acknowledgedBy, alertId]);
      
      if (result.rows.length === 0) {
        throw new Error(`Alert ${alertId} not found`);
      }

      logger.info('Alert acknowledged', { alertId, acknowledgedBy });
      return result.rows[0];
    } catch (error) {
      logger.error('Error acknowledging alert', { error: error.message, alertId });
      throw error;
    }
  }

  /**
   * Resolve an alert
   * @param {number} alertId - Alert ID
   * @param {string} resolvedBy - Username who resolved
   * @param {string} resolutionNotes - Optional resolution notes
   * @returns {Promise<Object>} Updated alert
   */
  async resolveAlert(alertId, resolvedBy, resolutionNotes = null) {
    try {
      const query = `
        UPDATE alerts
        SET resolved = TRUE,
            resolved_at = NOW(),
            resolved_by = $1,
            resolution_notes = $2
        WHERE id = $3
        RETURNING *
      `;

      const result = await pool.query(query, [resolvedBy, resolutionNotes, alertId]);
      
      if (result.rows.length === 0) {
        throw new Error(`Alert ${alertId} not found`);
      }

      logger.info('Alert resolved', { alertId, resolvedBy });
      return result.rows[0];
    } catch (error) {
      logger.error('Error resolving alert', { error: error.message, alertId });
      throw error;
    }
  }

  /**
   * Get alert by ID
   * @param {number} alertId - Alert ID
   * @returns {Promise<Object|null>} Alert or null if not found
   */
  async getAlertById(alertId) {
    try {
      const query = `SELECT * FROM alerts WHERE id = $1`;
      const result = await pool.query(query, [alertId]);
      return result.rows[0] || null;
    } catch (error) {
      logger.error('Error getting alert by ID', { error: error.message, alertId });
      return null;
    }
  }

  /**
   * Get unresolved alerts by correlation ID and type
   * @param {string} correlationId - Correlation ID
   * @param {string} type - Alert type (optional)
   * @returns {Promise<Array>} Array of unresolved alerts
   */
  async getUnresolvedAlertsByCorrelationId(correlationId, type = null) {
    try {
      let query = `
        SELECT *
        FROM alerts
        WHERE correlation_id = $1
          AND resolved = FALSE
      `;
      const params = [correlationId];

      if (type) {
        query += ` AND type = $2`;
        params.push(type);
      }

      query += ` ORDER BY created_at ASC`;

      const result = await pool.query(query, params);
      return result.rows;
    } catch (error) {
      logger.error('Error getting alerts by correlation ID', { 
        error: error.message, 
        correlationId,
        type 
      });
      return [];
    }
  }

  /**
   * Resolve multiple alerts by IDs
   * @param {Array<number>} alertIds - Array of alert IDs
   * @param {string} resolvedBy - Username who resolved (default: 'system')
   * @param {string} resolutionNotes - Optional resolution notes
   * @returns {Promise<number>} Number of alerts resolved
   */
  async resolveMultipleAlerts(alertIds, resolvedBy = 'system', resolutionNotes = null) {
    try {
      if (!alertIds || alertIds.length === 0) {
        return 0;
      }

      const query = `
        UPDATE alerts
        SET resolved = TRUE,
            resolved_at = NOW(),
            resolved_by = $1,
            resolution_notes = $2
        WHERE id = ANY($3::integer[])
          AND resolved = FALSE
        RETURNING id
      `;

      const result = await pool.query(query, [
        resolvedBy,
        resolutionNotes,
        alertIds
      ]);

      logger.info('Multiple alerts resolved', { 
        count: result.rows.length, 
        resolvedBy 
      });

      return result.rows.length;
    } catch (error) {
      logger.error('Error resolving multiple alerts', { 
        error: error.message, 
        alertIds 
      });
      throw error;
    }
  }

  /**
   * Phase 2.6: Acknowledge multiple alerts by IDs
   * @param {Array<number>} alertIds - Array of alert IDs
   * @param {string} acknowledgedBy - Username who acknowledged
   * @returns {Promise<number>} Number of alerts acknowledged
   */
  async acknowledgeMultipleAlerts(alertIds, acknowledgedBy) {
    try {
      if (!alertIds || alertIds.length === 0) {
        return 0;
      }

      const query = `
        UPDATE alerts
        SET acknowledged = TRUE,
            acknowledged_by = $1,
            acknowledged_at = NOW()
        WHERE id = ANY($2::integer[])
          AND acknowledged = FALSE
        RETURNING id
      `;

      const result = await pool.query(query, [
        acknowledgedBy,
        alertIds
      ]);

      logger.info('Multiple alerts acknowledged', { 
        count: result.rows.length, 
        acknowledgedBy 
      });

      return result.rows.length;
    } catch (error) {
      logger.error('Error acknowledging multiple alerts', { 
        error: error.message, 
        alertIds 
      });
      throw error;
    }
  }

  /**
   * Phase 2.6: Acknowledge all unacknowledged alerts
   * @param {string} acknowledgedBy - Username who acknowledged
   * @returns {Promise<number>} Number of alerts acknowledged
   */
  async acknowledgeAllAlerts(acknowledgedBy) {
    try {
      const query = `
        UPDATE alerts
        SET acknowledged = TRUE,
            acknowledged_by = $1,
            acknowledged_at = NOW()
        WHERE acknowledged = FALSE
        RETURNING id
      `;

      const result = await pool.query(query, [acknowledgedBy]);
      
      logger.info('All alerts acknowledged', { 
        count: result.rows.length, 
        acknowledgedBy 
      });

      return result.rows.length;
    } catch (error) {
      logger.error('Error acknowledging all alerts', { 
        error: error.message 
      });
      throw error;
    }
  }

  /**
   * Phase 2.6: Delete all alerts from database
   * @returns {Promise<number>} Number of alerts deleted
   */
  async clearAllAlerts() {
    try {
      const query = `DELETE FROM alerts RETURNING id`;
      const result = await pool.query(query);
      
      logger.info('All alerts cleared', { count: result.rows.length });

      return result.rows.length;
    } catch (error) {
      logger.error('Error clearing all alerts', { error: error.message });
      throw error;
    }
  }

  /**
   * Phase 2.6: Get alerts with pagination and sorting
   * @param {Object} options - Query options
   * @param {number} options.page - Page number (default: 1)
   * @param {number} options.limit - Items per page (default: 50)
   * @param {string} options.sortBy - Column to sort by (default: 'created_at')
   * @param {string} options.sortOrder - 'ASC' or 'DESC' (default: 'DESC')
   * @param {boolean} options.unacknowledgedFirst - Sort unacknowledged first (default: true)
   * @returns {Promise<Object>} Object with alerts array and pagination metadata
   */
  async getAlertsPaginated(options = {}) {
    try {
      const {
        page = 1,
        limit = 50,
        sortBy = 'created_at',
        sortOrder = 'DESC',
        unacknowledgedFirst = true
      } = options;

      const offset = (page - 1) * limit;

      // Validate sortBy column (security: prevent SQL injection)
      const allowedSortColumns = [
        'id', 'type', 'category', 'severity', 'title', 
        'source', 'created_at', 'acknowledged'
      ];
      const safeSortBy = allowedSortColumns.includes(sortBy) 
        ? sortBy 
        : 'created_at';
      const safeSortOrder = sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

      // Build query with unacknowledged-first sorting if requested
      let query;
      let params;

      if (unacknowledgedFirst && safeSortBy !== 'acknowledged') {
        // Sort by acknowledged status first (FALSE first), then by specified column
        query = `
          SELECT *
          FROM alerts
          ORDER BY 
            acknowledged ASC,  -- FALSE comes before TRUE
            ${safeSortBy} ${safeSortOrder}
          LIMIT $1 OFFSET $2
        `;
        params = [limit, offset];
      } else {
        query = `
          SELECT *
          FROM alerts
          ORDER BY ${safeSortBy} ${safeSortOrder}
          LIMIT $1 OFFSET $2
        `;
        params = [limit, offset];
      }

      // Get total count for pagination
      const countQuery = `SELECT COUNT(*) as total FROM alerts`;
      const countResult = await pool.query(countQuery);
      const total = parseInt(countResult.rows[0].total, 10);

      const result = await pool.query(query, params);
      const alerts = result.rows;

      return {
        alerts,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
          hasNext: page * limit < total,
          hasPrev: page > 1
        }
      };
    } catch (error) {
      logger.error('Error getting paginated alerts', { error: error.message });
      throw error;
    }
  }
}

module.exports = new AlertManager();

