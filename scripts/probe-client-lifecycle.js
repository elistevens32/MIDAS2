#!/usr/bin/env node
'use strict';

/**
 * Client Lifecycle Probe - Phase 4.1
 *
 * PURPOSE: Determine how the event dispatcher should register IBKR listeners.
 *
 * QUESTION: When a client disconnects and reconnects, what happens to
 * event listeners registered on the IBApi instance?
 *
 * OUTCOMES:
 *
 * Outcome A - Register Once:
 *   Listeners survive disconnection and reconnection.
 *   The same IBApi instance can be reused.
 *   Register handlers once at module initialization.
 *
 * Outcome B - Register Per Connection:
 *   Listeners are lost on disconnect.
 *   Must re-register after each reconnection.
 *   Register handlers in the connection success callback.
 *
 * Outcome C - Register Per Client with Teardown:
 *   Create a new IBApi instance for each connection attempt.
 *   Remove all listeners before creating new client.
 *   Pass the client as a parameter to handlers.
 *   SAFEST OPTION - works correctly under all outcomes.
 *
 * DECISION TREE:
 *   1. Do listeners fire correctly after graceful disconnect + reconnect?
 *      - YES → Check abrupt disconnect
 *      - NO → Outcome B or C
 *
 *   2. Do listeners fire correctly after abrupt disconnect + reconnect?
 *      - YES → Outcome A (register once)
 *      - NO → Outcome B or C
 *
 *   3. Does listener count grow after multiple reconnect cycles?
 *      - YES → Outcome C (must teardown to prevent leaks)
 *      - NO → Outcome B (register per connection)
 *
 *   4. If results differ between graceful and abrupt disconnects:
 *      → Outcome C (safest, handles all cases)
 *
 * USAGE:
 *   node scripts/probe-client-lifecycle.js
 *
 * REQUIREMENTS:
 *   - IB Gateway or TWS must be running and logged in
 *   - Paper trading account (port 4002 for Gateway, 7497 for TWS)
 */

const { IBApi, EventName } = require('@stoqey/ib');
const { PORTS, HOSTS, CLIENT_IDS } = require('../src/broker/constants');

// ═══════════════════════════════════════════════════════════════════════════
// CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════

const CONFIG = {
  host: HOSTS.DEFAULT,
  port: PORTS.GATEWAY_PAPER,  // Try Gateway first, fall back to TWS
  clientId: CLIENT_IDS.MIDAS_PRIMARY + 100,  // Offset to avoid conflicts
  connectTimeout: 10000,
  testIterations: 3  // Number of reconnect cycles to test
};

// Fallback port if Gateway not available
const FALLBACK_PORT = PORTS.TWS_PAPER;

// ═══════════════════════════════════════════════════════════════════════════
// PROBE STATE
// ═══════════════════════════════════════════════════════════════════════════

const results = {
  connectionAttempts: 0,
  gracefulDisconnects: 0,
  abruptDisconnects: 0,
  listenerFireCounts: {
    connected: 0,
    disconnected: 0,
    error: 0,
    nextValidId: 0
  },
  listenerCountHistory: [],
  observations: [],
  outcome: null,
  reasoning: []
};

let ib = null;
let currentPort = CONFIG.port;

// ═══════════════════════════════════════════════════════════════════════════
// UTILITY FUNCTIONS
// ═══════════════════════════════════════════════════════════════════════════

