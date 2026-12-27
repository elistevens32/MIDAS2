'use strict';

/**
 * Power monitor: is this machine running on battery?
 *
 * A Mac on battery goes to sleep and takes MIDAS with it (2026-12-23). Reads
 * `pmset -g batt` on macOS and /sys/class/power_supply on Linux, once a
 * minute. Read-only. A machine without a battery (a server) reports source
 * 'none' and the monitor stops checking.
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const resourceRegistry = require('./resource-registry');

const TIMER = 'power-monitor';
const DEFAULT_INTERVAL_MS = 60000;

let running = false;
let current = null; // { source: 'ac'|'battery'|'none'|'unknown', percent }
let onReading = null;
let reader = readPower;

/** Parse `pmset -g batt` output. */
function parsePmset(text) {
  const s = String(text || '');
  const from = /drawing from '([^']+)'/i.exec(s);
  const pct = /(\d{1,3})%/.exec(s);
  const percent = pct ? Number(pct[1]) : null;
  if (!from) return { source: 'unknown', percent };
  if (/battery/i.test(from[1])) return { source: 'battery', percent };
  // Desktop Macs draw from AC and list no battery at all.
  return { source: percent === null ? 'none' : 'ac', percent };
}

/** Read a Linux power_supply directory. */
function readSysfs(dir = '/sys/class/power_supply') {
  const read = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch (e) { return null; } };
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch (e) { return { source: 'none', percent: null }; }
  const batteries = entries.filter(e => read(path.join(dir, e, 'type')) === 'Battery' && read(path.join(dir, e, 'scope')) !== 'Device');
  if (batteries.length === 0) return { source: 'none', percent: null };
  const pct = Number(read(path.join(dir, batteries[0], 'capacity')));
  const percent = Number.isFinite(pct) ? pct : null;
  const discharging = batteries.some(b => read(path.join(dir, b, 'status')) === 'Discharging');
  return { source: discharging ? 'battery' : 'ac', percent };
}

function readPower() {
  if (process.platform === 'linux') return Promise.resolve(readSysfs());
  if (process.platform !== 'darwin') return Promise.resolve({ source: 'none', percent: null });
  return new Promise((resolve) => {
    execFile('/usr/bin/pmset', ['-g', 'batt'], { timeout: 5000 }, (err, stdout) => {
      resolve(err ? { source: 'unknown', percent: null } : parsePmset(stdout));
    });
  });
}

/** Read once and pass the reading to onReading(next, previous). */
async function check() {
  const next = await reader();
  // A failed read says nothing about the power source: keep the last answer.
  if (next.source === 'unknown') return current;
  const previous = current;
  current = next;
  if (next.source === 'none') stop();
  if (onReading) {
    try { onReading(next, previous); } catch (err) { console.error(`[PowerMonitor] listener failed: ${err.message}`); }
  }
  return next;
}

function start(options = {}) {
  if (running) return;
  running = true;
  onReading = options.onReading || null;
  if (options.reader) reader = options.reader;
  const tick = () => { check().catch(err => console.error(`[PowerMonitor] ${err.message}`)); };
  resourceRegistry.registerInterval(TIMER, tick, options.intervalMs || DEFAULT_INTERVAL_MS);
  tick();
}

function stop() {
  if (!running) return;
  running = false;
  resourceRegistry.clearInterval(TIMER);
}

function getStatus() {
  return { running, source: current ? current.source : 'unknown', percent: current ? current.percent : null };
}

function _reset() {
  stop();
  current = null;
  onReading = null;
  reader = readPower;
}

module.exports = { start, stop, check, getStatus, parsePmset, readSysfs, _reset };
