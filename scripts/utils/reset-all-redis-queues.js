#!/usr/bin/env node

// Backwards-compatibility wrapper for reset-all-redis-queues.
// The main script has been moved to reset/reset-all-redis-queues.js.
// Prefer calling: node reset/reset-all-redis-queues.js

require('dotenv').config();
const path = require('path');
const { spawn } = require('child_process');

const scriptPath = path.join(__dirname, '..', '..', 'reset', 'reset-all-redis-queues.js');

const child = spawn('node', [scriptPath], {
  cwd: path.join(__dirname, '..', '..'),
  stdio: 'inherit'
});

child.on('exit', (code) => {
  process.exit(code);
});