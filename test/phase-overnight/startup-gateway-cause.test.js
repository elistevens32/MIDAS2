'use strict';

/**
 * The startup gateway_unavailable cause clears once an account is ready.
 *
 * Step 5 raises gateway_unavailable (resource 'startup') when no IBKR
 * connection is ready within 30 s. Nothing used to clear it, so the row
 * stayed active across restarts and kept the global mode at reduce_only
 * even after Gateway connected (found 2026-12-22: a cause from 12-21 was
 * still blocking entries).
 */

const { describe, it, after } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const enforcer = require('../../src/triage/enforcer');
const orchestrator = require('../../src/startup/orchestrator');

const dbPath = path.join(os.tmpdir(), `midas-gwcause-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
db.initDb({ path: dbPath });
migrations.migrateUp(path.join(__dirname, '../../migrations'));

after(() => {
  try { db.closeDb && db.closeDb(); } catch (e) { /* ignore */ }
  for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(dbPath + s); } catch (e) { /* ignore */ } }
});

const active = () => db.query(
  "SELECT cause_key, resource FROM mode_causes WHERE cause_key = 'gateway_unavailable' AND cleared_at IS NULL");

describe('startup gateway_unavailable cause', () => {
  it('is cleared when an account becomes ready', () => {
    enforcer.raiseModeCause('gateway_unavailable', { resource: 'startup', detail: 'No IBKR connections ready at startup' });
    assert.strictEqual(active().length, 1);
    const r = orchestrator.clearStartupGatewayUnavailable('DUTEST1');
    assert.strictEqual(r.wasCleared, true);
    assert.strictEqual(active().length, 0);
  });

  it('is a no-op when there is nothing to clear', () => {
    const r = orchestrator.clearStartupGatewayUnavailable('DUTEST1');
    assert.notStrictEqual(r && r.wasCleared, true);
    assert.strictEqual(active().length, 0);
  });

  it('leaves a gateway_unavailable cause for another resource alone', () => {
    enforcer.raiseModeCause('gateway_unavailable', { resource: 'other', detail: 'raised elsewhere' });
    orchestrator.clearStartupGatewayUnavailable('DUTEST1');
    assert.deepStrictEqual(active().map(c => c.resource), ['other']);
  });
});
