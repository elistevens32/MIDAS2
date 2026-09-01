'use strict';

/**
 * IBKR Connection Service - Phase 0
 *
 * Maintains a persistent connection to IB Gateway and updates the stateStore
 * so the Health Dashboard reflects the actual connection state.
 *
 * This is a minimal implementation for Phase 0. Phase 4 builds the full
 * Connection Supervisor with per-account connections.
 *
 * OUTCOME C COMPLIANCE:
 * - Uses named handler functions only
 * - Removes listeners individually (never removeAllListeners)
 */

const { IBApi, EventName } = require('@stoqey/ib');
const { stateStore, NAMESPACES } = require('../core/state-store');
const clock = require('../core/clock');
const resourceRegistry = require('../core/resource-registry');
const { PORTS } = require('./constants');

// Connection state
let ib = null;
let connected = false;
let connecting = false;
let reconnecting = false;
let accountId = null;
let serverVersion = null;
let connectTime = null;
let disconnectsToday = 0;
let reconnectAttempts = 0;
let reconnectTimer = null;
let farms = [];

// Configuration
const MAX_RECONNECT_ATTEMPTS = 10;
const RECONNECT_DELAY_MS = 5000;
const HEARTBEAT_INTERVAL_MS = 30000;

let heartbeatTimer = null;
let config = {
  host: process.env.IBKR_HOST || '127.0.0.1',
  port: parseInt(process.env.IBKR_PORT, 10) || PORTS.GATEWAY_PAPER,
  clientId: parseInt(process.env.IBKR_CLIENT_ID, 10) || 1
};

/**
 * Update the stateStore with current connection state.
 */
function updateState() {
  const now = clock.now();

  stateStore.update(NAMESPACES.IBKR, {
    connected,
    latencyMs: connected ? (clock.now() - (connectTime || clock.now())) : 0,
    account: accountId || (connected ? 'Connected' : (reconnecting ? 'Reconnecting...' : 'Not Connected')),
    marketDataType: connected ? 'Live' : 'N/A',
    farms: farms,
    clockDrift: 0,
    reconnecting,
    disconnectsToday,
    serverVersion,
    updatedAt: now
  });
}

/**
 * Handle successful connection.
 */
function handleConnected() {
  console.log('[IBKR] Connected to Gateway');
  connected = true;
  connecting = false;
  reconnecting = false;
  reconnectAttempts = 0;
  connectTime = clock.now();
  updateState();
  startHeartbeat();
}

/**
 * Handle server version info.
 */
function handleServer(version, connectionTime) {
  serverVersion = version;
  console.log(`[IBKR] Server version: ${version}, time: ${connectionTime}`);
  updateState();
}

/**
 * Handle next valid order ID (confirms API handshake).
 */
function handleNextValidId(orderId) {
  console.log(`[IBKR] API ready, next order ID: ${orderId}`);
  updateState();
}

/**
 * Handle managed accounts list.
 */
function handleManagedAccounts(accountsList) {
  const accounts = accountsList.split(',').map(a => a.trim()).filter(Boolean);
  accountId = accounts[0];

  console.log(`[IBKR] Account: ${accountId}`);

  // Verify paper account
  const expectedAccount = process.env.IBKR_PAPER_ACCOUNT_ID;
  if (expectedAccount && accountId !== expectedAccount) {
    console.error(`[IBKR] Account mismatch! Expected ${expectedAccount}, got ${accountId}`);
  }

  if (accountId && !accountId.startsWith('D')) {
    console.warn(`[IBKR] WARNING: Account ${accountId} is LIVE, not paper!`);
  }

  updateState();
}

/**
 * Handle disconnection.
 */
function handleDisconnected() {
  console.log('[IBKR] Disconnected from Gateway');
  connected = false;
  disconnectsToday++;
  stopHeartbeat();
  updateState();

  // Attempt reconnection
  if (reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
    scheduleReconnect();
  } else {
    console.error('[IBKR] Max reconnect attempts reached');
  }
}

/**
 * Handle current time response (heartbeat).
 */
function handleCurrentTime(time) {
  // Heartbeat response - connection is alive
}

/**
 * Handle errors.
 */
function handleError(err, code, reqId) {
  // Informational messages
  const infoMessages = [2104, 2106, 2158, 2119];

  if (infoMessages.includes(code)) {
    // Extract farm info from data farm messages
    if (code === 2104 || code === 2106) {
      const farmMatch = String(err).match(/data farm connection is (OK|broken):(\w+)/i);
      if (farmMatch) {
        const farmName = farmMatch[2];
        if (!farms.includes(farmName)) {
          farms.push(farmName);
          updateState();
        }
      }
    }
    return;
  }

  // Connection refused
  if (code === 502) {
    console.error(`[IBKR] Connection failed: ${err}`);
    connected = false;
    connecting = false;
    updateState();

    if (reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
      scheduleReconnect();
    }
    return;
  }

  // Other errors
  console.warn(`[IBKR] Warning (${code}): ${err}`);
}

