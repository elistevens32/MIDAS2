'use strict';

/**
 * How long each strategy really watched the market on one day, so a day
 * without live prices does not read like a quiet day.
 *
 * A strategy writes one decision_log row for every live 5-second bar it looks
 * at, and decides on the stored 1-minute bars. A minute counts as watched when
 * both were there at the time: a decision that did not fail, and a 1-minute
 * bar of the same symbol. Rows and bars written later (backfill) do not count.
 */

const db = require('../core/db');

const MIN = 60000;
const LATE_MS = 5 * MIN;
const FULL_SHARE = 0.9; // the first bars take a moment, and a minute can be missed

const NOT_SENT = ['rejected_at_adapter', 'routing_violation', 'no_orders', 'not_submitted'];

function duration(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h && `${h}h`, (m || !h) && `${m}m`].filter(Boolean).join(' ');
}

/** Minutes of the session with a 1-minute bar that arrived live: "symbol:minute". */
function liveMinutes(session) {
  return new Set(db.query(`
    SELECT symbol, open_time / ${MIN} AS minute FROM bars
    WHERE timeframe = '1m' AND open_time >= ? AND open_time < ? AND created_at < open_time + ${LATE_MS}
  `, [session.open, session.until]).map(r => `${r.symbol}:${r.minute}`));
}

function watchedMinutes(instanceId, session, live) {
  const rows = db.query(`
    SELECT DISTINCT symbol, tick_timestamp / ${MIN} AS minute FROM decision_log
    WHERE instance_id = ? AND tick_timestamp >= ? AND tick_timestamp < ?
      AND created_at < tick_timestamp + ${LATE_MS} AND outcome != 'error'
  `, [instanceId, session.open, session.until]);
  return new Set(rows.filter(r => live.has(`${r.symbol}:${r.minute}`)).map(r => r.minute)).size;
}

/**
 * @param {string[]} instanceIds - the strategies that should be watching
 * @param {{open: number, until: number}} session - until: the close, or now if that is earlier
 * @returns {null|{status: 'full'|'partial'|'none', sessionMinutes, runningMinutes, watchedMinutes, byInstance}}
 *   watchedMinutes is that of the strategy that watched least; null when there is nothing to judge
 */
function build(instanceIds, session) {
  const sessionMinutes = Math.floor((session.until - session.open) / MIN);
  if (sessionMinutes <= 0 || !instanceIds.length) return null;
  const live = liveMinutes(session);
  const byInstance = Object.fromEntries(instanceIds.map(id => [id, watchedMinutes(id, session, live)]));
  const counts = Object.values(byInstance);
  const least = Math.min(...counts);
  return {
    status: Math.max(...counts) === 0 ? 'none' : least >= sessionMinutes * FULL_SHARE ? 'full' : 'partial',
    sessionMinutes,
    // The scheduler writes a heartbeat every minute
    runningMinutes: db.queryOne(`
      SELECT COUNT(DISTINCT created_at / ${MIN}) AS n FROM events WHERE type = 'heartbeat' AND created_at >= ? AND created_at < ?
    `, [session.open, session.until]).n,
    watchedMinutes: least,
    byInstance
  };
}

/** Problems of the day in plain words, most important first. */
function notes(watch, instanceIds, range) {
  const out = [];
  if (watch && watch.status !== 'full') {
    const short = Object.entries(watch.byInstance).filter(([, n]) => n < watch.sessionMinutes * FULL_SHARE)
      .map(([id, n]) => `${id} ${n ? duration(n) : 'not at all'}`);
    out.push(`Time with live prices, out of ${duration(watch.sessionMinutes)}: ${short.join(', ')}.`);
    out.push(watch.runningMinutes < watch.sessionMinutes * FULL_SHARE
      ? `MIDAS itself was running for ${duration(watch.runningMinutes)} of that time.`
      : 'MIDAS itself was running, so either IBKR did not deliver live prices or the strategies were off or failing.');
  }
  for (const id of instanceIds) {
    const failed = db.queryOne(`
      SELECT COUNT(*) AS n FROM decision_log
      WHERE instance_id = ? AND created_at >= ? AND created_at < ? AND outcome IN (${NOT_SENT.map(() => '?').join(',')})
    `, [id, range.since, range.until, ...NOT_SENT]).n;
    if (failed) out.push(`${id} wanted to trade, but its orders could not be sent (${failed} ${failed === 1 ? 'try' : 'tries'}).`);
  }
  const tripped = new Set(db.query("SELECT detail FROM events WHERE type = 'circuit_opened' AND created_at >= ? AND created_at < ?", [range.since, range.until])
    .map((r) => { try { return JSON.parse(r.detail).instanceId; } catch (e) { return null; } })
    .filter(id => instanceIds.includes(id)));
  for (const id of tripped) out.push(`${id} was paused by MIDAS after repeated errors.`);
  return out;
}

module.exports = { build, notes, duration };
