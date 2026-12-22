#!/usr/bin/env node
'use strict';

/**
 * Run every MIDAS test file, each in its own process, and print a summary.
 *
 * Why one process per file: most test files are standalone scripts that call
 * process.exit(), which kills a shared mocha/jest runner part-way through.
 *
 *   npm run test:all                 # all offline tests
 *   npm run test:all -- phase-08     # only files whose path contains "phase-08"
 *   npm run test:all -- --json out.json
 *
 * Gateway tests (test/phase-08-live-isolation, the soak test) connect to real
 * IB Gateways and are never run by this script. See docs/GATEWAY_CHECKLIST.md.
 *
 * Runner per file is chosen by style:
 *   - require('node:test')                  -> node --test <file>
 *   - global describe/test + expect (jest)  -> npx jest <file>
 *   - global describe/it (mocha)            -> npx mocha <file>
 *   - anything else                         -> node <file> (exit code decides)
 * Override a runner with MIDAS_TEST_CMD_JEST / MIDAS_TEST_CMD_MOCHA /
 * MIDAS_TEST_CMD_NODETEST / MIDAS_TEST_CMD_SCRIPT (space-separated command,
 * the file path is appended).
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TEST_DIR = path.join(ROOT, 'test');
const TIMEOUT_MS = Number(process.env.MIDAS_TEST_TIMEOUT_MS || 180000);

// Never run from here: they need a real Gateway (and sometimes the live one).
const EXCLUDED_DIRS = ['phase-08-live-isolation', 'fixtures'];

function listTestFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.includes(entry.name)) continue;
      out.push(...listTestFiles(full));
    } else if (entry.name.endsWith('.test.js')) {
      out.push(full);
    }
  }
  return out.sort();
}

function styleOf(src) {
  if (/require\(['"]node:test['"]\)/.test(src)) return 'nodetest';
  const hasDescribe = /^\s*describe\(/m.test(src);
  const definesTest = /function\s+test\s*\(/.test(src);
  // Files that use the jest global (jest.fn, jest.useFakeTimers, ...) need jest
  // even when they use it() rather than test() (phase-03 outbox/router).
  if (hasDescribe && /\bjest\.(fn|useFakeTimers|spyOn|mock|advanceTimersByTime)\b/.test(src)) return 'jest';
  if (hasDescribe && !definesTest && /^\s*test\(/m.test(src) && !/require\(['"]expect['"]\)/.test(src)) return 'jest';
  if (hasDescribe) return 'mocha';
  return 'script';
}

const DEFAULT_CMDS = {
  // --test-force-exit: tests pass but leftover timers kept files alive until the runner timeout.
  nodetest: [process.execPath, '--test', '--test-force-exit'],
  jest: ['npx', 'jest', '--runTestsByPath'],
  mocha: ['npx', 'mocha', '--timeout', '30000'],
  script: [process.execPath],
};

function commandFor(style) {
  const override = process.env[`MIDAS_TEST_CMD_${style.toUpperCase()}`];
  return override ? override.split(' ').filter(Boolean) : DEFAULT_CMDS[style];
}

function main() {
  const args = process.argv.slice(2);
  let jsonOut = null;
  const filters = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json') jsonOut = args[++i];
    else filters.push(args[i]);
  }

  let files = listTestFiles(TEST_DIR);
  if (filters.length) files = files.filter(f => filters.some(p => f.includes(p)));

  const results = [];
  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const style = styleOf(fs.readFileSync(file, 'utf8'));
    const [cmd, ...cmdArgs] = commandFor(style);
    const started = Date.now();
    const r = spawnSync(cmd, [...cmdArgs, file], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: TIMEOUT_MS,
      env: { ...process.env, MIDAS_NO_TRADE: 'true', NODE_ENV: 'test' },
    });
    const ms = Date.now() - started;
    const timedOut = r.error && r.error.code === 'ETIMEDOUT';
    const passed = r.status === 0 && !timedOut;
    const output = `${r.stdout || ''}${r.stderr || ''}`;
    results.push({ file: rel, style, passed, status: r.status, timedOut, ms, tail: passed ? '' : output.split('\n').slice(-25).join('\n') });
    console.log(`${passed ? 'PASS' : 'FAIL'}  ${rel}  (${style}, ${ms} ms${timedOut ? ', timed out' : ''})`);
  }

  const failed = results.filter(r => !r.passed);
  console.log('\n' + '='.repeat(70));
  console.log(`Files: ${results.length}  passed: ${results.length - failed.length}  failed: ${failed.length}`);
  for (const f of failed) {
    console.log(`\n--- FAIL ${f.file}\n${f.tail}`);
  }
  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(results, null, 2));
  process.exit(failed.length ? 1 : 0);
}

main();
