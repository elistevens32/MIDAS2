#!/usr/bin/env node
/**
 * Install Diagnostic Dependencies
 * Phase 1.1: Deep Investigation - Event Loop Monitoring
 * 
 * Installs required npm packages for event loop monitoring
 * and profiling tools.
 * 
 * Usage:
 *   node scripts/diagnostics/install-dependencies.js
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const packages = [
  'blocked',           // Event loop blocking detection
  'blocked-at',        // Event loop blocking with stack traces
  'clinic'             // Performance profiling tools (doctor, flame, heapprofiler)
];

console.log('📦 Installing diagnostic dependencies...');
console.log('─────────────────────────────────────────────────────────');

for (const pkg of packages) {
  try {
    console.log(`\n📥 Installing ${pkg}...`);
    execSync(`npm install --save-dev ${pkg}`, {
      stdio: 'inherit',
      cwd: path.join(__dirname, '../..')
    });
    console.log(`✅ ${pkg} installed successfully`);
  } catch (error) {
    console.error(`❌ Failed to install ${pkg}:`, error.message);
  }
}

console.log('\n✅ Diagnostic dependencies installation complete');
console.log('\n💡 Next steps:');
console.log('   1. Run: node scripts/diagnostics/setup-event-loop-monitoring.js');
console.log('   2. Use clinic tools for profiling: clinic doctor -- node jobs/start-workers.js');
