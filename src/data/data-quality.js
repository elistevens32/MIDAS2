'use strict';

/**
 * Data quality hookup (Hookup Plan V2, phase H5).
 *
 * The one place where the data-quality modules (staleness, gap-detector,
 * backfill, adjustment-detector, retention) meet the running app. Scheduler
 * handlers and startup call in here; nothing else calls those modules.
 *
 * Goal: strategies never act on stale, missing or adjusted bars.
 *
 * Switches (config/system.yaml, ground rule 3 of the plan):
 *
 *   hookup:
 *     h5: true              # all of H5
 *     h5_staleness: true    # optional, finer: one step only
 *
 * A step runs only if both `h5` and `h5_<step>` are true (missing = true).
 * With a step switched off, its scheduler task falls back to the pre-H5
 * behaviour, so the two never both run.
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const clock = require('../core/clock');
const eventLog = require('../core/event-log');
const db = require('../core/db');
const staleness = require('./staleness');
const barEvents = require('./bar-events');
const barStore = require('./bar-store');
const aggregator = require('./aggregator');
const gapDetector = require('./gap-detector');
const backfill = require('./backfill');
const adjustmentDetector = require('./adjustment-detector');
const retention = require('./retention');
const deferredTasks = require('../scheduler/deferred-tasks');

// Default symbol for market-hours questions (the scheduler uses the same one)
const DEFAULT_CALENDAR_SYMBOL = 'SPY';

// Do not judge freshness in the first minutes of a session: subscriptions
// are still starting.
const OPEN_GRACE_MS = 3 * 60 * 1000;

const MIN_MS = 60 * 1000;

// Gap repair: how many recent regular sessions to check, and the largest
// gap repaired automatically (a full regular session is 390 one-minute bars).
const GAP_REPAIR_SESSIONS = 2;
const MAX_AUTO_REPAIR_BARS = 400;

// IBKR historical requests made here use their own reqId range so they never
// meet subscription-manager (1..), snapshot quotes (1000..), realtime bars
// (2000..), account summary (9000..) or order ids.
const HISTORICAL_REQ_ID_BASE = 900000000;
const HISTORICAL_TIMEOUT_MS = 60 * 1000;
// IBKR: 1-minute bars, at most one day per request
const MAX_REQUEST_SECONDS = 86400;

// ═══════════════════════════════════════════════════════════════════════════
// SWITCHES (core/hookup: flat keys h5, h5_staleness, ... in config/system.yaml)
// ═══════════════════════════════════════════════════════════════════════════

const STEPS = ['staleness', 'gaps', 'adjustments', 'retention', 'contracts', 'calendar', 'deferred'];

function switchValue(key) {
  return require('../core/hookup').isEnabled(key);
}

/**
 * @param {string} [step] - one of STEPS; omit for the whole phase
 * @returns {boolean}
 */
function isEnabled(step) {
  if (!switchValue('h5')) return false;
  if (!step) return true;
  if (!STEPS.includes(step)) throw new Error(`Unknown H5 step: ${step}`);
  return switchValue(`h5_${step}`);
}

// ═══════════════════════════════════════════════════════════════════════════
// CAUSES AND ALERTS - one adapter each
// Causes: through the trading-mode policy (H1.5); config/trading-mode-policy.yaml
// decides alert or reduce_only per detector, the registry decides scope.
// Alerts: event log + console today. After H4 merges, route to
// notifications/index.
// ═══════════════════════════════════════════════════════════════════════════

// Feed death is the policy's stale_market_data detector. Raised with its own
// resource so clearing it never clears a stale_market_data raised elsewhere
// (the H1 watchdog).
const FEED_CAUSE = 'stale_market_data';
const FEED_RESOURCE = 'bar-feed';

const adapters = {
  raiseCause: defaultRaiseCause,
  clearCause: defaultClearCause,
  sendAlert: defaultSendAlert,
  getIbkr: defaultGetIbkr,
  sleep: defaultSleep
};

/**
 * A ready IBKR connection: { accountId, ib } or null. Only enabled accounts
 * have supervisors, and only paper accounts can be enabled.
 */
function defaultGetIbkr() {
  let adapterRegistry;
  try {
    adapterRegistry = require('../broker/adapter-registry');
  } catch (err) {
    return null;
  }
  for (const [accountId, supervisor] of adapterRegistry.getAllSupervisors()) {
    try {
      const ib = supervisor.isReady() ? supervisor.getApi() : null;
      if (ib) return { accountId, ib };
    } catch (err) { /* not ready */ }
  }
  return null;
}

function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function defaultRaiseCause(causeKey, { resource = null, detail = null } = {}) {
  const policy = require('../safety/trading-mode-policy');
  return policy.applyPolicy({ detectorId: causeKey, detail, resource, sourceModule: 'data-quality' });
}

function defaultClearCause(causeKey, { resource = null, reason }) {
  const enforcer = require('../triage/enforcer');
  return enforcer.clearModeCause(causeKey, { resource, clearedBy: 'system:data-quality', reason });
}

function defaultSendAlert({ severity, alertKey, message }) {
  const line = String(message || '').split('\n')[0];
  (severity === 'info' ? console.log : console.warn)(`[DataQuality] ${severity.toUpperCase()} ${alertKey}: ${line}`);
  eventLog.logEvent('data_quality_alert', 'data-quality', { severity, alertKey, message });
}

function raiseCause(causeKey, opts) {
  try {
    return adapters.raiseCause(causeKey, opts);
  } catch (err) {
    console.error(`[DataQuality] could not raise ${causeKey}: ${err.message}`);
    return { wasRaised: false, error: err.message };
  }
}

function clearCause(causeKey, opts) {
  try {
    return adapters.clearCause(causeKey, opts);
  } catch (err) {
    console.error(`[DataQuality] could not clear ${causeKey}: ${err.message}`);
    return { wasCleared: false, error: err.message };
  }
}

