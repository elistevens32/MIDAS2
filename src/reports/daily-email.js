'use strict';

/**
 * Send the daily report by email, once per market day.
 *
 * Off until these are set in .env (see .env.example):
 *   REPORT_EMAIL_TO       where the report goes (comma-separated for more)
 *   REPORT_SMTP_USER      the sending account
 *   REPORT_SMTP_PASSWORD  its app password
 * Optional: REPORT_SMTP_HOST (smtp.gmail.com), REPORT_SMTP_PORT (587),
 *   REPORT_EMAIL_FROM (the sending account), REPORT_EMAIL_ENABLED=false.
 */

const systemKv = require('../core/system-kv');
const eventLog = require('../core/event-log');
const clock = require('../core/clock');
const dailyReport = require('./daily-report');
const render = require('./render');
const smtp = require('./smtp');
const worksheet = require('./worksheet');

// Nobody is there to press "Email it now", so keep trying for about 7 hours
const RETRY_MINUTES = [1, 5, 15, 60, 120, 240];

function settings(env = process.env) {
  const value = k => String(env[k] || '').trim();
  const user = value('REPORT_SMTP_USER');
  const s = {
    host: value('REPORT_SMTP_HOST') || 'smtp.gmail.com',
    port: Number(value('REPORT_SMTP_PORT')) || 587,
    user,
    password: value('REPORT_SMTP_PASSWORD'),
    from: value('REPORT_EMAIL_FROM') || user,
    to: value('REPORT_EMAIL_TO').split(',').map(a => a.trim()).filter(Boolean)
  };
  const missing = [
    !s.to.length && 'REPORT_EMAIL_TO', !s.user && 'REPORT_SMTP_USER', !s.password && 'REPORT_SMTP_PASSWORD'
  ].filter(Boolean);
  const off = value('REPORT_EMAIL_ENABLED').toLowerCase() === 'false';
  return { ...s, ready: !off && missing.length === 0, reason: off ? 'switched off' : missing.length ? `not set: ${missing.join(', ')}` : null };
}

const sentKey = date => `daily_report_email_${date}`;
const sentAt = date => systemKv.get(sentKey(date)) || null;

/** The worksheet; without it the email still goes out. */
function attachments(report) {
  try {
    return [{ filename: worksheet.filename(report), type: worksheet.MIME, content: worksheet.build(report) }];
  } catch (err) {
    console.error(`[REPORT] Worksheet failed, sending the email without it: ${err.message}`);
    report.notes.push('The worksheet could not be made, so it is not attached.');
    return [];
  }
}

/**
 * Send the report for one day unless it already went out.
 *
 * @param {string} date - YYYY-MM-DD
 * @param {object} [options] - { again: send even if sent before, attempts, deps (tests),
 *   test: mark the subject as a test and do not count it as the day's email }
 * @returns {Promise<{sent: boolean, reason?: string, subject?: string}>} never rejects
 */
async function sendDaily(date, options = {}) {
  const deps = {
    send: smtp.send,
    wait: ms => new Promise(r => setTimeout(r, ms)),
    alert: (key, text, severity) => require('../notifications').alert(key, text, severity),
    ...options.deps
  };
  const s = settings(options.env);
  if (!s.ready) return { sent: false, reason: s.reason };
  if (!options.again && sentAt(date)) return { sent: false, reason: 'already sent' };

  let error = null;
  const attempts = options.attempts || RETRY_MINUTES.length + 1;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      // Built again on each attempt: a commission may have arrived meanwhile
      const report = dailyReport.build(date);
      const subject = `${options.test ? 'TEST ' : ''}${render.subject(report)}`;
      const files = attachments(report); // first: it may add a note to the report
      await deps.send(s, { subject, text: render.text(report), html: render.emailHtml(report), attachments: files });
      if (options.test) return { sent: true, subject };
      systemKv.set(sentKey(date), clock.now(), clock.now());
      eventLog.logEvent('daily_report_email', 'reports/daily-email', { date, attempt });
      return { sent: true, subject };
    } catch (err) {
      error = err;
      console.error(`[REPORT] Daily email attempt ${attempt} of ${attempts} failed: ${err.message}`);
      if (/refused at (sign-in|recipient|sender)/.test(err.message)) break; // trying again cannot help
      if (attempt < attempts) await deps.wait(RETRY_MINUTES[attempt - 1] * 60000);
    }
  }
  eventLog.logEvent('daily_report_email_failed', 'reports/daily-email', { date, error: error.message });
  deps.alert('report.email_failed', `The daily report email for ${date} did not go out: ${error.message}. The report is on the Reports page in MIDAS.`, 'warning');
  return { sent: false, reason: error.message };
}

module.exports = { settings, sendDaily, sentAt };
