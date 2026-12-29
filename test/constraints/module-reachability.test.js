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
  'broker/contract-details', // H5.5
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
  'control/leak-detector', // H6.4
  'control/pipeline-stages',
  'control/session-verification', // H6.4
  'core/account-registry',
  'core/account-resolver',
  'core/clock',
  'core/config',
  'core/contract-ref', // H5.5
  'core/db',

  'core/disk-monitor', // H1.8
  'core/event-log',
  'core/event-loop-monitor', // H1.8
  'core/hookup', // H0.2: hookup.<phase> switches
  'core/logger',
  'core/market-day', // New York market days
  'core/migration-check', // H0.5: startup schema check
  'core/process-health', // H1.8
  'core/resource-registry',
  'core/power-monitor', // battery alerts
  'core/state-store',
  'core/wake-monitor', // sleep and freeze alerts
  'core/system-kv', // H0.6: system_state key/value helper
  'data/adjustment-detector', // H5.3
  'data/aggregator',
  'data/backfill', // H5.2
  'data/bar-events', // H5.1
  'data/bar-store',
  'data/chart-history', // past bars for the dashboard charts
  'data/data-quality', // H5: data-quality hookup
  'data/gap-detector', // H5.2
  'data/retention', // H5.4
  'data/staleness', // H5.1
  'data/subscription-manager',
  'logging/attribution', // H6.1
  'logging/decision-log',
  'notifications/alert-policy', // H4.2
  'notifications/commands', // H4.3
  'logging/query', // H6.3
  'logging/rollup', // H6.2
  'notifications/channel',
  'notifications/dedup',
  'notifications/healthchecks', // H4.4
  'notifications/index', // H4.1
  'notifications/outbox',
  'notifications/router',
  'notifications/settings', // H4.1
  'notifications/telegram',
  'notifications/uptime-alerts', // sleep, freeze, battery
  'orders/bracket-validator',
  'orders/chaser', // H2.9
  'orders/commission', // H2.3
  'orders/fill-handler', // H2.3
  'orders/inactive-classifier', // H2.7
  'orders/intent-translator',
  'orders/journal',
  'orders/order-builder',
  'orders/order-manager',
  'orders/pacer', // H2.2
  'orders/replace-tracker', // H2.8
  'orders/routing-assertion', // H2.6
  'orders/state-machine', // H2.1
  'orders/tif', // H2.10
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
  'risk/post-trade', // H2.5
  'risk/shortability',
  'safety/break-classifier',
  'safety/classifiers/expected', // H1.6
  'safety/crash-recovery', // H1.1
  'safety/expectations', // H1.6
  'safety/kill-switch',
  'safety/kill-switch-wiring',
  'safety/reconciler',
  'safety/shutdown', // H1.2
  'safety/shutdown-wiring', // H1.2
  'safety/startup-reconciliation',
  'safety/trading-mode-policy', // H1.5
  'safety/trading-modes',
  'safety/watchdog', // H1.3
  'safety/watchdog-wiring', // H1.3
  'safety/wind-down', // H1.4
  'safety/wind-down-wiring', // H1.4
  'scheduler/bell',
  'scheduler/calendar-fetcher', // H5.6
  'scheduler/deferred-tasks', // H5.7
  'scheduler/expression-resolver',
  'scheduler/handlers/backup',
  'scheduler/handlers/connection',
  'scheduler/handlers/data',
  'scheduler/handlers/health',
  'scheduler/handlers/index',
  'scheduler/handlers/notifications',
  'scheduler/handlers/reconciliation',
  'scheduler/handlers/reporting',
  'scheduler/handlers/safety', // H1.3
  'scheduler/handlers/session',
  'scheduler/index',
  'scheduler/recurring-tasks',
  'scheduler/task-config', // loads config/scheduled-tasks.yaml
  'reports/daily-email', // daily report by email
  'reports/daily-report',
  'reports/render',
  'reports/smtp',
  'reports/watch', // did the strategies have live prices
  'reports/worksheet', // the .xlsx attached to the daily email
  'reports/xlsx',
  'startup/account-readiness', // H1.10
  'startup/orchestrator',
  'startup/h4-wiring', // H4
  'startup/pipeline-factory',
  'startup/start-scheduler',
  'startup/wire-event-handlers',
  'strategies/test-harness',
  'trading/bracket-pricer',
  'trading/market-data-gate',
  'trading/session-runner',
  'trading/session-runner-registry',
  'trading/snapshot-quote',
  'triage/enforcer',
  'triage/registry',
  'ui/control-service',
  'ui/health-aggregator',
  'ui/health-collector',
  'ui/sse',
  'ui/strategy-overview', // live dashboard numbers
  'ui/users',
  // H3: exits and rules
  'rules/circuit-breaker',
  'rules/context',
  'rules/engine',
  'rules/exit-guard',
  'rules/loader',
  'rules/recorder',
  'rules/runtime',
  'rules/scoping',
  'rules/stage',
  'rules/validator',
  'tripwire/manager',
  'tripwire/registry',
  'tripwire/types/elapsed-time',
  'tripwire/types/stop',
  'tripwire/types/target',
  'tripwire/watcher',
  // H7: several instances at once
  'core/account-repository',
  'core/money',
  'orders/account-router',
];

// Deleted on purpose; must not come back.
const RETIRED = [
  'core/durability', // H1.9: write-behind batching not needed (SQLite WAL ~0.014 ms per insert)
  'core/system-state', // H0.6: superseded by safety/trading-modes + triage/enforcer
];

// Script-only on purpose; must stay unreachable from the app.
const SCRIPT_ONLY = [
  'core/migrations', // applying migrations stays script-only (H0.5)
  'control/control-scenario',
  'control/scenarios/eleven-scenarios', // data for control-scenario
  'testing/chaos-injector',
];

// Not loaded by the app on purpose; why is in docs/HOOKUP_PLAN_V2.md, H7 notes.
const NOT_NEEDED = [
  'pipeline/fill-barrier',      // evaluation is synchronous (H2.4)
  'safety/fill-barrier',        // orders/routing-assertion does this (H2.6)
  'safety/classifiers/timing',  // the reconciler's envelope already allows for working orders
  'safety/live-guard',          // live promotion, out of scope
  'control/live-guard',         // live promotion, out of scope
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

  it('script-only and not-needed modules are not loaded by the app', () => {
    const loaded = [...SCRIPT_ONLY, ...NOT_NEEDED].filter(m => reachable.has(m));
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
