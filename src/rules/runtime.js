'use strict';

/**
 * Rules runtime - Hookup Plan V2, H3.4
 *
 * Loads the built-in rules (rules/*.js) once, applies config/rules/*.yaml,
 * validates the whole set (rules/validator), and hands the engine an
 * effective rule list per strategy instance (rules/scoping does the rest).
 *
 * If loading or validation fails the runtime is NOT ready: the rules stage
 * then vetoes every entry (fail closed) and still lets every exit through.
 * The errors are kept for the Control Center and logged.
 *
 * Toggles from the Control Center last until restart; config/rules/*.yaml is
 * the permanent setting.
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const db = require('../core/db');
const clock = require('../core/clock');
const loader = require('./loader');
const validator = require('./validator');
const engine = require('./engine');
const circuitBreaker = require('./circuit-breaker');

const ROOT = path.join(__dirname, '..', '..');
const DEFAULT_BUILTIN_DIR = path.join(ROOT, 'rules');
const DEFAULT_CONFIG_DIR = path.join(ROOT, 'config', 'rules');

const MODES = ['enforce', 'log_only'];
const OVERRIDE_KEYS = ['enabled', 'mode', 'parameters'];
const RULE_KEYS = ['enabled', 'mode', 'applies_to', 'parameters'];

let state = freshState();

function freshState() {
  return {
    loaded: false,
    ready: false,
    errors: [],
    warnings: [],
    loadedAt: null,
    rules: [],              // rules after config/rules (global level)
    config: { session: {}, rules: {}, strategies: {}, instances: {} },
    configFiles: [],
    toggles: new Map(),     // ruleId -> { enabled, by, reason, at } (Control Center)
    instanceCache: new Map(), // instanceId -> { rules, paramOverrides }
    strategyOf: new Map()   // instanceId -> strategy_name
  };
}

/**
 * Read and merge every config/rules/*.yaml (name order, later wins per key).
 */
function readConfig(configDir) {
  const merged = { session: {}, rules: {}, strategies: {}, instances: {} };
  const files = [];
  const errors = [];
  if (!configDir || !fs.existsSync(configDir)) {
    return { config: merged, files, errors };
  }
  const names = fs.readdirSync(configDir).filter(f => /\.ya?ml$/.test(f)).sort();
  for (const name of names) {
    const file = path.join(configDir, name);
    let doc;
    try {
      doc = yaml.load(fs.readFileSync(file, 'utf8')) || {};
    } catch (err) {
      errors.push(`config/rules/${name}: ${err.message}`);
      continue;
    }
    files.push(name);
    for (const key of Object.keys(doc)) {
      if (!(key in merged)) {
        errors.push(`config/rules/${name}: unknown top-level key '${key}'`);
      }
    }
    Object.assign(merged.session, doc.session || {});
    mergeTwoLevels(merged.rules, doc.rules);
    mergeThreeLevels(merged.strategies, doc.strategies);
    mergeThreeLevels(merged.instances, doc.instances);
  }
  return { config: merged, files, errors };
}

function mergeTwoLevels(target, src) {
  for (const [id, v] of Object.entries(src || {})) {
    target[id] = { ...(target[id] || {}), ...(v || {}) };
  }
}

function mergeThreeLevels(target, src) {
  for (const [outer, rules] of Object.entries(src || {})) {
    target[outer] = target[outer] || {};
    mergeTwoLevels(target[outer], rules);
  }
}

/**
 * Check one override block ({enabled, mode, parameters, [applies_to]}).
 */
function checkOverride(where, rule, block, allowedKeys) {
  const errors = [];
  for (const key of Object.keys(block)) {
    if (!allowedKeys.includes(key)) errors.push(`${where}: unknown key '${key}'`);
  }
  if (block.enabled !== undefined && typeof block.enabled !== 'boolean') {
    errors.push(`${where}: 'enabled' must be true or false`);
  }
  if (block.mode !== undefined && !MODES.includes(block.mode)) {
    errors.push(`${where}: 'mode' must be one of ${MODES.join(', ')}`);
  }
  if (block.parameters !== undefined) {
    if (typeof block.parameters !== 'object' || block.parameters === null) {
      errors.push(`${where}: 'parameters' must be a mapping`);
    } else {
      const declared = rule.parameters || {};
      for (const name of Object.keys(block.parameters)) {
        if (!(name in declared)) errors.push(`${where}: unknown parameter '${name}'`);
      }
      const r = validator.validateParameterValues(rule, block.parameters);
      errors.push(...r.errors.map(e => `${where}: ${e}`));
    }
  }
  return errors;
}

function knownInstances() {
  try {
    return db.query('SELECT id, strategy_name, category FROM strategy_instances');
  } catch (err) {
    return [];
  }
}

/**
 * Load rules and config. Safe to call more than once (reloads).
 *
 * @param {Object} [options]
 * @param {string} [options.builtinDir] - default rules/
 * @param {string} [options.customDir]  - optional extra rule directory
 * @param {string} [options.configDir]  - default config/rules/
 * @param {Function} [options.onAlert]  - circuit-breaker alert sink (tests)
 * @returns {Object} status (see getStatus)
 */
