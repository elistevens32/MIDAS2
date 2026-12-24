#!/usr/bin/env node
'use strict';

/**
 * Close old orders that MIDAS still shows as open (paper database only).
 *
 * The September 2026 harness runs left orders in 'pending' that never reached
 * IBKR. MIDAS counts them as open: they show in the order lists and make
 * wind-down wait. This marks them 'cancelled' in the local database.
 *
 *   node scripts/close-stale-orders.js                     # dry run: list only
 *   node scripts/close-stale-orders.js --apply             # back up, then close
 *   options: --before 2026-12-01  --db ./data/midas.db
 *
 * It never connects to IBKR and never sends a cancel. Before --apply, check in
 * Gateway or TWS that none of the listed orders is still working there.
 *
 * Left alone: orders updated on or after --before, orders with any fill, and
 * orders that IBKR gave a permanent id (listed, so you can look them up).
 * --apply refuses while MIDAS is running and copies the database first.
 *
 * EXIT CODES: 0 done (or nothing to do), 1 refused or error
 */

const fs = require('fs');
const path = require('path');

const OPEN = ['pending', 'submitted', 'presubmitted', 'chasing', 'unknown'];
const RUNNING_WITHIN_MS = 60000;

function parseArgs(argv) {
  const out = { apply: false, before: '2026-12-01', db: process.env.MIDAS_DB_PATH || path.join(__dirname, '..', 'data', 'midas.db') };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--apply') out.apply = true;
    else if (argv[i] === '--before') out.before = argv[++i];
    else if (argv[i] === '--db') out.db = argv[++i];
    else throw new Error(`Unknown option ${argv[i]}`);
  }
  out.beforeMs = Date.parse(`${out.before}T00:00:00Z`);
  if (!Number.isFinite(out.beforeMs)) throw new Error(`--before needs a date like 2026-12-01, got ${out.before}`);
  return out;
}

/** @returns {{close: object[], keep: object[]}} */
function findStale(db, beforeMs) {
  const rows = db.query(`
    SELECT o.client_order_id, o.perm_id, o.instance_id, o.symbol, o.action, o.quantity, o.order_type,
           o.status, o.filled_quantity, o.last_updated,
           (SELECT COUNT(*) FROM fills f WHERE f.order_id = o.id) AS fills
    FROM orders o
    WHERE o.status IN (${OPEN.map(() => '?').join(',')}) AND o.last_updated < ?
    ORDER BY o.last_updated
  `, [...OPEN, beforeMs]);
  const close = [];
  const keep = [];
  for (const r of rows) {
    if (r.fills > 0 || r.filled_quantity > 0) keep.push({ ...r, why: 'has fills' });
    else if (r.perm_id) keep.push({ ...r, why: `reached IBKR (permanent id ${r.perm_id}); check it there` });
    else close.push(r);
  }
  return { close, keep };
}

/** MIDAS writes an event-loop measurement every 5 s while it runs. */
function isMidasRunning(db, now = Date.now()) {
  const r = db.queryOne("SELECT MAX(created_at) AS t FROM system_health WHERE metric = 'event_loop_delay_ms'");
  return Boolean(r && r.t && now - r.t < RUNNING_WITHIN_MS);
}

function closeOrders(db, rows) {
  const stateMachine = require('../src/orders/state-machine');
  const journal = require('../src/orders/journal');
  return db.transaction(() => rows.map((o) => {
    const r = stateMachine.transition(o.client_order_id, 'cancelled', {
      trigger: 'close-stale-orders', whyHeld: 'never reached IBKR; closed by scripts/close-stale-orders.js'
    });
    if (!r.success) throw new Error(`${o.client_order_id}: ${r.reason}; nothing was changed`);
    if (db.queryOne('SELECT 1 FROM order_journal WHERE client_order_id = ? AND in_flight = 1', [o.client_order_id])) {
      journal.confirmOutcome({ clientOrderId: o.client_order_id, outcome: 'cancelled' });
    }
    return o.client_order_id;
  }));
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(args.db)) throw new Error(`No database at ${args.db}`);
  const db = require('../src/core/db');
  db.initDb({ path: args.db });
  try {
    const { close, keep } = findStale(db, args.beforeMs);
    const line = (o) => `  ${new Date(o.last_updated).toISOString().slice(0, 16)}  ${o.status.padEnd(12)} ${o.action} ${o.quantity} ${o.symbol} ${o.order_type}  ${o.instance_id}  ${o.client_order_id}`;
    console.log(`Open orders last updated before ${args.before}: ${close.length + keep.length}`);
    if (close.length) console.log(`\nTo close (${close.length}):\n${close.map(line).join('\n')}`);
    if (keep.length) console.log(`\nLeft alone (${keep.length}):\n${keep.map(o => `${line(o)}  [${o.why}]`).join('\n')}`);
    if (!close.length) return 0;
    if (!args.apply) {
      console.log('\nDry run: nothing changed. Add --apply to close them.');
      return 0;
    }
    if (isMidasRunning(db)) {
      console.error('\nREFUSED: MIDAS is running on this database. Stop it first.');
      return 1;
    }
    const backup = `${args.db}.before-stale-orders-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    db.getDb().prepare('VACUUM INTO ?').run(backup);
    console.log(`\nBackup: ${backup}`);
    const done = closeOrders(db, close);
    console.log(`Closed ${done.length} order(s).`);
    return 0;
  } finally {
    db.closeDb();
  }
}

if (require.main === module) {
  try { process.exitCode = main(); } catch (err) { console.error(`ERROR: ${err.message}`); process.exitCode = 1; }
}

module.exports = { parseArgs, findStale, isMidasRunning, closeOrders };
