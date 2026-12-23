'use strict';

/**
 * H4.10 The connection supervisor writes system_state connection_status on
 * every state change, and the scheduler tasks that read it stop seeing
 * "unknown".
 */

const { test, before } = require('node:test');
const assert = require('node:assert');
const { freshDb } = require('../helpers/h4-db');
const db = require('../../src/core/db');
const systemKv = require('../../src/core/system-kv');
const connectionStatus = require('../../src/broker/connection-status');
const { ConnectionSupervisor } = require('../../src/broker/connection-supervisor');
const connectionHandlers = require('../../src/scheduler/handlers/connection');

let sup;
let sup2;

before(() => {
  freshDb();
  connectionStatus._reset();
  sup = new ConnectionSupervisor({ id: 'DUTEST1', type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002, clientId: 1 });
  sup2 = new ConnectionSupervisor({ id: 'DUTEST2', type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002, clientId: 2 });
});

function lastHealth() {
  const rows = db.query("SELECT detail FROM events WHERE type = 'connection_health_check' ORDER BY id DESC LIMIT 1");
  return JSON.parse(rows[0].detail);
}

test('each state change is written with status, accountId and time', () => {
  const cm = sup.connectionManager;
  cm.transition('connecting');
  assert.strictEqual(systemKv.get('connection_status').status, 'connecting');
  cm.transition('connected');
  cm.transition('handshaking');
  const rec = systemKv.get('connection_status');
  assert.strictEqual(rec.status, 'handshaking');
  assert.strictEqual(rec.accountId, 'DUTEST1');
  assert.ok(Number.isFinite(rec.at));
});

test('ready is seen by the connection_health task; a disconnect is seen too', async () => {
  // READY normally follows nextValidId + managedAccounts; drive the event the supervisor listens to
  sup.connectionManager.emit('stateChange', { from: 'handshaking', to: 'ready' });
  assert.strictEqual(systemKv.get('connection_status').status, 'ready');
  await connectionHandlers.connectionHealth({ timestamp: Date.now() });
  assert.deepStrictEqual([lastHealth().status, lastHealth().healthy], ['ready', true]);

  sup.connectionManager.emit('stateChange', { from: 'ready', to: 'disconnected' });
  await connectionHandlers.connectionHealth({ timestamp: Date.now() });
  assert.deepStrictEqual([lastHealth().status, lastHealth().healthy], ['disconnected', false]);
});

test('with two accounts, status is ready while any account is ready', () => {
  sup.connectionManager.emit('stateChange', { from: 'handshaking', to: 'ready' });
  sup2.connectionManager.emit('stateChange', { from: 'ready', to: 'disconnected' });
  const rec = systemKv.get('connection_status');
  assert.strictEqual(rec.status, 'ready');
  assert.strictEqual(rec.accountId, 'DUTEST2');
  assert.strictEqual(rec.accounts.DUTEST2.status, 'disconnected');
  assert.strictEqual(rec.accounts.DUTEST1.status, 'ready');
});