function load(options = {}) {
  const builtinDir = options.builtinDir || DEFAULT_BUILTIN_DIR;
  const configDir = options.configDir || DEFAULT_CONFIG_DIR;
  const toggles = state.toggles; // Control Center toggles survive a reload
  state = freshState();
  state.toggles = toggles;

  const errors = [];
  const warnings = [];

  const loaded = loader.loadAllRules({ builtinDir, customDir: options.customDir });
  errors.push(...loaded.errors);

  const { config, files, errors: cfgErrors } = readConfig(configDir);
  errors.push(...cfgErrors);
  state.config = config;
  state.configFiles = files;

  const byId = new Map(loaded.rules.map(r => [r.id, r]));

  // Global rule settings
  const rules = loaded.rules.map(rule => {
    const block = config.rules[rule.id];
    if (!block) return { ...rule, mode: rule.mode || 'enforce' };
    errors.push(...checkOverride(`config rules.${rule.id}`, rule, block, RULE_KEYS));
    return {
      ...rule,
      enabled: block.enabled !== undefined ? block.enabled : rule.enabled,
      mode: block.mode || rule.mode || 'enforce',
      applies_to: block.applies_to !== undefined ? block.applies_to : rule.applies_to,
      _configParams: { ...(block.parameters || {}) }
    };
  });
  for (const id of Object.keys(config.rules)) {
    if (!byId.has(id)) errors.push(`config rules.${id}: no such rule`);
  }

  // Per-strategy and per-instance overrides
  const instances = knownInstances();
  const instanceIds = instances.map(i => i.id);
  const strategyNames = [...new Set(instances.map(i => i.strategy_name))];
  for (const [level, table, known] of [
    ['strategies', config.strategies, strategyNames],
    ['instances', config.instances, instanceIds]
  ]) {
    for (const [owner, ruleBlocks] of Object.entries(table)) {
      if (known.length > 0 && !known.includes(owner)) {
        // A renamed instance must not stop MIDAS from starting: warn only.
        warnings.push(`config ${level}.${owner}: not found in strategy_instances (ignored)`);
      }
      for (const [ruleId, block] of Object.entries(ruleBlocks || {})) {
        const rule = byId.get(ruleId);
        if (!rule) {
          errors.push(`config ${level}.${owner}.${ruleId}: no such rule`);
          continue;
        }
        errors.push(...checkOverride(`config ${level}.${owner}.${ruleId}`, rule, block || {}, OVERRIDE_KEYS));
      }
    }
  }

  const closeMin = config.session.closePhaseMinutes;
  if (closeMin !== undefined && !(Number.isInteger(closeMin) && closeMin > 0 && closeMin <= 120)) {
    errors.push('config session.closePhaseMinutes must be an integer from 1 to 120');
  }

  // Static validation of the whole set (duplicates, scopes, parameter schemas)
  const v = validator.validateRuleSet({ rules, validInstances: instanceIds });
  errors.push(...v.errors);

  circuitBreaker.init({ onAlert: options.onAlert || defaultAlert });

  state.rules = rules;
  state.errors = errors;
  state.warnings = warnings;
  state.loaded = true;
  state.ready = errors.length === 0 && rules.length > 0;
  if (rules.length === 0 && errors.length === 0) {
    state.errors.push('no rules loaded');
  }
  state.loadedAt = clock.now();
  for (const inst of instances) state.strategyOf.set(inst.id, inst.strategy_name);

  engine.init({ rules });

  if (state.ready) snapshotConfig(rules);

  if (state.ready) {
    const on = rules.filter(r => r.enabled !== false).map(r => r.mode === 'log_only' ? `${r.id}(log only)` : r.id);
    console.log(`[Rules] ${rules.length} rules loaded, ${on.length} on: ${on.join(', ')}`);
  } else {
    console.error(`[Rules] NOT READY, entries will be vetoed until fixed: ${state.errors.join('; ')}`);
  }
  for (const w of warnings) console.warn(`[Rules] ${w}`);

  return getStatus();
}

/**
 * Load once (idempotent). Used by the orchestrator and lazily by the pipeline.
 */
function ensureLoaded(options) {
  if (!state.loaded) load(options);
  return state.ready;
}

function defaultAlert(alert) {
  const line = `[Rules] ${alert.message}${alert.error ? ` (${alert.error})` : ''}`;
  if (alert.severity === 'error') console.error(line); else console.warn(line);
  try {
    db.run('INSERT INTO events (type, source, detail, created_at) VALUES (?, ?, ?, ?)',
      [`rule_${alert.type}`, 'rules', JSON.stringify(alert), clock.now()]);
  } catch (err) { /* events table missing: logged above */ }
  try {
    const recorder = require('./recorder');
    const health = {};
    for (const s of circuitBreaker.getAllStatus()) health[s.ruleId] = s;
    recorder.recordRuleHealth(health);
  } catch (err) { /* rule_health missing: logged above */ }
}