function log(message) {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] ${message}`);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getListenerCount(api, eventName) {
  if (!api || typeof api.listenerCount !== 'function') {
    // IBApi might not have listenerCount, check the underlying emitter
    if (api && api._emitter && typeof api._emitter.listenerCount === 'function') {
      return api._emitter.listenerCount(eventName);
    }
    return -1;  // Unknown
  }
  return api.listenerCount(eventName);
}

function getAllListenerCounts(api) {
  const events = [EventName.connected, EventName.disconnected, EventName.error, EventName.nextValidId];
  const counts = {};

  for (const event of events) {
    counts[event] = getListenerCount(api, event);
  }

  // Also check the internal event emitter if accessible
  if (api && typeof api.eventNames === 'function') {
    counts._eventNames = api.eventNames();
  }

  return counts;
}

function recordObservation(observation) {
  results.observations.push({
    timestamp: Date.now(),
    observation
  });
  log(`OBSERVATION: ${observation}`);
}

// ═══════════════════════════════════════════════════════════════════════════
// NAMED HANDLER FUNCTIONS (never inline arrows per constraint)
// ═══════════════════════════════════════════════════════════════════════════

function handleConnected() {
  results.listenerFireCounts.connected++;
  log(`EVENT: connected (fire count: ${results.listenerFireCounts.connected})`);
}

function handleDisconnected() {
  results.listenerFireCounts.disconnected++;
  log(`EVENT: disconnected (fire count: ${results.listenerFireCounts.disconnected})`);
}

function handleError(err, code, reqId) {
  results.listenerFireCounts.error++;
  log(`EVENT: error - code=${code}, reqId=${reqId}, message=${err?.message || err}`);
}

function handleNextValidId(orderId) {
  results.listenerFireCounts.nextValidId++;
  log(`EVENT: nextValidId - orderId=${orderId} (fire count: ${results.listenerFireCounts.nextValidId})`);
}

// ═══════════════════════════════════════════════════════════════════════════
// CONNECTION MANAGEMENT
// ═══════════════════════════════════════════════════════════════════════════

function createClient() {
  log('Creating new IBApi client...');
  const client = new IBApi({
    host: CONFIG.host,
    port: currentPort,
    clientId: CONFIG.clientId
  });

  // Record initial listener counts
  const initialCounts = getAllListenerCounts(client);
  log(`Initial listener counts: ${JSON.stringify(initialCounts)}`);

  return client;
}

function registerListeners(client) {
  log('Registering event listeners...');

  client.on(EventName.connected, handleConnected);
  client.on(EventName.disconnected, handleDisconnected);
  client.on(EventName.error, handleError);
  client.on(EventName.nextValidId, handleNextValidId);

  const afterCounts = getAllListenerCounts(client);
  log(`Listener counts after registration: ${JSON.stringify(afterCounts)}`);
  results.listenerCountHistory.push({
    action: 'register',
    counts: afterCounts
  });
}

async function connect(client) {
  results.connectionAttempts++;
  log(`Connection attempt #${results.connectionAttempts} to ${CONFIG.host}:${currentPort}...`);

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error('Connection timeout'));
    }, CONFIG.connectTimeout);

    function onConnectSuccess() {
      clearTimeout(timeout);
      client.removeListener(EventName.error, onConnectError);
      resolve();
    }

    function onConnectError(err, code) {
      // Error 502 = "Couldn't connect to TWS" - not a connection success
      // Error 2104/2106 = Data farm messages - informational, connection may still succeed
      if (code === 502) {
        clearTimeout(timeout);
        client.removeListener(EventName.connected, onConnectSuccess);
        reject(new Error(`Connection failed: ${err?.message || err} (code ${code})`));
      }
    }

    client.once(EventName.connected, onConnectSuccess);
    client.on(EventName.error, onConnectError);

    try {
      client.connect();
    } catch (err) {
      clearTimeout(timeout);
      reject(err);
    }
  });
}

function disconnectGracefully(client) {
  results.gracefulDisconnects++;
  log(`Graceful disconnect #${results.gracefulDisconnects}...`);

  return new Promise((resolve) => {
    function onDisconnect() {
      resolve();
    }

    client.once(EventName.disconnected, onDisconnect);

    try {
      client.disconnect();
    } catch (err) {
      log(`Error during graceful disconnect: ${err.message}`);
      resolve();  // Continue anyway
    }

    // Timeout in case disconnect event doesn't fire
    setTimeout(() => {
      client.removeListener(EventName.disconnected, onDisconnect);
      resolve();
    }, 2000);
  });
}

