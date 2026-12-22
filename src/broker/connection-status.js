'use strict';

/**
 * connection_status in system_state (Hookup Plan V2, H4.10).
 *
 * Every connection supervisor reports each state change here; the record is
 * read by the connection_health, gateway_restart_verify, credential_window_end
 * and preopen_check tasks (through core/system-kv), which saw "unknown" while
 * nothing wrote it.
 *
 *   { status, accountId, at, accounts: { <accountId>: { status, at } } }
 *
 * `status` is 'ready' when any account is ready (MIDAS can trade); otherwise
 * it is the state of the account that changed last. `accountId` and `at` are
 * that last change.
 */

const clock = require('../core/clock');
const systemKv = require('../core/system-kv');

const accounts = new Map(); // accountId -> { status, at }

/**
 * Record one account's connection state and write the record.
 * Never throws (a database problem must not disturb the connection).
 *
 * @param {string} accountId
 * @param {string} status - ConnectionState value (ready, disconnected, reconnecting, ...)
 * @returns {object|null} the record written
 */
function report(accountId, status) {
  const at = clock.now();
  accounts.set(accountId, { status, at });
  const anyReady = [...accounts.values()].some(a => a.status === 'ready');
  const record = {
    status: anyReady ? 'ready' : status,
    accountId,
    at,
    accounts: Object.fromEntries(accounts)
  };
  try {
    systemKv.set('connection_status', record, at);
    return record;
  } catch (err) {
    return null;
  }
}

function get() {
  try {
    return systemKv.get('connection_status');
  } catch (err) {
    return null;
  }
}

/** Test helper. */
function _reset() {
  accounts.clear();
}

module.exports = { report, get, _reset };
