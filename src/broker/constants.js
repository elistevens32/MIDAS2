'use strict';

/**
 * IBKR Broker Constants - THE SINGLE SOURCE OF TRUTH FOR PORT NUMBERS
 *
 * Standing Constraints applied:
 * - No literal port number appears anywhere else in the codebase
 * - This module is the only place ports are defined
 *
 * Port conventions (from IBKR documentation):
 * - TWS uses 7496 (live) and 7497 (paper)
 * - IB Gateway uses 4001 (live) and 4002 (paper)
 *
 * IB Gateway is preferred for production (lower resource usage, headless).
 */

// ═══════════════════════════════════════════════════════════════════════════
// PORT DEFINITIONS - THE ONLY PLACE IN THE CODEBASE WHERE THESE VALUES EXIST
// ═══════════════════════════════════════════════════════════════════════════

const PORTS = {
  // TWS (Trader Workstation) - GUI-based
  TWS_LIVE: 7496,
  TWS_PAPER: 7497,

  // IB Gateway - headless, lower resource usage, preferred for production
  GATEWAY_LIVE: 4001,
  GATEWAY_PAPER: 4002
};

// ═══════════════════════════════════════════════════════════════════════════
// PORT SETS - Convenient groupings for different deployment modes
// ═══════════════════════════════════════════════════════════════════════════

const PORT_SETS = {
  // Paper trading (recommended for development and testing)
  PAPER: {
    tws: PORTS.TWS_PAPER,
    gateway: PORTS.GATEWAY_PAPER,
    default: PORTS.GATEWAY_PAPER  // Gateway preferred
  },

  // Live trading (real money - use with extreme caution)
  LIVE: {
    tws: PORTS.TWS_LIVE,
    gateway: PORTS.GATEWAY_LIVE,
    default: PORTS.GATEWAY_LIVE  // Gateway preferred
  }
};

// ═══════════════════════════════════════════════════════════════════════════
// CLIENT ID CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════

const CLIENT_IDS = {
  // Default client ID (0 is the master)
  DEFAULT: 0,

  // MIDAS primary client
  MIDAS_PRIMARY: 1,

  // Reserved for manual TWS operations
  MANUAL: 0
};

// ═══════════════════════════════════════════════════════════════════════════
// HOST CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════

const HOSTS = {
  LOCALHOST: '127.0.0.1',
  DEFAULT: '127.0.0.1'
};

// ═══════════════════════════════════════════════════════════════════════════
// HELPER FUNCTIONS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Get the appropriate port for the current environment.
 *
 * @param {object} options
 * @param {boolean} [options.paper=true] - Use paper trading (default true for safety)
 * @param {boolean} [options.useTws=false] - Use TWS instead of Gateway
 * @returns {number} The port number
 */
function getPort(options = {}) {
  const { paper = true, useTws = false } = options;
  const portSet = paper ? PORT_SETS.PAPER : PORT_SETS.LIVE;
  return useTws ? portSet.tws : portSet.gateway;
}

/**
 * Get the default connection configuration for paper trading.
 *
 * @returns {object} { host, port, clientId }
 */
function getPaperConfig() {
  return {
    host: HOSTS.DEFAULT,
    port: PORT_SETS.PAPER.default,
    clientId: CLIENT_IDS.MIDAS_PRIMARY
  };
}

/**
 * Get the default connection configuration for live trading.
 * WARNING: This uses real money.
 *
 * @returns {object} { host, port, clientId }
 */
function getLiveConfig() {
  return {
    host: HOSTS.DEFAULT,
    port: PORT_SETS.LIVE.default,
    clientId: CLIENT_IDS.MIDAS_PRIMARY
  };
}

/**
 * Validate that a port is a known IBKR port.
 *
 * @param {number} port - Port to validate
 * @returns {boolean} True if valid IBKR port
 */
function isValidPort(port) {
  return Object.values(PORTS).includes(port);
}

/**
 * Get the environment type for a port.
 *
 * @param {number} port - Port number
 * @returns {string|null} 'paper', 'live', or null if unknown
 */
function getPortEnvironment(port) {
  if (port === PORTS.TWS_PAPER || port === PORTS.GATEWAY_PAPER) {
    return 'paper';
  }
  if (port === PORTS.TWS_LIVE || port === PORTS.GATEWAY_LIVE) {
    return 'live';
  }
  return null;
}

/**
 * Get the connection type for a port.
 *
 * @param {number} port - Port number
 * @returns {string|null} 'tws', 'gateway', or null if unknown
 */
function getPortType(port) {
  if (port === PORTS.TWS_PAPER || port === PORTS.TWS_LIVE) {
    return 'tws';
  }
  if (port === PORTS.GATEWAY_PAPER || port === PORTS.GATEWAY_LIVE) {
    return 'gateway';
  }
  return null;
}

module.exports = {
  PORTS,
  PORT_SETS,
  CLIENT_IDS,
  HOSTS,
  getPort,
  getPaperConfig,
  getLiveConfig,
  isValidPort,
  getPortEnvironment,
  getPortType
};
