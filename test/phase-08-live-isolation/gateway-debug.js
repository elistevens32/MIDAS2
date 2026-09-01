'use strict';

/**
 * Detailed gateway connection diagnostic.
 * Captures all events to help diagnose connection issues.
 */

const { IBApi, EventName } = require('@stoqey/ib');
const { CLIENT_ID_BANDS } = require('../../config/client-id-bands');

const HOST = '127.0.0.1';
const PORT = 4002;
const CLIENT_ID = CLIENT_ID_BANDS.probe.defaults.paper; // 200 - probe band

console.log('\n=== Gateway Connection Debug ===\n');
console.log(`Connecting to ${HOST}:${PORT} with client ID ${CLIENT_ID}`);
console.log('');

const ib = new IBApi({
  host: HOST,
  port: PORT,
  clientId: CLIENT_ID
});

// Track all events
const events = [];
function logEvent(name, data) {
  const timestamp = new Date().toISOString().substr(11, 12);
  events.push({ timestamp, name, data });
  console.log(`[${timestamp}] ${name}:`, JSON.stringify(data).substr(0, 200));
}

// Register handlers for ALL events
ib.on(EventName.connected, () => logEvent('connected', {}));
ib.on(EventName.disconnected, () => logEvent('disconnected', {}));
ib.on(EventName.server, (version, time) => logEvent('server', { version, time }));
ib.on(EventName.nextValidId, (orderId) => logEvent('nextValidId', { orderId }));
ib.on(EventName.managedAccounts, (accounts) => logEvent('managedAccounts', { accounts }));
ib.on(EventName.currentTime, (time) => logEvent('currentTime', { time }));

// Error handler - this is key
ib.on(EventName.error, (err, code, reqId) => {
  logEvent('error', {
    message: String(err),
    code,
    reqId,
    codeType: typeof code
  });
});

// Info message handler
ib.on(EventName.info, (msg, code) => {
  logEvent('info', { message: msg, code });
});

// Connection state
ib.on(EventName.result, (event, args) => {
  logEvent('result', { event, argsLength: args?.length });
});

// Connect
console.log('Initiating connection...\n');
try {
  ib.connect();
} catch (err) {
  console.error('Connect threw error:', err.message);
  process.exit(1);
}

// Wait and report
setTimeout(() => {
  console.log('\n=== Connection Timeline ===\n');
  for (const e of events) {
    console.log(`${e.timestamp} - ${e.name}`);
  }

  console.log('\n=== Diagnosis ===\n');

  const hasConnected = events.some(e => e.name === 'connected');
  const hasServer = events.some(e => e.name === 'server');
  const hasNextValidId = events.some(e => e.name === 'nextValidId');
  const hasManagedAccounts = events.some(e => e.name === 'managedAccounts');
  const hasDisconnected = events.some(e => e.name === 'disconnected');
  const hasError = events.some(e => e.name === 'error');

  console.log(`TCP Connected:       ${hasConnected ? '✓' : '✗'}`);
  console.log(`Server version:      ${hasServer ? '✓' : '✗'}`);
  console.log(`Next valid ID:       ${hasNextValidId ? '✓' : '✗'}`);
  console.log(`Managed accounts:    ${hasManagedAccounts ? '✓' : '✗'}`);
  console.log(`Disconnected:        ${hasDisconnected ? '✓' : '✗'}`);
  console.log(`Errors:              ${hasError ? '✓ YES' : '✗ None'}`);

  if (hasError) {
    console.log('\nErrors received:');
    for (const e of events.filter(e => e.name === 'error')) {
      console.log(`  Code ${e.data.code}: ${e.data.message}`);
    }
  }

  console.log('\n');

  if (hasConnected && hasServer && !hasNextValidId && hasDisconnected) {
    console.log('DIAGNOSIS: Gateway accepted TCP connection but dropped before API handshake.');
    console.log('');
    console.log('Most likely causes:');
    console.log('  1. API connections not enabled in gateway');
    console.log('     -> Configure > Settings > API > Enable ActiveX and Socket Clients');
    console.log('  2. Client ID conflict');
    console.log('     -> Another process using the same client ID');
    console.log('  3. Gateway needs restart after config change');
    console.log('');
  } else if (hasNextValidId && hasManagedAccounts) {
    console.log('DIAGNOSIS: Connection successful! API handshake completed.');
    console.log('');
  } else if (!hasConnected) {
    console.log('DIAGNOSIS: Could not establish TCP connection.');
    console.log('  -> Verify gateway is running on port', PORT);
    console.log('');
  }

  // Cleanup
  try {
    ib.disconnect();
  } catch (e) {}

  process.exit(0);
}, 10000);
