'use strict';

/**
 * Daily report: numbers from fills booked by the real order manager, the page,
 * the CSV, and the email against a fake mail server. Nothing leaves this
 * machine.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const net = require('net');
const tls = require('tls');
const fs = require('fs');
const os = require('os');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const path = require('path');
const express = require('express');

const fx = require('../helpers/h6-harness-fixture');
const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const report = require('../../src/reports/daily-report');
const render = require('../../src/reports/render');
const smtp = require('../../src/reports/smtp');
const email = require('../../src/reports/daily-email');
const worksheet = require('../../src/reports/worksheet');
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

/** Read a zip through its directory, the way a spreadsheet program does. */
function unzip(file) {
  const out = {};
  const end = file.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  let at = file.readUInt32LE(end + 16);
  for (let n = file.readUInt16LE(end + 10); n > 0; n--) {
    const size = file.readUInt32LE(at + 20);
    const nameLength = file.readUInt16LE(at + 28);
    const start = file.readUInt32LE(at + 42);
    const name = file.toString('utf8', at + 46, at + 46 + nameLength);
    const data = start + 30 + nameLength;
    out[name] = zlib.inflateRawSync(file.subarray(data, data + size)).toString('utf8');
    at += 46 + nameLength;
  }
  return out;
}

describe('options', () => {
  const { groupIntoTrades } = require('../../src/logging/attribution');
  const fill = (action, con_id, price_cents, filled_at) => ({
    action, con_id, price_cents, filled_at, symbol: 'SPY', sec_type: 'OPT', multiplier: 100,
    quantity: 2, commission_cents: 130, execution_id: `${con_id}-${filled_at}`, decision_price_cents: price_cents - 1
  });
  it('a contract counts 100 shares, and a call and a put on one symbol are two trades', () => {
    const trades = groupIntoTrades([fill('BUY', 1, 250, 1), fill('BUY', 2, 300, 2), fill('SELL', 1, 400, 3), fill('SELL', 2, 200, 4)]);
    assert.deepStrictEqual(trades.map(t => [t.symbol, t.isLong, t.quantity, t.entryPrice, t.exitPrice, t.netPnLCents]), [
      ['SPY', true, 2, 250, 400, 30000 - 260],
      ['SPY', true, 2, 300, 200, -20000 - 260]
    ]);
    assert.strictEqual(trades[0].slippageCents, 200 - 200, 'one cent worse in, one cent better out');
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

  /** Live minutes from the open: 1-minute bars, a heartbeat, and a decision per strategy. */
  function watchDay(day, instanceIds, { from = 0, to = 390, bars = true, lateBy = 0, outcome = 'no_signal' } = {}) {
    db.transaction(() => {
      for (let m = from; m < to; m++) {
        const at = et(2026, 12, day, 9, 30 + m);
        if (bars) db.run(`INSERT INTO bars (symbol, con_id, timeframe, open_time, open_cents, high_cents, low_cents, close_cents, volume, source, created_at)
          VALUES ('SPY', 756733, '1m', ?, 1, 1, 1, 1, 1, 'live', ?)`, [at, at + 60000 + lateBy]);
        db.run("INSERT INTO events (type, source, created_at) VALUES ('heartbeat', 't', ?)", [at]);
        for (const id of instanceIds) {
          db.run(`INSERT INTO decision_log (account_id, tick_timestamp, bar_timestamp, instance_id, con_id, symbol, outcome, created_at)
            VALUES (?, ?, ?, ?, 756733, 'SPY', ?, ?)`, [fx.ACCOUNT, at + 5000, at + 5000, id, outcome, at + 10000]);
        }
      }
    });
  }

  before(() => {
    fx.setup();
    report._reset();
    strategy('orb-v1', 'orb');
    strategy('orb-v2', 'orb');
    strategy('idle', 'primary-day');
    const all = ['orb-v1', 'orb-v2', 'idle'];
    watchDay(23, all, { from: 1 }); // the first bar takes a moment
    watchDay(21, all);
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
    assert.match(render.headline(report.build('2026-12-21')), /^No trades closed\. 3 strategies watched the market all day\.$/);
    assert.strictEqual(render.headline(report.build('2026-12-25')), 'The market was closed for Christmas Day.');
    assert.match(render.subject(report.build('2026-12-23')), /^MIDAS Wed, Dec 23: \+\$/);
  });

  it('a day without live prices is a problem, not a quiet day', () => {
    // December 17: MIDAS ran, but nothing arrived until everything was backfilled in the evening
    watchDay(17, [], { lateBy: 8 * 3600000 });
    let r = report.build('2026-12-17');
    assert.strictEqual(r.watch.status, 'none');
    assert.strictEqual(render.headline(r), 'Problem: the strategies could not watch the market. No trades closed.');
    assert.match(render.subject(r), /^MIDAS Thu, Dec 17: PROBLEM, strategies could not watch the market, no trades$/);
    assert.match(r.notes[0], /out of 6h 30m: .*idle not at all/);
    assert.match(r.notes[1], /MIDAS itself was running, so/);
    const html = render.body(r);
    assert.ok(html.indexOf('Check these') < html.indexOf('Today by strategy'), 'the problem comes first');
    assert.match(render.text(r), /Problem: .*[\s\S]*not at all/);

    // December 16: nothing at all, not even MIDAS
    r = report.build('2026-12-16');
    assert.strictEqual(r.watch.status, 'none');
    assert.match(r.notes[1], /MIDAS itself was running for 0m/);
  });

  it('part of a day, a strategy that fails, and prices without 1-minute bars', () => {
    watchDay(15, ['orb-v1', 'orb-v2', 'idle'], { from: 260 });
    let r = report.build('2026-12-15');
    assert.strictEqual(r.watch.status, 'partial');
    assert.match(render.subject(r), /PROBLEM, live prices for only 2h 10m of 6h 30m, no trades/);
    assert.match(r.notes[1], /running for 2h 10m/);

    watchDay(14, ['orb-v1', 'orb-v2']);
    watchDay(14, ['idle'], { bars: false, outcome: 'error' });
    r = report.build('2026-12-14');
    assert.deepStrictEqual(r.watch.byInstance, { 'orb-v1': 390, 'orb-v2': 390, idle: 0 });
    assert.strictEqual(r.watch.status, 'partial');

    watchDay(11, ['orb-v1', 'orb-v2', 'idle'], { bars: false });
    assert.strictEqual(report.build('2026-12-11').watch.status, 'none');
  });

  it('orders that could not be sent and paused strategies are named', () => {
    watchDay(10, ['orb-v1', 'orb-v2', 'idle']);
    const at = et(2026, 12, 10, 11);
    db.run(`INSERT INTO decision_log (account_id, tick_timestamp, instance_id, con_id, symbol, outcome, created_at)
      VALUES (?, ?, 'orb-v1', 756733, 'SPY', 'rejected_at_adapter', ?)`, [fx.ACCOUNT, at, at]);
    db.run("INSERT INTO events (type, source, detail, created_at) VALUES ('circuit_opened', 't', ?, ?)", [JSON.stringify({ instanceId: 'idle' }), at]);
    const { notes, watch } = report.build('2026-12-10');
    assert.strictEqual(watch.status, 'full');
    assert.deepStrictEqual(notes, ['orb-v1 wanted to trade, but its orders could not be sent (1 try).', 'idle was paused by MIDAS after repeated errors.']);
  });

  it('a short day is measured to 13:00', () => {
    assert.strictEqual(report.build('2026-12-24').watch.sessionMinutes, 210);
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

  it('worksheet: summary, trades of the day, all trades, and daily history', async () => {
    const res = await fetch(`${base}/reports/daily.xlsx?date=2026-12-23`);
    assert.strictEqual(res.headers.get('content-disposition'), 'attachment; filename="midas-report-2026-12-23.xlsx"');
    const files = unzip(Buffer.from(await res.arrayBuffer()));
    for (const name of ['Summary', 'Trades today', 'All trades', 'Daily P&amp;L']) assert.ok(files['xl/workbook.xml'].includes(`name="${name}"`), name);
    const rows = n => (files[`xl/worksheets/sheet${n}.xml`].match(/<row /g) || []).length;
    assert.strictEqual(rows(2), 1 + 4, 'three real trades and one test, as in the CSV');
    assert.strictEqual(rows(3), 1 + 6, 'nothing from the 24th');
    const { days } = report.history(report.build('2026-12-23'));
    const v1 = days.filter(d => d.instanceId === 'orb-v1');
    assert.deepStrictEqual(v1.map(d => d.date), ['2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23']);
    assert.strictEqual(v1[3].cumulativeCents, 20000 - fee(100, 100, 100, 100, 100, 100));
    // One second past 10 AM New York on 2026-12-23, as a spreadsheet date
    assert.ok(files['xl/worksheets/sheet2.xml'].includes(`<v>${Date.UTC(2026, 11, 23, 10, 0, 1) / 86400000 + 25569}</v>`));
  });

  it('names from the database are escaped, and cannot become formulas in the CSV', () => {
    const r = report.build('2026-12-23');
    r.strategies[0].id = '<img src=x>';
    r.trades[0].instanceId = '=HYPERLINK("x")';
    assert.ok(!render.emailHtml(r).includes('<img'));
    const sheet = unzip(worksheet.build(r))['xl/worksheets/sheet2.xml'];
    assert.ok(sheet.includes('=HYPERLINK(&quot;x&quot;)') && !sheet.includes('<f>'), 'stored as text');
    assert.ok(render.csv(r).includes(`"'=HYPERLINK(""x"")"`));
  });

  const ENV = { REPORT_EMAIL_TO: 'to@example.com', REPORT_SMTP_USER: 'from@example.com', REPORT_SMTP_PASSWORD: 'app-pass' };

  it('email: off without settings, once a day, with the worksheet, keeps trying, then an alert', async () => {
    const sent = []; const alerts = []; let fail = 0; let waited = 0;
    const deps = {
      send: async (s, m) => { if (fail-- > 0) throw new Error('Mail connection failed: x'); sent.push(m); },
      wait: async (ms) => { waited += ms; }, alert: (key, text) => alerts.push(text)
    };
    assert.match((await email.sendDaily('2026-12-23', { env: {}, deps })).reason, /REPORT_SMTP_PASSWORD/);
    assert.strictEqual((await email.sendDaily('2026-12-23', { env: { ...ENV, REPORT_EMAIL_ENABLED: 'false' }, deps })).reason, 'switched off');
    fail = 2;
    assert.strictEqual((await email.sendDaily('2026-12-23', { env: ENV, deps })).sent, true);
    assert.strictEqual((await email.sendDaily('2026-12-23', { env: ENV, deps })).reason, 'already sent');
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].attachments[0].filename, 'midas-report-2026-12-23.xlsx');
    fail = 9; waited = 0;
    assert.strictEqual((await email.sendDaily('2026-12-22', { env: ENV, deps })).sent, false);
    assert.ok(waited > 6 * 3600000, 'an outage of some hours does not lose the email');
    assert.strictEqual(alerts.length, 1);
    assert.ok(!alerts[0].includes('app-pass'));
    fail = 0;
    assert.match((await email.sendDaily('2026-12-22', { env: ENV, deps, test: true })).subject, /^TEST MIDAS/);
    assert.strictEqual(email.sentAt('2026-12-22'), null, 'a test does not replace the real email');
  });

  it('a strategy with larger positions is measured on its own capital', () => {
    db.run("UPDATE strategy_instances SET enabled = 1 WHERE id = 'level-bounce-SPY'"); // added by migration 381
    const r = report.build('2026-12-23');
    const capital = Object.fromEntries(r.strategies.map(s => [s.id, s.capitalCents]));
    assert.strictEqual(capital['level-bounce-SPY'], 10000000);
    assert.strictEqual(capital['orb-v1'], 2500000);
    assert.strictEqual(r.total.capitalCents, 17500000, 'three at $25,000 and one at $100,000');
    assert.strictEqual(r.total.all.returnPct, (r.total.all.netCents / 17500000) * 100);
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

  it('attachments arrive unchanged beside the text and HTML', () => {
    const content = Buffer.from([0, 255, 13, 10, 46, 13, 10]);
    const m = smtp.buildMessage({ ...SETTINGS, ...MESSAGE, attachments: [{ filename: 'a.xlsx', type: 'application/x', content }] });
    assert.match(m, /multipart\/mixed[\s\S]*multipart\/alternative/);
    assert.ok(m.includes(`filename="a.xlsx"\r\n\r\n${content.toString('base64')}\r\n--midas-`));
    assert.throws(() => smtp.buildMessage({ ...SETTINGS, ...MESSAGE, attachments: [{ filename: 'a"\r\nX: y', type: 'x', content }] }), /Bad attachment/);
  });

  it('port 587: encrypts before the sign-in, and refuses a certificate it cannot trust', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-smtp-'));
    const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')];
    const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost', '-keyout', key, '-out', cert]);
    if (made.status !== 0) { fs.rmSync(dir, { recursive: true }); t.skip('no openssl'); return; }
    const pem = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
    fs.rmSync(dir, { recursive: true });

    const seen = [];
    const answer = (s, secure) => {
      let data = false; let buf = '';
      s.on('error', () => {});
      s.on('data', function onData(c) {
        buf += c;
        for (let i; (i = buf.indexOf('\r\n')) >= 0;) {
          const line = buf.slice(0, i); buf = buf.slice(i + 2);
          if (data) { if (line === '.') { data = false; s.write('250 queued\r\n'); } continue; }
          seen.push([secure, line.split(' ')[0]]);
          if (line === 'STARTTLS') {
            s.removeListener('data', onData);
            s.write('220 go\r\n');
            answer(new tls.TLSSocket(s, { isServer: true, ...pem }), true);
            return;
          }
          if (line.startsWith('AUTH')) s.write('235 ok\r\n');
          else if (line === 'DATA') { data = true; s.write('354 go\r\n'); }
          else s.write('250 ok\r\n');
        }
      });
    };
    const srv = net.createServer((s) => { s.write('220 ready\r\n'); answer(s, false); });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const options = { startTls: true, connect: () => net.connect(srv.address().port, '127.0.0.1'), timeoutMs: 3000 };
    await smtp.send({ ...SETTINGS, host: 'localhost', port: 587 }, MESSAGE, { ...options, tlsOptions: { ca: pem.cert } });
    assert.deepStrictEqual(seen.slice(0, 4), [[false, 'EHLO'], [false, 'STARTTLS'], [true, 'EHLO'], [true, 'AUTH']]);
    seen.length = 0;
    await assert.rejects(smtp.send({ ...SETTINGS, host: 'localhost', port: 587 }, MESSAGE, options), /Mail connection failed: self.signed/);
    assert.ok(!seen.some(([, verb]) => verb === 'AUTH'));
    srv.close();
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
    await assert.rejects(smtp.send({ ...SETTINGS, host: '127.0.0.1', port: f.srv.address().port }, MESSAGE, { timeoutMs: 3000 }), /Mail connection failed|closed|refused at encryption/);
    f.srv.close();
    assert.ok(!f.seen.commands.some(c => c.startsWith('AUTH')));
  });
});
