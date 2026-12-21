'use strict';

/**
 * Account resolver.
 *
 * Every trading table carries a NOT NULL account_id (migration 201). Writers
 * that only know an instance or an order look the account up here rather than
 * guessing. Returns null when unknown; callers decide whether that is fatal.
 */

const db = require('./db');

function accountForInstance(instanceId) {
  if (!instanceId) return null;
  const row = db.queryOne('SELECT account_id FROM strategy_instances WHERE id = ?', [instanceId]);
  return row ? row.account_id : null;
}

function accountForOrder(clientOrderId) {
  if (!clientOrderId) return null;
  const row = db.queryOne('SELECT account_id FROM orders WHERE client_order_id = ?', [clientOrderId]);
  return row ? row.account_id : null;
}

function requireAccountForInstance(instanceId, who) {
  const accountId = accountForInstance(instanceId);
  if (!accountId) {
    throw new Error(`${who}: no account_id for instance ${instanceId}`);
  }
  return accountId;
}

module.exports = { accountForInstance, accountForOrder, requireAccountForInstance };
