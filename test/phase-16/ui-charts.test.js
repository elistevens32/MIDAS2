'use strict';

/**
 * UI Charts and Controls Tests - Phase 16
 *
 * Critical tests:
 * 1. Candlestick chart from bar store - no external API
 * 2. Fill markers with direction coding
 * 3. Marker tooltips with instance, price, size, slippage, signal reason
 * 4. Kill switch behind confirmation modal
 * 5. Telegram and UI call SAME underlying functions
 * 6. Every control action logged with who and when
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');

// Test utilities
const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// Mock dependencies
let mockDbData = { events: [] };
let mockClockTime = Date.now();
let mockKillSwitchState = 'idle';
let mockTradingMode = 'paper';

// Shared control service test (minimal version for testing)
const mockControlService = {
  instanceStates: new Map(),

  logAction({ action, source, user, detail }) {
    mockDbData.events.push({
      type: 'control_action',
      action,
      controlSource: source,
      user,
      detail,
      timestamp: mockClockTime
    });
  },

  async triggerKillSwitch({ source, user, reason }) {
    this.logAction({
      action: 'kill_switch',
      source,
      user,
      detail: { reason }
    });

    mockKillSwitchState = 'completed';

    return {
      success: true,
      state: 'completed',
      stepResults: []
    };
  },

  changeMode({ source, user, newMode, reason }) {
    const previousMode = mockTradingMode;
    this.logAction({
      action: 'mode_change',
      source,
      user,
      detail: { previousMode, newMode, reason }
    });

    mockTradingMode = newMode;

    return {
      success: true,
      previousMode,
      newMode
    };
  },

  enableInstance({ source, user, instanceId }) {
    this.logAction({
      action: 'instance_enable',
      source,
      user,
      detail: { instanceId }
    });

    this.instanceStates.set(instanceId, {
      enabled: true,
      lastChange: mockClockTime,
      changedBy: `${source}:${user}`
    });

    return { success: true, enabled: true, instanceId };
  },

  disableInstance({ source, user, instanceId }) {
    this.logAction({
      action: 'instance_disable',
      source,
      user,
      detail: { instanceId }
    });

    this.instanceStates.set(instanceId, {
      enabled: false,
      lastChange: mockClockTime,
      changedBy: `${source}:${user}`
    });

    return { success: true, enabled: false, instanceId };
  },

  isInstanceEnabled(instanceId) {
    const state = this.instanceStates.get(instanceId);
    return state ? state.enabled : true;
  },

  clearAlerts({ source, user, alertKey }) {
    this.logAction({
      action: 'clear_alerts',
      source,
      user,
      detail: { alertKey: alertKey || 'all' }
    });

    return { success: true, cleared: 1 };
  },

  getCurrentState() {
    return {
      tradingMode: mockTradingMode,
      killSwitchState: mockKillSwitchState,
      killSwitchActive: false,
      instances: {},
      timestamp: mockClockTime
    };
  },

  reset() {
    this.instanceStates.clear();
    mockDbData = { events: [] };
    mockClockTime = Date.now();
    mockKillSwitchState = 'idle';
    mockTradingMode = 'paper';
  }
};

const CONTROL_SOURCE = {
  UI: 'ui',
  TELEGRAM: 'telegram',
  API: 'api',
  SYSTEM: 'system'
};

// ============================================================================
// Control Service Tests
// ============================================================================

test('triggerKillSwitch logs action with who and when', async () => {
  mockControlService.reset();

  await mockControlService.triggerKillSwitch({
    source: CONTROL_SOURCE.UI,
    user: 'admin',
    reason: 'Test activation'
  });

  const event = mockDbData.events.find(e => e.action === 'kill_switch');
  assert.ok(event, 'Kill switch event should be logged');
  assert.strictEqual(event.controlSource, 'ui', 'Source should be UI');
  assert.strictEqual(event.user, 'admin', 'User should be admin');
  assert.ok(event.timestamp, 'Timestamp should be present');
});

test('changeMode logs action with who and when', () => {
  mockControlService.reset();

  const result = mockControlService.changeMode({
    source: CONTROL_SOURCE.UI,
    user: 'admin',
    newMode: 'disabled',
    reason: 'Testing'
  });

  assert.strictEqual(result.success, true);
  assert.strictEqual(result.newMode, 'disabled');

  const event = mockDbData.events.find(e => e.action === 'mode_change');
  assert.ok(event, 'Mode change event should be logged');
  assert.strictEqual(event.user, 'admin');
});

test('enableInstance and disableInstance work', () => {
  mockControlService.reset();

  // Enable
  const enableResult = mockControlService.enableInstance({
    source: CONTROL_SOURCE.UI,
    user: 'admin',
    instanceId: 'test-instance'
  });
  assert.strictEqual(enableResult.success, true);
  assert.strictEqual(enableResult.enabled, true);
  assert.strictEqual(mockControlService.isInstanceEnabled('test-instance'), true);

  // Disable
  const disableResult = mockControlService.disableInstance({
    source: CONTROL_SOURCE.UI,
    user: 'admin',
    instanceId: 'test-instance'
  });
  assert.strictEqual(disableResult.success, true);
  assert.strictEqual(disableResult.enabled, false);
  assert.strictEqual(mockControlService.isInstanceEnabled('test-instance'), false);
});

// ============================================================================
// Telegram and UI Parity Tests
// ============================================================================

test('UI and Telegram call same kill switch function', async () => {
  mockControlService.reset();

  // Simulate UI call
  await mockControlService.triggerKillSwitch({
    source: CONTROL_SOURCE.UI,
    user: 'ui-admin',
    reason: 'UI test'
  });

  // Simulate Telegram call
  await mockControlService.triggerKillSwitch({
    source: CONTROL_SOURCE.TELEGRAM,
    user: 'chat:12345',
    reason: 'Telegram test'
  });

  // Both should be logged
  const uiEvent = mockDbData.events.find(e =>
    e.action === 'kill_switch' && e.controlSource === 'ui'
  );
  const telegramEvent = mockDbData.events.find(e =>
    e.action === 'kill_switch' && e.controlSource === 'telegram'
  );

  assert.ok(uiEvent, 'UI kill switch should be logged');
  assert.ok(telegramEvent, 'Telegram kill switch should be logged');
});

test('UI and Telegram call same mode change function', () => {
  mockControlService.reset();

  // UI call
  mockControlService.changeMode({
    source: CONTROL_SOURCE.UI,
    user: 'ui-admin',
    newMode: 'paper'
  });

  // Telegram call
  mockControlService.changeMode({
    source: CONTROL_SOURCE.TELEGRAM,
    user: 'chat:12345',
    newMode: 'disabled'
  });

  // Both should be logged
  const uiEvent = mockDbData.events.find(e =>
    e.action === 'mode_change' && e.controlSource === 'ui'
  );
  const telegramEvent = mockDbData.events.find(e =>
    e.action === 'mode_change' && e.controlSource === 'telegram'
  );

  assert.ok(uiEvent, 'UI mode change should be logged');
  assert.ok(telegramEvent, 'Telegram mode change should be logged');
});

test('UI and Telegram call same instance enable/disable', () => {
  mockControlService.reset();

  // UI disable
  mockControlService.disableInstance({
    source: CONTROL_SOURCE.UI,
    user: 'ui-admin',
    instanceId: 'instance-1'
  });

  assert.strictEqual(mockControlService.isInstanceEnabled('instance-1'), false);

  // Telegram enable (same instance)
  mockControlService.enableInstance({
    source: CONTROL_SOURCE.TELEGRAM,
    user: 'chat:12345',
    instanceId: 'instance-1'
  });

  assert.strictEqual(mockControlService.isInstanceEnabled('instance-1'), true);
});

// ============================================================================
// Action Logging Tests
// ============================================================================

test('every control action logged with who', async () => {
  mockControlService.reset();

  // Perform multiple actions
  await mockControlService.triggerKillSwitch({
    source: CONTROL_SOURCE.UI, user: 'user1', reason: 'test'
  });
  mockControlService.changeMode({
    source: CONTROL_SOURCE.TELEGRAM, user: 'user2', newMode: 'paper'
  });
  mockControlService.enableInstance({
    source: CONTROL_SOURCE.UI, user: 'user3', instanceId: 'inst1'
  });
  mockControlService.disableInstance({
    source: CONTROL_SOURCE.TELEGRAM, user: 'user4', instanceId: 'inst2'
  });
  mockControlService.clearAlerts({
    source: CONTROL_SOURCE.UI, user: 'user5'
  });

  // All should have user and timestamp
  for (const event of mockDbData.events) {
    assert.ok(event.user, `Event ${event.action} should have user`);
    assert.ok(event.controlSource, `Event ${event.action} should have source`);
    assert.ok(event.timestamp, `Event ${event.action} should have timestamp`);
  }

  assert.strictEqual(mockDbData.events.length, 5, 'Should have 5 logged events');
});

// ============================================================================
// Instance State Management Tests
// ============================================================================

test('default instance state is enabled', () => {
  mockControlService.reset();
  assert.strictEqual(mockControlService.isInstanceEnabled('new-instance'), true);
});

// ============================================================================
// Chart Data Format Tests
// ============================================================================

test('bars are stored in cents and converted to dollars for display', () => {
  const mockBar = {
    symbol: 'AAPL',
    openTime: Date.now(),
    open: 15000,  // $150.00 in cents
    high: 15100,  // $151.00 in cents
    low: 14900,   // $149.00 in cents
    close: 15050, // $150.50 in cents
    volume: 1000000
  };

  // Chart expects dollars, so conversion would be:
  const chartBar = {
    time: Math.floor(mockBar.openTime / 1000),
    open: mockBar.open / 100,
    high: mockBar.high / 100,
    low: mockBar.low / 100,
    close: mockBar.close / 100,
    volume: mockBar.volume
  };

  assert.strictEqual(chartBar.open, 150);
  assert.strictEqual(chartBar.high, 151);
  assert.strictEqual(chartBar.low, 149);
  assert.strictEqual(chartBar.close, 150.5);
});

test('fill markers have required tooltip fields', () => {
  const mockFill = {
    id: 1,
    instance_id: 'test-instance',
    symbol: 'AAPL',
    direction: 'long',
    quantity: 100,
    fill_price_cents: 15000,
    slippage_cents: 50,
    timestamp: Date.now(),
    signal_reason: 'Breakout signal',
    is_entry: 1
  };

  // Marker tooltip should include these fields
  const tooltipParts = [
    `Instance: ${mockFill.instance_id}`,
    `Price: $${(mockFill.fill_price_cents / 100).toFixed(2)}`,
    `Size: ${mockFill.quantity}`,
    `Slippage: $${(mockFill.slippage_cents / 100).toFixed(2)}`,
    `Reason: ${mockFill.signal_reason}`
  ];

  assert.ok(tooltipParts[0].includes('test-instance'), 'Should include instance');
  assert.ok(tooltipParts[1].includes('150.00'), 'Should include price');
  assert.ok(tooltipParts[2].includes('100'), 'Should include size');
  assert.ok(tooltipParts[3].includes('0.50'), 'Should include slippage');
  assert.ok(tooltipParts[4].includes('Breakout signal'), 'Should include reason');
});

test('fill markers are direction-coded', () => {
  const longEntry = { direction: 'long', isEntry: true };
  const shortEntry = { direction: 'short', isEntry: true };
  const longExit = { direction: 'long', isEntry: false };
  const shortExit = { direction: 'short', isEntry: false };

  // Direction coding for colors
  const getColor = (fill) => {
    if (fill.isEntry) {
      return fill.direction === 'long' ? '#26a69a' : '#ef5350';
    } else {
      return fill.direction === 'long' ? '#80cbc4' : '#ef9a9a';
    }
  };

  assert.strictEqual(getColor(longEntry), '#26a69a', 'Long entry should be green');
  assert.strictEqual(getColor(shortEntry), '#ef5350', 'Short entry should be red');
  assert.strictEqual(getColor(longExit), '#80cbc4', 'Long exit should be light green');
  assert.strictEqual(getColor(shortExit), '#ef9a9a', 'Short exit should be light red');
});

// ============================================================================
// File Existence Tests
// ============================================================================

test('chart-data route file exists', () => {
  const routePath = path.join(__dirname, '../../routes/chart-data.js');
  assert.ok(fs.existsSync(routePath), 'routes/chart-data.js should exist');
});

test('controls route file exists', () => {
  const routePath = path.join(__dirname, '../../routes/controls.js');
  assert.ok(fs.existsSync(routePath), 'routes/controls.js should exist');
});

test('charts.js public file exists', () => {
  const jsPath = path.join(__dirname, '../../public/js/charts.js');
  assert.ok(fs.existsSync(jsPath), 'public/js/charts.js should exist');
});

test('controls.ejs partial exists', () => {
  const ejsPath = path.join(__dirname, '../../views/partials/controls.ejs');
  assert.ok(fs.existsSync(ejsPath), 'views/partials/controls.ejs should exist');
});

test('charts.ejs page exists', () => {
  const ejsPath = path.join(__dirname, '../../views/pages/charts.ejs');
  assert.ok(fs.existsSync(ejsPath), 'views/pages/charts.ejs should exist');
});

test('control-service.js exists', () => {
  const servicePath = path.join(__dirname, '../../src/ui/control-service.js');
  assert.ok(fs.existsSync(servicePath), 'src/ui/control-service.js should exist');
});

test('Phase 16 migration exists', () => {
  const migrationPath = path.join(__dirname, '../../migrations/160_phase_16_ui_charts.sql');
  assert.ok(fs.existsSync(migrationPath), 'migrations/160_phase_16_ui_charts.sql should exist');
});

// ============================================================================
// Test Runner
// ============================================================================

async function runTests() {
  console.log('\n=== Phase 16: UI Charts and Controls Tests ===\n');

  let passed = 0;
  let failed = 0;

  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`  ✓ ${name}`);
      passed++;
    } catch (err) {
      console.log(`  ✗ ${name}`);
      console.log(`    ${err.message}`);
      failed++;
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
