'use strict';

/**
 * Paper-only guard.
 *
 * MIDAS may send orders only to an IBKR PAPER account. This module is the
 * single place that decides whether an account qualifies. It is checked:
 *   - at startup, before MIDAS_NO_TRADE=false is accepted (orchestrator)
 *   - at the adapter boundary, before every placeOrder (order-gateway)
 *
 * An account qualifies only when ALL of these hold:
 *   1. the configured account type is 'paper'
 *   2. the account id starts with 'DU' (IBKR paper accounts)
 *   3. the gateway port is a paper port (4002 IB Gateway, 7497 TWS)
 *   4. IBKR_LIVE_ENABLED is not 'true'
 *   5. if IBKR has reported its managed accounts for this connection, the
 *      configured id is among them and EVERY reported account is a DU account
 *
 * There is no override. Live trading is out of scope for MIDAS until Eli
 * decides otherwise, and that change belongs in this file, reviewed.
 */

const PAPER_ACCOUNT_PREFIX = 'DU';
const PAPER_PORTS = Object.freeze([4002, 7497]);

class PaperGuardError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'PaperGuardError';
    this.code = 'PAPER_GUARD_BLOCKED';
    this.details = details;
  }
}

// accountId -> array of account ids IBKR reported via managedAccounts
const reportedAccounts = new Map();

function isPaperAccountId(accountId) {
  return typeof accountId === 'string' && accountId.startsWith(PAPER_ACCOUNT_PREFIX);
}

function isPaperPort(port) {
  return PAPER_PORTS.includes(Number(port));
}

/**
 * Record the account list IBKR sent for a connection (managedAccounts event).
 *
 * @param {string} accountId - Configured account the connection belongs to
 * @param {string|string[]} accountsList - Comma-separated list or array
 */
function recordManagedAccounts(accountId, accountsList) {
  const list = Array.isArray(accountsList)
    ? accountsList
    : String(accountsList || '').split(',');
  reportedAccounts.set(accountId, list.map(s => s.trim()).filter(Boolean));
}

/**
 * Check an account against every paper rule.
 *
 * @param {Object} account - { id, type, gatewayPort | gateway_port }
 * @returns {{ok: boolean, reasons: string[]}}
 */
function checkAccount(account) {
  const reasons = [];
  if (!account) {
    return { ok: false, reasons: ['account not found'] };
  }

  const port = account.gatewayPort ?? account.gateway_port;

  if (account.type !== 'paper') {
    reasons.push(`account type is '${account.type}', not 'paper'`);
  }
  if (!isPaperAccountId(account.id)) {
    reasons.push(`account id does not start with ${PAPER_ACCOUNT_PREFIX}`);
  }
  if (!isPaperPort(port)) {
    reasons.push(`gateway port ${port} is not a paper port (${PAPER_PORTS.join(', ')})`);
  }
  if (String(process.env.IBKR_LIVE_ENABLED || '').toLowerCase() === 'true') {
    reasons.push('IBKR_LIVE_ENABLED is true');
  }

  const reported = reportedAccounts.get(account.id);
  if (reported) {
    if (!reported.includes(account.id)) {
      reasons.push('IBKR did not report the configured account on this connection');
    }
    if (reported.some(id => !isPaperAccountId(id))) {
      reasons.push('IBKR reported a non-paper account on this connection');
    }
  }

  return { ok: reasons.length === 0, reasons };
}

/**
 * Throw unless the account passes every paper rule.
 *
 * @param {Object} account - Account record
 * @param {string} [action] - What is being attempted (for the message)
 */
function assertPaper(account, action = 'trade') {
  const { ok, reasons } = checkAccount(account);
  if (!ok) {
    throw new PaperGuardError(
      `Paper-only guard blocked ${action} on account ${maskAccountId(account && account.id)}: ${reasons.join('; ')}`,
      { reasons }
    );
  }
}

/**
 * Has IBKR confirmed this account on the live connection?
 * Orders require it: we never send to an account IBKR has not reported.
 */
function isConfirmedByBroker(accountId) {
  const reported = reportedAccounts.get(accountId);
  return Boolean(reported && reported.includes(accountId));
}

/**
 * Mask an account id for logs: keep the prefix and last 2 characters.
 */
function maskAccountId(accountId) {
  if (!accountId || typeof accountId !== 'string') return String(accountId);
  if (accountId.length <= 4) return accountId;
  return `${accountId.slice(0, 2)}${'*'.repeat(accountId.length - 4)}${accountId.slice(-2)}`;
}

function reset() {
  reportedAccounts.clear();
}

module.exports = {
  PaperGuardError,
  PAPER_ACCOUNT_PREFIX,
  PAPER_PORTS,
  isPaperAccountId,
  isPaperPort,
  recordManagedAccounts,
  checkAccount,
  assertPaper,
  isConfirmedByBroker,
  maskAccountId,
  reset
};
