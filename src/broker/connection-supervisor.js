'use strict';

/**
 * Connection Supervisor - Phase 4.6
 *
 * Per-account connection management implementing Outcome C pattern.
 *
 * OUTCOME C COMPLIANCE:
 * 1. Uses EventDispatcher.registerIBKRListeners() - NEVER direct registration
 * 2. Uses EventDispatcher.unregisterIBKRListeners() - NEVER removeAllListeners()
 * 3. All event handling goes through the dispatcher
 *
 * CRITICAL DESIGN:
 * - One supervisor per account (instantiated, not singleton)
 * - Never exits; retries indefinitely with backoff ceiling
 * - Failure classification determines response
 * - Integrates with ConnectionManager for state machine
 * - Integrates with FarmHealthTracker for farm status
 *
 * CLIENT ID BANDS:
 * Client IDs are scoped PER GATEWAY INSTANCE, not globally.
 * Error 326 handling uses deterministic fallback within band.
 */

const { IBApi, EventName } = require('@stoqey/ib');
const EventEmitter = require('events');
const clock = require('../core/clock');
const resourceRegistry = require('../core/resource-registry');
const { stateStore, NAMESPACES } = require('../core/state-store');
const { CLIENT_ID_BANDS, getFallbackBand, getNextInBand, getBandForClientId } = require('../../config/client-id-bands');
const { PORTS } = require('./constants');
const { dispatcher, EventType } = require('./event-dispatcher');
const { ConnectionManager, ConnectionState } = require('./connection-manager');
const { FarmHealthTracker } = require('./farm-health');
const { classify, MessageClass, Action } = require('./message-classifier');

// ═══════════════════════════════════════════════════════════════════════════
// CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════

// Reconnection - never give up, but with ceiling
const MAX_RECONNECT_DELAY_MS = 60000; // Ceiling: 1 minute
const MIN_RECONNECT_DELAY_MS = 1000;
const BACKOFF_MULTIPLIER = 1.5;
const JITTER_FACTOR = 0.2;

// Heartbeat
const HEARTBEAT_INTERVAL_MS = 30000;

// Error codes
const ERROR_CLIENT_ID_IN_USE = 326;
const ERROR_CONNECTION_REFUSED = 502;
const ERROR_NOT_CONNECTED = 504;

// ═══════════════════════════════════════════════════════════════════════════
// FAILURE CLASSIFICATION
// ═══════════════════════════════════════════════════════════════════════════

const FailureClass = {
  TRANSIENT: 'transient',           // Retry immediately
  RECOVERABLE: 'recoverable',       // Retry with backoff
  CLIENT_ID_CONFLICT: 'client_id',  // Try fallback ID
  CONFIGURATION: 'configuration',   // Alert, stop retrying
  CREDENTIAL_WINDOW: 'credential',  // Expected, don't escalate
  UNKNOWN: 'unknown'                // Alert and retry
};

/**
 * Classify a connection failure.
 *
 * @param {number} code - Error code
 * @param {string} message - Error message
 * @param {Object} context - Additional context
 * @returns {Object} Classification
 */
