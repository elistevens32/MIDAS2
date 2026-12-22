'use strict';

/**
 * Module reachability constraint (Hookup Plan V2, H0.1).
 *
 * Every module listed in WIRED must stay reachable from app.js, as found by
 * scripts/module-map.js. When a hookup phase wires a new module, add it here
 * in the same commit; when a module is retired, move it to RETIRED.
 *
 * Run the map yourself with: node scripts/module-map.js
 */

const { describe, it } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { scan, moduleName } = require('../../scripts/module-map');

const ROOT = path.resolve(__dirname, '..', '..');

// Reachable from app.js. Baseline 2026-12-22 (97 modules + 9 scheduler handlers).
const WIRED = [
  'analytics/slippage',
  'assay/circuit-breaker',
  'assay/config-manager',
  'assay/engine',
  'assay/state-manager',
  'assay/strategy-context',
  'assay/strategy-evaluator',
  'assay/strategy-loader',
  'broker/account-state',
  'broker/account-summary',
  'broker/adapter-registry',
  'broker/clock-drift', // H4.7
  'broker/connection-alerts', // H4.2
  'broker/connection-manager',
  'broker/connection-status', // H4.10
  'broker/connection-supervisor',
  'broker/connectivity-events', // H0.2
  'broker/constants',
  'broker/event-dispatcher',
  'broker/farm-health',
  'broker/gateway-launcher',
  'broker/gateway-probe', // H4.5
  'broker/ibkr-session-provider',
  'broker/instrument-spec',
  'broker/market-data-type',
  'broker/message-classifier',
  'broker/no-trade-guard',
  'broker/order-gateway',
  'broker/paper-guard',
  'broker/request-tap', // H4.8
  'broker/request-tracker', // H4.8
  'broker/restart-window', // H4.6
  'broker/test-adapter',
  'control/control-random',
  'control/cycle-verifier',
  'control/harness-cli',
  'control/harness-recovery',
  'control/pipeline-stages',
  'core/account-registry',
  'core/account-resolver',
  'core/clock',
  'core/config',
  'core/db',
  'core/event-log',
  'core/hookup', // H0.2: hookup.<phase> switches
  'core/migration-check', // H0.5: startup schema check
  'core/system-kv', // H0.6: system_state key/value helper
  'core/logger',
  'core/resource-registry',
  'core/state-store',
  'data/aggregator',
  'data/bar-store',
  'data/subscription-manager',
  'logging/decision-log',
  'notifications/alert-policy', // H4.2
  'notifications/commands', // H4.3
  'notifications/channel',
  'notifications/dedup',
  'notifications/healthchecks', // H4.4
  'notifications/index', // H4.1
  'notifications/outbox',
  'notifications/router',
  'notifications/settings', // H4.1
  'notifications/telegram',
  'orders/bracket-validator',
  'orders/intent-translator',
  'orders/journal',
  'orders/order-builder',
  'orders/order-manager',
  'pipeline/bar-utils',
  'pipeline/context-builder',
  'pipeline/signal-pipeline',
  'positions/tracker',
  'promotion/auto-demotion',
  'promotion/criteria-checker',
  'promotion/global-kill',
  'promotion/index',
  'promotion/notifications',
  'promotion/promotion-workflow',
  'promotion/ramp-enforcer',
  'risk/exposure-ledger',
  'risk/gate',
  'risk/governor',
  'risk/limits',
  'risk/overnight',
  'risk/position-sizer',
  'risk/shortability',
  'safety/break-classifier',
  'safety/kill-switch-wiring',
  'safety/kill-switch',
  'safety/reconciler',
  'safety/startup-reconciliation',
  'safety/trading-modes',
  'scheduler/bell',
  'scheduler/expression-resolver',
  'scheduler/handlers/backup',
  'scheduler/handlers/connection',
  'scheduler/handlers/data',
  'scheduler/handlers/health',
  'scheduler/handlers/index',
  'scheduler/handlers/notifications',
  'scheduler/handlers/reconciliation',
  'scheduler/handlers/reporting',
  'scheduler/handlers/session',
  'scheduler/index',
  'scheduler/recurring-tasks',
  'scheduler/task-config', // loads config/scheduled-tasks.yaml
  'startup/orchestrator',
  'startup/h4-wiring', // H4
  'startup/pipeline-factory',
  'startup/start-scheduler',
  'startup/wire-event-handlers',
  'strategies/test-harness',
  'trading/bracket-pricer',
  'trading/market-data-gate',
  'trading/session-runner-registry',
  'trading/session-runner',
  'trading/snapshot-quote',
  'triage/enforcer',
  'triage/registry',
  'ui/control-service',
  'ui/health-aggregator',
  'ui/health-collector',
  'ui/sse',
];

// Deleted on purpose; must not come back.
const RETIRED = [
  'core/system-state', // H0.6: superseded by safety/trading-modes + triage/enforcer
];

// Script-only on purpose; must stay unreachable from the app.
const SCRIPT_ONLY = [
  'core/migrations', // applying migrations stays script-only (H0.5)
  'control/control-scenario',
  'testing/chaos-injector',
];

describe('module reachability (scripts/module-map.js)', () => {
  const result = scan();
  const reachable = new Set(result.reachable.map(moduleName));

  it('every wired module is reachable from app.js', () => {
    const missing = WIRED.filter(m => !reachable.has(m));
    assert.deepStrictEqual(missing, [], `wired modules no longer reachable: ${missing.join(', ')}`);
  });

  it('every wired module exists on disk', () => {
    const absent = WIRED.filter(m => !fs.existsSync(path.join(ROOT, 'src', `${m}.js`)));
    assert.deepStrictEqual(absent, []);
  });

  it('retired modules stay deleted', () => {
    const back = RETIRED.filter(m => fs.existsSync(path.join(ROOT, 'src', `${m}.js`)));
    assert.deepStrictEqual(back, []);
  });

  it('script-only tools are not loaded by the app', () => {
    const loaded = SCRIPT_ONLY.filter(m => reachable.has(m));
    assert.deepStrictEqual(loaded, []);
  });

  it('module counts are consistent', () => {
    assert.strictEqual(result.reachable.length + result.unreachable.length, result.total);
    assert.ok(result.modules.reachable <= result.modules.total);
    assert.ok(result.modules.reachable >= 97, `modules reachable dropped below the 2026-12-22 baseline: ${result.modules.reachable}`);
  });

  it('follows modules loaded by name (strategies, rules)', () => {
    // strategy-loader is reachable, so src/strategies/* must be too.
    assert.ok(reachable.has('assay/strategy-loader'));
    assert.ok(reachable.has('strategies/test-harness'));
  });
});
