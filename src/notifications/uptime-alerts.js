'use strict';

/**
 * Uptime alerts: tell Eli when MIDAS stopped running (Mac asleep, process
 * frozen) or is about to (Mac on battery). Fed by core/wake-monitor and
 * core/power-monitor.
 *
 * A gap or a battery matters when the market is open or about to open, or when
 * a position is open. Then the alert is an 'error', which goes out during
 * quiet hours too. Otherwise a gap is only written to the event log: a Mac
 * that sleeps on Sunday night is not news.
 *
 *   uptime.sleep / uptime.freeze   after MIDAS wakes; at most one per 15 min,
 *                                  with the count and total since the last one
 *   uptime.battery                 on battery while it matters; every hour
 *   uptime.battery.low             20% or less on battery (critical, once)
 *   uptime.power                   back on power, if a battery alert went out
 */

const clock = require('../core/clock');
const wakeMonitor = require('../core/wake-monitor');
const powerMonitor = require('../core/power-monitor');

const MIN = 60000;
const GAP_ALERT_EVERY_MS = 15 * MIN;
const BATTERY_REPEAT_MS = 60 * MIN;
const LOW_BATTERY_PERCENT = 20;

let unsubscribe = null;
let deps = null;
let gapTotals = null; // gaps since the last gap alert
let lastGapAlertAt = null;
let batteryAlertAt = null;
let lowAlerted = false;

function defaults() {
  return {
    alert: (key, text, severity) => require('./index').alert(key, text, severity),
    marketPhase: (ts) => require('./alert-policy').marketPhase(ts),
    hasOpenPositions: () => {
      try { return require('../positions/tracker').getAllPositions().length > 0; } catch (e) { return false; }
    },
    logEvent: (type, detail) => {
      try { require('../core/event-log').logEvent(type, 'notifications/uptime-alerts', detail); } catch (e) { /* no database */ }
    },
    resetConnections: () => require('./telegram').resetConnections()
  };
}

function fmt(ms) {
  if (ms < MIN) return `${Math.round(ms / 1000)} s`;
  const m = Math.round(ms / MIN);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

function time(ts) {
  return new Date(ts).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
}

function tradingTime(ts) {
  const { PHASE } = require('./alert-policy');
  const p = deps.marketPhase(ts);
  return p === PHASE.REGULAR || p === PHASE.PREMARKET || p === PHASE.RAMP;
}

/** Did [from, to] touch trading time? Sampled, so a long sleep over the open counts. */
function overlapsTrading(from, to) {
  const step = Math.max(5 * MIN, (to - from) / 200);
  for (let t = from; t < to; t += step) if (tradingTime(t)) return true;
  return tradingTime(to);
}

function onGap(gap) {
  // Sockets opened before the gap are dead; do not wait for them to time out.
  deps.resetConnections();
  const positions = deps.hasOpenPositions();
  const matters = positions || overlapsTrading(gap.startedAt, gap.endedAt);
  deps.logEvent('process_gap', { ...gap, matters, openPositions: positions });
  console.warn(`[Uptime] MIDAS did not run for ${fmt(gap.gapMs)} (${gap.kind}), until ${time(gap.endedAt)}`);
  if (!matters) return;

  if (!gapTotals) gapTotals = { count: 0, ms: 0, sleeps: 0 };
  gapTotals.count++;
  gapTotals.ms += gap.gapMs;
  if (gap.kind === 'sleep') gapTotals.sleeps++;
  if (lastGapAlertAt !== null && gap.endedAt - lastGapAlertAt < GAP_ALERT_EVERY_MS) return;

  const { count, ms } = gapTotals;
  gapTotals = null;
  lastGapAlertAt = gap.endedAt;
  const asleep = gap.kind === 'sleep';
  const lines = [
    asleep
      ? `The computer slept for ${fmt(gap.gapMs)}, so MIDAS stopped (${time(gap.startedAt)} to ${time(gap.endedAt)}).`
      : `MIDAS froze for ${fmt(gap.gapMs)} (${time(gap.startedAt)} to ${time(gap.endedAt)}).`
  ];
  if (count > 1) lines.push(`${count} gaps since the last alert, ${fmt(ms)} in all.`);
  if (positions) lines.push('A position is open. Its stop and target rest at IBKR and stay active during a gap.');
  lines.push(asleep ? 'Plug the computer in and turn off sleep.' : 'It is running again. If this repeats, check CPU and disk load.');
  deps.alert(asleep ? 'uptime.sleep' : 'uptime.freeze', lines.join(' '), 'error');
}

/** Called on every power reading. */
function onPower(now) {
  const ts = clock.now();
  if (now.source !== 'battery') {
    if (batteryAlertAt !== null || lowAlerted) deps.alert('uptime.power', 'The computer is back on power.', 'info');
    batteryAlertAt = null;
    lowAlerted = false;
    return;
  }
  const pct = now.percent === null ? '' : ` at ${now.percent}%`;
  const matters = tradingTime(ts) || deps.hasOpenPositions();
  if (now.percent !== null && now.percent <= LOW_BATTERY_PERCENT && matters && !lowAlerted) {
    lowAlerted = true;
    batteryAlertAt = ts;
    deps.alert('uptime.battery.low', `The computer is on battery${pct} and MIDAS stops when it runs out. Plug it in.`, 'critical');
    return;
  }
  if (matters && (batteryAlertAt === null || ts - batteryAlertAt >= BATTERY_REPEAT_MS)) {
    batteryAlertAt = ts;
    deps.alert('uptime.battery', `The computer is on battery${pct}. It may go to sleep and stop MIDAS. Plug it in.`, 'error');
  }
}

function start(options = {}) {
  if (unsubscribe) return;
  deps = { ...defaults(), ...options };
  wakeMonitor.start(options.wake || {});
  unsubscribe = wakeMonitor.onGap(onGap);
  powerMonitor.start({ ...(options.power || {}), onReading: onPower });
}

function stop() {
  if (!unsubscribe) return;
  unsubscribe();
  unsubscribe = null;
  wakeMonitor.stop();
  powerMonitor.stop();
}

/** Lines for Telegram /status. */
function statusLines() {
  const lines = [];
  const p = powerMonitor.getStatus();
  if (p.source === 'battery') lines.push(`Power: battery${p.percent === null ? '' : ` ${p.percent}%`}`);
  const gap = wakeMonitor.getStatus().lastGap;
  if (gap) lines.push(`Last gap: ${gap.kind} ${fmt(gap.gapMs)}, ended ${time(gap.endedAt)}`);
  return lines;
}

function _reset() {
  stop();
  deps = null;
  gapTotals = null;
  lastGapAlertAt = null;
  batteryAlertAt = null;
  lowAlerted = false;
}

module.exports = { start, stop, statusLines, onGap, onPower, _reset };