function disconnectAbruptly(client) {
  results.abruptDisconnects++;
  log(`Abrupt disconnect #${results.abruptDisconnects}...`);

  // Simulate abrupt disconnect by destroying the socket if accessible
  if (client && client._socket) {
    try {
      client._socket.destroy();
    } catch (err) {
      log(`Error destroying socket: ${err.message}`);
    }
  } else if (client && typeof client.disconnect === 'function') {
    // Fall back to regular disconnect
    try {
      client.disconnect();
    } catch (err) {
      log(`Error during abrupt disconnect: ${err.message}`);
    }
  }

  return sleep(1000);  // Give time for disconnect to be detected
}

// ═══════════════════════════════════════════════════════════════════════════
// PROBE TESTS
// ═══════════════════════════════════════════════════════════════════════════

async function testGracefulReconnect() {
  log('\n═══════════════════════════════════════════════════════════════');
  log('TEST 1: Graceful Disconnect and Reconnect');
  log('═══════════════════════════════════════════════════════════════');

  const beforeCounts = { ...results.listenerFireCounts };

  // Connect
  await connect(ib);
  await sleep(500);

  // Check that connected event fired
  if (results.listenerFireCounts.connected <= beforeCounts.connected) {
    recordObservation('Connected event did NOT fire on initial connection');
    return false;
  }
  recordObservation('Connected event fired on initial connection');

  // Record listener counts
  const afterConnectCounts = getAllListenerCounts(ib);
  log(`Listener counts after connect: ${JSON.stringify(afterConnectCounts)}`);

  // Graceful disconnect
  await disconnectGracefully(ib);
  await sleep(500);

  // Check listener counts after disconnect
  const afterDisconnectCounts = getAllListenerCounts(ib);
  log(`Listener counts after graceful disconnect: ${JSON.stringify(afterDisconnectCounts)}`);
  results.listenerCountHistory.push({
    action: 'graceful_disconnect',
    counts: afterDisconnectCounts
  });

  // Reconnect (same client instance)
  const reconnectFireCountBefore = results.listenerFireCounts.connected;
  try {
    await connect(ib);
    await sleep(500);
  } catch (err) {
    recordObservation(`Reconnect after graceful disconnect failed: ${err.message}`);
    return false;
  }

  // Check if connected event fired on reconnect
  if (results.listenerFireCounts.connected > reconnectFireCountBefore) {
    recordObservation('Connected event FIRED after graceful reconnect - listeners RETAINED');
    return true;
  } else {
    recordObservation('Connected event DID NOT fire after graceful reconnect - listeners LOST');
    return false;
  }
}

async function testAbruptReconnect() {
  log('\n═══════════════════════════════════════════════════════════════');
  log('TEST 2: Abrupt Disconnect and Reconnect');
  log('═══════════════════════════════════════════════════════════════');

  // Ensure connected
  if (ib.isConnected && !ib.isConnected()) {
    try {
      await connect(ib);
      await sleep(500);
    } catch (err) {
      recordObservation(`Could not connect for abrupt test: ${err.message}`);
      return false;
    }
  }

  const reconnectFireCountBefore = results.listenerFireCounts.connected;

  // Abrupt disconnect
  await disconnectAbruptly(ib);

  // Record listener counts after abrupt disconnect
  const afterAbruptCounts = getAllListenerCounts(ib);
  log(`Listener counts after abrupt disconnect: ${JSON.stringify(afterAbruptCounts)}`);
  results.listenerCountHistory.push({
    action: 'abrupt_disconnect',
    counts: afterAbruptCounts
  });

  // Reconnect
  try {
    await connect(ib);
    await sleep(500);
  } catch (err) {
    recordObservation(`Reconnect after abrupt disconnect failed: ${err.message}`);
    return false;
  }

  // Check if connected event fired
  if (results.listenerFireCounts.connected > reconnectFireCountBefore) {
    recordObservation('Connected event FIRED after abrupt reconnect - listeners RETAINED');
    return true;
  } else {
    recordObservation('Connected event DID NOT fire after abrupt reconnect - listeners LOST');
    return false;
  }
}

