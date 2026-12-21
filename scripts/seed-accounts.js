'use strict';

/**
 * Seed Accounts from YAML - Phase 1/3
 *
 * Syncs accounts from config/accounts.yaml to the database.
 * Also reassigns strategy_instances from MIGRATION_PLACEHOLDER
 * to the appropriate paper account.
 *
 * Usage: node scripts/seed-accounts.js
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

// Initialize database
const db = require('../src/core/db');
const dbPath = process.env.MIDAS_DB_PATH || './data/midas.db';
db.initDb({ path: dbPath, walMode: true });

const { maskAccountId: maskId } = require('../src/broker/paper-guard');

const CONFIG_PATH = path.join(__dirname, '../config/accounts.yaml');

function loadAccountsYaml() {
  const content = fs.readFileSync(CONFIG_PATH, 'utf8');
  const config = yaml.load(content);
  return config.accounts || [];
}

function seedAccounts() {
  console.log('\n=== Seeding Accounts ===\n');

  const accounts = loadAccountsYaml();

  for (const account of accounts) {
    // Check if account already exists
    const existing = db.query('SELECT id FROM accounts WHERE id = ?', [account.id]);

    if (existing.length > 0) {
      // Keep the DB in step with accounts.yaml for the fields that decide
      // where orders can go (overnight 2026-12-21: the live account was
      // disabled in YAML but stayed enabled in existing databases).
      db.run(`
        UPDATE accounts
        SET type = ?, gateway_host = ?, gateway_port = ?, client_id = ?, enabled = ?
        WHERE id = ?
      `, [
        account.type,
        account.gatewayHost,
        account.gatewayPort,
        account.clientId,
        account.enabled ? 1 : 0,
        account.id
      ]);
      console.log(`  Account ${maskId(account.id)} exists, synced (${account.type}, port ${account.gatewayPort}, ${account.enabled ? 'enabled' : 'disabled'})`);
      continue;
    }

    // Insert account
    db.run(`
      INSERT INTO accounts (
        id, type, gateway_host, gateway_port, client_id,
        enabled, display_name, accent_colour, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      account.id,
      account.type,
      account.gatewayHost,
      account.gatewayPort,
      account.clientId,
      account.enabled ? 1 : 0,
      account.displayName,
      account.accentColour,
      Date.now()
    ]);

    console.log(`  Created account: ${maskId(account.id)} (${account.type})`);
  }

  console.log('\n=== Accounts Seeded ===\n');
}

function reassignStrategies() {
  console.log('=== Reassigning Strategy Instances ===\n');

  // Get paper accounts
  const paperAccounts = db.query(
    "SELECT id FROM accounts WHERE type = 'paper' AND enabled = 1"
  );

  if (paperAccounts.length === 0) {
    console.log('  No enabled paper accounts found, skipping reassignment');
    return;
  }

  const paperAccountId = paperAccounts[0].id;

  // Get strategies assigned to MIGRATION_PLACEHOLDER
  const placeholderStrategies = db.query(
    "SELECT id, strategy_name FROM strategy_instances WHERE account_id = 'MIGRATION_PLACEHOLDER'"
  );

  if (placeholderStrategies.length === 0) {
    console.log('  No strategies assigned to MIGRATION_PLACEHOLDER');
    return;
  }

  // Reassign to paper account
  for (const strategy of placeholderStrategies) {
    db.run(
      'UPDATE strategy_instances SET account_id = ? WHERE id = ?',
      [paperAccountId, strategy.id]
    );
    console.log(`  Reassigned ${strategy.strategy_name} (${strategy.id}) -> ${maskId(paperAccountId)}`);
  }

  console.log('\n=== Strategies Reassigned ===\n');
}

function showStatus() {
  console.log('=== Current Status ===\n');

  const accounts = db.query('SELECT id, type, enabled, display_name FROM accounts');
  console.log('Accounts:');
  for (const account of accounts) {
    console.log(`  ${maskId(account.id)} (${account.type}) - ${account.enabled ? 'enabled' : 'disabled'}`);
  }

  const strategies = db.query('SELECT id, strategy_name, account_id, enabled FROM strategy_instances');
  console.log('\nStrategy Instances:');
  for (const strategy of strategies) {
    console.log(`  ${strategy.strategy_name} (${strategy.id}) -> ${maskId(strategy.account_id)} [${strategy.enabled ? 'enabled' : 'disabled'}]`);
  }

  console.log('');
}

// Run
seedAccounts();
reassignStrategies();
showStatus();

console.log('Done.');
