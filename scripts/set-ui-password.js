#!/usr/bin/env node
'use strict';

/**
 * Create a dashboard login, or change its password.
 *
 *   node scripts/set-ui-password.js <username>
 *
 * Asks for the password twice without showing it, and stores only its bcrypt
 * hash in config/ui-users.json, which git ignores. Takes effect at once.
 */

const readline = require('readline');
const { setPassword } = require('../src/ui/users');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
const ask = (question) => new Promise((resolve) => {
  // Show the question, never what is typed
  rl._writeToOutput = (text) => { if (text.startsWith(question)) rl.output.write(question); };
  rl.question(question, (answer) => { rl.output.write('\n'); resolve(answer); });
});

(async () => {
  const username = process.argv[2];
  if (!username) throw new Error('Usage: node scripts/set-ui-password.js <username>');
  const first = await ask(`New password for ${username}: `);
  if (first !== await ask('Again: ')) throw new Error('The two did not match. Nothing was changed.');
  console.log(setPassword(username, first).added ? `Login ${username} created.` : `Password for ${username} changed.`);
})().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
}).finally(() => rl.close());