function snapshotConfig(rules) {
  const now = clock.now();
  for (const r of rules) {
    try {
      db.run(`INSERT INTO rule_config_snapshots
        (rule_id, version, content_hash, config_json, applies_to_json, parameters_json, enabled, snapshot_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [
        r.id, r.version, r._contentHash || '',
        JSON.stringify({ mode: r.mode, configFiles: state.configFiles, strategies: pick(state.config.strategies, r.id), instances: pick(state.config.instances, r.id) }),
        JSON.stringify(r.applies_to || {}),
        JSON.stringify(r._configParams || {}),
        r.enabled === false ? 0 : 1,
        now
      ]);
    } catch (err) {
      return; // table missing (old test DB): snapshots are an audit aid only
    }
  }
}

function pick(table, ruleId) {
  const out = {};
  for (const [owner, blocks] of Object.entries(table || {})) {
    if (blocks && blocks[ruleId]) out[owner] = blocks[ruleId];
  }
  return out;
}

function strategyOf(instanceId) {
  if (state.strategyOf.has(instanceId)) return state.strategyOf.get(instanceId);
  let name = null;
  try {
    const row = db.queryOne('SELECT strategy_name FROM strategy_instances WHERE id = ?', [instanceId]);
    name = row ? row.strategy_name : null;
  } catch (err) { name = null; }
  state.strategyOf.set(instanceId, name);
  return name;
}

/**
 * Effective rules and parameter overrides for one instance.
 *
 * @param {string} instanceId
 * @returns {{rules: Array<Object>, paramOverrides: Object}}
 */
function forInstance(instanceId) {
  if (state.instanceCache.has(instanceId)) return state.instanceCache.get(instanceId);
  const strategyBlocks = state.config.strategies[strategyOf(instanceId)] || {};
  const instanceBlocks = state.config.instances[instanceId] || {};
  const paramOverrides = {};
  const rules = state.rules.map(rule => {
    const s = strategyBlocks[rule.id] || {};
    const i = instanceBlocks[rule.id] || {};
    const t = state.toggles.get(rule.id);
    paramOverrides[rule.id] = { ...(rule._configParams || {}), ...(s.parameters || {}), ...(i.parameters || {}) };
    let enabled = rule.enabled;
    if (s.enabled !== undefined) enabled = s.enabled;
    if (i.enabled !== undefined) enabled = i.enabled;
    if (t) enabled = t.enabled;
    return { ...rule, enabled, mode: i.mode || s.mode || rule.mode || 'enforce' };
  });
  const out = { rules, paramOverrides };
  state.instanceCache.set(instanceId, out);
  return out;
}

/**
 * Control Center toggle. Lasts until restart.
 *
 * @returns {{ok: boolean, error?: string, previous?: boolean}}
 */
function setRuleEnabled(ruleId, enabled, { by = 'unknown', reason = '' } = {}) {
  const rule = state.rules.find(r => r.id === ruleId);
  if (!rule) return { ok: false, error: `no such rule: ${ruleId}` };
  if (typeof enabled !== 'boolean') return { ok: false, error: 'enabled must be true or false' };
  const previous = isRuleEnabled(ruleId);
  state.toggles.set(ruleId, { enabled, by, reason, at: clock.now() });
  state.instanceCache.clear();
  console.warn(`[Rules] ${ruleId} ${enabled ? 'enabled' : 'disabled'} by ${by} until restart${reason ? `: ${reason}` : ''}`);
  return { ok: true, previous };
}

function isRuleEnabled(ruleId) {
  const t = state.toggles.get(ruleId);
  if (t) return t.enabled;
  const rule = state.rules.find(r => r.id === ruleId);
  return rule ? rule.enabled !== false : false;
}

function getSessionSettings() {
  return { closePhaseMinutes: state.config.session.closePhaseMinutes };
}

/**
 * Status for logs, the health page and the Control Center.
 */
function getStatus() {
  return {
    loaded: state.loaded,
    ready: state.ready,
    errors: [...state.errors],
    warnings: [...state.warnings],
    loadedAt: state.loadedAt,
    configFiles: [...state.configFiles],
    rules: state.rules.map(r => {
      const cb = circuitBreaker.getStatus(r.id);
      const t = state.toggles.get(r.id);
      return {
        id: r.id,
        version: r.version,
        description: r.description || '',
        enabled: isRuleEnabled(r.id),
        configEnabled: r.enabled !== false,
        mode: r.mode || 'enforce',
        appliesTo: r.applies_to || {},
        parameters: validator.resolveParameters(r, r._configParams || {}),
        circuit: cb ? cb.state : 'closed',
        circuitDisabled: cb ? cb.isDisabled : false,
        toggle: t ? { enabled: t.enabled, by: t.by, reason: t.reason, at: t.at } : null
      };
    })
  };
}

function isReady() {
  return state.ready;
}

function reset() {
  state = freshState();
  engine.reset();
  circuitBreaker.reset();
}

module.exports = {
  load,
  ensureLoaded,
  isReady,
  forInstance,
  setRuleEnabled,
  isRuleEnabled,
  getSessionSettings,
  getStatus,
  reset,
  // for tests
  _readConfig: readConfig,
  DEFAULT_BUILTIN_DIR,
  DEFAULT_CONFIG_DIR
};
