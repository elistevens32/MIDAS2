'use strict';

/**
 * Message Classifier - Phase 4.5
 *
 * Classifies IBKR error codes and messages into actionable categories.
 *
 * CRITICAL DESIGN:
 * 1. Every IBKR code maps to a classification
 * 2. Unknown codes trigger alerts - NEVER silently ignored
 * 3. Classification determines the appropriate action
 * 4. Farm status messages are parsed and routed
 *
 * Standing Constraint: "An unrecognised IBKR error code is logged
 * and alerted, never silently ignored"
 */

const clock = require('../core/clock');

// ═══════════════════════════════════════════════════════════════════════════
// MESSAGE CLASSES
// ═══════════════════════════════════════════════════════════════════════════

const MessageClass = {
  // Informational - no action required
  INFO: 'info',

  // Warning - log but continue
  WARNING: 'warning',

  // Connection-related
  CONNECTION_OK: 'connection_ok',
  CONNECTION_LOST: 'connection_lost',
  CONNECTION_RESTORED: 'connection_restored',

  // Farm status
  FARM_OK: 'farm_ok',
  FARM_BROKEN: 'farm_broken',

  // Data status
  DATA_OK: 'data_ok',
  DATA_DELAYED: 'data_delayed',
  DATA_FROZEN: 'data_frozen',

  // Order-related
  ORDER_REJECTED: 'order_rejected',
  ORDER_WARNING: 'order_warning',

  // Account/Permission
  PERMISSION_ERROR: 'permission_error',

  // Client ID conflict
  CLIENT_ID_CONFLICT: 'client_id_conflict',

  // Rate limiting
  RATE_LIMITED: 'rate_limited',

  // Market closed
  MARKET_CLOSED: 'market_closed',

  // Critical errors
  CRITICAL: 'critical',

  // Unknown - MUST trigger alert
  UNKNOWN: 'unknown'
};

// ═══════════════════════════════════════════════════════════════════════════
// ACTIONS
// ═══════════════════════════════════════════════════════════════════════════

const Action = {
  NONE: 'none',
  LOG_INFO: 'log_info',
  LOG_WARNING: 'log_warning',
  LOG_ERROR: 'log_error',
  ALERT: 'alert',
  RECONNECT: 'reconnect',
  RETRY: 'retry',
  BACKOFF: 'backoff',
  REDUCE_ONLY: 'reduce_only',
  FLATTEN: 'flatten',
  // IBKR <-> Gateway link came back (H0.2): 1101 lost the data subscriptions,
  // 1102 kept them. Acted on by src/broker/connectivity-events.js.
  RESUBSCRIBE: 'resubscribe',
  RESUME: 'resume'
};

// ═══════════════════════════════════════════════════════════════════════════
// IBKR ERROR CODE MAPPINGS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * IBKR error code classifications.
 *
 * Sources:
 * - https://interactivebrokers.github.io/tws-api/message_codes.html
 * - Empirical observation
 */
