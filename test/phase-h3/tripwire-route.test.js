'use strict';

/**
 * Hookup H3.3: GET /control-strategy/api/tripwires reads the tripwire
 * registry (it used to require src/safety/tripwires, which never existed,
 * and always answered with an empty list).
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const express = require('express');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const registry = require('../../src/tripwire/registry');

const INSTANCE = 'test-harness-SPY-paper';
let server;
let base;

before(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-h3-tw-'));
  db.initDb({ path: path.join(tmp, 't.db') });
  migrations.migrateUp(path.join(__dirname, '../../migrations'));
  registry.reset();
  registry.init();
  const app = express();
  app.use(express.json());
  app.use('/control-strategy', require('../../routes/control-strategy'));
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise(resolve => server.close(resolve)));

async function get(url) {
  const res = await fetch(base + url);
  return { status: res.status, body: await res.json() };
}

test('armed tripwires are listed; fired and disarmed ones are not', async () => {
  const pos = { id: 'pos-1', instanceId: INSTANCE, symbol: 'SPY', conId: 756733 };
  const armed = registry.armDefaultsForPosition(pos, [
    { tripwireType: 'stop', stopPriceCents: 49000, quantity: 10, clientOrderId: 'c-stop' },
    { tripwireType: 'target', limitPriceCents: 52000, quantity: 10, clientOrderId: 'c-tgt' }
  ]);
  assert.strictEqual(armed.length, 3);

  let r = await get('/control-strategy/api/tripwires');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body.tripwires.map(t => t.type).sort(), ['elapsed_time', 'stop', 'target']);
  assert.strictEqual(r.body.tripwires.find(t => t.type === 'stop').params.stopPriceCents, 49000);

  r = await get('/control-strategy/api/tripwires?instanceId=other');
  assert.strictEqual(r.body.tripwires.length, 0);

  registry.fire(armed[0].id, 'test');
  registry.disarmForPosition('pos-1');
  r = await get('/control-strategy/api/tripwires');
  assert.strictEqual(r.body.tripwires.length, 0);
});
