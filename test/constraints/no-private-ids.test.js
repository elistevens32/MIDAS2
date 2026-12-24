'use strict';

/**
 * No real account numbers or password hashes in the code, config or tests.
 * Account numbers belong in .env, logins in config/ui-users.json (both ignored
 * by git). Migrations 330, 335 and 337 are exempt: they have been applied, and
 * the startup schema check blocks entries if their text changes.
 */

const { it } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const ACCOUNT = /\b(?:DU[A-Z]?|DF|U)\d{6,9}\b/g;
// Made-up numbers: 0000011, 1234567, 7654321, 9999999, 10000001 and the like
const PLACEHOLDER = /^[A-Z]+(?:1?0{4}\d+|1234567?|7654321|(\d)\1{5,})$/;
const HASH = /\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}/;
const EXEMPT = /^migrations\/(330|335|337)_/;

it('tracked code, config and tests hold no real account number or password hash', () => {
  const files = execFileSync('git', ['ls-files', 'app.js', '.env.example', 'config', 'deploy', 'migrations', 'routes', 'rules', 'scripts', 'src', 'test', 'views'],
    { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(f => f && !EXEMPT.test(f));
  assert.ok(files.length > 200);
  const found = [];
  for (const f of files) {
    if (!fs.existsSync(path.join(ROOT, f))) continue;
    const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
    if ((text.match(ACCOUNT) || []).some(id => !PLACEHOLDER.test(id))) found.push(`${f}: account number`);
    if (HASH.test(text)) found.push(`${f}: password hash`);
  }
  assert.deepStrictEqual(found, []);
});

it('account numbers come from the environment, and a paper/live mix-up is refused', () => {
  const { loadAccountsYaml } = require('../../scripts/seed-accounts');
  const ids = (env) => loadAccountsYaml(env).map(a => [a.type, a.id, a.enabled]);
  assert.deepStrictEqual(ids({ IBKR_PAPER_ACCOUNT_ID: 'DU1234567', IBKR_LIVE_ACCOUNT_ID: 'U7654321' }),
    [['paper', 'DU1234567', true], ['live', 'U7654321', false]]);
  assert.deepStrictEqual(ids({}), [['paper', null, true], ['live', null, false]]);
  assert.throws(() => ids({ IBKR_PAPER_ACCOUNT_ID: 'U7654321' }), /wrong kind/);
  assert.throws(() => ids({ IBKR_LIVE_ACCOUNT_ID: 'DU1234567' }), /wrong kind/);
});

it('dashboard logins: stored as a hash in a private file, short passwords refused', () => {
  const bcrypt = require('bcryptjs');
  const users = require('../../src/ui/users');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'midas-users-')), 'u.json');
  assert.deepStrictEqual(users.load(file), []);
  assert.throws(() => users.setPassword('a', 'short', file), /at least 12/);
  users.setPassword('a', 'correct horse battery', file);
  users.setPassword('b', 'another long one', file);
  users.setPassword('a', 'changed to this one', file);
  const saved = users.load(file);
  assert.deepStrictEqual(saved.map(u => [u.id, u.username]), [[1, 'a'], [2, 'b']]);
  assert.ok(bcrypt.compareSync('changed to this one', saved[0].password));
  assert.ok(!bcrypt.compareSync('correct horse battery', saved[0].password));
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  fs.rmSync(path.dirname(file), { recursive: true });
  // git must never pick the real file up
  execFileSync('git', ['check-ignore', '-q', 'config/ui-users.json'], { cwd: ROOT });
});
