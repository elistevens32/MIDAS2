'use strict';

/**
 * Config Manager - Phase 10.7
 *
 * Manages strategy instance configuration.
 *
 * CRITICAL:
 * - Config reload applies to NEW ENTRIES ONLY
 * - Existing positions keep their ORIGINAL parameters until closed
 * - This ensures consistent behavior during the life of a position
 */

const db = require('../core/db');
const clock = require('../core/clock');

// In-memory config cache
const configCache = new Map();

// Frozen configs for instances with open positions
// These DO NOT change on reload
const frozenConfigs = new Map();

/**
 * Load instance configuration.
 *
 * @param {string} instanceId - Instance ID
 * @returns {Object|null} Instance configuration
 */
function getConfig(instanceId) {
  // Check for frozen config first (instance has open position)
  if (frozenConfigs.has(instanceId)) {
    return { ...frozenConfigs.get(instanceId) };
  }

  // Check cache
  if (configCache.has(instanceId)) {
    return { ...configCache.get(instanceId) };
  }

  // Load from database
  try {
    const row = db.queryOne(`
      SELECT si.*, cv.yaml_content as config_yaml
      FROM strategy_instances si
      LEFT JOIN config_versions cv ON si.config_version_id = cv.id
      WHERE si.id = ?
    `, [instanceId]);

    if (!row) {
      return null;
    }

    const config = {
      instanceId: row.id,
      strategyName: row.strategy_name,
      accountId: row.account_id,
      symbols: JSON.parse(row.symbols),
      timeframes: JSON.parse(row.timeframes),
      category: row.category,
      params: JSON.parse(row.params),
      enabled: row.enabled === 1,
      configVersionId: row.config_version_id,
      createdAt: row.created_at
    };

    configCache.set(instanceId, config);
    return { ...config };
  } catch (err) {
    return null;
  }
}

/**
 * Freeze config for an instance (when position opens).
 *
 * Once frozen, the config will NOT change even if global config reloads.
 * This ensures the position uses the same parameters throughout its life.
 *
 * @param {string} instanceId - Instance ID
 */
function freezeConfig(instanceId) {
  const config = getConfig(instanceId);
  if (config) {
    frozenConfigs.set(instanceId, Object.freeze({ ...config }));
  }
}

/**
 * Unfreeze config for an instance (when position closes).
 *
 * After unfreezing, the instance will use the current global config.
 *
 * @param {string} instanceId - Instance ID
 */
function unfreezeConfig(instanceId) {
  frozenConfigs.delete(instanceId);
  configCache.delete(instanceId); // Force reload on next access
}

/**
 * Check if config is frozen.
 *
 * @param {string} instanceId - Instance ID
 * @returns {boolean} True if frozen
 */
function isConfigFrozen(instanceId) {
  return frozenConfigs.has(instanceId);
}

/**
 * Reload all non-frozen configs from database.
 *
 * This invalidates the cache for all instances WITHOUT frozen configs.
 * Instances with open positions keep their frozen configs.
 *
 * @returns {Object} Reload result
 */
function reloadConfigs() {
  const now = clock.now();
  const frozenCount = frozenConfigs.size;
  const reloadedCount = configCache.size;

  // Clear cache (frozen configs are separate)
  configCache.clear();

  // Log the reload
  try {
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      'config_reload',
      'config-manager',
      JSON.stringify({
        frozenInstances: frozenCount,
        reloadedInstances: reloadedCount,
        timestamp: now
      }),
      now
    ]);
  } catch (err) {
    // Log failure shouldn't crash
  }

  return {
    reloaded: true,
    frozenCount,
    reloadedCount,
    timestamp: now
  };
}

/**
 * Get all enabled instances.
 *
 * @returns {Array<Object>} Enabled instance configs
 */
function getEnabledInstances() {
  try {
    const rows = db.query(`
      SELECT id FROM strategy_instances WHERE enabled = 1
    `);

    return rows.map(row => getConfig(row.id)).filter(Boolean);
  } catch (err) {
    return [];
  }
}

/**
 * Update instance parameters.
 *
 * NOTE: This updates the database but does NOT affect frozen configs.
 *
 * @param {string} instanceId - Instance ID
 * @param {Object} params - New parameters
 */
function updateParams(instanceId, params) {
  const now = clock.now();

  db.run(`
    UPDATE strategy_instances
    SET params = ?
    WHERE id = ?
  `, [JSON.stringify(params), instanceId]);

  // Clear cache (frozen configs remain)
  configCache.delete(instanceId);

  // Log the update
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'params_updated',
    'config-manager',
    JSON.stringify({
      instanceId,
      wasFrozen: frozenConfigs.has(instanceId),
      timestamp: now
    }),
    now
  ]);
}

/**
 * Enable an instance.
 *
 * @param {string} instanceId - Instance ID
 */
function enableInstance(instanceId) {
  db.run(`
    UPDATE strategy_instances SET enabled = 1 WHERE id = ?
  `, [instanceId]);
  configCache.delete(instanceId);
}

/**
 * Disable an instance.
 *
 * @param {string} instanceId - Instance ID
 */
function disableInstance(instanceId) {
  db.run(`
    UPDATE strategy_instances SET enabled = 0 WHERE id = ?
  `, [instanceId]);
  configCache.delete(instanceId);
}

/**
 * Get frozen config details.
 *
 * @param {string} instanceId - Instance ID
 * @returns {Object|null} Frozen config or null
 */
function getFrozenConfig(instanceId) {
  if (!frozenConfigs.has(instanceId)) {
    return null;
  }
  return { ...frozenConfigs.get(instanceId) };
}

/**
 * Get all frozen instances.
 *
 * @returns {Array<string>} Instance IDs with frozen configs
 */
function getFrozenInstances() {
  return Array.from(frozenConfigs.keys());
}

/**
 * Compare current config with frozen config.
 *
 * @param {string} instanceId - Instance ID
 * @returns {Object|null} Diff or null if not frozen
 */
function compareConfigs(instanceId) {
  if (!frozenConfigs.has(instanceId)) {
    return null;
  }

  const frozen = frozenConfigs.get(instanceId);
  const current = getConfig(instanceId);

  if (!current) {
    return null;
  }

  // Compare params
  const frozenParams = JSON.stringify(frozen.params);
  const currentParams = JSON.stringify(current.params);

  return {
    instanceId,
    frozen: frozen.params,
    current: current.params,
    paramsChanged: frozenParams !== currentParams
  };
}

/**
 * Reset all state (for testing).
 */
function reset() {
  configCache.clear();
  frozenConfigs.clear();
}

module.exports = {
  getConfig,
  freezeConfig,
  unfreezeConfig,
  isConfigFrozen,
  reloadConfigs,
  getEnabledInstances,
  updateParams,
  enableInstance,
  disableInstance,
  getFrozenConfig,
  getFrozenInstances,
  compareConfigs,
  reset
};
