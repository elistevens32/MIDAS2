#!/usr/bin/env node
/**
 * Setup Event Loop Monitoring
 * Phase 1.1: Deep Investigation - Event Loop Monitoring
 * 
 * Creates a monitoring module that can be integrated into workers
 * to detect event loop blocking.
 * 
 * Usage:
 *   node scripts/diagnostics/setup-event-loop-monitoring.js
 */

const fs = require('fs');
const path = require('path');

const monitoringCode = `/**
 * Event Loop Monitoring Module
 * Phase 1.1: Deep Investigation
 * 
 * Detects and logs event loop blocking >50ms
 * 
 * Usage in worker files:
 *   require('./utils/eventLoopMonitor');
 */

let blocked;
let blockedAt;

try {
  blocked = require('blocked');
  blockedAt = require('blocked-at');
} catch (error) {
  console.warn('⚠️  Event loop monitoring packages not installed. Run: npm install blocked blocked-at');
  module.exports = { start: () => {}, stop: () => {} };
  return;
}

const BLOCK_THRESHOLD_MS = parseInt(process.env.EVENT_LOOP_BLOCK_THRESHOLD_MS || '50', 10);
const LOG_STACK_TRACES = process.env.EVENT_LOOP_LOG_STACK === 'true';

let monitoringActive = false;
let blockCount = 0;
let maxBlockTime = 0;

function startMonitoring() {
  if (monitoringActive) {
    console.log('⚠️  Event loop monitoring already active');
    return;
  }

  console.log(\`🔍 Starting event loop monitoring (threshold: \${BLOCK_THRESHOLD_MS}ms)\`);

  // Basic blocking detection
  blocked((ms) => {
    blockCount++;
    maxBlockTime = Math.max(maxBlockTime, ms);
    
    if (ms > BLOCK_THRESHOLD_MS) {
      console.error(\`🚨 EVENT LOOP BLOCKED: \${ms}ms (threshold: \${BLOCK_THRESHOLD_MS}ms)\`);
      console.error(\`   Total blocks detected: \${blockCount}\`);
      console.error(\`   Max block time: \${maxBlockTime}ms\`);
    }
  });

  // Stack trace detection (if enabled)
  if (LOG_STACK_TRACES && blockedAt) {
    blockedAt((time, stack) => {
      if (time > BLOCK_THRESHOLD_MS) {
        console.error(\`🚨 EVENT LOOP BLOCKED WITH STACK:\`);
        console.error(\`   Block time: \${time}ms\`);
        console.error(\`   Stack trace:\`);
        console.error(stack);
      }
    });
  }

  monitoringActive = true;
  console.log('✅ Event loop monitoring started');
}

function stopMonitoring() {
  if (!monitoringActive) {
    return;
  }

  // Note: blocked package doesn't have a stop method
  // Monitoring will continue until process exits
  monitoringActive = false;
  console.log('⏸️  Event loop monitoring stopped');
  console.log(\`📊 Monitoring Summary:\`);
  console.log(\`   Total blocks detected: \${blockCount}\`);
  console.log(\`   Max block time: \${maxBlockTime}ms\`);
}

function getStats() {
  return {
    active: monitoringActive,
    blockCount,
    maxBlockTime,
    threshold: BLOCK_THRESHOLD_MS
  };
}

// Auto-start if not in test mode
if (process.env.NODE_ENV !== 'test' && !process.env.SKIP_EVENT_LOOP_MONITORING) {
  startMonitoring();
}

module.exports = {
  start: startMonitoring,
  stop: stopMonitoring,
  getStats
};
`;

const targetDir = path.join(__dirname, '../../utils');
const targetFile = path.join(targetDir, 'eventLoopMonitor.js');

try {
  // Create utils directory if it doesn't exist
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  // Write the monitoring module
  fs.writeFileSync(targetFile, monitoringCode);
  console.log('✅ Event loop monitoring module created');
  console.log(\`   Location: \${targetFile}\`);
  console.log('\n💡 To use in workers, add at the top of the file:');
  console.log('   require("../utils/eventLoopMonitor");');
  console.log('\n💡 Environment variables:');
  console.log('   EVENT_LOOP_BLOCK_THRESHOLD_MS=50 (default: 50ms)');
  console.log('   EVENT_LOOP_LOG_STACK=true (enable stack traces)');
  console.log('   SKIP_EVENT_LOOP_MONITORING=true (disable auto-start)');
} catch (error) {
  console.error('❌ Failed to create monitoring module:', error.message);
  process.exit(1);
}
