'use strict';

/**
 * H1.8: event-loop and disk monitors run; disk at or below the critical
 * threshold raises disk_space_critical (reduce_only) and clears on recovery;
 * both show on the health page data.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const tradingModes = require('../../src/safety/trading-modes');
const processHealth = require('../../src/core/process-health');
const diskMonitor = require('../../src/core/disk-monitor');
const healthAggregator = require('../../src/ui/health-aggregator');
const resourceRegistry = require('../../src/core/resource-registry');
const { startHarness, stopHarness } = require('../mocks/hookup-harness');

function diskCause() {
  return db.queryOne("SELECT * FROM mode_causes WHERE cause_key = 'disk_space_critical' AND cleared_at IS NULL");
}

describe('H1.8 process health', () => {
  let h;
  let realGetDiskSpace;
  beforeEach(async () => {
    h = await startHarness();
    realGetDiskSpace = diskMonitor.getDiskSpace;
  });
  afterEach(() => {
    processHealth.stop();
    resourceRegistry.clearAll();
    delete process.env.MIDAS_HOOKUP_H1_PROCESS_HEALTH;
    stopHarness(h);
  });

  it('starts both monitors and publishes disk status for the health page', () => {
    const r = processHealth.start({ paths: [h.tmp] });
    assert.strictEqual(r.started, true);
    assert.ok(r.eventLoopMonitor.getStatus().isRunning);
    const disk = healthAggregator.getDiskHealth();
    assert.ok(['green', 'amber', 'red'].includes(disk.status), disk.status);
    assert.strictEqual(disk.paths[0].path, h.tmp);
    assert.ok(healthAggregator.getAllHealth().organs.disk, 'disk organ on the health page');
  });

  it('disk at the critical threshold: reduce_only; recovery clears it', () => {
    processHealth.onDiskCritical({ path: h.tmp, percentFree: 4, status: 'critical' });
    const c = diskCause();
    assert.ok(c);
    assert.strictEqual(c.mode, 'reduce_only');
    assert.strictEqual(tradingModes.isActionAllowed('open').allowed, false);
    assert.strictEqual(tradingModes.isActionAllowed('close').allowed, true);

    processHealth.stop();
    processHealth.start({ paths: [h.tmp] }); // real disk: plenty of space
    processHealth.onDiskRecovered({ path: h.tmp, percentFree: 50, status: 'ok' });
    assert.strictEqual(diskCause(), undefined);
  });

  it('switch off: nothing started', () => {
    process.env.MIDAS_HOOKUP_H1_PROCESS_HEALTH = 'false';
    assert.strictEqual(processHealth.start({ paths: [h.tmp] }).started, false);
  });

  it('getDiskSpace reads this machine', () => {
    const info = realGetDiskSpace(h.tmp);
    assert.ok(info.percentFree > 0 && info.percentFree <= 100, JSON.stringify(info));
  });
});