function sendAlert(alert) {
  try {
    adapters.sendAlert(alert);
  } catch (err) {
    console.error(`[DataQuality] alert failed (${alert.alertKey}): ${err.message}`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// WIRING
// ═══════════════════════════════════════════════════════════════════════════

let wired = false;

function onBar(bar) {
  if (!bar || !bar.symbol) return;
  staleness.recordBarReceived(bar.symbol, bar.openTime);
}

/**
 * Connect the data-quality modules to the running app. Idempotent.
 * Called by start-scheduler; scheduler handlers call it lazily too.
 *
 * @param {Object} [options] - test injection: raiseCause, clearCause, sendAlert
 */
function wire(options = {}) {
  for (const key of Object.keys(adapters)) {
    if (typeof options[key] === 'function') adapters[key] = options[key];
  }
  if (wired) return { wired: true, already: true };
  if (!isEnabled()) {
    console.log('[DataQuality] H5 hookup switched off (hookup.h5: false)');
    return { wired: false, reason: 'switched_off' };
  }

  if (isEnabled('staleness')) {
    staleness.init({
      raiseCause: ({ causeId, detail }) => (causeId === 'feed_death'
        ? raiseCause(FEED_CAUSE, { resource: FEED_RESOURCE, detail })
        : raiseCause(causeId, { detail })),
      sendAlert
    });
    barEvents.onBar(onBar);
  }

  if (isEnabled('gaps')) {
    gapDetector.init({ maxGapBars: MAX_AUTO_REPAIR_BARS, sendAlert });
    backfill.init({
      raiseCause: ({ causeId, detail }) => raiseCause(causeId, { detail }),
      sendAlert
    });
  }

  if (isEnabled('adjustments')) {
    adjustmentDetector.init({ sendAlert: dedupedAlert });
    require('./subscription-manager').setBackfillReviewer(reviewBackfillBar);
  }

  if (isEnabled('deferred')) {
    deferredTasks.registerHandler(DEFERRED_GAP_REPAIR, ({ payload }) =>
      repairGaps({ reason: 'retry', attempt: (payload && payload.attempt) || 1 }));
  }

  wired = true;
  console.log(`[DataQuality] wired: ${STEPS.filter(s => isEnabled(s)).join(', ')}`);

  // The recurring tasks (stale_data_check, preopen_check, contract_refresh,
  // calendar_fetch, bar_retention_cleanup) are loaded by scheduler/task-config
  // like every other task: config/scheduled-tasks.yaml `enabled` decides.
  if (options.startup) {
    // Local only (static file + stored IBKR hours): the Bell knows holidays
    // and half days from the first tick, not from Sunday's calendar_fetch
    if (isEnabled('calendar')) {
      fetchCalendars({ reason: 'startup' }).catch(err =>
        console.error(`[DataQuality] startup calendar load failed: ${err.message}`));
    }
    if (isEnabled('gaps') || isEnabled('contracts')) scheduleStartupRun();
  }

  return { wired: true };
}

/**
 * Once at startup, on the first ready connection: refresh contract details
 * that are missing or older than a day (H5.5), then repair gaps (H5.2).
 */
function scheduleStartupRun() {
  let started = false;
  const run = () => {
    if (started) return;
    started = true;
    (async () => {
      if (isEnabled('contracts') && contractsNeedRefresh()) {
        await refreshContracts({ reason: 'startup' });
      }
      if (isEnabled('gaps')) {
        backfill.recordRestart(); // restart-loop guard: N startups in M minutes escalate
        await repairGaps({ reason: 'startup' });
      }
    })().catch(err => console.error(`[DataQuality] startup run failed: ${err.message}`));
  };

  if (adapters.getIbkr()) {
    setImmediate(run);
    return;
  }
  try {
    const adapterRegistry = require('../broker/adapter-registry');
    for (const supervisor of adapterRegistry.getAllSupervisors().values()) {
      supervisor.once('ready', () => setImmediate(run));
    }
  } catch (err) { /* no registry: the pre-open run repairs */ }
}

/**
 * Undo wire() and forget all state (tests).
 */
function reset() {
  barEvents.offBar(onBar);
  staleness.reset();
  wired = false;
  adapters.raiseCause = defaultRaiseCause;
  adapters.clearCause = defaultClearCause;
  adapters.sendAlert = defaultSendAlert;
  adapters.getIbkr = defaultGetIbkr;
  adapters.sleep = defaultSleep;
  haltCauses.clear();
  feedDeathActive = false;
  gapDetector.reset();
  backfill.reset();
  repairInProgress = null;
  require('./subscription-manager').setBackfillReviewer(null);
  adjustmentDetector.reset();
  adjustmentState.clear();
  alertSeen.clear();
  retention.reset();
}

function isWired() {
  return wired;
}

// ═══════════════════════════════════════════════════════════════════════════
// H5.1 STALENESS
// ═══════════════════════════════════════════════════════════════════════════

// Symbols for which this module raised symbol_halted
const haltCauses = new Set();
let feedDeathActive = false;

/**
 * Is the regular session open, and past the opening grace period?
 * Uses the Bell (session provider: contract hours, calendar, default).
 */
function marketState(timestamp, symbol = DEFAULT_CALENDAR_SYMBOL) {
  const bell = require('../scheduler/bell');
  if (!bell.hasProvider()) return { open: false, reason: 'no_session_provider' };
  const phase = bell.getPhase(symbol, timestamp);
  if (!phase.session || timestamp < phase.session.open || timestamp >= phase.session.close) {
    return { open: false, reason: phase.reason || phase.phase };
  }
  if (timestamp - phase.session.open < OPEN_GRACE_MS) {
    return { open: false, reason: 'opening_grace' };
  }
  return { open: true, session: phase.session };
}

/**
 * The stale_data_check task (every minute, 13-21 UTC weekdays).
 *
 * During the regular session:
 *   - every tracked symbol stale  -> feed death: stale_market_data (reduce_only) + alert
 *   - some symbols stale, feed alive -> those symbols halted: symbol_halted
 *     for each, the others keep trading
 *   - bars return -> causes this module raised are cleared
 *
 * @param {Object} context - { timestamp }
 * @returns {Object} what was decided
 */
function staleDataCheck(context = {}) {
  const timestamp = context.timestamp ?? clock.now();
  if (!wired) wire();

  const market = marketState(timestamp, context.symbol);
  if (!market.open) {
    return { checked: false, reason: market.reason };
  }

  const result = staleness.checkStaleness();
  const out = {
    checked: true,
    totalSymbols: result.totalSymbols,
    feedDead: result.isFeedDead,
    halted: [],
    resumed: [],
    feedRecovered: false
  };

  if (result.totalSymbols === 0) {
    out.reason = 'no_symbols_tracked';
    return out;
  }

  if (result.isFeedDead) {
    if (!feedDeathActive) {
      staleness.detectFeedDeath(); // raises stale_market_data (reduce_only) and alerts
      feedDeathActive = true;
      eventLog.logEvent('stale_data_detected', 'data-quality', {
        timestamp, kind: 'feed_death', symbols: result.staleSymbols.map(s => s.symbol)
      });
    }
    return out;
  }

  // Feed is alive
  if (feedDeathActive) {
    clearCause(FEED_CAUSE, { resource: FEED_RESOURCE, reason: 'bars arriving again' });
    feedDeathActive = false;
    out.feedRecovered = true;
    sendAlert({ severity: 'info', alertKey: 'staleness:feed_recovered', message: 'Market data feed recovered' });
  }

  for (const s of result.staleSymbols) {
    if (s.isHalted) continue;
    const seconds = Math.round(s.ageMs / 1000);
    staleness.markHalted(s.symbol, `no bars for ${seconds}s while other symbols update`);
    raiseCause('symbol_halted', { resource: s.symbol, detail: `${s.symbol}: no bars for ${seconds}s, feed alive` });
    haltCauses.add(s.symbol);
    out.halted.push(s.symbol);
  }

  for (const symbol of Array.from(haltCauses)) {
    const st = staleness.getSymbolStatus(symbol);
    if (st && !st.isHalted) {
      clearCause('symbol_halted', { resource: symbol, reason: 'bars arriving again' });
      haltCauses.delete(symbol);
      out.resumed.push(symbol);
    }
  }

  if (out.halted.length > 0) {
    eventLog.logEvent('stale_data_detected', 'data-quality', { timestamp, kind: 'symbol_halted', symbols: out.halted });
  }

  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// H5.2 GAPS AND BACKFILL
// ═══════════════════════════════════════════════════════════════════════════

let nextHistoricalReqId = HISTORICAL_REQ_ID_BASE;
let repairInProgress = null;

/** Daily bars carry a date (20261222) even when epoch seconds are asked for. */
function parseIbDate(value) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String(value).trim());
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null;
}

function toIbkrEndTime(timestamp) {
  const d = clock.toDate(timestamp);
  const p = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

/**
 * One reqHistoricalData (TRADES bars, all hours, no streaming), answered
 * through the event dispatcher. 1-minute bars unless timeframe, barSize and
 * duration (IBKR's strings, e.g. '5 mins', '1 W') say otherwise.
 *
 * @returns {Promise<Array<Object>>} bars in bar-store form (cents, UTC ms)
 */
function fetchBars({ accountId, ib, symbol, conId, endTime, durationSec, duration = null, timeframe = '1m', barSize = '1 min', timeoutMs = HISTORICAL_TIMEOUT_MS }) {
  const { dispatcher, EventType } = require('../broker/event-dispatcher');
  const { normalizeTimestamp } = require('./subscription-manager');
  const reqId = nextHistoricalReqId++;
  const raw = [];

  return new Promise((resolve, reject) => {
    let timer = null;
    const done = (err) => {
      clearTimeout(timer);
      dispatcher.off(accountId, EventType.HISTORICAL_DATA, onData);
      dispatcher.off(accountId, EventType.HISTORICAL_DATA_END, onEnd);
      dispatcher.off(accountId, EventType.ERROR, onError);
      if (err) return reject(err);
      const bars = [];
      for (const b of raw) {
        const openTime = timeframe === '1d' ? parseIbDate(b.time) : normalizeTimestamp(b.time);
        // IBKR ends a historical answer with a pseudo-bar ("finished-...")
        if (openTime === null || !(b.open > 0)) continue;
        bars.push({
          symbol,
          conId,
          timeframe,
          openTime,
          open: Math.round(b.open * 100),
          high: Math.round(b.high * 100),
          low: Math.round(b.low * 100),
          close: Math.round(b.close * 100),
          volume: b.volume,
          vwap: b.wap ? Math.round(b.wap * 100) : null,
          barCount: b.count || null,
          source: 'backfill'
        });
      }
      resolve(bars);
    };
    function onData(e) { if (e.reqId === reqId) raw.push(e.bar); }
    function onEnd(e) { if (e.reqId === reqId) done(null); }
    function onError(e) {
      if (e.reqId !== reqId) return;
      // 162 "HMDS query returned no data": an honest empty answer
      const message = e.error && e.error.message ? e.error.message : String(e.error || '');
      if (Number(e.code) === 162 && /no data/i.test(message)) return done(null);
      done(new Error(`IBKR ${e.code}: ${message}`));
    }

    dispatcher.on(accountId, EventType.HISTORICAL_DATA, onData);
    dispatcher.on(accountId, EventType.HISTORICAL_DATA_END, onEnd);
    dispatcher.on(accountId, EventType.ERROR, onError);
    timer = setTimeout(() => {
      try { ib.cancelHistoricalData(reqId); } catch (e) { /* ignore */ }
      done(new Error(`historical data for ${symbol} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    try {
      ib.reqHistoricalData(
        reqId,
        { conId, symbol, secType: 'STK', exchange: 'SMART', currency: 'USD' },
        toIbkrEndTime(endTime),
        duration || `${durationSec} S`,
        barSize,
        'TRADES',
        0,      // all hours (same as the subscriptions)
        2,      // epoch seconds
        false   // no streaming
      );
    } catch (err) {
      done(err);
    }
  });
}

/**
 * The regular sessions to check: the most recent `count` sessions that have
 * started, each as [open, min(close, now - 2 min)) aligned to the minute.
 */
function recentSessionWindows(timestamp, count = GAP_REPAIR_SESSIONS, symbol = DEFAULT_CALENDAR_SYMBOL) {
  const bell = require('../scheduler/bell');
  if (!bell.hasProvider()) return [];
  const windows = [];
  const lastClosedMinute = Math.floor((timestamp - 2 * MIN_MS) / MIN_MS) * MIN_MS;
  for (let day = 0; day < 10 && windows.length < count; day++) {
    const session = bell.getSession(symbol, timestamp - day * 24 * 60 * MIN_MS);
    if (!session || session.isHoliday || !session.open || !session.close) continue;
    if (session.open > lastClosedMinute) continue;
    const end = Math.min(session.close, lastClosedMinute + MIN_MS);
    windows.push({ start: session.open, end, isHalfDay: !!session.isHalfDay });
  }
  return windows;
}

/**
 * Missing 1-minute bars in [start, end): interior gaps from the gap detector,
 * plus missing bars at the start and end of the window.
 */
function findGaps(symbol, window) {
  const lastOpen = window.end - MIN_MS;
  const rows = db.query(
    "SELECT MIN(open_time) AS first, MAX(open_time) AS last FROM bars WHERE symbol = ? AND timeframe = '1m' AND open_time >= ? AND open_time <= ?",
    [symbol, window.start, lastOpen]
  );
  const first = rows[0] && rows[0].first;
  const last = rows[0] && rows[0].last;

  if (first === null || first === undefined) {
    return [{ startTime: window.start, endTime: lastOpen, missingBars: (lastOpen - window.start) / MIN_MS + 1, edge: 'all' }];
  }

  const gaps = [];
  if (first > window.start) {
    gaps.push({ startTime: window.start, endTime: first - MIN_MS, missingBars: (first - window.start) / MIN_MS, edge: 'leading' });
  }
  const interior = gapDetector.detectRepairableGaps({ symbol, timeframe: '1m', startTime: first, endTime: last });
  for (const g of interior.repairableGaps) gaps.push(g);
  for (const g of interior.largeGaps) gaps.push({ ...g, large: true });
  if (last < lastOpen) {
    gaps.push({ startTime: last + MIN_MS, endTime: lastOpen, missingBars: (lastOpen - last) / MIN_MS, edge: 'trailing' });
  }
  return gaps;
}

/** Wait until backfill's pacing allows one more request, then count it. */
async function pacedRequest(symbol, conId, fn) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const r = await backfill.executeBackfill({ symbol, conId, subscribeCallback: fn, countRestart: false });
    if (r.success) return r;
    if (r.reason === 'rate_limit' || r.reason === 'min_interval') {
      await adapters.sleep(Math.max(r.waitMs, 100));
      continue;
    }
    return r;
  }
  return { success: false, reason: 'pacing_exhausted' };
}

/**
 * Rebuild the higher timeframes that cover [startTime, endTime].
 */
function reaggregate(symbol, conId, startTime, endTime) {
  for (const timeframe of Object.keys(aggregator.AGGREGATION_TARGETS)) {
    const tfMs = barStore.getTimeframeMs(timeframe);
    let t = aggregator.getAnchoredOpenTime(startTime, timeframe);
    for (; t <= endTime; t += tfMs) {
      aggregator.aggregateAndStore({ symbol, conId, targetTimeframe: timeframe, targetOpenTime: t });
    }
  }
}

/** Symbols whose 1-minute bars MIDAS keeps: the enabled watchlist. */
function trackedSymbols() {
  return db.query(
    'SELECT DISTINCT symbol, con_id AS conId FROM watchlist WHERE enabled = 1 AND con_id IS NOT NULL ORDER BY symbol'
  );
}

/**
 * Find and repair missing 1-minute bars in the recent regular sessions.
 *
 * While a symbol has a gap, market_data_gap is raised for it (reduce_only):
 * its bars are not used until repaired. Cleared when IBKR has answered for
 * every gap (IBKR may legitimately have no bar for a minute without trades).
 *
 * @param {Object} [options]
 * @param {number} [options.timestamp]
 * @param {string} [options.reason] - startup | preopen | manual
 * @param {Array<{symbol, conId}>} [options.symbols] - default: watchlist
 * @returns {Promise<Object>} summary per symbol
 */
async function repairGaps(options = {}) {
  if (repairInProgress) return repairInProgress;
  repairInProgress = doRepairGaps(options).finally(() => { repairInProgress = null; });
  return repairInProgress;
}

async function doRepairGaps({ timestamp, reason = 'manual', symbols, attempt = 0 } = {}) {
  const now = timestamp ?? clock.now();
  if (!wired) wire();
  if (!isEnabled('gaps')) return { ran: false, reason: 'switched_off' };

  const restartGuard = backfill.getRestartGuardStatus();
  if (restartGuard.wouldEscalate) {
    // Skipped, not dropped: look again when the restarts are behind us
    return { ran: false, reason: 'restart_loop', retry: scheduleGapRetry(attempt, GAP_RETRY_SLOW_MS) };
  }

  const windows = recentSessionWindows(now);
  const targets = symbols || trackedSymbols();
  const summary = { ran: true, reason, windows: windows.length, symbols: {} };

  // Find all gaps first, so every affected symbol is blocked before any repair
  const plan = [];
  for (const t of targets) {
    const gaps = [];
    for (const w of windows) gaps.push(...findGaps(t.symbol, w));
    plan.push({ ...t, gaps });
    summary.symbols[t.symbol] = { gaps: gaps.length, missingBars: gaps.reduce((n, g) => n + g.missingBars, 0), fetched: 0, stored: 0, unresolved: 0 };
    if (gaps.length > 0) {
      raiseCause('market_data_gap', {
        resource: t.symbol,
        detail: `${t.symbol}: ${summary.symbols[t.symbol].missingBars} one-minute bars missing in the last ${windows.length} session(s)`
      });
    }
  }

  const needsRepair = plan.some(p => p.gaps.length > 0);
  const conn = needsRepair ? adapters.getIbkr() : null;

  for (const p of plan) {
    const s = summary.symbols[p.symbol];
    if (p.gaps.length === 0) {
      clearCause('market_data_gap', { resource: p.symbol, reason: 'no missing bars' });
      continue;
    }
    if (!conn) {
      s.unresolved = p.gaps.length;
      s.error = 'no IBKR connection';
      continue;
    }

    for (const gap of p.gaps) {
      const endTime = gap.endTime + MIN_MS;
      const durationSec = Math.min(MAX_REQUEST_SECONDS, Math.max(300, (endTime - gap.startTime) / 1000));
      let bars = null;
      const r = await pacedRequest(p.symbol, p.conId, async () => {
        bars = await fetchBars({ accountId: conn.accountId, ib: conn.ib, symbol: p.symbol, conId: p.conId, endTime, durationSec: Math.ceil(durationSec) });
      });
      if (!r.success || !bars) {
        s.unresolved++;
        s.error = r.error || r.reason;
        continue;
      }
      s.fetched += bars.length;
      s.stored += storeRepairBars(p.symbol, bars, gap);
      reaggregate(p.symbol, p.conId, gap.startTime, gap.endTime);
    }

    if (s.unresolved === 0) {
      clearCause('market_data_gap', { resource: p.symbol, reason: `gaps repaired (${s.stored} bars stored)` });
    } else if (gapAlertDue(attempt)) {
      sendAlert({
        severity: 'error',
        alertKey: `gap:unrepaired:${p.symbol}`,
        message: `MISSING BARS NOT REPAIRED: ${p.symbol}\n\n${s.unresolved} gap(s) could not be fetched from IBKR (${s.error}).\n${p.symbol} stays in reduce_only (market_data_gap) until repaired. MIDAS keeps trying.`
      });
    }
  }

  const unresolved = Object.values(summary.symbols).some(x => x.unresolved > 0);
  if (unresolved) summary.retry = scheduleGapRetry(attempt + 1);

  eventLog.logEvent('bar_gap_repair', 'data-quality', { timestamp: now, ...summary });
  if (needsRepair) {
    console.log(`[DataQuality] gap repair (${reason}): ${Object.entries(summary.symbols).map(([k, v]) => `${k} ${v.missingBars} missing, ${v.stored} stored, ${v.unresolved} unresolved`).join('; ')}`);
  }
  return summary;
}

/**
 * Store re-fetched bars that fall inside the gap. Bars outside it are left
 * to H5.3 (comparison with what is stored).
 * @returns {number} bars stored
 */
function storeRepairBars(symbol, bars, gap) {
  let stored = 0;
  const overlap = [];
  for (const bar of bars) {
    if (bar.openTime < gap.startTime || bar.openTime > gap.endTime) {
      overlap.push(bar);
      continue;
    }
    barStore.storeBar(bar);
    stored++;
  }
  // H5.3: bars around the gap were stored before; compare, do not overwrite
  if (overlap.length > 0 && isEnabled('adjustments')) checkRefetchedBars(symbol, overlap);
  return stored;
}

/**
 * The pre-open run (preopen_check task, 15 minutes before the open).
 */
async function repairGapsBeforeOpen(context = {}) {
  if (!isEnabled('gaps')) return { ran: false, reason: 'switched_off' };
  return repairGaps({ timestamp: context.timestamp, reason: 'preopen' });
}

// ═══════════════════════════════════════════════════════════════════════════
// H5.3 ADJUSTMENTS
// Every re-fetched bar that already exists in the store (subscription
// backfill after a (re)connect, bars around a repaired gap) is compared with
// the stored one before it may replace it.
// ═══════════════════════════════════════════════════════════════════════════

const ALERT_REPEAT_MS = 60 * MIN_MS;
const alertSeen = new Map();          // alertKey (without bar time) -> last sent
const adjustmentState = new Map();    // symbol -> { diverged, corrected }

/** The detector alerts once per bar; send one per symbol and kind per hour. */
function dedupedAlert(alert) {
  const key = String(alert.alertKey).replace(/:\d{10,}$/, '');
  const now = clock.now();
  const last = alertSeen.get(key);
  if (last !== undefined && now - last < ALERT_REPEAT_MS) return;
  alertSeen.set(key, now);
  sendAlert({ ...alert, alertKey: key });
}

/**
 * Compare re-fetched 1-minute bars with the stored ones. Matching or new bars
 * are left to the caller; diverging bars are decided by adjustment-detector
 * (corrected if never evaluated, kept and alerted if already evaluated).
 *
 * A possible split -> adjustment_divergence; a correction of a bar a strategy
 * already used -> bar_correction. Either way the warm-up of the instances
 * trading the symbol is invalidated.
 *
 * @returns {Object} adjustment-detector checkBatch result
 */
function checkRefetchedBars(symbol, bars) {
  const r = adjustmentDetector.checkBatch({ symbol, timeframe: '1m', refetchedBars: bars });
  if (r.diverged === 0) return r;

  const state = adjustmentState.get(symbol) || { diverged: 0, corrected: 0 };
  adjustmentState.set(symbol, state);
  state.diverged += r.diverged;
  state.corrected += r.corrected;

  if (r.possibleSplit && !isCauseActive('adjustment_divergence', symbol)) {
    state.split = true;
    raiseCause('adjustment_divergence', {
      resource: symbol,
      detail: `${symbol}: re-fetched bars differ from stored ones by a split-like factor (${r.suspectedRatio || 'unknown'})`
    });
    invalidateSymbol(symbol, `possible split ${r.suspectedRatio || ''}`.trim());
  } else if (r.alertsRaised > 0 && !r.possibleSplit && !isCauseActive('bar_correction', symbol)) {
    state.postEval = true;
    raiseCause('bar_correction', {
      resource: symbol,
      detail: `${symbol}: a bar already used by a strategy was corrected by IBKR`
    });
    invalidateSymbol(symbol, 'bar corrected after evaluation');
  }
  return r;
}

function isCauseActive(causeKey, resource) {
  return !!db.queryOne(
    'SELECT 1 FROM mode_causes WHERE cause_key = ? AND resource = ? AND cleared_at IS NULL',
    [causeKey, resource]
  );
}

/** subscription-manager hook: true when the bar was dealt with here. */
function reviewBackfillBar(bar) {
  try {
    const r = checkRefetchedBars(bar.symbol, [bar]);
    return r.diverged > 0;
  } catch (err) {
    console.error(`[DataQuality] adjustment check failed for ${bar.symbol}: ${err.message}`);
    return false;
  }
}

/**
 * Stored history of a symbol is wrong: mark the instances trading it as not
 * warmed up, so indicator state built on the old bars is rebuilt. (bar-store's
 * ring buffer is a write-through copy of SQLite and already holds whatever
 * was corrected; dropping it would hide newer bars from later comparisons.)
 */
function invalidateSymbol(symbol, reason) {
  let instances = 0;
  try {
    instances = db.run(
      'UPDATE strategy_instances SET warmup_ready = 0 WHERE symbols LIKE ?',
      [`%"${symbol}"%`]
    ).changes || 0;
  } catch (err) { /* table missing in minimal setups */ }
  eventLog.logEvent('indicator_state_invalidated', 'data-quality', { symbol, reason, instances });
}

function getAdjustmentState(symbol) {
  return adjustmentState.get(symbol) || null;
}

// ═══════════════════════════════════════════════════════════════════════════
// H5.4 RETENTION
// The bar_retention_cleanup task purges through data/retention, which keeps
// every bar an instance still needs for its look-back and never deletes
// bars of symbols nothing uses any more (it reports them instead).
// ═══════════════════════════════════════════════════════════════════════════

// Bars the data-quality checks themselves need for watchlist symbols:
// two regular sessions of 1-minute bars, with margin.
const WATCHLIST_WARMUP_BARS = { '1m': 2 * 390 + 60, '5m': 200, '15m': 100, '30m': 50, '1h': 50, '1d': 30 };
const DEFAULT_INSTANCE_WARMUP_BARS = 500;

function parseJsonList(text) {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v : [];
  } catch (err) {
    return [];
  }
}

/**
 * Look-back requirements: each enabled instance's symbols and timeframes
 * (warm-up from params.warmupBars / params.lookbackBars, else 500 bars), and
 * the enabled watchlist on every stored timeframe.
 */
function retentionRequirements() {
  const requirements = [];
  const timeframes = Object.keys(barStore.TIMEFRAMES);

  for (const inst of db.query('SELECT id, symbols, timeframes, params FROM strategy_instances WHERE enabled = 1')) {
    let params = {};
    try { params = JSON.parse(inst.params || '{}') || {}; } catch (err) { /* keep default */ }
    const warmupBars = Number(params.warmupBars || params.lookbackBars) || DEFAULT_INSTANCE_WARMUP_BARS;
    for (const symbol of parseJsonList(inst.symbols)) {
      for (const timeframe of parseJsonList(inst.timeframes)) {
        if (!timeframes.includes(timeframe)) continue; // e.g. 5s realtime bars are not stored
        requirements.push({ instanceId: inst.id, symbol, timeframe, warmupBars });
      }
    }
  }

  for (const row of db.query('SELECT DISTINCT symbol FROM watchlist WHERE enabled = 1')) {
    for (const timeframe of timeframes) {
      requirements.push({ instanceId: 'watchlist', symbol: row.symbol, timeframe, warmupBars: WATCHLIST_WARMUP_BARS[timeframe] });
    }
  }
  return requirements;
}

/**
 * The bar_retention_cleanup task (weekly).
 *
 * @param {Object} context - { timestamp }
 * @returns {Object} retention.purgeAll() result
 */
function barRetention(context = {}) {
  if (!wired) wire();
  const timestamp = context.timestamp ?? clock.now();
  const requirements = retentionRequirements();
  retention.init({ instanceRequirements: requirements, sendAlert });

  const result = retention.purgeAll();

  const refused = [];
  const orphaned = new Set();
  for (const [timeframe, r] of Object.entries(result.timeframes)) {
    for (const x of r.symbolsRefused) refused.push(`${x.symbol} ${timeframe}`);
    for (const sym of r.symbolsNoLongerNeeded) orphaned.add(sym);
  }

  eventLog.logEvent('bar_retention_cleanup', 'scheduler', {
    timestamp,
    via: 'data/retention',
    retentionDays: retention.getStatus().retention,
    requirements: requirements.length,
    deletedCount: result.totalBarsDeleted,
    refused,
    orphaned: Array.from(orphaned)
  });
  console.log(`[CLEANUP] Retention: deleted ${result.totalBarsDeleted} bars; ${refused.length} refused (look-back); ${orphaned.size} orphaned symbol(s) kept`);
  return result;
}

// ═══════════════════════════════════════════════════════════════════════════
// H5.5 CONTRACT DETAILS
// contract_refresh (daily) asks IBKR for the contract details of every symbol
// MIDAS uses; broker/contract-details stores them through core/contract-ref.
// The regular-session hours (liquidHours) feed the session provider and so
// the Bell: half days and holidays come from IBKR.
// ═══════════════════════════════════════════════════════════════════════════

const CONTRACT_REQ_ID_BASE = 910000000;
const CONTRACT_TIMEOUT_MS = 20 * 1000;
const CONTRACT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
let nextContractReqId = CONTRACT_REQ_ID_BASE;

/** IBKR ContractDetails -> the flat shape contract-details expects. */
function flattenContractDetails(cd) {
  const c = (cd && cd.contract) || {};
  return {
    conId: c.conId,
    symbol: c.symbol,
    secType: c.secType,
    exchange: c.exchange,
    primaryExchange: c.primaryExch || c.primaryExchange,
    currency: c.currency,
    multiplier: c.multiplier,
    minTick: cd.minTick,
    tradingHours: cd.tradingHours,
    liquidHours: cd.liquidHours,
    timeZoneId: cd.timeZoneId
  };
}

/**
 * One reqContractDetails, answered through the event dispatcher.
 * @returns {Promise<Array<Object>>} IBKR ContractDetails objects
 */
function requestContractDetails({ accountId, ib, contract, timeoutMs = CONTRACT_TIMEOUT_MS }) {
  const { dispatcher, EventType } = require('../broker/event-dispatcher');
  const reqId = nextContractReqId++;
  const list = [];
  return new Promise((resolve, reject) => {
    let timer = null;
    const done = (err) => {
      clearTimeout(timer);
      dispatcher.off(accountId, EventType.CONTRACT_DETAILS, onDetails);
      dispatcher.off(accountId, EventType.CONTRACT_DETAILS_END, onEnd);
      dispatcher.off(accountId, EventType.ERROR, onError);
      return err ? reject(err) : resolve(list);
    };
    function onDetails(e) { if (e.reqId === reqId) list.push(e.contractDetails); }
    function onEnd(e) { if (e.reqId === reqId) done(null); }
    function onError(e) {
      if (e.reqId !== reqId) return;
      // 200 "No security definition has been found": an empty answer
      if (Number(e.code) === 200) return done(null);
      const message = e.error && e.error.message ? e.error.message : String(e.error || '');
      done(new Error(`IBKR ${e.code}: ${message}`));
    }
    dispatcher.on(accountId, EventType.CONTRACT_DETAILS, onDetails);
    dispatcher.on(accountId, EventType.CONTRACT_DETAILS_END, onEnd);
    dispatcher.on(accountId, EventType.ERROR, onError);
    timer = setTimeout(() => done(new Error(`contract details for ${contract.symbol} timed out after ${timeoutMs}ms`)), timeoutMs);
    try {
      ib.reqContractDetails(reqId, contract);
    } catch (err) {
      done(err);
    }
  });
}

/**
 * Symbols MIDAS uses: the enabled watchlist, enabled instances, open positions.
 * @returns {Array<{symbol, conId}>} conId when known
 */
function contractSymbols() {
  const bySymbol = new Map();
  const add = (symbol, conId) => {
    if (!symbol) return;
    const prev = bySymbol.get(symbol);
    bySymbol.set(symbol, { symbol, conId: (prev && prev.conId) || conId || null });
  };
  for (const r of db.query('SELECT symbol, con_id FROM watchlist WHERE enabled = 1')) add(r.symbol, r.con_id);
  for (const r of db.query('SELECT symbols FROM strategy_instances WHERE enabled = 1')) {
    for (const sym of parseJsonList(r.symbols)) add(sym, null);
  }
  for (const r of db.query('SELECT DISTINCT symbol, con_id FROM positions WHERE quantity != 0')) add(r.symbol, r.con_id);
  for (const entry of bySymbol.values()) {
    if (!entry.conId) {
      const row = db.queryOne('SELECT con_id FROM instruments WHERE symbol = ?', [entry.symbol]);
      if (row) entry.conId = row.con_id;
    }
  }
  return Array.from(bySymbol.values()).sort((a, b) => a.symbol.localeCompare(b.symbol));
}

/** True when a symbol in use has no stored hours or details older than a day. */
function contractsNeedRefresh(now = clock.now()) {
  for (const { symbol } of contractSymbols()) {
    const row = db.queryOne('SELECT trading_hours, last_updated FROM instruments WHERE symbol = ?', [symbol]);
    if (!row || !row.trading_hours || now - row.last_updated > CONTRACT_MAX_AGE_MS) return true;
  }
  return false;
}

/**
 * The contract_refresh task.
 *
 * @param {Object} [options] - { timestamp, reason, symbols }
 * @returns {Promise<Object>} { ran, results: { SYMBOL: {result, conId, error} } }
 */
async function refreshContracts({ timestamp, reason = 'scheduled', symbols } = {}) {
  if (!wired) wire();
  if (!isEnabled('contracts')) return { ran: false, reason: 'switched_off' };
  const now = timestamp ?? clock.now();
  const contractDetails = require('../broker/contract-details');
  const targets = symbols || contractSymbols();

  const conn = adapters.getIbkr();
  if (!conn) {
    eventLog.logEvent('contract_refresh', 'scheduler', { timestamp: now, reason, ran: false, error: 'no IBKR connection', symbolCount: targets.length });
    return { ran: false, reason: 'no_connection' };
  }

  const results = {};
  for (const t of targets) {
    const contract = { ...contractDetails.buildContractRequest({ symbol: t.symbol }) };
    if (t.conId) contract.conId = t.conId;
    try {
      const list = await requestContractDetails({ accountId: conn.accountId, ib: conn.ib, contract });
      const r = contractDetails.processContractDetails(t.symbol, list.map(flattenContractDetails));
      results[t.symbol] = { result: r.result, conId: r.conId || null, error: r.error || null };
    } catch (err) {
      const r = contractDetails.handleContractDetailsError(t.symbol, err);
      results[t.symbol] = { result: r.result, conId: null, error: r.error };
    }
  }

  // New hours: the session provider re-reads them, the Bell must too
  try {
    require('../scheduler/bell').clearCache();
  } catch (err) { /* Bell not loaded */ }

  const failed = Object.entries(results).filter(([, r]) => r.result !== 'success');
  if (failed.length > 0) {
    sendAlert({
      severity: 'warning',
      alertKey: 'contracts:refresh_failed',
      message: `CONTRACT REFRESH: ${failed.length} of ${targets.length} symbol(s) not refreshed\n\n${failed.map(([sym, r]) => `  ${sym}: ${r.result} ${r.error || ''}`).join('\n')}\n\nThe last stored details (and hours) stay in use.`
    });
  }

  eventLog.logEvent('contract_refresh', 'scheduler', { timestamp: now, reason, ran: true, symbolCount: targets.length, results });
  console.log(`[CONTRACT] Refreshed ${targets.length - failed.length}/${targets.length} symbol(s) (${reason})`);
  return { ran: true, results };
}

// ═══════════════════════════════════════════════════════════════════════════
// H5.6 CALENDAR
// calendar_fetch loads two sources into trading_calendar through
// scheduler/calendar-fetcher (validated before anything is stored):
//   nyse_static  config/market-calendar.yaml (holidays, early closes)
//   ibkr         the regular-session hours stored by contract refresh
// IBKR is stored last, so it wins; differences go to calendar_discrepancies.
// The session provider uses trading_calendar for dates IBKR hours do not
// cover (broker/ibkr-session-provider.js).
// ═══════════════════════════════════════════════════════════════════════════

const CALENDAR_EXCHANGE = 'NYSE';
const CALENDAR_FILE = path.join(__dirname, '..', '..', 'config', 'market-calendar.yaml');
const CALENDAR_SYMBOL = DEFAULT_CALENDAR_SYMBOL;

function isoDate(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v);
}

/** Entries from config/market-calendar.yaml, in calendar-fetcher form. */
function staticCalendarEntries(file = CALENDAR_FILE) {
  const doc = yaml.load(fs.readFileSync(file, 'utf8')) || {};
  const exchange = doc.exchange || CALENDAR_EXCHANGE;
  const open = (doc.regular && doc.regular.open) || '09:30';
  const entries = [];
  for (const d of doc.closed || []) {
    entries.push({ date: isoDate(d.date), exchange, status: 'closed' });
  }
  for (const d of doc.early_close || []) {
    entries.push({ date: isoDate(d.date), exchange, status: 'early_close', open_time: open, close_time: String(d.close) });
  }
  return entries;
}

/** Entries from the regular-session hours IBKR gave for the calendar symbol. */
function ibkrCalendarEntries(symbol = CALENDAR_SYMBOL) {
  const { parseTradingHours, regularHoursString } = require('../broker/ibkr-session-provider');
  const row = db.queryOne('SELECT trading_hours FROM instruments WHERE symbol = ?', [symbol]);
  const hours = row ? regularHoursString(row.trading_hours) : null;
  if (!hours) return [];
  const p = n => String(n).padStart(2, '0');
  const entries = [];
  for (const [date, day] of Object.entries(parseTradingHours(hours))) {
    if (day.closed) {
      entries.push({ date, exchange: CALENDAR_EXCHANGE, status: 'closed' });
      continue;
    }
    entries.push({
      date,
      exchange: CALENDAR_EXCHANGE,
      status: day.halfDay ? 'early_close' : 'open',
      open_time: `${p(day.openHour)}:${p(day.openMin)}`,
      close_time: `${p(day.closeHour)}:${p(day.closeMin)}`
    });
  }
  return entries;
}

function registerCalendarSources() {
  const calendarFetcher = require('../scheduler/calendar-fetcher');
  calendarFetcher.registerSource('nyse_static', { fetch: async () => staticCalendarEntries() });
  calendarFetcher.registerSource('ibkr', { fetch: async () => ibkrCalendarEntries() });
}

/**
 * Until 2026-12-29 IBKR's overnight hours were stored as the day's session
 * (such as 21:00-00:00). Dates IBKR no longer lists are never written again,
 * so remove those rows; the static calendar or the default hours take over.
 */
function removeOvernightRows() {
  const { changes } = db.run(
    `DELETE FROM trading_calendar
     WHERE exchange = ? AND source = 'ibkr' AND status != 'closed'
       AND (open_time >= '16:00' OR close_time <= '09:30' OR close_time <= open_time)`,
    [CALENDAR_EXCHANGE]
  );
  if (changes > 0) console.log(`[DataQuality] removed ${changes} calendar day(s) that held overnight hours`);
  return changes;
}

/** Static vs IBKR for the same date: record where they disagree. */
function recordCalendarDiscrepancies(staticEntries, ibkrEntries) {
  const calendarFetcher = require('../scheduler/calendar-fetcher');
  const byDate = new Map(staticEntries.map(e => [e.date, e]));
  let count = 0;
  for (const e of ibkrEntries) {
    const st = byDate.get(e.date) || { status: 'open', close_time: '16:00' };
    const ibkrClose = e.status === 'closed' ? null : e.close_time;
    const staticClose = st.status === 'closed' ? null : (st.close_time || '16:00');
    if (st.status === 'closed' && e.status === 'closed') continue;
    if (ibkrClose === staticClose && (st.status === 'closed') === (e.status === 'closed')) continue;
    calendarFetcher.recordDiscrepancy({
      date: e.date,
      instrument: CALENDAR_SYMBOL,
      ibkrValue: JSON.stringify({ status: e.status, close: ibkrClose }),
      otherValue: JSON.stringify({ status: st.status, close: staticClose }),
      otherSource: 'nyse_static',
      resolution: 'ibkr_wins'
    });
    count++;
  }
  return count;
}

/**
 * The calendar_fetch task (weekly), and once at startup.
 *
 * @returns {Promise<Object>} { ran, static, ibkr, discrepancies }
 */
async function fetchCalendars({ timestamp, reason = 'scheduled' } = {}) {
  if (!isEnabled('calendar')) return { ran: false, reason: 'switched_off' };
  const now = timestamp ?? clock.now();
  const calendarFetcher = require('../scheduler/calendar-fetcher');
  registerCalendarSources();

  const out = { ran: true, reason, removed: removeOvernightRows() };
  out.static = await calendarFetcher.fetchCalendar('nyse_static');

  const ibkrEntries = ibkrCalendarEntries();
  if (ibkrEntries.length > 0) {
    out.discrepancies = out.static.success ? recordCalendarDiscrepancies(staticCalendarEntries(), ibkrEntries) : 0;
    out.ibkr = await calendarFetcher.fetchCalendar('ibkr');
  } else {
    out.ibkr = { success: false, stored: 0, errors: ['no IBKR hours stored yet (contract refresh)'], skipped: true };
    out.discrepancies = 0;
  }

  try {
    require('../scheduler/bell').clearCache();
  } catch (err) { /* Bell not loaded */ }

  if (!out.static.success) {
    sendAlert({
      severity: 'error',
      alertKey: 'calendar:static_invalid',
      message: `MARKET CALENDAR NOT LOADED\n\nconfig/market-calendar.yaml failed validation:\n${out.static.errors.slice(0, 5).join('\n')}\n\nThe previous calendar stays in use.`
    });
  }

  eventLog.logEvent('calendar_fetch', 'scheduler', {
    timestamp: now,
    reason,
    static: { success: out.static.success, stored: out.static.stored },
    ibkr: { success: out.ibkr.success, stored: out.ibkr.stored, skipped: !!out.ibkr.skipped },
    discrepancies: out.discrepancies,
    removedOvernight: out.removed
  });
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// H5.7 DEFERRED TASKS
// One-shot tasks in the deferred_tasks table ("re-check this at 10:05") are
// run on every scheduler tick and survive a restart. Other phases register
// their own task types with scheduler/deferred-tasks.registerHandler().
// Data quality uses one: retry an unresolved gap repair in 5 minutes.
// ═══════════════════════════════════════════════════════════════════════════

const DEFERRED_GAP_REPAIR = 'data_quality.gap_repair';
const GAP_RETRY_DELAY_MS = 5 * MIN_MS;
const GAP_RETRY_SLOW_MS = 30 * MIN_MS;
const GAP_RETRY_FAST_ATTEMPTS = 12; // an hour of quick retries, then slow ones
const GAP_ALERTS_EVERY = 48;        // slow retries between reminders: a day

/**
 * Try again later, for as long as the gap is there: the symbol takes no new
 * entries until it is repaired, and nobody may be around to restart MIDAS.
 */
function scheduleGapRetry(attempt, delayMs = attempt > GAP_RETRY_FAST_ATTEMPTS ? GAP_RETRY_SLOW_MS : GAP_RETRY_DELAY_MS) {
  if (!isEnabled('deferred')) return null;
  // A retry that is due is the one running now: its row is consumed only when
  // it ends, so it must not count as the next one.
  const now = clock.now();
  const pending = deferredTasks.getAllPending().some(t => t.task_type === DEFERRED_GAP_REPAIR && t.run_after > now);
  if (pending) return { scheduled: false, reason: 'already_pending' };
  const id = deferredTasks.scheduleAfter(DEFERRED_GAP_REPAIR, { attempt }, delayMs);
  return { scheduled: true, id, attempt };
}

/** Alert on the first failure, when the quick retries end, then once a day. */
function gapAlertDue(attempt) {
  if (attempt < GAP_RETRY_FAST_ATTEMPTS) return attempt === 0;
  return (attempt - GAP_RETRY_FAST_ATTEMPTS) % GAP_ALERTS_EVERY === 0;
}

/**
 * Run the deferred tasks that are due. Called on every scheduler tick.
 * A task type nobody registered is logged and consumed (never retried).
 *
 * @param {number} [timestamp]
 * @returns {Promise<Array<Object>>} execution log entries
 */
async function processDeferred(timestamp) {
  if (!isEnabled('deferred')) return [];
  if (!wired) wire();
  try {
    const results = await deferredTasks.processPending(timestamp ?? clock.now());
    for (const r of results) {
      if (r.outcome !== 'success') {
        console.warn(`[DataQuality] deferred task ${r.taskId} (${r.taskType}): ${r.outcome} ${r.error || ''}`);
      }
      eventLog.logEvent('deferred_task_run', 'scheduler', {
        taskId: r.taskId, taskType: r.taskType, outcome: r.outcome, missedByMs: r.missedBy, error: r.error
      });
    }
    return results;
  } catch (err) {
    console.error(`[DataQuality] deferred tasks failed: ${err.message}`);
    return [];
  }
}

module.exports = {
  // switches
  isEnabled,
  STEPS,

  // lifecycle
  wire,
  reset,
  isWired,

  // H5.1
  staleDataCheck,
  marketState,

  // H5.2
  repairGaps,
  repairGapsBeforeOpen,
  fetchBars,
  pacedRequest,
  getIbkr: () => adapters.getIbkr(),
  findGaps,
  recentSessionWindows,
  toIbkrEndTime,

  // H5.3
  checkRefetchedBars,
  getAdjustmentState,

  // H5.4
  barRetention,
  retentionRequirements,

  // H5.5
  refreshContracts,
  contractSymbols,
  contractsNeedRefresh,
  flattenContractDetails,

  // H5.6
  fetchCalendars,
  staticCalendarEntries,
  ibkrCalendarEntries,
  CALENDAR_EXCHANGE,

  // H5.7
  processDeferred,
  DEFERRED_GAP_REPAIR,

  // constants
  OPEN_GRACE_MS
};
