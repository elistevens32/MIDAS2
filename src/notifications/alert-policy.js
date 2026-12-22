'use strict';

/**
 * Alert policy for the broker connection (Hookup Plan V2, H4.2; design from
 * to-do-plans/IBKR_CONNECT_PLAN.md phase 4).
 *
 * Alerting is separate from connecting: the connection supervisor reconnects
 * on its own; this module only decides WHEN Eli is told, HOW LOUD, and that a
 * recovery closes the alert.
 *
 *   Market phase            When a lost connection is alerted        Severity
 *   regular hours           after 3 failed reconnect attempts        critical
 *   pre-market (open-30m)   after 3 failed reconnect attempts        critical
 *   pre-open ramp (-60m)    down 5 min                               error
 *   after hours (close+4h)  down 30 min                              warning
 *   overnight / holiday     3 consecutive failed probes (or 30 min)  warning
 *   weekend                 never; from Sunday 18:00 ET the overnight rule applies
 *   Gateway restart window  never; only if still down when it ends (overrun),
 *                           then by the rules above counted from the window end
 *   2FA needed (probe)      at once (error), except inside a Gateway restart
 *                           window (daily or Sunday cold restart) and the weekend
 *
 * Severity routing and quiet hours stay in notifications/router.js: critical
 * and error always go out; warning respects quiet hours. An alert the router
 * suppresses for quiet hours is NOT considered sent: it is tried again on the
 * next tick, so it goes out when quiet hours end if the problem persists.
 *
 * Recovery (READY, or a healthy probe) sends "Gateway recovered" with the
 * same severity as the alert, acknowledges it (no escalation), and resets the
 * failure counters. All times are UTC milliseconds.
 */

const MIN = 60 * 1000;

const PHASE = Object.freeze({
  REGULAR: 'regular',
  PREMARKET: 'premarket',
  RAMP: 'ramp',
  AFTER_HOURS: 'after_hours',
  OVERNIGHT: 'overnight',
  WEEKEND: 'weekend',
  UNKNOWN: 'unknown'
});

const RULES = Object.freeze({
  [PHASE.REGULAR]: { attempts: 3, delayMs: 0, severity: 'critical' },
  [PHASE.PREMARKET]: { attempts: 3, delayMs: 0, severity: 'critical' },
  [PHASE.RAMP]: { attempts: 0, delayMs: 5 * MIN, severity: 'error' },
  [PHASE.AFTER_HOURS]: { attempts: 0, delayMs: 30 * MIN, severity: 'warning' },
  [PHASE.OVERNIGHT]: { probeFailures: 3, delayMs: 30 * MIN, severity: 'warning' },
  [PHASE.UNKNOWN]: { attempts: 3, delayMs: 5 * MIN, severity: 'error' },
  [PHASE.WEEKEND]: null
});

const BAD_PROBES = new Set(['unreachable', 'timeout', 'unauthenticated']);

// ─── Market phase ───────────────────────────────────────────────────────────

const nyFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

function nyParts(ts) {
  const p = {};
  for (const part of nyFormatter.formatToParts(new Date(ts))) p[part.type] = part.value;
  return { weekday: p.weekday, minutes: (Number(p.hour) % 24) * 60 + Number(p.minute) };
}

/** Friday 20:00 ET to Sunday 18:00 ET. */
function isWeekend(ts) {
  const { weekday, minutes } = nyParts(ts);
  if (weekday === 'Sat') return true;
  if (weekday === 'Sun') return minutes < 18 * 60;
  if (weekday === 'Fri') return minutes >= 20 * 60;
  return false;
}

/**
 * Market phase for alerting, from the Bell (IBKR trading hours).
 *
 * @param {number} ts
 * @param {object} [bell] - scheduler/bell (injected in tests)
 * @returns {string} PHASE value
 */
function marketPhase(ts, bell) {
  if (isWeekend(ts)) return PHASE.WEEKEND;
  const b = bell || require('../scheduler/bell');
  if (!b.hasProvider()) return PHASE.UNKNOWN;
  try {
    const p = b.getPhase('SPY', ts);
    switch (p.phase) {
      case 'openingDrive':
      case 'midday':
      case 'powerHour':
      case 'close':
        return PHASE.REGULAR;
      case 'preOpen':
        if (p.msToNextPhase <= 30 * MIN) return PHASE.PREMARKET;
        if (p.msToNextPhase <= 60 * MIN) return PHASE.RAMP;
        return PHASE.OVERNIGHT;
      case 'afterHours':
        return p.session && ts - p.session.close <= 4 * 60 * MIN ? PHASE.AFTER_HOURS : PHASE.OVERNIGHT;
      default:
        return PHASE.OVERNIGHT; // closed: holiday or no session
    }
  } catch (err) {
    return PHASE.UNKNOWN;
  }
}

// ─── Policy ─────────────────────────────────────────────────────────────────