const ERROR_CODE_MAP = {
  // ─────────────────────────────────────────────────────────────────────────
  // Connection Messages (1100-1102, 2100s)
  // ─────────────────────────────────────────────────────────────────────────
  // 1100-1102 are about the link between IBKR's servers and Gateway; the API
  // socket to Gateway stays up, so the response is a trading-mode change, not
  // a socket reconnect (src/broker/connectivity-events.js, Hookup Plan H0.2).
  1100: { class: MessageClass.CONNECTION_LOST, action: Action.REDUCE_ONLY, description: 'Connectivity between IB and TWS has been lost' },
  1101: { class: MessageClass.CONNECTION_RESTORED, action: Action.RESUBSCRIBE, description: 'Connectivity between IB and TWS has been restored - data lost' },
  1102: { class: MessageClass.CONNECTION_RESTORED, action: Action.RESUME, description: 'Connectivity between IB and TWS has been restored - data maintained' },

  // ─────────────────────────────────────────────────────────────────────────
  // Data Farm Messages (2104, 2106, 2107, 2108, 2158)
  // ─────────────────────────────────────────────────────────────────────────
  2104: { class: MessageClass.FARM_OK, action: Action.LOG_INFO, description: 'Market data farm connection is OK' },
  2106: { class: MessageClass.FARM_OK, action: Action.LOG_INFO, description: 'HMDS data farm connection is OK' },
  2107: { class: MessageClass.FARM_BROKEN, action: Action.LOG_WARNING, description: 'HMDS data farm connection is inactive' },
  2108: { class: MessageClass.FARM_BROKEN, action: Action.LOG_WARNING, description: 'Market data farm connection is inactive' },
  2158: { class: MessageClass.INFO, action: Action.LOG_INFO, description: 'Sec-def data farm connection is OK' },

  // ─────────────────────────────────────────────────────────────────────────
  // System Messages (2100-2199)
  // ─────────────────────────────────────────────────────────────────────────
  2100: { class: MessageClass.INFO, action: Action.LOG_INFO, description: 'New account data requested' },
  2101: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'Unable to subscribe to account' },
  2102: { class: MessageClass.INFO, action: Action.LOG_INFO, description: 'Unable to modify account' },
  2103: { class: MessageClass.FARM_BROKEN, action: Action.LOG_WARNING, description: 'Market data farm connection is broken' },
  2105: { class: MessageClass.FARM_BROKEN, action: Action.LOG_WARNING, description: 'HMDS data farm connection is broken' },
  2110: { class: MessageClass.INFO, action: Action.LOG_INFO, description: 'Connectivity between TWS and server is broken' },
  2119: { class: MessageClass.INFO, action: Action.LOG_INFO, description: 'Market data farm is connecting' },
  2137: { class: MessageClass.DATA_DELAYED, action: Action.LOG_WARNING, description: 'Cross Side Warning' },
  2150: { class: MessageClass.INFO, action: Action.LOG_INFO, description: 'Error message from TWS' },
  2152: { class: MessageClass.INFO, action: Action.LOG_INFO, description: 'Financial advisor info' },
  2153: { class: MessageClass.INFO, action: Action.LOG_INFO, description: 'Account list update' },
  2154: { class: MessageClass.INFO, action: Action.LOG_INFO, description: 'Contract expiration warning' },

  // ─────────────────────────────────────────────────────────────────────────
  // Client/Connection Errors (300s-500s)
  // ─────────────────────────────────────────────────────────────────────────
  326: { class: MessageClass.CLIENT_ID_CONFLICT, action: Action.RETRY, description: 'Client ID already in use' },
  502: { class: MessageClass.CONNECTION_LOST, action: Action.RECONNECT, description: 'Couldn\'t connect to TWS' },
  503: { class: MessageClass.CONNECTION_LOST, action: Action.RECONNECT, description: 'TWS is out of date' },
  504: { class: MessageClass.CONNECTION_LOST, action: Action.RECONNECT, description: 'Not connected' },
  505: { class: MessageClass.CRITICAL, action: Action.ALERT, description: 'Fatal error, disconnect' },
  506: { class: MessageClass.INFO, action: Action.LOG_INFO, description: 'Unsupported version' },
  507: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'Bad message length' },
  508: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'Bad message' },
  509: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'Failed to send' },
  510: { class: MessageClass.CONNECTION_LOST, action: Action.RECONNECT, description: 'Request market data error' },
  511: { class: MessageClass.CONNECTION_LOST, action: Action.RECONNECT, description: 'Cancel market data error' },

  // ─────────────────────────────────────────────────────────────────────────
  // Order Errors (100s-200s)
  // ─────────────────────────────────────────────────────────────────────────
  100: { class: MessageClass.INFO, action: Action.LOG_INFO, description: 'Max rate of messages exceeded' },
  101: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'Max number of tickers exceeded' },
  102: { class: MessageClass.ORDER_REJECTED, action: Action.LOG_ERROR, description: 'Duplicate ticker ID' },
  103: { class: MessageClass.ORDER_REJECTED, action: Action.LOG_ERROR, description: 'Duplicate order ID' },
  104: { class: MessageClass.ORDER_WARNING, action: Action.LOG_WARNING, description: 'Can\'t modify a filled order' },
  105: { class: MessageClass.ORDER_REJECTED, action: Action.LOG_ERROR, description: 'Order being modified does not match' },
  106: { class: MessageClass.ORDER_WARNING, action: Action.LOG_WARNING, description: 'Can\'t transmit order' },
  107: { class: MessageClass.ORDER_WARNING, action: Action.LOG_WARNING, description: 'Can\'t transmit incomplete order' },
  109: { class: MessageClass.ORDER_WARNING, action: Action.LOG_WARNING, description: 'Price is out of range' },
  110: { class: MessageClass.ORDER_REJECTED, action: Action.LOG_ERROR, description: 'Price does not conform to tick size' },
  111: { class: MessageClass.ORDER_REJECTED, action: Action.LOG_ERROR, description: 'Tif type and order type are incompatible' },
  112: { class: MessageClass.ORDER_REJECTED, action: Action.LOG_ERROR, description: 'Unsupported order type' },
  113: { class: MessageClass.ORDER_REJECTED, action: Action.LOG_ERROR, description: 'TIF type is invalid' },
  114: { class: MessageClass.ORDER_REJECTED, action: Action.LOG_ERROR, description: 'Invalid tag value pair' },
  115: { class: MessageClass.ORDER_REJECTED, action: Action.LOG_ERROR, description: 'Invalid trigger price' },
  116: { class: MessageClass.ORDER_REJECTED, action: Action.LOG_ERROR, description: 'Invalid adjusted stop price' },
  117: { class: MessageClass.ORDER_REJECTED, action: Action.LOG_ERROR, description: 'Invalid adjusted stop limit price' },
  118: { class: MessageClass.ORDER_REJECTED, action: Action.LOG_ERROR, description: 'Invalid adjusted trailing amount' },
  119: { class: MessageClass.ORDER_REJECTED, action: Action.LOG_ERROR, description: 'Invalid adjusted order type' },

  // ─────────────────────────────────────────────────────────────────────────
  // Order Rejections (200s)
  // ─────────────────────────────────────────────────────────────────────────
  200: { class: MessageClass.ORDER_REJECTED, action: Action.LOG_ERROR, description: 'No security definition found' },
  201: { class: MessageClass.ORDER_REJECTED, action: Action.LOG_ERROR, description: 'Order rejected' },
  202: { class: MessageClass.ORDER_WARNING, action: Action.LOG_WARNING, description: 'Order cancelled' },
  203: { class: MessageClass.PERMISSION_ERROR, action: Action.LOG_ERROR, description: 'Security not available' },
  300: { class: MessageClass.ORDER_REJECTED, action: Action.LOG_ERROR, description: 'Invalid contract' },
  301: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'What to show field invalid' },
  302: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'Bar size invalid' },
  303: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'Duration invalid' },
  304: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'Contract not valid' },
  305: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'End date/time invalid' },
  306: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'Use RTH invalid' },
  307: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'Date format invalid' },
  308: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'Format date invalid' },
  309: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'Request type invalid' },
  310: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'No market data permissions for' },
  311: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'Duplicate ticker' },
  312: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'No scanner parameters' },
  313: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'No scanner subscription' },
  314: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'No valid bars' },

  // ─────────────────────────────────────────────────────────────────────────
  // Rate Limiting / Pacing
  // ─────────────────────────────────────────────────────────────────────────
  162: { class: MessageClass.RATE_LIMITED, action: Action.BACKOFF, description: 'Historical data request pacing violation' },
  165: { class: MessageClass.RATE_LIMITED, action: Action.BACKOFF, description: 'Historical data service error message' },
  166: { class: MessageClass.RATE_LIMITED, action: Action.LOG_WARNING, description: 'HMDS query returned no data' },
  320: { class: MessageClass.RATE_LIMITED, action: Action.BACKOFF, description: 'Reading request' },
  321: { class: MessageClass.RATE_LIMITED, action: Action.BACKOFF, description: 'Error reading request' },

  // ─────────────────────────────────────────────────────────────────────────
  // Market Closed / Outside Hours
  // ─────────────────────────────────────────────────────────────────────────
  354: { class: MessageClass.MARKET_CLOSED, action: Action.LOG_INFO, description: 'Request market data - not subscribed' },
  366: { class: MessageClass.MARKET_CLOSED, action: Action.LOG_INFO, description: 'No historical data for this contract' },
  399: { class: MessageClass.WARNING, action: Action.LOG_WARNING, description: 'Order message' },

  // ─────────────────────────────────────────────────────────────────────────
  // Permission Errors
  // ─────────────────────────────────────────────────────────────────────────
  404: { class: MessageClass.PERMISSION_ERROR, action: Action.LOG_ERROR, description: 'Data farming error' },
  430: { class: MessageClass.PERMISSION_ERROR, action: Action.LOG_ERROR, description: 'We\'re sorry, but that security is not available' },
  10090: { class: MessageClass.PERMISSION_ERROR, action: Action.LOG_ERROR, description: 'Part of requested market data is not subscribed' }
};

