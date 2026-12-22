'use strict';

/**
 * Startup schema check (Hookup Plan V2, H0.5).
 *
 * Compares migrations/*.sql with the _migrations table:
 *   - pending:  a file with no _migrations row
 *   - changed:  the file's checksum differs from the one recorded when it ran
 *   - missing:  a _migrations row whose file is gone (warning only)
 *
 * A pending or changed migration raises 'schema_not_current' (global,
 * reduce_only: no new entries, exits allowed) and logs an error. The next
 * startup that finds the schema current clears it.
 *
 * Known, reviewed differences live in migrations/accepted-checksums.json:
 *   { "<name>.sql": { "recorded": "<_migrations.checksum>",
 *                     "file": "<checksum of the file now>", "reason": "..." } }
 * An entry only matches while BOTH checksums are unchanged.
 *
 * Applying migrations stays script-only (scripts/run-migrations.js uses
 * src/core/migrations.js); this module only reads.
 */

const fs = require('fs');
const path = require('path');
const db = require('./db');

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'migrations');
const ACCEPTED_FILE = 'accepted-checksums.json';
const CAUSE_KEY = 'schema_not_current';

/** Checksum recorded in _migrations.checksum (shared with core/migrations). */
function calculateChecksum(content) {
  let hash = 0;
  for (let i = 0; i < content.length; i++) {
    const char = content.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash;
  }
  return Math.abs(hash).toString(16);
}

function loadAccepted(dir) {
  const file = path.join(dir, ACCEPTED_FILE);
  if (!fs.existsSync(file)) return {};
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * @param {Object} [opts]
 * @param {string} [opts.dir] - migrations directory
 * @returns {{ ok, pending: string[], changed: string[], accepted: string[], missing: string[], applied: number, files: number }}
 */
function checkMigrations({ dir = MIGRATIONS_DIR } = {}) {
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
  const hasTable = db.queryOne(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_migrations'");
  const applied = hasTable ? db.query('SELECT name, checksum FROM _migrations') : [];
  const recorded = new Map(applied.map(r => [r.name, r.checksum]));
  const accepted = loadAccepted(dir);

  const result = { pending: [], changed: [], accepted: [], missing: [], applied: applied.length, files: files.length };
  for (const name of files) {
    if (!recorded.has(name)) {
      result.pending.push(name);
      continue;
    }
    const now = calculateChecksum(fs.readFileSync(path.join(dir, name), 'utf8'));
    const then = recorded.get(name);
    if (now === then) continue;
    const a = accepted[name];
    if (a && a.recorded === then && a.file === now) result.accepted.push(name);
    else result.changed.push(name);
  }
  for (const name of recorded.keys()) {
    if (!files.includes(name)) result.missing.push(name);
  }
  result.ok = result.pending.length === 0 && result.changed.length === 0;
  return result;
}

/**
 * Run the check at startup and raise / clear the mode cause.
 *
 * @param {Object} [deps] - { enforcer, dir } injectable for tests
 * @returns {Object} checkMigrations() result (or { ok:false, error } if the check itself failed)
 */
function enforceAtStartup(deps = {}) {
  const enforcer = deps.enforcer || require('../triage/enforcer');
  let r;
  try {
    r = checkMigrations({ dir: deps.dir || MIGRATIONS_DIR });
  } catch (err) {
    r = { ok: false, error: err.message, pending: [], changed: [], accepted: [], missing: [] };
  }

  if (r.missing.length) {
    console.warn(`[STARTUP] Migrations recorded in the database but missing from migrations/: ${r.missing.join(', ')}`);
  }
  if (r.accepted.length) {
    console.log(`[STARTUP] Migrations changed after they ran, reviewed and accepted: ${r.accepted.join(', ')}`);
  }

  if (r.ok) {
    const cleared = enforcer.clearModeCause(CAUSE_KEY, {
      clearedBy: 'system:startup', reason: 'schema current at startup'
    });
    if (cleared.wasCleared) console.log(`[STARTUP] ${CAUSE_KEY} cleared: schema is current`);
    return r;
  }

  const parts = [];
  if (r.error) parts.push(`check failed: ${r.error}`);
  if (r.pending.length) parts.push(`pending: ${r.pending.join(', ')}`);
  if (r.changed.length) parts.push(`changed after they ran: ${r.changed.join(', ')}`);
  const detail = `Database schema not current (${parts.join('; ')})`;
  console.error(`[STARTUP] ERROR: ${detail}`);
  console.error('[STARTUP] New entries are blocked (reduce_only). Back up data/midas.db, run ' +
    'node scripts/run-migrations.js, then restart MIDAS.');
  enforcer.raiseModeCause(CAUSE_KEY, {
    detail,
    clearCondition: 'Apply the pending migrations (or review the changed ones) and restart MIDAS',
    sourceModule: 'startup'
  });
  return r;
}

module.exports = { checkMigrations, enforceAtStartup, calculateChecksum, CAUSE_KEY, ACCEPTED_FILE };
