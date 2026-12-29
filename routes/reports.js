'use strict';

/**
 * Daily report pages.
 *
 * GET  /reports/daily?date=YYYY-MM-DD   the report (default: last closed day)
 * GET  /reports/daily.csv?date=         that day's trades
 * GET  /reports/daily.xlsx?date=        the worksheet that the email attaches
 * GET  /reports/daily.json?date=        the numbers
 * POST /reports/daily/email             email the report now { date }
 */

const express = require('express');
const router = express.Router();
const clock = require('../src/core/clock');
const marketDay = require('../src/core/market-day');
const dailyReport = require('../src/reports/daily-report');
const dailyEmail = require('../src/reports/daily-email');
const render = require('../src/reports/render');
const worksheet = require('../src/reports/worksheet');

/** The asked-for date, or null if it is not a real one up to today. */
function dateOf(value) {
  if (!value) return dailyReport.lastClosedDay(clock.now());
  const s = String(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || marketDay.addDays(s, 0) !== s) return null;
  return s <= marketDay.marketDate(clock.now()) ? s : null;
}

function withReport(handler) {
  return (req, res) => {
    const date = dateOf(req.query.date);
    if (!date) return res.status(400).json({ error: 'date must be a past day, as YYYY-MM-DD' });
    try {
      return handler(req, res, dailyReport.build(date));
    } catch (err) {
      console.error('[Reports] Daily report failed:', err);
      return res.status(500).json({ error: err.message });
    }
  };
}

const stepDay = (date, step) => {
  let d = date;
  do { d = marketDay.addDays(d, step); } while (!dailyReport.isTradingDay(d));
  return d;
};

router.get('/', (req, res) => res.redirect('/reports/daily'));

router.get('/daily', withReport((req, res, report) => {
  const next = stepDay(report.date, 1);
  const email = dailyEmail.settings();
  res.render('pages/reports/daily', {
    title: `Daily report ${report.date} - MIDAS`,
    date: report.date,
    today: marketDay.marketDate(clock.now()),
    longDate: render.longDate(report.date),
    previous: stepDay(report.date, -1),
    next: next <= marketDay.marketDate(clock.now()) ? next : null,
    body: render.body(report),
    email: { ready: email.ready, reason: email.reason, sentAt: dailyEmail.sentAt(report.date) }
  });
}));

router.get('/daily.json', withReport((req, res, report) => res.json(report)));

router.get('/daily.csv', withReport((req, res, report) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="midas-trades-${report.date}.csv"`);
  res.send(render.csv(report));
}));

router.get('/daily.xlsx', withReport((req, res, report) => {
  const file = worksheet.build(report);
  res.setHeader('Content-Type', worksheet.MIME);
  res.setHeader('Content-Disposition', `attachment; filename="${worksheet.filename(report)}"`);
  res.send(file);
}));

router.post('/daily/email', async (req, res) => {
  const date = dateOf(req.body && req.body.date);
  if (!date) return res.status(400).json({ error: 'date must be a past day, as YYYY-MM-DD' });
  // One try, so the button answers quickly
  const result = await dailyEmail.sendDaily(date, { again: true, attempts: 1 });
  return res.status(result.sent ? 200 : 502).json(result);
});

module.exports = router;
