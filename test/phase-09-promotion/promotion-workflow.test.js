'use strict';

/**
 * Promotion Workflow Tests - Phase 9
 *
 * Tests for the promotion workflow including:
 * - Criteria checking
 * - Typed confirmation
 * - Ramp enforcement
 * - Demotion
 * - Auto-demotion
 * - Global kill
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const accountRegistry = require('../../src/core/account-registry');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-promotion.db');

// Modules under test
let criteriaChecker;
let rampEnforcer;
let promotionWorkflow;
let autoDemotion;
let globalKill;

function setup() {
  if (!fs.existsSync(TEST_DB_DIR)) {
    fs.mkdirSync(TEST_DB_DIR, { recursive: true });
  }
  cleanup();

  db.initDb({ path: TEST_DB_PATH });

  // Create required tables
  db.exec(`
    -- Accounts table
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      gateway_host TEXT,
      gateway_port INTEGER,
      client_id INTEGER,
      enabled INTEGER NOT NULL DEFAULT 0,
      display_name TEXT NOT NULL,
      accent_colour TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      CHECK (type IN ('paper', 'live', 'unassigned'))
    );

    -- Strategy instances table
    CREATE TABLE strategy_instances (
      id TEXT PRIMARY KEY,
      strategy_name TEXT NOT NULL,
      version TEXT,
      category TEXT,
      account_id TEXT NOT NULL,
      symbols TEXT,
      timeframes TEXT,
      params TEXT,
      config_version_id INTEGER,
      enabled INTEGER NOT NULL DEFAULT 0,
      promotable INTEGER NOT NULL DEFAULT 0,
      promoted_at INTEGER,
      ramp_sessions_remaining INTEGER,
      circuit_state TEXT NOT NULL DEFAULT 'closed',
      warmup_ready INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    -- Positions table
    CREATE TABLE positions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      con_id INTEGER,
      quantity INTEGER NOT NULL,
      avg_entry_cents INTEGER,
      unrealized_pnl_cents INTEGER,
      realized_pnl_cents INTEGER DEFAULT 0,
      accrued_costs_cents INTEGER NOT NULL DEFAULT 0,
      opened_at INTEGER NOT NULL,
      closed_at INTEGER,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    -- Fills table
    CREATE TABLE fills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      order_id TEXT NOT NULL,
      execution_id TEXT NOT NULL UNIQUE,
      instance_id TEXT,
      symbol TEXT,
      con_id INTEGER,
      direction TEXT,
      quantity INTEGER NOT NULL,
      price_cents INTEGER NOT NULL,
      commission_cents INTEGER NOT NULL DEFAULT 0,
      timestamp INTEGER NOT NULL,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    -- Position history table
    CREATE TABLE position_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      position_id INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      quantity_delta INTEGER NOT NULL,
      price_cents INTEGER NOT NULL,
      realized_pnl_cents INTEGER,
      order_id TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (account_id) REFERENCES accounts(id),
      FOREIGN KEY (position_id) REFERENCES positions(id)
    );

    -- Mode causes table
    CREATE TABLE mode_causes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cause_key TEXT NOT NULL UNIQUE,
      mode TEXT NOT NULL,
      source_module TEXT NOT NULL,
      detail TEXT,
      clear_condition TEXT NOT NULL,
      account_id TEXT,
      raised_at INTEGER NOT NULL,
      cleared_at INTEGER,
      cleared_by TEXT,
      clear_reason TEXT
    );

    -- Account snapshots table
    CREATE TABLE account_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      net_liquidation_cents INTEGER,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    -- Instance health table
    CREATE TABLE instance_health (
      instance_id TEXT PRIMARY KEY,
      consecutive_errors INTEGER NOT NULL DEFAULT 0,
      circuit_state TEXT NOT NULL DEFAULT 'closed',
      last_error TEXT,
      last_signal_at INTEGER,
      signals_today INTEGER NOT NULL DEFAULT 0,
      vetoes_today INTEGER NOT NULL DEFAULT 0
    );
  `);

  // Seed test accounts
  const now = Date.now();
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['PAPER_A', 'paper', '127.0.0.1', 4002, 1, 1, 'Paper Account A', '#4CAF50', now]);

  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['LIVE_A', 'live', '127.0.0.1', 4001, 1, 1, 'Live Account A', '#F44336', now]);

  accountRegistry.invalidateCache();

  // Load modules after db setup
  criteriaChecker = require('../../src/promotion/criteria-checker');
  rampEnforcer = require('../../src/promotion/ramp-enforcer');
  promotionWorkflow = require('../../src/promotion/promotion-workflow');
  autoDemotion = require('../../src/promotion/auto-demotion');
  globalKill = require('../../src/promotion/global-kill');

  // Create promotion tables
  promotionWorkflow.ensurePromotionEventsTable();
  globalKill.ensureGlobalKillEventsTable();
}

function seedEligibleInstance() {
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;

  // Create promotable instance
  db.run(`
    INSERT INTO strategy_instances (id, strategy_name, account_id, enabled, promotable, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, ['eligible-instance', 'TestStrategy', 'PAPER_A', 1, 1, now - 30 * dayMs]);

  // Seed 100+ closed positions with positive P&L
  for (let i = 0; i < 110; i++) {
    const closedAt = now - (30 - Math.floor(i / 10)) * dayMs;
    const openedAt = closedAt - dayMs;

    db.run(`
      INSERT INTO positions (account_id, instance_id, symbol, quantity, realized_pnl_cents, opened_at, closed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `, ['PAPER_A', 'eligible-instance', 'SPY', 100, 5000 + (i % 20) * 100, openedAt, closedAt]);
  }

  // Seed fills for consecutive sessions (10+)
  for (let day = 0; day < 15; day++) {
    const fillTime = now - day * dayMs;
    db.run(`
      INSERT INTO fills (account_id, order_id, execution_id, instance_id, symbol, quantity, price_cents, commission_cents, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, ['PAPER_A', `order-${day}`, `exec-${day}`, 'eligible-instance', 'SPY', 100, 45000, 100, fillTime]);
  }

  // Seed position history for drawdown calculation
  let cumulative = 0;
  for (let i = 0; i < 50; i++) {
    const pnl = 1000 + (i % 5) * 200;
    cumulative += pnl;
    db.run(`
      INSERT INTO position_history (account_id, position_id, event_type, quantity_delta, price_cents, realized_pnl_cents, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `, ['PAPER_A', i + 1, 'close', -100, 45000, pnl, now - (30 - i) * dayMs]);
  }
}

function seedIneligibleInstance() {
  const now = Date.now();

  // Create instance but NOT promotable
  db.run(`
    INSERT INTO strategy_instances (id, strategy_name, account_id, enabled, promotable, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, ['ineligible-instance', 'TestStrategy', 'PAPER_A', 1, 0, now]);
}

function seedPromotedInstance() {
  const now = Date.now();

  db.run(`
    INSERT INTO strategy_instances (id, strategy_name, account_id, enabled, promotable, promoted_at, ramp_sessions_remaining, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `, ['promoted-instance', 'TestStrategy', 'PAPER_A', 1, 1, now - 3600000, 8, now - 86400000]);
}

function cleanup() {
  db.closeDb();
  [TEST_DB_PATH, TEST_DB_PATH + '-wal', TEST_DB_PATH + '-shm'].forEach(f => {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  });
}

function teardown() {
  cleanup();
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================================
// CRITERIA CHECKER TESTS
// ============================================================================

test('checkCriteria: returns eligible for instance meeting all criteria', () => {
  seedEligibleInstance();

  const result = criteriaChecker.checkCriteria('eligible-instance');

  assert.strictEqual(result.eligible, true, 'Instance should be eligible');
  assert.strictEqual(result.failures.length, 0, 'Should have no failures');
  assert.strictEqual(result.checks.promotable.passed, true);
  assert.strictEqual(result.checks.paperTrades.passed, true);
  assert.strictEqual(result.checks.expectancy.passed, true);
});

test('checkCriteria: fails when promotable is false', () => {
  seedIneligibleInstance();

  const result = criteriaChecker.checkCriteria('ineligible-instance');

  assert.strictEqual(result.eligible, false);
  assert.ok(result.failures.some(f => f.criterion === 'promotable'));
});

test('checkCriteria: throws for non-existent instance', () => {
  assert.throws(
    () => criteriaChecker.checkCriteria('nonexistent-instance'),
    /Instance not found/
  );
});

test('checkCriteria: checks minimum paper trades', () => {
  const now = Date.now();

  // Create instance with only 10 trades (below minimum of 100)
  db.run(`
    INSERT INTO strategy_instances (id, strategy_name, account_id, promotable, created_at)
    VALUES (?, ?, ?, ?, ?)
  `, ['few-trades-instance', 'TestStrategy', 'PAPER_A', 1, now]);

  for (let i = 0; i < 10; i++) {
    db.run(`
      INSERT INTO positions (account_id, instance_id, symbol, quantity, closed_at, opened_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `, ['PAPER_A', 'few-trades-instance', 'SPY', 100, now, now - 3600000]);
  }

  const result = criteriaChecker.checkCriteria('few-trades-instance');

  assert.strictEqual(result.eligible, false);
  assert.ok(result.failures.some(f => f.criterion === 'paperTrades'));
});

test('checkCriteria: detects unexplained halts', () => {
  seedEligibleInstance();
  const now = Date.now();

  // Add unexplained halt
  db.run(`
    INSERT INTO mode_causes (cause_key, mode, source_module, clear_condition, account_id, raised_at, clear_reason)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `, ['halt:test:1', 'halt', 'test', 'manual', 'PAPER_A', now - 86400000, null]);

  const result = criteriaChecker.checkCriteria('eligible-instance');

  assert.strictEqual(result.checks.unexplainedHalts.passed, false);
  assert.ok(result.checks.unexplainedHalts.unexplainedCauses.length > 0);
});

// ============================================================================
// RAMP ENFORCER TESTS
// ============================================================================

test('getRampStatus: returns status for ramping instance', () => {
  seedPromotedInstance();

  const status = rampEnforcer.getRampStatus('promoted-instance');

  assert.strictEqual(status.isRamping, true);
  assert.strictEqual(status.sessionsRemaining, 8);
  assert.ok(status.rampConfig);
});

test('getRampStatus: returns not ramping for unpromoted instance', () => {
  seedIneligibleInstance();

  const status = rampEnforcer.getRampStatus('ineligible-instance');

  assert.strictEqual(status.isRamping, false);
  assert.strictEqual(status.rampConfig, null);
});

test('applyRampCap: caps quantity during ramp', () => {
  seedPromotedInstance();

  const result = rampEnforcer.applyRampCap('promoted-instance', 100, 45000);

  assert.strictEqual(result.isRamping, true);
  assert.ok(result.cappedQuantity <= 10, 'Should cap to max 10 shares');
  assert.strictEqual(result.wasCapped, true);
});

test('applyRampCap: does not cap for non-ramping instance', () => {
  seedIneligibleInstance();

  const result = rampEnforcer.applyRampCap('ineligible-instance', 100, 45000);

  assert.strictEqual(result.isRamping, false);
  assert.strictEqual(result.cappedQuantity, 100);
  assert.strictEqual(result.wasCapped, false);
});

test('decrementSession: decrements ramp sessions', () => {
  seedPromotedInstance();

  const result = rampEnforcer.decrementSession('promoted-instance');

  assert.strictEqual(result.sessionsRemaining, 7);
  assert.strictEqual(result.wasDecremented, true);
  assert.strictEqual(result.rampComplete, false);
});

// ============================================================================
// PROMOTION WORKFLOW TESTS
// ============================================================================

test('beginPromotion: returns criteria check result', () => {
  seedEligibleInstance();

  const result = promotionWorkflow.beginPromotion('eligible-instance');

  assert.ok(result.checks);
  assert.ok(result.criteria);
});

test('completePromotion: requires typed confirmation', () => {
  seedEligibleInstance();

  assert.throws(
    () => promotionWorkflow.completePromotion('eligible-instance', 'wrong-id'),
    /Typed confirmation does not match/
  );
});

test('completePromotion: promotes with correct confirmation', () => {
  seedEligibleInstance();

  const result = promotionWorkflow.completePromotion('eligible-instance', 'eligible-instance', {
    promotedBy: 'test-user'
  });

  assert.ok(result.promotedAt);
  assert.strictEqual(result.promotedBy, 'test-user');
  assert.ok(result.rampSessions > 0);
});

test('completePromotion: fails when criteria not met', () => {
  seedIneligibleInstance();

  assert.throws(
    () => promotionWorkflow.completePromotion('ineligible-instance', 'ineligible-instance'),
    /Promotion criteria not met/
  );
});

test('demote: demotes instance without criteria', () => {
  seedPromotedInstance();

  const result = promotionWorkflow.demote('promoted-instance', {
    demotedBy: 'test-user',
    reason: 'Testing demotion'
  });

  assert.ok(result.demotedAt);
  assert.strictEqual(result.demotedBy, 'test-user');
  assert.strictEqual(result.wasPromoted, true);
});

test('getStatus: returns correct status', () => {
  seedPromotedInstance();

  const status = promotionWorkflow.getStatus('promoted-instance');

  assert.strictEqual(status.isPromoted, true);
  assert.strictEqual(status.isRamping, true);
  assert.strictEqual(status.promotable, true);
});

test('getPromotedInstances: returns all promoted instances', () => {
  seedPromotedInstance();

  const instances = promotionWorkflow.getPromotedInstances();

  assert.strictEqual(instances.length, 1);
  assert.strictEqual(instances[0].instanceId, 'promoted-instance');
});

// ============================================================================
// AUTO-DEMOTION TESTS
// ============================================================================

test('checkTriggers: returns no trigger for non-promoted instance', () => {
  seedIneligibleInstance();

  const result = autoDemotion.checkTriggers('ineligible-instance');

  assert.strictEqual(result.isPromoted, false);
  assert.strictEqual(result.shouldDemote, false);
});

test('checkTriggers: detects consecutive losses', () => {
  seedPromotedInstance();
  const now = Date.now();

  // Add 6 consecutive losing positions
  for (let i = 0; i < 6; i++) {
    db.run(`
      INSERT INTO positions (account_id, instance_id, symbol, quantity, realized_pnl_cents, accrued_costs_cents, opened_at, closed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `, ['PAPER_A', 'promoted-instance', 'SPY', 100, -1000, 0, now - i * 3600000, now - i * 3600000 + 1800000]);
  }

  const result = autoDemotion.checkTriggers('promoted-instance');

  assert.strictEqual(result.triggers.consecutiveLosses.fired, true);
  assert.ok(result.triggers.consecutiveLosses.actual >= 5);
});

test('executeIfTriggered: dry run does not demote', () => {
  seedPromotedInstance();
  const now = Date.now();

  // Add consecutive losses
  for (let i = 0; i < 6; i++) {
    db.run(`
      INSERT INTO positions (account_id, instance_id, symbol, quantity, realized_pnl_cents, accrued_costs_cents, opened_at, closed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `, ['PAPER_A', 'promoted-instance', 'SPY', 100, -1000, 0, now - i * 3600000, now - i * 3600000 + 1800000]);
  }

  const result = autoDemotion.executeIfTriggered('promoted-instance', { dryRun: true });

  assert.strictEqual(result.dryRun, true);
  assert.strictEqual(result.executed, false);

  // Verify still promoted
  const status = promotionWorkflow.getStatus('promoted-instance');
  assert.strictEqual(status.isPromoted, true);
});

// ============================================================================
// GLOBAL KILL TESTS
// ============================================================================

test('execute: demotes all promoted instances', () => {
  seedPromotedInstance();

  // Add another promoted instance
  db.run(`
    INSERT INTO strategy_instances (id, strategy_name, account_id, promotable, promoted_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, ['promoted-instance-2', 'TestStrategy2', 'PAPER_A', 1, Date.now(), Date.now()]);

  const result = globalKill.execute({
    killedBy: 'test-user',
    reason: 'Test global kill'
  });

  assert.strictEqual(result.executed, true);
  assert.strictEqual(result.instancesDemoted, 2);

  // Verify all instances demoted
  const instances = promotionWorkflow.getPromotedInstances();
  assert.strictEqual(instances.length, 0);
});

test('executeWithConfirmation: requires exact confirmation', () => {
  seedPromotedInstance();

  assert.throws(
    () => globalKill.executeWithConfirmation('kill all', {}),
    /must be exactly "KILL ALL"/
  );
});

test('executeWithConfirmation: executes with correct confirmation', () => {
  seedPromotedInstance();

  const result = globalKill.executeWithConfirmation('KILL ALL', {
    killedBy: 'test-user'
  });

  assert.strictEqual(result.executed, true);
});

test('getStatus: returns correct status', () => {
  seedPromotedInstance();

  const status = globalKill.getStatus();

  assert.strictEqual(status.promotedInstanceCount, 1);
  assert.ok(status.killAvailable);
});

// ============================================================================
// INTEGRATION TESTS
// ============================================================================

test('full workflow: promote -> ramp -> demote', () => {
  seedEligibleInstance();

  // 1. Begin promotion
  const criteria = promotionWorkflow.beginPromotion('eligible-instance');
  assert.strictEqual(criteria.eligible, true);

  // 2. Complete promotion with typed confirmation
  const promotion = promotionWorkflow.completePromotion('eligible-instance', 'eligible-instance');
  assert.ok(promotion.promotedAt);
  assert.ok(promotion.rampSessions > 0);

  // 3. Verify ramping
  const rampStatus = rampEnforcer.getRampStatus('eligible-instance');
  assert.strictEqual(rampStatus.isRamping, true);

  // 4. Apply ramp cap
  const cappedOrder = rampEnforcer.applyRampCap('eligible-instance', 1000, 45000);
  assert.strictEqual(cappedOrder.wasCapped, true);

  // 5. Demote
  const demotion = promotionWorkflow.demote('eligible-instance', { reason: 'Test' });
  assert.ok(demotion.demotedAt);

  // 6. Verify no longer promoted
  const status = promotionWorkflow.getStatus('eligible-instance');
  assert.strictEqual(status.isPromoted, false);
});

async function runTests() {
  console.log('\n=== Promotion Workflow Tests (Phase 9) ===\n');

  let passed = 0;
  let failed = 0;

  for (const { name, fn } of tests) {
    setup();
    try {
      await fn();
      console.log(`  ✓ ${name}`);
      passed++;
    } catch (err) {
      console.log(`  ✗ ${name}`);
      console.log(`    ${err.message}`);
      if (err.stack) {
        console.log(`    ${err.stack.split('\n').slice(1, 3).join('\n    ')}`);
      }
      failed++;
    } finally {
      teardown();
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runTests();
}

module.exports = { runTests };
