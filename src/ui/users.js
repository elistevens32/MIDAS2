'use strict';

/**
 * Dashboard logins, from config/ui-users.json (not in git):
 *   [{ "id": 1, "username": "...", "password": "<bcrypt hash>" }]
 * Written by scripts/set-ui-password.js. No file means nobody can log in.
 */

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const FILE = path.join(__dirname, '..', '..', 'config', 'ui-users.json');
const MIN_LENGTH = 12;

function load(file = FILE) {
  if (!fs.existsSync(file)) return [];
  try {
    const users = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(users) ? users : [];
  } catch (err) {
    console.error(`[UI] config/ui-users.json cannot be read (${err.message}); nobody can log in`);
    return [];
  }
}

/** Add a login or change its password. */
function setPassword(username, password, file = FILE) {
  if (!username) throw new Error('A username is needed.');
  if (!password || password.length < MIN_LENGTH) throw new Error(`Use at least ${MIN_LENGTH} characters.`);
  const users = load(file);
  const hash = bcrypt.hashSync(password, 12);
  const user = users.find(u => u.username === username);
  if (user) user.password = hash;
  else users.push({ id: users.reduce((m, u) => Math.max(m, u.id), 0) + 1, username, password: hash });
  fs.writeFileSync(file, `${JSON.stringify(users, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return { added: !user };
}

module.exports = { load, setPassword, FILE, MIN_LENGTH };
