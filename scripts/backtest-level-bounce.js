'use strict';

/**
 * Backtest the level-bounce signal on SPY shares, long and short.
 *
 * Usage: node scripts/backtest-level-bounce.js <5min.json> <30min.json> [--risk=500] [--max-shares=130] [--trades]
 *
 * Input files hold parallel arrays: time (ISO), open, high, low, close, volume.
 * The 30-minute file supplies the daily bars for support and resistance.
 *
 * Fills assume 1 cent per share slippage each side and $0.005 per share
 * commission ($1 minimum per order). When a bar reaches both the stop and the
 * target, the stop counts. One position at a time, flat 15 minutes before the
 * close. Each trade is sized to lose --risk dollars at its stop.
 */

const fs = require('fs');
const clock = require('../src/core/clock');
const L = require('../src/strategies/lib/level-signal');
const { DEFAULTS } = require('../src/strategies/level-bounce');

const option = (name, fallback) => {
  const arg = process.argv.find(a => a.startsWith(`--${name}=`));
  return arg ? Number(arg.split('=')[1]) : fallback;
};
const RISK = option('risk', DEFAULTS.riskDollars);
const MAX_SHARES = option('max-shares', 130);
const SLIPPAGE = 0.01;

function load(file) {
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  return j.time.map((t, i) => ({
    openTime: Date.parse(t), open: j.open[i], high: j.high[i], low: j.low[i], close: j.close[i], volume: j.volume[i]
  }));
}

function byDay(bars) {
  const m = new Map();
  for (const b of bars) {
    const d = clock.toDate(b.openTime).toISOString().slice(0, 10);
    if (!m.has(d)) m.set(d, []);
    m.get(d).push(b);
  }
  return m;
}

function run({ five, daily, sessions }, o) {
  const trades = [];
  const dates = [...sessions.keys()];
  dates.slice(1).forEach((date, k) => {
    const today = sessions.get(date);
    const levels = L.sessionLevels(daily.filter(x => x.date < date), sessions.get(dates[k]));
    const before = five.filter(b => b.openTime < today[0].openTime);
    let pos = null;
    let count = 0;
    today.forEach((b, i) => {
      const mins = (b.openTime - today[0].openTime) / 60000 + 5;
      if (pos) {
        const { dir } = pos;
        const stopped = dir > 0 ? b.low <= pos.stop : b.high >= pos.stop;
        const reached = dir > 0 ? b.high >= pos.goal : b.low <= pos.goal;
        let exit = null;
        // A bar that opens past the stop fills at its open
        if (stopped) exit = [dir > 0 ? Math.min(pos.stop, b.open) : Math.max(pos.stop, b.open), 'stop'];
        else if (reached) exit = [pos.goal, 'target'];
        else if (mins >= 390 - DEFAULTS.exitMinutesToClose || i === today.length - 1) exit = [b.close, 'time'];
        if (exit) {
          const perShare = (exit[0] - pos.entry) * dir - 2 * SLIPPAGE;
          const fees = 2 * Math.max(1, 0.005 * pos.shares);
          trades.push({
            date, side: dir > 0 ? 'long' : 'short', shares: pos.shares, entry: pos.entry, exit: exit[0], why: exit[1],
            stopDistance: pos.risk, minutes: mins - pos.mins, pnl: perShare * pos.shares - fees
          });
          pos = null;
        }
        return;
      }
      const mayEnter = mins >= DEFAULTS.firstEntryMinute && mins <= 390 - DEFAULTS.lastEntryMinutesToClose;
      if (!mayEnter || count >= DEFAULTS.maxTradesPerDay) return;
      const s = L.entrySignal({ bars: before.concat(today.slice(0, i + 1)), session: today.slice(0, i + 1), levels });
      if (!s) return;
      count += 1;
      const dir = s.side === 'long' ? 1 : -1;
      const risk = Math.abs(b.close - s.stop);
      pos = { dir, entry: b.close, stop: s.stop, risk, goal: b.close + dir * risk * o.rewardRisk, shares: Math.min(MAX_SHARES, Math.floor(RISK / risk)), mins };
    });
  });
  return trades;
}

function summary(trades) {
  const net = trades.reduce((a, t) => a + t.pnl, 0);
  const wins = trades.filter(t => t.pnl > 0).length;
  const longs = trades.filter(t => t.side === 'long').length;
  const why = {};
  for (const t of trades) why[t.why] = (why[t.why] || 0) + 1;
  return `${trades.length} trades (${longs} long, ${trades.length - longs} short), ${wins} wins, ` +
    `net $${net.toFixed(0)} at $${RISK} risk, exits ${JSON.stringify(why)}`;
}

function spread(name, values, digits) {
  const v = [...values].sort((a, b) => a - b);
  const f = x => x.toFixed(digits);
  console.log(`${name}: smallest ${f(v[0])}, middle ${f(v[Math.floor(v.length / 2)])}, largest ${f(v[v.length - 1])}`);
}

function main() {
  const [fiveFile, halfHourFile] = process.argv.slice(2);
  const five = load(fiveFile);
  const daily = [...byDay(load(halfHourFile))].map(([date, b]) => ({
    date, high: Math.max(...b.map(x => x.high)), low: Math.min(...b.map(x => x.low)), close: b[b.length - 1].close
  }));
  const data = { five, daily, sessions: byDay(five) };
  const dates = [...data.sessions.keys()];
  console.log(`${dates.length - 1} sessions, ${dates[1]} to ${dates[dates.length - 1]}`);
  for (const rewardRisk of [1, 2]) console.log(`target ${rewardRisk}x the risk: ${summary(run(data, { rewardRisk }))}`);

  const trades = run(data, { rewardRisk: DEFAULTS.rewardRisk });
  if (trades.length === 0) return;
  spread('stop distance, dollars', trades.map(t => t.stopDistance), 2);
  spread(`shares for $${RISK} risk`, trades.map(t => t.shares), 0);
  spread('position value, dollars', trades.map(t => t.shares * t.entry), 0);
  if (process.argv.includes('--trades')) {
    for (const t of trades) {
      console.log(t.date, t.side, t.shares, t.entry.toFixed(2), t.exit.toFixed(2), t.why, `${t.minutes}m`, t.pnl.toFixed(0));
    }
  }
}

main();
