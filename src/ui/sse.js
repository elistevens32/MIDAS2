'use strict';

/**
 * Server-Sent Events - Phase 15.4
 *
 * Live updates for the dashboard.
 * Falls back to polling if SSE drops.
 *
 * Critical invariants:
 * - SSE updates live
 * - Dropped SSE falls back to polling
 * - Mode indicator visible when polling
 */

const { stateStore, NAMESPACES } = require('../core/state-store');
const healthAggregator = require('./health-aggregator');
const clock = require('../core/clock');
const resourceRegistry = require('../core/resource-registry');

// Active SSE connections
const connections = new Set();

// Update interval for pushing data
const UPDATE_INTERVAL_MS = 5000;
let updateTimer = null;

/**
 * Handle SSE connection.
 *
 * @param {Object} req - Express request
 * @param {Object} res - Express response
 */
function handleConnection(req, res) {
  // Set SSE headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // Disable nginx buffering

  // Send initial data
  sendHealthUpdate(res);

  // Add to active connections
  connections.add(res);

  // Update connection count in state store
  stateStore.set(NAMESPACES.HEALTH, 'sseConnections', connections.size);

  // Handle disconnect
  req.on('close', () => {
    connections.delete(res);
    stateStore.set(NAMESPACES.HEALTH, 'sseConnections', connections.size);
  });

  // Start update timer if not running
  if (!updateTimer) {
    startUpdateTimer();
  }
}

/**
 * Send health update to a single connection.
 *
 * @param {Object} res - Express response
 */
function sendHealthUpdate(res) {
  try {
    const health = healthAggregator.getAllHealth();
    const data = JSON.stringify(health);
    res.write(`event: health\n`);
    res.write(`data: ${data}\n\n`);
  } catch (err) {
    // Connection may have closed
  }
}

/**
 * Send latency update to a single connection.
 *
 * @param {Object} res - Express response
 */
function sendLatencyUpdate(res) {
  try {
    const history = healthAggregator.getLatencyHistory(100);
    const data = JSON.stringify(history);
    res.write(`event: latency\n`);
    res.write(`data: ${data}\n\n`);
  } catch (err) {
    // Connection may have closed
  }
}

/**
 * Broadcast health update to all connections.
 */
function broadcastHealth() {
  for (const res of connections) {
    sendHealthUpdate(res);
  }
}

/**
 * Broadcast latency update to all connections.
 */
function broadcastLatency() {
  for (const res of connections) {
    sendLatencyUpdate(res);
  }
}

/**
 * Start the update timer.
 */
function startUpdateTimer() {
  if (updateTimer) {
    resourceRegistry.clearInterval(updateTimer);
  }

  updateTimer = resourceRegistry.registerInterval('sse-broadcast', () => {
    if (connections.size > 0) {
      broadcastHealth();
    } else {
      // No connections, stop the timer
      stopUpdateTimer();
    }
  }, UPDATE_INTERVAL_MS);
}

/**
 * Stop the update timer.
 */
function stopUpdateTimer() {
  if (updateTimer) {
    resourceRegistry.clearInterval(updateTimer);
    updateTimer = null;
  }
}

/**
 * Get connection statistics.
 *
 * @returns {Object} Connection stats
 */
function getStats() {
  return {
    activeConnections: connections.size,
    updateIntervalMs: UPDATE_INTERVAL_MS,
    timerRunning: updateTimer !== null
  };
}

/**
 * Send a custom event to all connections.
 *
 * @param {string} eventName - Event name
 * @param {Object} data - Event data
 */
function sendEvent(eventName, data) {
  const payload = JSON.stringify(data);
  for (const res of connections) {
    try {
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${payload}\n\n`);
    } catch (err) {
      // Connection may have closed
    }
  }
}

/**
 * Broadcast a fill event to all connections.
 * Called when a new fill occurs - appears on chart within seconds.
 *
 * @param {Object} fill - Fill data
 */
function broadcastFill(fill) {
  sendEvent('fill', fill);
}

/**
 * Broadcast a bar update to all connections.
 *
 * @param {Object} bar - Bar data
 */
function broadcastBar(bar) {
  sendEvent('bar', bar);
}

/**
 * Broadcast a position update to all connections.
 *
 * @param {Object} position - Position data
 */
function broadcastPosition(position) {
  sendEvent('position', position);
}

/**
 * Close all connections (for shutdown).
 */
function closeAll() {
  stopUpdateTimer();
  for (const res of connections) {
    try {
      res.end();
    } catch (err) {
      // Ignore
    }
  }
  connections.clear();
  stateStore.set(NAMESPACES.HEALTH, 'sseConnections', 0);
}

/**
 * Reset module state (for testing).
 */
function reset() {
  closeAll();
}

module.exports = {
  // Connection handling
  handleConnection,
  closeAll,

  // Broadcasting
  broadcastHealth,
  broadcastLatency,
  broadcastFill,
  broadcastBar,
  broadcastPosition,
  sendEvent,

  // Stats
  getStats,

  // Testing
  reset
};
