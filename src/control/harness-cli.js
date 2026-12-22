'use strict';

/**
 * Harness CLI - Phase 2.5
 *
 * THIN WRAPPER that enables/disables the test-harness instance and reports results.
 *
 * CRITICAL: This module does NOT:
 * - Evaluate the strategy
 * - Submit orders
 * - Sleep or manage execution
 *
 * The Control Strategy is a NORMAL instance evaluated by session-runner.js
 * through signal-pipeline.js. This CLI only toggles the enabled flag and
 * queries results.
 */

const db = require('../core/db');
const clock = require('../core/clock');

const INSTANCE_ID = 'test-harness-SPY-paper';
// Migration 304 names the SPY instance INSTANCE_ID; the real database had it
// applied by hand as 'harness-SPY' (plus QQQ/IWM/TLT). Tried in this order.
const DEFAULT_INSTANCE_IDS = [INSTANCE_ID, 'harness-SPY'];

/**
 * Which test-harness instance to act on.
 * @param {string} [instanceId] - explicit id; must be a test-harness instance
 * @returns {string}
 */
function resolveInstanceId(instanceId) {
  const database = db.getDb();
  if (instanceId) {
    const row = database.prepare('SELECT strategy_name FROM strategy_instances WHERE id = ?').get(instanceId);
    if (!row) throw new Error(`instance ${instanceId} not found`);
    if (row.strategy_name !== 'test-harness') throw new Error(`instance ${instanceId} is not a test-harness instance`);
    return instanceId;
  }
  for (const id of DEFAULT_INSTANCE_IDS) {
    if (database.prepare('SELECT 1 FROM strategy_instances WHERE id = ?').get(id)) return id;
  }
  const first = database.prepare(
    "SELECT id FROM strategy_instances WHERE strategy_name = 'test-harness' ORDER BY id LIMIT 1"
  ).get();
  return first ? first.id : INSTANCE_ID;
}

/** All test-harness instances (for pickers). */
function listInstances() {
  return db.getDb().prepare(
    "SELECT id, account_id, symbols, enabled FROM strategy_instances WHERE strategy_name = 'test-harness' ORDER BY id"
  ).all().map(r => ({ id: r.id, accountId: r.account_id, symbols: r.symbols, enabled: r.enabled === 1 }));
}

/**
 * Enable the test-harness instance.
 *
 * The session-runner will pick it up on the next bar close.
 *
 * @param {Object} config - Optional config overrides
 * @returns {Object} Result
 */
function enable(config = {}, instanceId) {
  const database = db.getDb();
  const now = clock.now();
  const INSTANCE_ID = resolveInstanceId(instanceId);

  // Update params if config provided
  if (Object.keys(config).length > 0) {
    const existing = database.prepare(`
      SELECT params FROM strategy_instances WHERE id = ?
    `).get(INSTANCE_ID);

    if (existing) {
      const params = JSON.parse(existing.params || '{}');
      const merged = { ...params, ...config };

      database.prepare(`
        UPDATE strategy_instances
        SET params = ?, enabled = 1
        WHERE id = ?
      `).run(JSON.stringify(merged), INSTANCE_ID);
    }
  } else {
    database.prepare(`
      UPDATE strategy_instances SET enabled = 1 WHERE id = ?
    `).run(INSTANCE_ID);
  }

  console.log(`[HarnessCLI] Enabled instance: ${INSTANCE_ID}`);

  return { enabled: true, instanceId: INSTANCE_ID, timestamp: now };
}

/**
 * Disable the test-harness instance.
 *
 * @param {string} reason - Reason for disabling
 * @returns {Object} Result
 */
function disable(reason = 'manual', instanceId) {
  const database = db.getDb();
  const INSTANCE_ID = resolveInstanceId(instanceId);

  database.prepare(`
    UPDATE strategy_instances SET enabled = 0 WHERE id = ?
  `).run(INSTANCE_ID);

  console.log(`[HarnessCLI] Disabled instance: ${INSTANCE_ID} (reason: ${reason})`);

  return { disabled: true, instanceId: INSTANCE_ID, reason };
}

/**
 * Get current instance status.
 *
 * @returns {Object} Status
 */
function getStatus(instanceId) {
  const database = db.getDb();
  const INSTANCE_ID = resolveInstanceId(instanceId);

  const instance = database.prepare(`
    SELECT id, enabled, circuit_state, params
    FROM strategy_instances WHERE id = ?
  `).get(INSTANCE_ID);

  if (!instance) {
    return { found: false, instanceId: INSTANCE_ID };
  }

  // Get state from strategy_state
  const stateRow = database.prepare(`
    SELECT state FROM strategy_state WHERE instance_id = ?
  `).get(INSTANCE_ID);

  const state = stateRow ? JSON.parse(stateRow.state) : null;

  return {
    found: true,
    instanceId: INSTANCE_ID,
    enabled: instance.enabled === 1,
    circuitState: instance.circuit_state,
    params: JSON.parse(instance.params || '{}'),
    harnessState: state
  };
}

/**
 * Get cycle results from control_cycles.
 *
 * @param {Object} options - Query options
 * @param {number} options.limit - Max results (default 10)
 * @returns {Array<Object>} Cycle results
 */