/**
 * Schedule a reconnection attempt.
 */
function scheduleReconnect() {
  if (reconnectTimer) return;

  reconnecting = true;
  reconnectAttempts++;
  updateState();

  console.log(`[IBKR] Reconnecting in ${RECONNECT_DELAY_MS}ms (attempt ${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})`);

  reconnectTimer = resourceRegistry.registerTimeout('ibkr-connection-reconnect', () => {
    reconnectTimer = null;
    connect();
  }, RECONNECT_DELAY_MS);
}

/**
 * Start heartbeat to detect stale connections.
 */
function startHeartbeat() {
  stopHeartbeat();
  heartbeatTimer = resourceRegistry.registerInterval('ibkr-connection-heartbeat', () => {
    if (connected && ib) {
      // Request current time to verify connection is alive
      try {
        ib.reqCurrentTime();
      } catch (err) {
        console.warn('[IBKR] Heartbeat failed:', err.message);
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
}

/**
 * Stop heartbeat.
 */
function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

/**
 * Connect to IB Gateway.
 */
function connect() {
  if (connected || connecting) {
    console.log('[IBKR] Already connected or connecting');
    return;
  }

  connecting = true;
  farms = [];

  console.log(`[IBKR] Connecting to ${config.host}:${config.port} (client ${config.clientId})...`);

  // Teardown existing instance per Outcome C
  if (ib) {
    try {
      // Remove listeners individually before disconnect
      ib.removeListener(EventName.connected, handleConnected);
      ib.removeListener(EventName.server, handleServer);
      ib.removeListener(EventName.nextValidId, handleNextValidId);
      ib.removeListener(EventName.managedAccounts, handleManagedAccounts);
      ib.removeListener(EventName.disconnected, handleDisconnected);
      ib.removeListener(EventName.error, handleError);
      ib.removeListener(EventName.currentTime, handleCurrentTime);
      ib.disconnect();
    } catch (err) {
      // Ignore
    }
  }

  ib = new IBApi({
    host: config.host,
    port: config.port,
    clientId: config.clientId
  });

  // Register event handlers - named functions per Outcome C
  ib.on(EventName.connected, handleConnected);
  ib.on(EventName.server, handleServer);
  ib.on(EventName.nextValidId, handleNextValidId);
  ib.on(EventName.managedAccounts, handleManagedAccounts);
  ib.on(EventName.disconnected, handleDisconnected);
  ib.on(EventName.error, handleError);
  ib.on(EventName.currentTime, handleCurrentTime);

  // Connect
  try {
    ib.connect();
    updateState();
  } catch (err) {
    console.error('[IBKR] Connect error:', err.message);
    connecting = false;
    updateState();
    scheduleReconnect();
  }
}

/**
 * Disconnect from IB Gateway.
 */
function disconnect() {
  console.log('[IBKR] Disconnecting...');

  stopHeartbeat();

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  if (ib) {
    try {
      // Remove listeners individually per Outcome C (never removeAllListeners)
      ib.removeListener(EventName.connected, handleConnected);
      ib.removeListener(EventName.server, handleServer);
      ib.removeListener(EventName.nextValidId, handleNextValidId);
      ib.removeListener(EventName.managedAccounts, handleManagedAccounts);
      ib.removeListener(EventName.disconnected, handleDisconnected);
      ib.removeListener(EventName.error, handleError);
      ib.removeListener(EventName.currentTime, handleCurrentTime);
      ib.disconnect();
    } catch (err) {
      // Ignore
    }
    ib = null;
  }

  connected = false;
  connecting = false;
  reconnecting = false;
  accountId = null;

  updateState();
}

/**
 * Initialize the connection service.
 *
 * @param {Object} options - Configuration options
 */
function init(options = {}) {
  if (options.host) config.host = options.host;
  if (options.port) config.port = options.port;
  if (options.clientId) config.clientId = options.clientId;

  // Set initial disconnected state
  updateState();
}

/**
 * Get current connection status.
 */
function getStatus() {
  return {
    connected,
    connecting,
    reconnecting,
    accountId,
    serverVersion,
    disconnectsToday,
    reconnectAttempts,
    config
  };
}

/**
 * Check if connected.
 */
function isConnected() {
  return connected;
}

/**
 * Get account ID.
 */
function getAccountId() {
  return accountId;
}

module.exports = {
  init,
  connect,
  disconnect,
  getStatus,
  isConnected,
  getAccountId
};
