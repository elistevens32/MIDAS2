'use strict';

/**
 * Hookup switches (docs/HOOKUP_PLAN_V2.md, ground rule 3).
 *
 *   hookup:
 *     h0: true
 *
 * in config/system.yaml, one per phase. Read directly from the YAML (the full
 * config loader is not run by app.js and needs every env var to be set).
 * A missing file, section or key means enabled. Env override for a single
 * run: MIDAS_HOOKUP_H0=false. Read once and cached; restart to apply.
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

let cache = null;

function load() {
  if (cache) return cache;
  cache = {};
  try {
    const file = path.join(__dirname, '..', '..', 'config', 'system.yaml');
    const doc = yaml.load(fs.readFileSync(file, 'utf8')) || {};
    if (doc.hookup && typeof doc.hookup === 'object') cache = { ...doc.hookup };
  } catch (err) {
    console.warn(`[Hookup] could not read hookup switches from config/system.yaml (${err.message}); all enabled`);
  }
  return cache;
}

/**
 * @param {string} phase - e.g. 'h0'
 * @returns {boolean}
 */
function isEnabled(phase) {
  const key = String(phase).toLowerCase();
  const env = process.env[`MIDAS_HOOKUP_${key.toUpperCase()}`];
  if (env !== undefined && env !== '') return String(env).toLowerCase() !== 'false';
  const v = load()[key];
  return v === undefined ? true : String(v).toLowerCase() !== 'false';
}

function _reset() { cache = null; }

module.exports = { isEnabled, _reset };