function getCycles({ limit = 10, instanceId } = {}) {
  const database = db.getDb();
  const INSTANCE_ID = resolveInstanceId(instanceId);

  const cycles = database.prepare(`
    SELECT
      cycle_number,
      direction,
      outcome,
      intended_hold_ms,
      actual_hold_ms,
      checks_passed,
      checks_failed,
      failure_stage,
      created_at
    FROM control_cycles
    WHERE instance_id = ?
    ORDER BY cycle_number DESC
    LIMIT ?
  `).all(INSTANCE_ID, limit);

  return cycles.map(c => ({
    ...c,
    checksPassed: c.checks_passed ? JSON.parse(c.checks_passed) : [],
    checksFailed: c.checks_failed ? JSON.parse(c.checks_failed) : []
  }));
}

/**
 * Get summary statistics.
 *
 * @returns {Object} Summary
 */
function getSummary(instanceId) {
  const database = db.getDb();
  const INSTANCE_ID = resolveInstanceId(instanceId);

  const total = database.prepare(`
    SELECT COUNT(*) as count FROM control_cycles WHERE instance_id = ?
  `).get(INSTANCE_ID);

  const byOutcome = database.prepare(`
    SELECT outcome, COUNT(*) as count
    FROM control_cycles
    WHERE instance_id = ?
    GROUP BY outcome
  `).all(INSTANCE_ID);

  return {
    instanceId: INSTANCE_ID,
    totalCycles: total.count,
    byOutcome: byOutcome.reduce((acc, row) => {
      acc[row.outcome] = row.count;
      return acc;
    }, {})
  };
}

/**
 * Initialize state for a new run.
 *
 * Creates initial state in strategy_state table.
 *
 * @param {Object} config - Run configuration
 * @param {string} config.seed - Random seed
 * @param {string} config.runId - Run ID for grouping cycles
 * @returns {Object} Result
 */
function initializeState(config = {}, instanceId) {
  const database = db.getDb();
  const now = clock.now();
  const INSTANCE_ID = resolveInstanceId(instanceId);

  const seed = config.seed || `harness-${now}`;
  const runId = config.runId || `run-${now}`;

  // Get instance params for defaults
  const instance = database.prepare(`
    SELECT params FROM strategy_instances WHERE id = ?
  `).get(INSTANCE_ID);

  const params = instance ? JSON.parse(instance.params || '{}') : {};

  const initialState = {
    seed,
    runId,
    cycleNumber: 0,
    cooldownMs: config.cooldownMs || params.cooldownMs || 15000,
    flipEveryN: config.flipEveryN || params.flipEveryN || 5,
    stateTimeoutMs: config.stateTimeoutMs || params.stateTimeoutMs || 300000,
    noNewCyclesBeforeCloseMin: config.noNewCyclesBeforeCloseMin || params.noNewCyclesBeforeCloseMin || 15,
    forceCloseBeforeCloseMin: config.forceCloseBeforeCloseMin || params.forceCloseBeforeCloseMin || 5,
    phase: 'IDLE',
    phaseEnteredAt: now,
    lastCycleEndedAt: 0,
    lastOutcome: null
  };

  database.prepare(`
    INSERT OR REPLACE INTO strategy_state (instance_id, state, state_version, updated_at)
    VALUES (?, ?, 1, ?)
  `).run(INSTANCE_ID, JSON.stringify(initialState), now);

  console.log(`[HarnessCLI] Initialized state with seed: ${seed}, runId: ${runId}`);

  return { initialized: true, seed, runId, state: initialState };
}

/**
 * Point the Control instance at a paper account (overnight 2026-12-21).
 *
 * Migration 304 registers the instance on the placeholder account 'paper',
 * which IBKR does not know. With no accountId, picks the single enabled
 * paper account in the accounts table. The account must pass the
 * paper-only guard (DU prefix, paper port, type paper). Never accepts a
 * live account.
 *
 * @param {string} [accountId]
 * @returns {{ instanceId: string, accountId: string, previous: string }}
 */
function assignAccount(accountId, instanceId) {
  const database = db.getDb();
  const INSTANCE_ID = resolveInstanceId(instanceId);
  const paperGuard = require('../broker/paper-guard');

  let account;
  if (accountId) {
    account = database.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId);
    if (!account) throw new Error(`account ${paperGuard.maskAccountId(accountId)} is not in the accounts table (run scripts/seed-accounts.js)`);
  } else {
    const rows = database.prepare("SELECT * FROM accounts WHERE type = 'paper' AND enabled = 1").all()
      .filter(a => paperGuard.isPaperAccountId(a.id));
    if (rows.length !== 1) {
      throw new Error(`expected exactly one enabled paper (DU) account, found ${rows.length}; pass the account id`);
    }
    account = rows[0];
  }

  const check = paperGuard.checkAccount({
    id: account.id, type: account.type, gatewayPort: account.gateway_port
  });
  if (!check.ok) {
    throw new Error(`refusing ${paperGuard.maskAccountId(account.id)}: ${check.reasons.join('; ')}`);
  }

  const row = database.prepare('SELECT account_id FROM strategy_instances WHERE id = ?').get(INSTANCE_ID);
  if (!row) throw new Error(`instance ${INSTANCE_ID} not found (run migrations)`);

  database.prepare('UPDATE strategy_instances SET account_id = ? WHERE id = ?').run(account.id, INSTANCE_ID);
  console.log(`[HarnessCLI] ${INSTANCE_ID} -> ${paperGuard.maskAccountId(account.id)}`);
  return { instanceId: INSTANCE_ID, accountId: account.id, previous: row.account_id };
}

module.exports = {
  assignAccount,
  INSTANCE_ID,
  resolveInstanceId,
  listInstances,
  enable,
  disable,
  getStatus,
  getCycles,
  getSummary,
  initializeState
};