// ═══════════════════════════════════════════════════════════════════════════
// CLASSIFIER
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Classify an IBKR error/message.
 *
 * @param {number} code - IBKR error code
 * @param {string} message - Error message text
 * @returns {Object} Classification result
 */
function classify(code, message) {
  const now = clock.now();

  // Look up known code
  const mapping = ERROR_CODE_MAP[code];

  if (mapping) {
    return {
      code,
      message,
      class: mapping.class,
      action: mapping.action,
      description: mapping.description,
      known: true,
      timestamp: now
    };
  }

  // Unknown code - MUST trigger alert
  return {
    code,
    message,
    class: MessageClass.UNKNOWN,
    action: Action.ALERT,
    description: `Unknown IBKR code ${code}: ${message}`,
    known: false,
    timestamp: now
  };
}

/**
 * Parse farm status from error message.
 *
 * @param {string} message - Error message
 * @returns {Object|null} Parsed farm info or null
 */
function parseFarmStatus(message) {
  // Pattern: "data farm connection is (OK|broken|inactive):farmName"
  const match = message.match(/data farm connection is (OK|broken|inactive):(\w+)/i);

  if (!match) {
    return null;
  }

  return {
    status: match[1].toLowerCase(),
    farmName: match[2],
    isOk: match[1].toLowerCase() === 'ok'
  };
}

