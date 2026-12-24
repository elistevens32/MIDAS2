'use strict';

/**
 * The paper account that migration 335 creates. Read from the migration so the
 * real account number stands in as few tracked files as possible (applied
 * migrations cannot change: the startup schema check compares their text).
 */

const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '../../migrations');
const file = fs.readdirSync(dir).find(f => f.startsWith('335_'));
const SEEDED_ACCOUNT = /UPDATE watchlist SET account_id = '(\w+)'/.exec(fs.readFileSync(path.join(dir, file), 'utf8'))[1];

module.exports = { SEEDED_ACCOUNT };