function fmtDuration(ms) {
  const m = Math.max(0, Math.round(ms / MIN));
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

class AlertPolicy {
  /**
   * @param {object} deps
   * @param {Function} deps.send - (alertKey, text, severity) => {queued, suppressed, reason}
   * @param {Function} [deps.acknowledge] - (alertKey) => void, stops escalation
   * @param {Function} [deps.now]
   * @param {Function} [deps.marketPhase] - (ts) => PHASE
   * @param {object} [deps.restartWindow] - broker/restart-window
   * @param {Function} [deps.maskAccount] - account id for messages
   */
  constructor(deps) {
    this.send = deps.send;
    this.acknowledge = deps.acknowledge || (() => {});
    this.now = deps.now || (() => Date.now());
    this.marketPhase = deps.marketPhase || ((ts) => marketPhase(ts));
    this.restartWindow = deps.restartWindow || require('../broker/restart-window');
    this.maskAccount = deps.maskAccount || ((id) => id);
    this.accounts = new Map();
  }

  _state(accountId) {
    let s = this.accounts.get(accountId);
    if (!s) {
      s = {
        connected: null, downSince: null, attempts: 0, expectedUntil: null,
        lastProbe: null, probeFailures: 0, open: null
      };
      this.accounts.set(accountId, s);
    }
    return s;
  }

  // ─── inputs ───

  onReady(accountId, ts = this.now()) {
    const s = this._state(accountId);
    const downFor = s.downSince ? ts - s.downSince : 0;
    s.connected = true;
    s.downSince = null;
    s.attempts = 0;
    s.expectedUntil = null;
    s.probeFailures = 0;
    this._recover(accountId, s, `connection restored after ${fmtDuration(downFor)}`);
  }

  onDisconnected(accountId, ts = this.now()) {
    const s = this._state(accountId);
    if (s.connected === false && s.downSince) return; // repeated event while down
    s.connected = false;
    s.downSince = ts;
    s.attempts = 0;
    const w = this.restartWindow.getWindowStatus(ts);
    s.expectedUntil = w.inWindow ? w.windowEnd : null;
    this.evaluate(ts);
  }

  onReconnecting(accountId, attempt, ts = this.now()) {
    const s = this._state(accountId);
    if (s.connected !== false) return;
    s.attempts = Math.max(s.attempts, attempt || s.attempts + 1);
    this.evaluate(ts);
  }

  /**
   * @param {string} accountId
   * @param {object} probe - { outcome: healthy|unreachable|unauthenticated|timeout, detail }
   */
  onProbe(accountId, probe, ts = this.now()) {
    const s = this._state(accountId);
    s.lastProbe = { ...probe, at: ts };
    if (probe.outcome === 'healthy') {
      s.probeFailures = 0;
      if (s.connected !== false) this._recover(accountId, s, 'Gateway probe healthy');
      else if (s.open && s.open.kind === '2fa') this._recover(accountId, s, 'Gateway logged in again');
    } else if (BAD_PROBES.has(probe.outcome)) {
      s.probeFailures++;
      if (s.connected !== false && s.downSince === null) s.downSince = ts; // probe-only view (e.g. not connected yet)
    }
    this.evaluate(ts);
  }

  // ─── decisions ───

  /**
   * Decide for every account whether an alert is due. Call on every input and
   * periodically (the connection monitor ticks every 30 s).
   */
  evaluate(ts = this.now()) {
    for (const [accountId, s] of this.accounts) {
      this._evaluateAccount(accountId, s, ts);
    }
  }

  _evaluateAccount(accountId, s, ts) {
    const phase = this.marketPhase(ts);
    const acct = this.maskAccount(accountId);

    // 2FA / logged out: the one thing that needs the phone
    if (s.lastProbe && s.lastProbe.outcome === 'unauthenticated' && !(s.open && s.open.kind === '2fa')) {
      // Not during a scheduled restart (a login is expected then; still
      // needing one when the window ends is alerted) nor on the weekend.
      const w = this.restartWindow.getWindowStatus(ts);
      if (!w.inWindow && phase !== PHASE.WEEKEND) {
        this._open(accountId, s, '2fa', 'error',
          `Gateway for ${acct} needs a login: ${s.lastProbe.detail || 'IBKR 2FA / login required'}. Approve the IBKR push on your phone or check the Gateway window.`);
        return;
      }
    }

    if (s.connected !== false || !s.downSince || s.open) return;

    // Expected restart: silent until the window ends; afterwards count from its end
    if (s.expectedUntil && ts < s.expectedUntil) return;
    const since = s.expectedUntil ? Math.max(s.downSince, s.expectedUntil) : s.downSince;
    const downFor = ts - since;

    const rule = RULES[phase];
    if (!rule) return; // weekend

    let due;
    if (rule.probeFailures) {
      due = s.probeFailures >= rule.probeFailures || downFor >= rule.delayMs;
    } else {
      due = downFor >= rule.delayMs && s.attempts >= (rule.attempts || 0);
    }
    if (!due) return;

    const overrun = s.expectedUntil ? ' (Gateway did not come back from its scheduled restart)' : '';
    this._open(accountId, s, 'down', rule.severity,
      `IBKR connection for ${acct} down for ${fmtDuration(ts - s.downSince)}${overrun}; ` +
      `${s.attempts} reconnect attempt(s), market ${phase.replace('_', ' ')}. MIDAS keeps retrying.`);
  }

  _open(accountId, s, kind, severity, text) {
    const alertKey = `gateway.${kind}:${accountId}`;
    const result = this.send(alertKey, text, severity) || {};
    if (result.queued) {
      s.open = { kind, alertKey, severity, at: this.now() };
    }
    return result;
  }

  _recover(accountId, s, why) {
    if (!s.open) return;
    const open = s.open;
    s.open = null;
    this.acknowledge(open.alertKey);
    const what = open.kind === '2fa' ? 'Gateway login OK' : 'Gateway recovered';
    this.send(`gateway.recovered:${accountId}`, `${what} for ${this.maskAccount(accountId)}: ${why}.`, open.severity);
  }

  // ─── status ───

  getStatus() {
    const out = {};
    for (const [accountId, s] of this.accounts) {
      out[accountId] = {
        connected: s.connected,
        downSince: s.downSince,
        attempts: s.attempts,
        expectedUntil: s.expectedUntil,
        probeFailures: s.probeFailures,
        lastProbe: s.lastProbe,
        openAlert: s.open ? { kind: s.open.kind, severity: s.open.severity, at: s.open.at } : null
      };
    }
    return out;
  }
}

module.exports = { AlertPolicy, PHASE, RULES, marketPhase, isWeekend };