async function testListenerAccumulation() {
  log('\n═══════════════════════════════════════════════════════════════');
  log('TEST 3: Listener Accumulation (Multiple Reconnect Cycles)');
  log('═══════════════════════════════════════════════════════════════');

  const initialCounts = getAllListenerCounts(ib);
  log(`Initial listener counts: ${JSON.stringify(initialCounts)}`);

  for (let i = 0; i < CONFIG.testIterations; i++) {
    log(`\n--- Reconnect cycle ${i + 1}/${CONFIG.testIterations} ---`);

    // Disconnect
    await disconnectGracefully(ib);
    await sleep(300);

    // Re-register listeners (simulating what might happen per-connection)
    registerListeners(ib);

    // Reconnect
    try {
      await connect(ib);
      await sleep(300);
    } catch (err) {
      recordObservation(`Cycle ${i + 1} reconnect failed: ${err.message}`);
      continue;
    }
  }

  const finalCounts = getAllListenerCounts(ib);
  log(`Final listener counts: ${JSON.stringify(finalCounts)}`);
  results.listenerCountHistory.push({
    action: 'after_accumulation_test',
    counts: finalCounts
  });

  // Check for accumulation
  const initialTotal = Object.values(initialCounts).filter(v => typeof v === 'number').reduce((a, b) => a + b, 0);
  const finalTotal = Object.values(finalCounts).filter(v => typeof v === 'number').reduce((a, b) => a + b, 0);

  if (finalTotal > initialTotal) {
    recordObservation(`Listener ACCUMULATION detected: ${initialTotal} → ${finalTotal}`);
    return true;  // Accumulation detected
  } else {
    recordObservation(`No listener accumulation: ${initialTotal} → ${finalTotal}`);
    return false;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// OUTCOME CLASSIFICATION
// ═══════════════════════════════════════════════════════════════════════════

function classifyOutcome(gracefulWorks, abruptWorks, accumulates) {
  log('\n═══════════════════════════════════════════════════════════════');
  log('OUTCOME CLASSIFICATION');
  log('═══════════════════════════════════════════════════════════════');

  results.reasoning.push(`Graceful reconnect preserves listeners: ${gracefulWorks}`);
  results.reasoning.push(`Abrupt reconnect preserves listeners: ${abruptWorks}`);
  results.reasoning.push(`Listener accumulation detected: ${accumulates}`);

  // Decision tree
  if (gracefulWorks && abruptWorks && !accumulates) {
    results.outcome = 'A';
    results.reasoning.push('OUTCOME A: Listeners survive all disconnects, no accumulation');
    results.reasoning.push('→ Register handlers ONCE at module initialization');
  } else if (gracefulWorks !== abruptWorks) {
    results.outcome = 'C';
    results.reasoning.push('OUTCOME C: Behavior differs between graceful and abrupt disconnects');
    results.reasoning.push('→ Create new client per connection, teardown before registering');
  } else if (accumulates) {
    results.outcome = 'C';
    results.reasoning.push('OUTCOME C: Listener accumulation detected');
    results.reasoning.push('→ Must remove listeners before re-registering');
  } else if (!gracefulWorks && !abruptWorks) {
    results.outcome = 'B';
    results.reasoning.push('OUTCOME B: Listeners lost on disconnect');
    results.reasoning.push('→ Register handlers in connection success callback');
  } else {
    results.outcome = 'C';
    results.reasoning.push('OUTCOME C: Ambiguous behavior, defaulting to safest option');
    results.reasoning.push('→ Create new client per connection, pass client as parameter');
  }

  for (const reason of results.reasoning) {
    log(reason);
  }

  return results.outcome;
}

// ═══════════════════════════════════════════════════════════════════════════
// MAIN PROBE EXECUTION
// ═══════════════════════════════════════════════════════════════════════════

async function runProbe() {
  log('╔═══════════════════════════════════════════════════════════════╗');
  log('║         IBKR CLIENT LIFECYCLE PROBE - Phase 4.1               ║');
  log('╚═══════════════════════════════════════════════════════════════╝\n');

  log(`Configuration:`);
  log(`  Host: ${CONFIG.host}`);
  log(`  Port: ${currentPort} (Gateway paper)`);
  log(`  Fallback: ${FALLBACK_PORT} (TWS paper)`);
  log(`  Client ID: ${CONFIG.clientId}`);
  log(`  Test iterations: ${CONFIG.testIterations}\n`);

  try {
    // Create client
    ib = createClient();
    registerListeners(ib);

    // Initial connection
    log('\n--- Initial Connection ---');
    try {
      await connect(ib);
    } catch (err) {
      log(`Gateway connection failed: ${err.message}`);
      log(`Trying TWS fallback port ${FALLBACK_PORT}...`);

      // Try TWS
      currentPort = FALLBACK_PORT;
      ib = new IBApi({
        host: CONFIG.host,
        port: currentPort,
        clientId: CONFIG.clientId
      });
      registerListeners(ib);

      try {
        await connect(ib);
      } catch (err2) {
        log(`\n╔═══════════════════════════════════════════════════════════════╗`);
        log(`║  CONNECTION FAILED - Please ensure Gateway or TWS is running  ║`);
        log(`║  and logged in to a paper trading account.                    ║`);
        log(`║                                                               ║`);
        log(`║  Gateway port: ${PORTS.GATEWAY_PAPER}                                         ║`);
        log(`║  TWS port: ${PORTS.TWS_PAPER}                                             ║`);
        log(`╚═══════════════════════════════════════════════════════════════╝`);
        process.exit(1);
      }
    }

    log('\nConnection established. Running probe tests...\n');
    await sleep(1000);

    // Run tests
    const gracefulWorks = await testGracefulReconnect();
    await sleep(500);

    const abruptWorks = await testAbruptReconnect();
    await sleep(500);

    const accumulates = await testListenerAccumulation();

    // Classify outcome
    const outcome = classifyOutcome(gracefulWorks, abruptWorks, accumulates);

    // Print summary
    log('\n╔═══════════════════════════════════════════════════════════════╗');
    log('║                     PROBE RESULTS SUMMARY                     ║');
    log('╚═══════════════════════════════════════════════════════════════╝\n');

    log(`Connection attempts: ${results.connectionAttempts}`);
    log(`Graceful disconnects: ${results.gracefulDisconnects}`);
    log(`Abrupt disconnects: ${results.abruptDisconnects}`);
    log(`\nListener fire counts:`);
    log(`  connected: ${results.listenerFireCounts.connected}`);
    log(`  disconnected: ${results.listenerFireCounts.disconnected}`);
    log(`  error: ${results.listenerFireCounts.error}`);
    log(`  nextValidId: ${results.listenerFireCounts.nextValidId}`);

    log(`\nObservations:`);
    for (const obs of results.observations) {
      log(`  - ${obs.observation}`);
    }

    log(`\n╔═══════════════════════════════════════════════════════════════╗`);
    log(`║  OUTCOME: ${outcome}                                                    ║`);
    log(`╚═══════════════════════════════════════════════════════════════╝`);

    for (const reason of results.reasoning) {
      log(`  ${reason}`);
    }

    // Output JSON for programmatic use
    log('\n--- JSON Output ---');
    console.log(JSON.stringify(results, null, 2));

    return results;

  } catch (err) {
    log(`Probe failed with error: ${err.message}`);
    console.error(err);
    process.exit(1);
  } finally {
    // Cleanup
    if (ib) {
      try {
        ib.disconnect();
      } catch (e) {
        // Ignore cleanup errors
      }
    }
  }
}

// Run the probe
runProbe()
  .then(() => {
    log('\nProbe completed successfully.');
    process.exit(0);
  })
  .catch(err => {
    log(`Probe failed: ${err.message}`);
    process.exit(1);
  });
