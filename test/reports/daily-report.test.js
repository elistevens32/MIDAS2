'use strict';

/**
 * Daily report: numbers from fills booked by the real order manager, the page,
 * the CSV, and the email against a fake mail server. Nothing leaves this
 * machine.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const net = require('net');
const path = require('path');
const express = require('express');

const fx = require('../helpers/h6-harness-fixture');
const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const report = require('../../src/reports/daily-report');
const render = require('../../src/reports/render');
const smtp = require('../../src/reports/smtp');
const email = require('../../src/reports/daily-email');
const reporting = require('../../src/scheduler/handlers/reporting');

const et = (y, m, d, h, min = 0) => Date.UTC(y, m - 1, d, h + 5, min); // winter
const fee = (...shares) => shares.reduce((s, n) => s + Math.round(fx.ibkrCommission(n) * 100), 0);

describe('dates', () => {
  it('last closed day: before and after the close, weekends, Christmas', () => {
    const at = (...a) => report.lastClosedDay(et(...a));
    assert.strictEqual(at(2026, 12, 23, 15, 59), '2026-12-22');
    assert.strictEqual(at(2026, 12, 23, 16, 35), '2026-12-23');
    assert.strictEqual(at(2026, 12, 24, 13, 35), '2026-12-24', 'closes at 13:00 on Christmas Eve');
    assert.strictEqual(at(2026, 12, 25, 18), '2026-12-24');
    assert.strictEqual(at(2026, 12, 28, 9), '2026-12-24');
  });
  it('weeks start on Monday, quarters in January, April, July, October', () => {
    assert.deepStrictEqual(report.periodStarts('2026-12-23'), { week: '2026-12-21', month: '2026-12-01', quarter: '2026-10-01' });
    assert.strictEqual(report.periodStarts('2027-01-03').week, '2026-12-28');
  });
  it('trading days skip weekends and holidays', () => {
    assert.deepStrictEqual(report.tradingDays('2026-12-23', '2026-12-29'), ['2026-12-23', '2026-12-24', '2026-12-28', '2026-12-29']);
  });
});

describe('ratios', () => {
  it('Sharpe and Calmar match a hand calculation, and wait for 20 days', () => {
    const daily = Array.from({ length: 20 }, (_, i) => (i % 2 ? 10000 : -5000)); // mean $25, on $25,000
    const r = report.ratios(daily, 2500000, 5000);
    const sd = Math.sqrt((20 * 7500 ** 2) / 19);
    assert.ok(Math.abs(r.sharpe - (2500 / sd) * Math.sqrt(252)) < 1e-9);
    assert.ok(Math.abs(r.calmar - (0.001 * 252) / 0.002) < 1e-9);
    assert.deepStrictEqual(report.ratios(daily.slice(1), 2500000, 5000), { days: 19, sharpe: null, calmar: null });
    assert.strictEqual(report.ratios(new Array(20).fill(0), 2500000, 0).sharpe, null, 'no variation, no ratio');
  });
  it('drawdown is measured from the peak, starting at zero', () => {
    const t = n => ({ netPnLCents: n, grossPnLCents: n, commissionCents: 0, slippageCents: 0 });
    assert.strictEqual(report.stats([t(-100), t(300), t(-250), t(50)]).maxDrawdownCents, 250);
    assert.strictEqual(report.stats([t(-100), t(300), t(-250), t(50)]).drawdownCents, 200);
    assert.strictEqual(report.stats([t(-100)]).maxDrawdownCents, 100);
  });
});

describe('report, page and email', () => {
  let server, base;
  const get = async p => { const r = await fetch(base + p); return { status: r.status, type: r.headers.get('content-type'), text: await r.text() }; };

  function strategy(id, name) {
    db.run(`INSERT INTO strategy_instances (id, strategy_name, version, category, account_id, symbols, timeframes, enabled, created_at)
            VALUES (?, ?, 'v1', 'dayTrade', ?, '["SPY"]', '["1m"]', 1, 0)`, [id, name, fx.ACCOUNT]);
  }
  function trade(instanceId, qty, entry, exit) {
    const e = fx.submitOrder({ action: 'BUY', quantity: qty, decisionPriceCents: entry * 100, instanceId });
    fx.fill(e, qty, entry);
    fx.fill(fx.submitOrder({ action: 'SELL', quantity: qty, decisionPriceCents: exit * 100, isEntry: false, instanceId }), qty, exit);
  }

  before(() => {
    fx.setup();
    report._reset();
    strategy('orb-v1', 'orb');
    strategy('orb-v2', 'orb');
    strategy('idle', 'primary-day');
    fx.setTime(et(2026, 12, 18, 10)); trade('orb-v1', 100, 450, 452);  // Friday of the week before
    fx.setTime(et(2026, 12, 22, 10)); trade('orb-v1', 100, 450, 449);
    fx.setTime(et(2026, 12, 23, 10)); trade('orb-v1', 100, 450, 451);
    fx.setTime(et(2026, 12, 23, 11)); trade('orb-v2', 50, 450, 449);
    fx.setTime(et(2026, 12, 23, 12)); trade(fx.INSTANCE, 1, 450, 440);  // Control: not counted
    fx.setTime(et(2026, 12, 23, 23)); trade('orb-v2', 10, 450, 455);    // 11 PM New York is still the 23rd
    fx.setTime(et(2026, 12, 24, 10)); trade('orb-v1', 100, 450, 500);   // the day after: not in the 23rd's report
    clock.setTestTime(et(2026, 12, 24, 20));
    const app = express();
    app.set('views', path.join(__dirname, '../../views'));
    app.set('view engine', 'ejs');
    app.use(express.json());
    app.use((req, res, next) => { res.locals.user = { username: 'test' }; res.locals.messages = {}; res.locals.phase = 0; next(); });
    app.use('/reports', require('../../routes/reports'));
    server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => { server.close(); fx.teardown(); });

  it('per strategy and total, net of commissions, best first, tests apart', () => {
    const r = report.build('2026-12-23');
    assert.deepStrictEqual(r.strategies.map(s => s.id), ['orb-v1', 'idle', 'orb-v2', 'harness-SPY']);
    const [v1, idle, v2, control] = r.strategies;
    assert.strictEqual(v1.today.netCents, 10000 - fee(100, 100));
    assert.strictEqual(v1.netCents.week, -fee(100, 100, 100, 100));
    assert.strictEqual(v1.netCents.all, 20000 - fee(100, 100, 100, 100, 100, 100));
    assert.strictEqual(v1.all.maxDrawdownCents, 10000 + fee(100, 100));
    assert.strictEqual(v2.today.trades, 2, 'the 11 PM trade belongs to the 23rd');
    assert.strictEqual(v2.today.netCents, -5000 + 5000 - fee(50, 50, 10, 10));
    assert.strictEqual(idle.today.trades, 0);
    assert.strictEqual(control.isTest, true);
    assert.strictEqual(r.total.today.netCents, v1.today.netCents + v2.today.netCents);
    assert.strictEqual(r.total.today.trades, 3);
    assert.strictEqual(r.total.all.returnPct, (r.total.all.netCents / (3 * 2500000)) * 100);
    assert.strictEqual(v1.all.days, 4, 'Dec 18, 21, 22 and 23');
    assert.strictEqual(r.openPositions, null, 'positions are only known now, not for a past day');
  });

  it('says what makes the numbers uncertain', () => {
    assert.deepStrictEqual(report.build('2026-12-23').notes, []);
    db.run("UPDATE fills SET commission_cents = NULL WHERE id = (SELECT MAX(id) FROM fills WHERE instance_id = 'orb-v2')");
    db.run("INSERT INTO events (type, source, detail, created_at) VALUES ('process_gap', 't', ?, ?)", [JSON.stringify({ gapMs: 1200000, matters: true }), et(2026, 12, 23, 12)]);
    const { notes } = report.build('2026-12-23');
    assert.match(notes[0], /1 fill\(s\) have no commission/);
    assert.match(notes[1], /not running 1 time\(s\) during trading, 20 minutes/);
  });

  it('headlines for a trading day, a quiet day and a holiday', () => {
    assert.match(render.headline(report.build('2026-12-23')), /^\+\$9\d\.\d\d net on 3 trades, after \$/);
    assert.match(render.headline(report.build('2026-12-21')), /^No trades closed\. 3 strategies/);
    assert.strictEqual(render.headline(report.build('2026-12-25')), 'The market was closed for Christmas Day.');
    assert.match(render.subject(report.build('2026-12-23')), /^MIDAS Wed, Dec 23: \+\$/);
  });

  it('the page, the CSV and bad dates', async () => {
    const page = await get('/reports/daily?date=2026-12-23');
    assert.strictEqual(page.status, 200, page.text.slice(0, 300));
    assert.match(page.text, /orb-v1/);
    assert.match(page.text, /day 4 of 20/);
    assert.match(page.text, /Plumbing tests, not counted above/);
    assert.match(page.text, /daily email is off \(not set: REPORT_EMAIL_TO/);
    assert.match(page.text, /date=2026-12-22/);
    const csv = await get('/reports/daily.csv?date=2026-12-23');
    assert.match(csv.type, /text\/csv/);
    assert.strictEqual(csv.text.trim().split('\n').length, 1 + 4);
    for (const bad of ['2026-13-01', '2026-02-30', '2027-01-01', "x'--"]) {
      assert.strictEqual((await get(`/reports/daily?date=${encodeURIComponent(bad)}`)).status, 400, bad);
    }
    assert.strictEqual(JSON.parse((await get('/reports/daily.json')).text).date, '2026-12-24', 'default: the last closed day');
  });

  it('names from the database are escaped, and cannot become formulas in the CSV', () => {
    const r = report.build('2026-12-23');
    r.strategies[0].id = '<img src=x>';
    r.trades[0].instanceId = '=HYPERLINK("x")';
    assert.ok(!render.emailHtml(r).includes('<img'));
    assert.ok(render.csv(r).includes(`"'=HYPERLINK(""x"")"`));
  });

  const ENV = { REPORT_EMAIL_TO: 'to@example.com', REPORT_SMTP_USER: 'from@example.com', REPORT_SMTP_PASSWORD: 'app-pass' };

  it('email: off without settings, once a day, three tries, then an alert', async () => {
    const sent = []; const alerts = []; let fail = 0;
    const deps = {
      send: async (s, m) => { if (fail-- > 0) throw new Error('Mail connection failed: x'); sent.push(m); },
      wait: async () => {}, alert: (key, text) => alerts.push(text)
    };
    assert.match((await email.sendDaily('2026-12-23', { env: {}, deps })).reason, /REPORT_SMTP_PASSWORD/);
    assert.strictEqual((await email.sendDaily('2026-12-23', { env: { ...ENV, REPORT_EMAIL_ENABLED: 'false' }, deps })).reason, 'switched off');
    fail = 2;
    assert.strictEqual((await email.sendDaily('2026-12-23', { env: ENV, deps })).sent, true);
    assert.strictEqual((await email.sendDaily('2026-12-23', { env: ENV, deps })).reason, 'already sent');
    assert.strictEqual(sent.length, 1);
    fail = 9;
    assert.strictEqual((await email.sendDaily('2026-12-22', { env: ENV, deps })).sent, false);
    assert.strictEqual(alerts.length, 1);
    assert.ok(!alerts[0].includes('app-pass'));
  });

  it('the scheduled task answers at once and sends nothing without settings', async () => {
    for (const k of Object.keys(ENV)) assert.strictEqual(process.env[k], undefined);
    assert.deepStrictEqual(await reporting.dailyReport({ timestamp: et(2026, 12, 23, 16, 35) }), { date: '2026-12-23' });
  });
});

describe('smtp', () => {
  function fakeServer(answers = {}) {
    const seen = { commands: [], message: null };
    const srv = net.createServer((s) => {
      let data = false; let buf = '';
      s.write('220 fake ready\r\n');
      s.on('error', () => {});
      s.on('data', (c) => {
        buf += c;
        for (;;) {
          const sep = data ? '\r\n.\r\n' : '\r\n';
          const i = buf.indexOf(sep);
          if (i < 0) return;
          const line = buf.slice(0, i); buf = buf.slice(i + sep.length);
          if (data) { seen.message = line; data = false; s.write('250 queued\r\n'); continue; }
          seen.commands.push(line);
          const verb = line.split(' ')[0];
          if (answers[verb]) s.write(`${answers[verb]}\r\n`);
          else if (verb === 'EHLO') s.write('250-fake\r\n250 AUTH PLAIN\r\n');
          else if (verb === 'AUTH') s.write('235 ok\r\n');
          else if (verb === 'DATA') { data = true; s.write('354 go\r\n'); }
          else s.write(verb === 'QUIT' ? '221 bye\r\n' : '250 ok\r\n');
        }
      });
    });
    return new Promise(r => srv.listen(0, '127.0.0.1', () => r({ srv, seen, connect: () => net.connect(srv.address().port, '127.0.0.1') })));
  }
  const SETTINGS = { host: 'x', user: 'from@example.com', password: 'app-pass', from: 'from@example.com', to: ['a@example.com', 'b@example.com'] };
  const MESSAGE = { subject: 'MIDAS +$1 · day', text: 'plain é', html: '<p>html</p>' };

  it('delivers one message to every recipient', async () => {
    const f = await fakeServer();
    await smtp.send(SETTINGS, MESSAGE, { connect: f.connect });
    f.srv.close();
    assert.deepStrictEqual(f.seen.commands.filter(c => /^(MAIL|RCPT)/.test(c)), ['MAIL FROM:<from@example.com>', 'RCPT TO:<a@example.com>', 'RCPT TO:<b@example.com>']);
    assert.strictEqual(Buffer.from(f.seen.commands.find(c => c.startsWith('AUTH')).split(' ')[2], 'base64').toString(), '\0from@example.com\0app-pass');
    const parts = f.seen.message.split(/--midas-\w+/).map(p => p.split('\r\n\r\n')[1]).filter(Boolean).map(b => Buffer.from(b, 'base64').toString());
    assert.deepStrictEqual(parts.slice(-2), ['plain é', '<p>html</p>']);
    assert.ok(f.seen.message.split('\r\n').every(l => l.length <= 200));
  });

  it('a refused sign-in is an error without the password', async () => {
    const f = await fakeServer({ AUTH: '535 bad credentials' });
    await assert.rejects(smtp.send(SETTINGS, MESSAGE, { connect: f.connect }), (e) => /refused at sign-in: 535/.test(e.message) && !e.message.includes('app-pass'));
    f.srv.close();
  });

  it('no answer times out, and addresses cannot smuggle commands', async () => {
    const srv = net.createServer(() => {});
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    await assert.rejects(smtp.send(SETTINGS, MESSAGE, { connect: () => net.connect(srv.address().port, '127.0.0.1'), timeoutMs: 100 }), /in time/);
    srv.close();
    assert.throws(() => smtp.buildMessage({ ...SETTINGS, ...MESSAGE, to: ['a@example.com>\r\nDATA'] }), /Not an email address/);
  });

  it('the default connection insists on TLS', async () => {
    const f = await fakeServer(); // speaks plain text
    await assert.rejects(smtp.send({ ...SETTINGS, host: '127.0.0.1', port: f.srv.address().port }, MESSAGE, { timeoutMs: 3000 }), /Mail connection failed|closed/);
    f.srv.close();
    assert.ok(!f.seen.commands.some(c => c.startsWith('AUTH')));
  });
});
