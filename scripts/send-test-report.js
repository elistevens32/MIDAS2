#!/usr/bin/env node
'use strict';

/**
 * Check the REPORT_ settings in .env by emailing the daily report now.
 *
 *   node scripts/send-test-report.js               the last closed trading day
 *   node scripts/send-test-report.js 2026-12-30    that day
 *
 * Safe while MIDAS runs. The subject starts with TEST, and the day's real
 * email still goes out. The password is read from .env and never printed.
 */

const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(root, '.env') });

const db = require('../src/core/db');
const clock = require('../src/core/clock');
const dailyReport = require('../src/reports/daily-report');
const dailyEmail = require('../src/reports/daily-email');

async function main() {
  const dbPath = path.resolve(root, process.env.MIDAS_DB_PATH || './data/midas.db');
  if (!fs.existsSync(dbPath)) throw new Error(`No MIDAS database at ${dbPath}`);
  db.initDb({ path: dbPath });
  const date = process.argv[2] || dailyReport.lastClosedDay(clock.now());
  const settings = dailyEmail.settings();
  console.log(`Sending the report for ${date} to ${settings.to.join(', ') || '(nobody)'} through ${settings.host}:${settings.port}`);
  const alert = (key, text) => console.error(text); // no Telegram alert for a test
  const result = await dailyEmail.sendDaily(date, { again: true, test: true, attempts: 1, deps: { alert } });
  if (!result.sent) throw new Error(`Not sent: ${result.reason}`);
  console.log(`Sent: ${result.subject}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
}).finally(() => db.closeDb());
