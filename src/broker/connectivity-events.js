'use strict';

/**
 * Connectivity events (Hookup Plan V2, H0.2).
 *
 * Acts on IBKR system messages about the link between IBKR's servers and
 * Gateway. The API socket from MIDAS to Gateway stays up during these, so the
 * supervisor does not reconnect; instead:
 *
 *   1100  connectivity lost            -> raise 'connection_lost' for the
 *                                         account (tier 2: reduce_only)
 *   1101  restored, data lost          -> re-subscribe market data, reconcile
 *                                         with IBKR, then clear the cause
 *   1102  restored, data maintained    -> clear the cause
 *
 * A socket reconnect (supervisor 'ready' after the first one) also loses the
 * market data subscriptions, so it re-subscribes too and clears a leftover
 * 'connection_lost'. The reconciliation on every 'ready' is in
 * startup/orchestrator.js step 9.
 *
 * Farm messages (2103/2105 down, 2104/2106 OK) already feed farm-health in
 * ConnectionSupervisor._handleError.
 *
 * Switch: config/system.yaml hookup.h0 (default true; MIDAS_HOOKUP_H0=false
 * overrides). When off, the events are only logged.
 */

const hookup = require('../core/hookup');

const CAUSE_KEY = 'connection_lost';

function hookupEnabled() {
  return hookup.isEnabled('h0');
}

/**
 * Wire one account's supervisor.
 *
 * @param {string} accountId
 * @param {EventEmitter} supervisor - ConnectionSupervisor (emits 'ibkrConnectivity')
 * @param {Object} [deps] - injectable for tests
 * @returns {{ unwire: Function, handle: Function }}
 */
function wireConnectivityEvents(accountId, supervisor, deps = {}) {
  const enforcer = deps.enforcer || require('../triage/enforcer');
  const subscriptionManager = deps.subscriptionManager || require('../data/subscription-manager');
  const reconciliation = deps.reconciliation || require('../safety/startup-reconciliation');
  const isEnabled = deps.isEnabled || hookupEnabled;
  const tag = `[Connectivity:${accountId}]`;

  function clearCause(clearedBy, reason) {
    const r = enforcer.clearModeCause(CAUSE_KEY, { resource: accountId, clearedBy, reason });
    if (r.wasCleared) console.log(`${tag} ${CAUSE_KEY} cleared (${reason})`);
    return r;
  }

  async function handle(event) {
    const { code } = event;
    if (!isEnabled()) {
      console.log(`${tag} IBKR ${code} (hookup.h0 off, not acted on): ${event.message || ''}`);
      return { acted: false, code };
    }

    if (code === 1100) {
      console.warn(`${tag} IBKR 1100: connectivity between IBKR and Gateway lost; account goes reduce_only`);
      enforcer.raiseModeCause(CAUSE_KEY, {
        resource: accountId,
        detail: 'IBKR 1100: connectivity between IBKR and Gateway lost',
        clearCondition: 'IBKR 1102, or 1101 followed by re-subscribe and a reconciliation',
        sourceModule: 'connectivity'
      });
      return { acted: true, code, mode: 'reduce_only' };
    }

    if (code === 1101) {
      console.warn(`${tag} IBKR 1101: connectivity restored, data lost; re-subscribing and reconciling`);
      let resubscribed = null;
      try {
        resubscribed = subscriptionManager.reestablishAll();
      } catch (err) {
        console.error(`${tag} re-subscribe failed: ${err.message}`);
      }
      const ib = supervisor.ib || (typeof supervisor.getApi === 'function' ? supervisor.getApi() : null);
      if (!ib) {
        console.error(`${tag} no IBKR API to reconcile with; ${CAUSE_KEY} stays raised`);
        return { acted: true, code, resubscribed, reconciled: false };
      }
      const r = await reconciliation.reconcileAccount(accountId, ib, { trigger: 'connectivity_restored' });
      if (!r.ok) {
        console.error(`${tag} reconciliation after 1101 failed (${r.error}); ${CAUSE_KEY} stays raised`);
        return { acted: true, code, resubscribed, reconciled: false };
      }
      // A genuine break raises its own cause in the break classifier; the
      // connectivity cause is done either way.
      clearCause('system:ibkr-1101', 'IBKR 1101: re-subscribed and reconciled');
      return { acted: true, code, resubscribed, reconciled: true, breaks: r.breaks };
    }

    if (code === 1102) {
      console.log(`${tag} IBKR 1102: connectivity restored, data maintained`);
      clearCause('system:ibkr-1102', 'IBKR 1102: connectivity restored, data maintained');
      return { acted: true, code };
    }

    return { acted: false, code };
  }

  let readyCount = supervisor.connectionManager && typeof supervisor.connectionManager.isReady === 'function' &&
    supervisor.connectionManager.isReady() ? 1 : 0;

  function handleReady() {
    readyCount++;
    if (readyCount === 1) return { acted: false }; // first connect: nothing to restore
    if (!isEnabled()) return { acted: false };
    console.log(`${tag} reconnected to Gateway; re-subscribing market data`);
    let resubscribed = null;
    try {
      resubscribed = subscriptionManager.reestablishAll();
    } catch (err) {
      console.error(`${tag} re-subscribe after reconnect failed: ${err.message}`);
    }
    clearCause('system:reconnect', 'API socket reconnected (reconciled by the ready handler)');
    return { acted: true, resubscribed };
  }

  const listener = (event) => {
    handle(event).catch(err => console.error(`${tag} handling IBKR ${event.code} failed: ${err.message}`));
  };
  const readyListener = () => {
    try { handleReady(); } catch (err) { console.error(`${tag} reconnect handling failed: ${err.message}`); }
  };
  supervisor.on('ibkrConnectivity', listener);
  supervisor.on('ready', readyListener);

  return {
    handle,
    handleReady,
    unwire: () => {
      supervisor.removeListener('ibkrConnectivity', listener);
      supervisor.removeListener('ready', readyListener);
    }
  };
}

module.exports = { wireConnectivityEvents, CAUSE_KEY };
