'use strict';

/**
 * Account Summary feed -> account-state (equity for sizing).
 *
 * The position sizer only trusts IBKR NetLiquidation, read through
 * account-state.getEquityForSizing(), which treats data older than its
 * staleness threshold (60 s) as invalid. Nothing used to request the account
 * summary, so equity was always null and every entry sized to zero.
 *
 * This module requests the summary for one account, assembles the tags as
 * they arrive, writes them to account-state on accountSummaryEnd, and
 * re-requests on a timer so the data stays fresh.
 */

const { dispatcher, EventType } = require('./event-dispatcher');
const accountState = require('./account-state');

const TAGS = 'NetLiquidation,AvailableFunds,BuyingPower,MaintMarginReq,UnrealizedPnL,RealizedPnL';
const TAG_MAP = {
  NetLiquidation: 'netLiquidation',
  AvailableFunds: 'availableFunds',
  BuyingPower: 'buyingPower',
  MaintMarginReq: 'marginUsed',
  UnrealizedPnL: 'unrealizedPnl',
  RealizedPnL: 'realizedPnl'
};
const DEFAULT_REFRESH_MS = 30000;
const BASE_REQ_ID = 9000;

const feeds = new Map(); // accountId -> feed

/**
 * Start the feed for an account.
 *
 * @param {string} accountId
 * @param {Function} getApi - Returns the IBApi (or null)
 * @param {Object} [options] - { refreshMs }
 */
function start(accountId, getApi, options = {}) {
  if (feeds.has(accountId)) return feeds.get(accountId);
  const refreshMs = options.refreshMs || DEFAULT_REFRESH_MS;

  const feed = {
    accountId,
    reqId: BASE_REQ_ID + feeds.size,
    values: {},
    lastUpdateAt: null,
    timer: null,
    onSummary: null,
    onEnd: null
  };

  feed.onSummary = (e) => {
    if (e.reqId !== feed.reqId) return;
    if (e.account && e.account !== accountId) return; // only our account
    const key = TAG_MAP[e.tag];
    if (key) feed.values[key] = Number(e.value);
  };
  feed.onEnd = (e) => {
    if (e.reqId !== feed.reqId) return;
    if (!Number.isFinite(feed.values.netLiquidation)) return; // nothing usable
    accountState.updateFromIBKR({
      accountId,
      netLiquidation: feed.values.netLiquidation,
      availableFunds: feed.values.availableFunds || 0,
      buyingPower: feed.values.buyingPower || 0,
      marginUsed: feed.values.marginUsed || 0,
      unrealizedPnl: feed.values.unrealizedPnl || 0,
      realizedPnl: feed.values.realizedPnl || 0
    });
    feed.lastUpdateAt = Date.now();
  };

  dispatcher.on(accountId, EventType.ACCOUNT_SUMMARY, feed.onSummary);
  dispatcher.on(accountId, EventType.ACCOUNT_SUMMARY_END, feed.onEnd);

  const request = () => {
    const api = getApi();
    if (!api) return;
    try {
      api.cancelAccountSummary(feed.reqId);
    } catch (err) { /* not subscribed yet */ }
    feed.values = {};
    api.reqAccountSummary(feed.reqId, 'All', TAGS);
  };

  request();
  feed.timer = setInterval(request, refreshMs);
  if (feed.timer.unref) feed.timer.unref();
  feed.request = request;

  feeds.set(accountId, feed);
  return feed;
}

function stop(accountId, getApi) {
  const feed = feeds.get(accountId);
  if (!feed) return;
  clearInterval(feed.timer);
  dispatcher.off(accountId, EventType.ACCOUNT_SUMMARY, feed.onSummary);
  dispatcher.off(accountId, EventType.ACCOUNT_SUMMARY_END, feed.onEnd);
  try {
    const api = getApi && getApi();
    if (api) api.cancelAccountSummary(feed.reqId);
  } catch (err) { /* ignore */ }
  feeds.delete(accountId);
}

/** Re-request now (tests drive simulated time; production uses the timer). */
function refresh(accountId) {
  const feed = feeds.get(accountId);
  if (feed) feed.request();
}

function isRunning(accountId) {
  return feeds.has(accountId);
}

function reset() {
  for (const accountId of Array.from(feeds.keys())) stop(accountId);
}

module.exports = { start, stop, refresh, isRunning, reset, TAGS };