function classifyFailure(code, message, context = {}) {
  // Check for credential window (expected maintenance)
  if (context.inCredentialWindow) {
    return {
      class: FailureClass.CREDENTIAL_WINDOW,
      action: 'wait',
      escalate: false,
      description: 'Disconnect during credential window - expected'
    };
  }

  // Client ID conflict
  if (code === ERROR_CLIENT_ID_IN_USE) {
    return {
      class: FailureClass.CLIENT_ID_CONFLICT,
      action: 'fallback',
      escalate: false,
      description: 'Client ID already in use'
    };
  }

  // Connection refused - Gateway down
  if (code === ERROR_CONNECTION_REFUSED) {
    return {
      class: FailureClass.RECOVERABLE,
      action: 'backoff',
      escalate: false,
      description: 'Gateway not available'
    };
  }

  // Not connected
  if (code === ERROR_NOT_CONNECTED) {
    return {
      class: FailureClass.RECOVERABLE,
      action: 'reconnect',
      escalate: false,
      description: 'Not connected'
    };
  }

  // Use message classifier for other codes
  const classification = classify(code, message);

  if (classification.class === MessageClass.UNKNOWN) {
    return {
      class: FailureClass.UNKNOWN,
      action: 'alert_and_retry',
      escalate: true,
      description: `Unknown error code ${code}`
    };
  }

  if (classification.action === Action.RECONNECT) {
    return {
      class: FailureClass.RECOVERABLE,
      action: 'backoff',
      escalate: false,
      description: classification.description
    };
  }

  if (classification.action === Action.ALERT) {
    return {
      class: FailureClass.CONFIGURATION,
      action: 'alert',
      escalate: true,
      description: classification.description
    };
  }

  return {
    class: FailureClass.TRANSIENT,
    action: 'retry',
    escalate: false,
    description: classification.description
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// CONNECTION SUPERVISOR
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Connection Supervisor for a single account.
 */
class ConnectionSupervisor extends EventEmitter {
  /**
   * Create a connection supervisor.
   *
   * @param {Object} account - Account configuration
   * @param {string} account.id - Account ID
   * @param {string} account.type - Account type (paper/live)
   * @param {string} account.gatewayHost - Gateway host
   * @param {number} account.gatewayPort - Gateway port
   * @param {number} account.clientId - API client ID
   * @param {Object} options - Additional options
   * @param {Object} options.credentialWindow - Credential window times
   */
  constructor(account, options = {}) {
    super();

    // Every IBKR error is re-emitted as 'error' (and logged in _handleError).
    // An EventEmitter 'error' with no listener throws and kills the process:
    // with Gateway down, the first ECONNREFUSED crashed MIDAS (2026-12-21).
    // Keep a default listener so emitting is always safe.
    this.on('error', () => {});

    this.accountId = account.id;
    this.accountType = account.type;
    this.host = account.gatewayHost || '127.0.0.1';
    this.port = account.gatewayPort || (account.type === 'live' ? PORTS.GATEWAY_LIVE : PORTS.GATEWAY_PAPER);

    // Client ID band management
    this.primaryClientId = account.clientId || 1;
    this.clientId = this.primaryClientId;
    this.clientIdBand = getBandForClientId(this.primaryClientId);
    this.fallbackBand = this.clientIdBand ? getFallbackBand(this.clientIdBand) : null;
    this.usingFallbackClientId = false;
    this.error326Count = 0;

    // Connection state
    this.ib = null;

    // Components - Outcome C compliance
    this.connectionManager = new ConnectionManager({ accountId: this.accountId });
    this.farmHealth = new FarmHealthTracker({ accountId: this.accountId });

    // Credential window configuration
    this.credentialWindow = options.credentialWindow || null;

    // Reconnection state
    this.reconnectTimer = null;
    this.reconnectDelay = MIN_RECONNECT_DELAY_MS;
    this.heartbeatTimer = null;

    // Metrics
    this.disconnectsToday = 0;
    this.reconnectAttempts = 0;
    this.lastConnectAt = null;
    this.lastDisconnectAt = null;

    // Wire up connection manager events
    this._wireConnectionManager();
  }

  /**
   * Wire connection manager events to supervisor.
   */
  _wireConnectionManager() {
    this.connectionManager.on('stateChange', (event) => {
      this.emit('stateChange', event);
      this._updateStateStore();
      // H4.10: system_state connection_status, read by the scheduler tasks
      require('./connection-status').report(this.accountId, event.to);

      // Emit 'ready' only when ConnectionManager has received BOTH handshake events
      // and transitioned to READY state
      if (event.to === ConnectionState.READY) {
        this.emit('ready', {
          accountId: this.accountId,
          nextOrderId: this.connectionManager.getNextValidId(),
          managedAccounts: event.data?.managedAccounts || []
        });
      }
    });

    this.connectionManager.on('error', (event) => {
      console.error(`[ConnectionSupervisor:${this.accountId}] State machine error:`, event.error);
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // CONNECTION LIFECYCLE
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Connect to IBKR Gateway.
   * Never gives up - retries indefinitely with backoff.
   *
   * @returns {Promise<void>} Resolves when connected
   */
  async connect() {
    if (this.connectionManager.isReady()) {
      return;
    }

    if (this.connectionManager.getState() === ConnectionState.CONNECTING) {
      // Wait for existing connection attempt
      return new Promise((resolve, reject) => {
        this.connectionManager.once('stateChange', (event) => {
          if (event.to === ConnectionState.READY) {
            resolve();
          } else if (event.to === ConnectionState.DISCONNECTED) {
            reject(new Error('Connection failed'));
          }
        });
      });
    }

    // Transition to connecting
    this.connectionManager.transition(ConnectionState.CONNECTING);

    console.log(`[ConnectionSupervisor:${this.accountId}] Connecting to ${this.host}:${this.port} (client ${this.clientId})...`);

    // Clean up existing client with Outcome C compliance
    if (this.ib) {
      dispatcher.unregisterIBKRListeners(this.ib);
      try {
        this.ib.disconnect();
      } catch (err) {
        // Ignore
      }
      this.ib = null;
    }

    // Create new IBApi instance
    this.ib = new IBApi({
      host: this.host,
      port: this.port,
      clientId: this.clientId
    });

    // Register listeners through dispatcher - Outcome C compliance
    dispatcher.registerIBKRListeners(this.accountId, this.ib);

    // Subscribe to dispatcher events for this account
    this._subscribeToDispatcher();

    // Transition to connected
    this.connectionManager.transition(ConnectionState.CONNECTED);

    // Connect
    try {
      this.ib.connect();
    } catch (err) {
      console.error(`[ConnectionSupervisor:${this.accountId}] Connect error:`, err.message);
      this.connectionManager.transition(ConnectionState.DISCONNECTED, { error: err.message });
      this._scheduleReconnect(FailureClass.RECOVERABLE);
      throw err;
    }
  }

  /**
   * Subscribe to dispatcher events for this account.
   */
  _subscribeToDispatcher() {
    // connect() runs this on every (re)connect attempt. Drop the previous set
    // first, or each reconnect adds another copy of every handler and one
    // Gateway event gets handled N times.
    this._unsubscribeFromDispatcher();

    // Handler functions - named per Outcome C
    const handleConnected = this._handleConnected.bind(this);
    const handleDisconnected = this._handleDisconnected.bind(this);
    const handleServer = this._handleServer.bind(this);
    const handleNextValidId = this._handleNextValidId.bind(this);
    const handleManagedAccounts = this._handleManagedAccounts.bind(this);
    const handleError = this._handleError.bind(this);
    const handleCurrentTime = this._handleCurrentTime.bind(this);

    // Register with dispatcher
    dispatcher.on(this.accountId, EventType.CONNECTED, handleConnected);
    dispatcher.on(this.accountId, EventType.DISCONNECTED, handleDisconnected);
    dispatcher.on(this.accountId, EventType.SERVER, handleServer);
    dispatcher.on(this.accountId, EventType.NEXT_VALID_ID, handleNextValidId);
    dispatcher.on(this.accountId, EventType.MANAGED_ACCOUNTS, handleManagedAccounts);
    dispatcher.on(this.accountId, EventType.ERROR, handleError);
    dispatcher.on(this.accountId, EventType.CURRENT_TIME, handleCurrentTime);

    // Store handlers for cleanup
    this._dispatcherHandlers = {
      [EventType.CONNECTED]: handleConnected,
      [EventType.DISCONNECTED]: handleDisconnected,
      [EventType.SERVER]: handleServer,
      [EventType.NEXT_VALID_ID]: handleNextValidId,
      [EventType.MANAGED_ACCOUNTS]: handleManagedAccounts,
      [EventType.ERROR]: handleError,
      [EventType.CURRENT_TIME]: handleCurrentTime
    };
  }

  /**
   * Unsubscribe from dispatcher events.
   */
  _unsubscribeFromDispatcher() {
    if (this._dispatcherHandlers) {
      for (const [eventType, handler] of Object.entries(this._dispatcherHandlers)) {
        dispatcher.off(this.accountId, eventType, handler);
      }
      this._dispatcherHandlers = null;
    }
  }

  /**
   * Disconnect from IBKR Gateway.
   */
  disconnect() {
    console.log(`[ConnectionSupervisor:${this.accountId}] Disconnecting...`);

    this._stopHeartbeat();
    this._cancelReconnect();

    // Unsubscribe from dispatcher
    this._unsubscribeFromDispatcher();

    // Clean up client with Outcome C compliance
    if (this.ib) {
      dispatcher.unregisterIBKRListeners(this.ib);
      try {
        this.ib.disconnect();
      } catch (err) {
        // Ignore
      }
      this.ib = null;
    }

    this.connectionManager.transition(ConnectionState.DISCONNECTED, { reason: 'user disconnect' });
    this._updateStateStore();

    this.emit('disconnected', { accountId: this.accountId, reason: 'user disconnect' });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // EVENT HANDLERS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Handle connected event.
   */
  _handleConnected(event) {
    console.log(`[ConnectionSupervisor:${this.accountId}] Connected to Gateway (client ${this.clientId})`);

    this.lastConnectAt = clock.now();
    this.reconnectAttempts = 0;
    this.reconnectDelay = MIN_RECONNECT_DELAY_MS;

    // Transition to handshaking
    if (this.connectionManager.getState() === ConnectionState.CONNECTED) {
      this.connectionManager.transition(ConnectionState.HANDSHAKING);
    }

    this._startHeartbeat();

    this.emit('connected', {
      accountId: this.accountId,
      clientId: this.clientId,
      usingFallbackClientId: this.usingFallbackClientId
    });
  }

  /**
   * Handle disconnected event.
   */
  _handleDisconnected(event) {
    console.log(`[ConnectionSupervisor:${this.accountId}] Disconnected from Gateway`);

    this.lastDisconnectAt = clock.now();
    // Count a disconnect only when we had a working connection. Failed
    // reconnect attempts while Gateway is down are not new disconnects
    // (they turned health red: 9 "disconnects" for one Gateway restart).
    // H4.6: a disconnect inside the nightly / Sunday Gateway restart window is
    // expected maintenance (broker/restart-window), not counted either.
    const restartClass = require('./restart-window').classifyDisconnect(this.lastDisconnectAt);
    if (this.connectionManager.isReady() && restartClass.shouldIncrementCounter) {
      this.disconnectsToday++;
    }

    this._stopHeartbeat();

    // Classify the failure
    const inCredentialWindow = this._isInCredentialWindow();
    const failure = classifyFailure(0, 'disconnected', { inCredentialWindow });

    // Transition to disconnected. A repeated disconnect event (socket error
    // and close, or a failed reconnect) can arrive when we are already
    // DISCONNECTED or RECONNECTING; that is not an error, and a state-machine
    // error here must never escape into the socket handler and kill MIDAS.
    const state = this.connectionManager.getState();
    if (state !== ConnectionState.DISCONNECTED && state !== ConnectionState.RECONNECTING) {
      try {
        this.connectionManager.transition(ConnectionState.DISCONNECTED, {
          reason: failure.description,
          inCredentialWindow
        });
      } catch (err) {
        console.error(`[ConnectionSupervisor:${this.accountId}] Disconnect transition failed (continuing):`, err.message);
      }
    }

    this.emit('disconnected', {
      accountId: this.accountId,
      disconnectsToday: this.disconnectsToday,
      failureClass: failure.class,
      inCredentialWindow,
      expectedRestart: restartClass.expected ? restartClass.type : null // H4.6
    });

    // Schedule reconnect based on failure class
    if (failure.class !== FailureClass.CONFIGURATION) {
      this._scheduleReconnect(failure.class);
    }
  }

  /**
   * Handle server version event.
   */
  _handleServer(event) {
    this.connectionManager.handleServerVersion(event.version, event.connectionTime);

    this.emit('server', {
      accountId: this.accountId,
      version: event.version,
      connectionTime: event.connectionTime
    });
  }

  /**
   * Handle next valid ID event.
   * NOTE: Does NOT emit 'ready' here - that happens when ConnectionManager
   * transitions to READY state after BOTH nextValidId AND managedAccounts received.
   */
  _handleNextValidId(event) {
    this.connectionManager.handleNextValidId(event.orderId);

    // 'ready' event is emitted by _wireConnectionManager() when ConnectionManager
    // transitions to READY state (requires both nextValidId AND managedAccounts)
  }

  /**
   * Handle managed accounts event.
   */
  _handleManagedAccounts(event) {
    this.connectionManager.handleManagedAccounts(event.accountsList);

    this.emit('managedAccounts', {
      accountId: this.accountId,
      accountsList: event.accountsList
    });
  }

  /**
   * Handle error event.
   */
  _handleError(event) {
    const { code, error, reqId } = event;

    // 502 = could not connect (Gateway down or restarting). The socket may not
    // report a disconnect, so schedule the next attempt here or the reconnect
    // loop stops after one failed try.
    if (code === 502 && !this.connectionManager.isReady()) {
      const state = this.connectionManager.getState();
      if (state !== ConnectionState.DISCONNECTED && state !== ConnectionState.RECONNECTING) {
        try {
          this.connectionManager.transition(ConnectionState.DISCONNECTED, { reason: 'connect failed (502)' });
        } catch (err) {
          console.error(`[ConnectionSupervisor:${this.accountId}] Connect-failed transition failed (continuing):`, err.message);
        }
      }
      this._scheduleReconnect(FailureClass.RECOVERABLE);
    }

    // Update farm health if this is a farm message
    const farmUpdate = this.farmHealth.updateFromMessage(code, String(error));
    if (farmUpdate) {
      this.emit('farmStatus', {
        accountId: this.accountId,
        ...farmUpdate
      });
    }

    // IBKR <-> Gateway link status (1100 lost, 1101 restored with data lost,
    // 1102 restored with data kept). The API socket is still up; the response
    // (trading mode, re-subscribe, reconcile) is in connectivity-events.js.
    const message = classify(code, String(error));
    if (message.class === MessageClass.CONNECTION_LOST && code === 1100 ||
        message.class === MessageClass.CONNECTION_RESTORED) {
      this.emit('ibkrConnectivity', {
        accountId: this.accountId,
        code,
        lost: code === 1100,
        dataLost: code === 1101,
        action: message.action,
        message: String(error)
      });
    }

    // Classify the error
    const inCredentialWindow = this._isInCredentialWindow();
    const failure = classifyFailure(code, String(error), { inCredentialWindow });

    // Handle based on classification
    switch (failure.class) {
      case FailureClass.CLIENT_ID_CONFLICT:
        this._handleClientIdConflict();
        break;

      case FailureClass.CONFIGURATION:
        console.error(`[ConnectionSupervisor:${this.accountId}] CONFIGURATION ERROR: ${failure.description}`);
        this.emit('configurationError', {
          accountId: this.accountId,
          code,
          message: failure.description
        });
        break;

      case FailureClass.UNKNOWN:
        console.warn(`[ConnectionSupervisor:${this.accountId}] UNKNOWN ERROR CODE ${code}: ${error}`);
        this.emit('unknownError', {
          accountId: this.accountId,
          code,
          message: String(error)
        });
        break;

      default:
        // Log other errors
        if (failure.escalate) {
          console.error(`[ConnectionSupervisor:${this.accountId}] Error (${code}): ${error}`);
        } else {
          console.log(`[ConnectionSupervisor:${this.accountId}] Info (${code}): ${error}`);
        }
    }

    this.emit('error', {
      accountId: this.accountId,
      code,
      message: String(error),
      reqId,
      failureClass: failure.class,
      escalate: failure.escalate
    });
  }

  /**
   * Handle current time event (heartbeat response).
   */
  _handleCurrentTime(event) {
    const now = clock.now();
    const serverTimeMs = event.time * 1000;
    const clockDrift = now - serverTimeMs;

    this.emit('heartbeat', {
      accountId: this.accountId,
      serverTime: event.time,
      clockDriftMs: clockDrift
    });
  }

  /**
   * Handle client ID conflict (Error 326).
   */
  _handleClientIdConflict() {
    this.error326Count++;
    console.warn(`[ConnectionSupervisor:${this.accountId}] Error 326: Client ID ${this.clientId} already in use (count: ${this.error326Count})`);

    // Try fallback within band
    if (this._tryFallbackClientId()) {
      this._scheduleReconnect(FailureClass.CLIENT_ID_CONFLICT);
    } else {
      console.error(`[ConnectionSupervisor:${this.accountId}] No fallback client IDs available in band`);
      this.emit('clientIdExhausted', {
        accountId: this.accountId,
        primaryClientId: this.primaryClientId,
        error326Count: this.error326Count
      });
    }

    this.emit('clientIdConflict', {
      accountId: this.accountId,
      clientId: this.clientId,
      primaryClientId: this.primaryClientId,
      error326Count: this.error326Count
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // RECONNECTION
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Schedule a reconnection attempt with backoff.
   *
   * @param {string} failureClass - Failure classification
   */
  _scheduleReconnect(failureClass) {
    if (this.reconnectTimer) return;

    // Calculate delay with backoff and jitter
    let delay = this.reconnectDelay;

    if (failureClass === FailureClass.CLIENT_ID_CONFLICT) {
      // Faster retry for client ID conflicts
      delay = MIN_RECONNECT_DELAY_MS;
    } else if (failureClass === FailureClass.CREDENTIAL_WINDOW) {
      // Wait longer during credential window
      delay = 30000;
    } else {
      // Apply backoff
      this.reconnectDelay = Math.min(
        this.reconnectDelay * BACKOFF_MULTIPLIER,
        MAX_RECONNECT_DELAY_MS
      );
    }

    // Add jitter
    const jitter = delay * JITTER_FACTOR * (Math.random() - 0.5);
    delay = Math.round(delay + jitter);

    this.reconnectAttempts++;

    console.log(`[ConnectionSupervisor:${this.accountId}] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts}, class: ${failureClass})`);

    // Never let a state-machine error stop the reconnect from being scheduled.
    if (this.connectionManager.getState() !== ConnectionState.RECONNECTING) {
      try {
        this.connectionManager.transition(ConnectionState.RECONNECTING, {
          delay,
          attempt: this.reconnectAttempts,
          failureClass
        });
      } catch (err) {
        console.error(`[ConnectionSupervisor:${this.accountId}] Reconnecting transition failed (still scheduling reconnect):`, err.message);
      }
    }

    this.reconnectTimer = resourceRegistry.registerTimeout(
      `connection-supervisor-reconnect-${this.accountId}`,
      () => {
        this.reconnectTimer = null;
        this.connect().catch(err => {
          console.error(`[ConnectionSupervisor:${this.accountId}] Reconnect failed:`, err.message);
        });
      },
      delay
    );

    this.emit('reconnecting', {
      accountId: this.accountId,
      attempt: this.reconnectAttempts,
      delay,
      failureClass
    });
  }

  /**
   * Cancel scheduled reconnection.
   */
  _cancelReconnect() {
    if (this.reconnectTimer) {
      // reconnectTimer is the resource-registry NAME, not a Node timer handle;
      // the global clearTimeout(name) silently did nothing (fixed 2026-12-22).
      resourceRegistry.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // HEARTBEAT
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Start heartbeat.
   */
  _startHeartbeat() {
    this._stopHeartbeat();

    this.heartbeatTimer = resourceRegistry.registerInterval(
      `connection-supervisor-heartbeat-${this.accountId}`,
      () => {
        if (this.connectionManager.isReady() && this.ib) {
          try {
            this.ib.reqCurrentTime();
          } catch (err) {
            console.warn(`[ConnectionSupervisor:${this.accountId}] Heartbeat failed:`, err.message);
          }
        }
      },
      HEARTBEAT_INTERVAL_MS
    );
  }

  /**
   * Stop heartbeat.
   */
  _stopHeartbeat() {
    if (this.heartbeatTimer) {
      // heartbeatTimer is the resource-registry NAME (see _cancelReconnect).
      resourceRegistry.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // CLIENT ID FALLBACK
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Try to use a fallback client ID.
   *
   * @returns {boolean} True if fallback available
   */
  _tryFallbackClientId() {
    // First, try the primary ID again if we're already in fallback
    if (this.usingFallbackClientId && this.error326Count <= 2) {
      console.log(`[ConnectionSupervisor:${this.accountId}] Retrying primary client ID ${this.primaryClientId}`);
      this.clientId = this.primaryClientId;
      this.usingFallbackClientId = false;
      return true;
    }

    // No fallback band configured
    if (!this.fallbackBand) {
      console.warn(`[ConnectionSupervisor:${this.accountId}] No fallback band configured`);
      return false;
    }

    // Calculate next fallback ID
    let nextId;
    if (!this.usingFallbackClientId) {
      nextId = this.fallbackBand.start;
    } else {
      nextId = getNextInBand(this.clientId, this.fallbackBand);
      if (nextId === this.fallbackBand.start && this.clientId !== this.fallbackBand.start) {
        console.error(`[ConnectionSupervisor:${this.accountId}] Exhausted fallback band`);
        return false;
      }
    }

    console.warn(`[ConnectionSupervisor:${this.accountId}] Falling back to client ID ${nextId}`);

    this.clientId = nextId;
    this.usingFallbackClientId = true;

    this.emit('clientIdFallback', {
      accountId: this.accountId,
      primaryClientId: this.primaryClientId,
      currentClientId: this.clientId,
      band: this.fallbackBand
    });

    return true;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // CREDENTIAL WINDOW
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Check if currently in credential window.
   *
   * @returns {boolean} True if in credential window
   */
  _isInCredentialWindow() {
    if (!this.credentialWindow) return false;

    const now = clock.now();
    const date = clock.toDate(now);
    const currentMinutes = date.getHours() * 60 + date.getMinutes();

    const { startMinutes, endMinutes } = this.credentialWindow;

    // Handle overnight windows
    if (startMinutes > endMinutes) {
      return currentMinutes >= startMinutes || currentMinutes < endMinutes;
    }

    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // STATE STORE
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Update state store.
   */
  _updateStateStore() {
    stateStore.update(NAMESPACES.BROKER, {
      [`supervisor_${this.accountId}`]: {
        state: this.connectionManager.getState(),
        isReady: this.connectionManager.isReady(),
        clientId: this.clientId,
        primaryClientId: this.primaryClientId,
        usingFallbackClientId: this.usingFallbackClientId,
        reconnectAttempts: this.reconnectAttempts,
        disconnectsToday: this.disconnectsToday,
        farmHealth: this.farmHealth.getHealthSummary(),
        tradingGate: this.connectionManager.getTradingGateStatus(),
        updatedAt: clock.now()
      }
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // PUBLIC API
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Check if connected and ready.
   *
   * @returns {boolean} True if ready
   */
  isReady() {
    return this.connectionManager.isReady();
  }

  /**
   * Check if TCP connection is established.
   *
   * Returns true when TCP socket is connected, even if API handshake
   * is not complete. Used for dialog-blocked detection:
   * - isTcpConnected() === true AND isReady() === false after timeout
   *   indicates a Gateway dialog (e.g., AcceptNonBrokerageAccountWarning)
   *   is blocking API access.
   *
   * @returns {boolean} True if TCP connected
   */
  isTcpConnected() {
    const state = this.connectionManager.getState();
    // TCP is connected in these states (handshake may or may not be complete)
    return state === ConnectionState.CONNECTED ||
           state === ConnectionState.HANDSHAKING ||
           state === ConnectionState.READY;
  }

  /**
   * Get the IBApi instance.
   *
   * @returns {IBApi|null} IBApi instance or null
   */
  getApi() {
    return this.ib;
  }

  /**
   * Get connection manager.
   *
   * @returns {ConnectionManager} Connection manager
   */
  getConnectionManager() {
    return this.connectionManager;
  }

  /**
   * Get farm health tracker.
   *
   * @returns {FarmHealthTracker} Farm health tracker
   */
  getFarmHealth() {
    return this.farmHealth;
  }

  /**
   * Get full status.
   *
   * @returns {Object} Status
   */
  getStatus() {
    return {
      accountId: this.accountId,
      accountType: this.accountType,
      host: this.host,
      port: this.port,
      clientId: this.clientId,
      primaryClientId: this.primaryClientId,
      usingFallbackClientId: this.usingFallbackClientId,
      error326Count: this.error326Count,
      connectionState: this.connectionManager.getState(),
      isReady: this.connectionManager.isReady(),
      tradingGate: this.connectionManager.getTradingGateStatus(),
      farmHealth: this.farmHealth.getStatus(),
      disconnectsToday: this.disconnectsToday,
      reconnectAttempts: this.reconnectAttempts,
      reconnectDelay: this.reconnectDelay,
      lastConnectAt: this.lastConnectAt,
      lastDisconnectAt: this.lastDisconnectAt,
      inCredentialWindow: this._isInCredentialWindow()
    };
  }

  /**
   * Reset daily counters.
   */
  resetDailyCounters() {
    this.disconnectsToday = 0;
    this.error326Count = 0;
    console.log(`[ConnectionSupervisor:${this.accountId}] Daily counters reset`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════════════════════════════════════

module.exports = {
  ConnectionSupervisor,
  FailureClass,
  classifyFailure
};
