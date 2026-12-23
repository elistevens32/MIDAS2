#!/usr/bin/env node
'use strict';

/**
 * Check the Telegram settings in .env.
 *
 *   node scripts/telegram-test.js             send one test message to General,
 *                                             Trade Log, Daily Summary and
 *                                             System Alerts, and print each result
 *   node scripts/telegram-test.js --find-ids  listen for 2 minutes and print the
 *                                             chat id and topic id of every
 *                                             message the bot sees (send /id in
 *                                             each topic while it runs)
 *
 * Stop MIDAS before --find-ids: Telegram lets only one program read the bot's
 * messages at a time. The plain test can run while MIDAS runs.
 *
 * The bot token is read from .env and never printed.
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const settingsLoader = require('../src/notifications/settings');
const telegram = require('../src/notifications/telegram');

const TOPIC_LABELS = {
  general: 'General',
  trade_log: 'Trade Log',
  daily_summary: 'Daily Summary',
  system_alerts: 'System Alerts'
};
const TOPIC_ENV = {
  trade_log: 'TELEGRAM_TOPIC_TRADE_LOG',
  daily_summary: 'TELEGRAM_TOPIC_DAILY_SUMMARY',
  system_alerts: 'TELEGRAM_TOPIC_SYSTEM_ALERTS'
};

function fail(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

async function checkBot() {
  const me = await telegram.callApi('getMe', {});
  if (!me.ok) fail(`The bot token was refused (${me.description}). Copy it again from @BotFather.`);
  console.log(`✓ Bot: @${me.result.username}`);
  return me.result;
}

async function sendTests(settings, bot) {
  const chat = await telegram.callApi('getChat', { chat_id: settings.telegram.chatId });
  if (!chat.ok) {
    fail(`Chat ${settings.telegram.chatId} not reachable (${chat.description}). ` +
      'Check TELEGRAM_CHAT_ID (a group id starts with -100) and that the bot is in the group.');
  }
  console.log(`✓ Chat: ${chat.result.title || chat.result.username || chat.result.id} (topics ${chat.result.is_forum ? 'on' : 'off'})`);

  const when = new Date().toLocaleString('en-US', { timeZone: 'America/Denver' });
  let failures = 0;
  for (const topic of ['general', 'trade_log', 'daily_summary', 'system_alerts']) {
    const threadId = topic === 'general' ? null : telegram.threadIdFor(topic);
    if (topic !== 'general' && !threadId) {
      console.log(`- ${TOPIC_LABELS[topic]}: ${TOPIC_ENV[topic]} is not set, so these messages go to General`);
    }
    const r = await telegram.send({
      text: `🧪 <b>MIDAS test</b> for ${TOPIC_LABELS[topic]} (${telegram.escapeHtml(when)} Denver) from @${telegram.escapeHtml(bot.username)}`,
      threadId
    });
    if (r.success) {
      console.log(`✓ ${TOPIC_LABELS[topic]}: sent${threadId ? ` to topic ${threadId}` : ''}`);
    } else {
      failures++;
      console.log(`✗ ${TOPIC_LABELS[topic]}: ${r.error}`);
    }
  }
  if (failures) fail(`${failures} test message(s) failed.`);
  console.log('\nAll test messages sent. Check each topic in the MIDAS group.\n');
}

async function findIds() {
  console.log('Listening for 2 minutes. In the MIDAS group, send /id in each topic');
  console.log('(General, Trade Log, Daily Summary, System Alerts). Ctrl-C to stop.\n');
  const first = await telegram.callApi('getUpdates', { offset: -1, timeout: 0 }, 15000);
  if (!first.ok) {
    if (/conflict/i.test(first.description || '')) fail('Another program is reading this bot (MIDAS is probably running). Stop MIDAS and try again.');
    fail(`getUpdates failed: ${first.description}`);
  }
  let offset = first.result.length ? first.result[first.result.length - 1].update_id + 1 : 0;
  const seen = new Set();
  const until = Date.now() + 120000;
  while (Date.now() < until) {
    const r = await telegram.callApi('getUpdates', { offset, timeout: 20, allowed_updates: ['message'] }, 30000);
    if (!r.ok) {
      if (/conflict/i.test(r.description || '')) fail('Another program is reading this bot (MIDAS is probably running). Stop MIDAS and try again.');
      continue;
    }
    for (const u of r.result) {
      offset = u.update_id + 1;
      const m = u.message;
      if (!m || !m.chat) continue;
      const topicId = m.is_topic_message ? m.message_thread_id : null;
      const topicName = m.reply_to_message?.forum_topic_created?.name || (topicId ? '?' : 'General');
      const key = `${m.chat.id}:${topicId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      console.log(`Chat "${m.chat.title || m.chat.first_name || ''}"  TELEGRAM_CHAT_ID=${m.chat.id}` +
        (topicId ? `   topic "${topicName}" id=${topicId}` : '   General topic (no id needed)'));
    }
  }
  if (seen.size === 0) {
    console.log('No messages seen. Is the bot in the group? In a group it only sees commands like /id.');
  } else {
    console.log('\nPut the chat id and each topic id in .env, then run: node scripts/telegram-test.js');
  }
}

async function main() {
  const findMode = process.argv.includes('--find-ids');
  const settings = settingsLoader.load();
  const token = settings.telegram.botToken;
  if (settings.telegram.switchedOff) fail('TELEGRAM_ENABLED=false in .env. Remove it (or set true) to use Telegram.');
  if (!token) fail('TELEGRAM_BOT_TOKEN is not set in .env.');
  if (!findMode && !settings.telegram.chatId) fail('TELEGRAM_CHAT_ID is not set in .env. Run with --find-ids to see it.');

  telegram.init({ ...settings.telegram, botToken: token, chatId: settings.telegram.chatId || 'unset' });
  const bot = await checkBot();
  if (findMode) return findIds();
  return sendTests(settings, bot);
}

main().catch(err => fail(err.message));
