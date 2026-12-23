'use strict';

/**
 * Bar events - one bus that every bar path reports to (Hookup Plan V2, H5.1).
 *
 * MIDAS receives bars on two paths:
 *   - subscription-manager: 1m bars from reqHistoricalData(keepUpToDate)
 *   - session-runner: 5s bars from reqRealTimeBars (the bars strategies act on)
 *
 * Both call emitBar() once per bar. Data-quality listens (staleness). A
 * listener that throws is logged and never breaks the bar path.
 *
 *   barEvents.emitBar({ symbol, timeframe, openTime, source })
 *   barEvents.onBar(fn) / barEvents.offBar(fn)
 */

const EventEmitter = require('events');

const bus = new EventEmitter();
bus.setMaxListeners(20);

/**
 * @param {Object} bar
 * @param {string} bar.symbol
 * @param {string} bar.timeframe - '5s', '1m', ...
 * @param {number} bar.openTime - UTC epoch ms
 * @param {string} [bar.source] - live | backfill | realtime
 */
function emitBar(bar) {
  for (const listener of bus.listeners('bar')) {
    try {
      listener(bar);
    } catch (err) {
      console.error(`[BarEvents] listener failed for ${bar && bar.symbol}: ${err.message}`);
    }
  }
}

function onBar(fn) {
  bus.on('bar', fn);
}

function offBar(fn) {
  bus.off('bar', fn);
}

function listenerCount() {
  return bus.listenerCount('bar');
}

module.exports = {
  emitBar,
  onBar,
  offBar,
  listenerCount
};