/**
 * Check if a code indicates a connection issue.
 *
 * @param {number} code - IBKR error code
 * @returns {boolean} True if connection-related
 */
function isConnectionCode(code) {
  const mapping = ERROR_CODE_MAP[code];
  if (!mapping) return false;

  return [
    MessageClass.CONNECTION_LOST,
    MessageClass.CONNECTION_RESTORED,
    MessageClass.CONNECTION_OK
  ].includes(mapping.class);
}

/**
 * Check if a code indicates a farm status message.
 *
 * @param {number} code - IBKR error code
 * @returns {boolean} True if farm-related
 */
function isFarmCode(code) {
  const mapping = ERROR_CODE_MAP[code];
  if (!mapping) return false;

  return [
    MessageClass.FARM_OK,
    MessageClass.FARM_BROKEN
  ].includes(mapping.class);
}

/**
 * Check if a code requires immediate action.
 *
 * @param {number} code - IBKR error code
 * @returns {boolean} True if requires action
 */
function requiresAction(code) {
  const mapping = ERROR_CODE_MAP[code];
  if (!mapping) return true; // Unknown codes require attention

  return [
    Action.ALERT,
    Action.RECONNECT,
    Action.REDUCE_ONLY,
    Action.FLATTEN
  ].includes(mapping.action);
}

/**
 * Get recommended action for a code.
 *
 * @param {number} code - IBKR error code
 * @returns {string} Recommended action
 */
function getAction(code) {
  const mapping = ERROR_CODE_MAP[code];
  return mapping ? mapping.action : Action.ALERT;
}

/**
 * Get all known codes.
 *
 * @returns {Array} Array of known code numbers
 */
function getKnownCodes() {
  return Object.keys(ERROR_CODE_MAP).map(Number);
}

/**
 * Check if a code is known.
 *
 * @param {number} code - IBKR error code
 * @returns {boolean} True if known
 */
function isKnownCode(code) {
  return ERROR_CODE_MAP.hasOwnProperty(code);
}

// ═══════════════════════════════════════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════════════════════════════════════

module.exports = {
  MessageClass,
  Action,
  ERROR_CODE_MAP,
  classify,
  parseFarmStatus,
  isConnectionCode,
  isFarmCode,
  requiresAction,
  getAction,
  getKnownCodes,
  isKnownCode
};
