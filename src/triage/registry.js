'use strict';

/**
 * Triage Registry - Phase 0.5 Registry Enforcement
 *
 * Loads all triage registry files and provides runtime lookup for cause_keys.
 * This is the SINGLE SOURCE OF TRUTH for cause_key → tier/scope mapping.
 *
 * Standing Rule: cause_key is ALWAYS static and always resolves to a registry
 * entry. The specific instance, account, symbol, or order id goes in `resource`,
 * never in the key. A parameterized cause_key is a defect.
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

// Module directories to load
const MODULES = [
  'connectivity',
  'execution',
  'reconciliation',
  'risk',
  'market-data',
  'strategy',
  'persistence',
  'scheduler',
  'tripwire'
];

// Required fields for each entry
const REQUIRED_FIELDS = ['id', 'tier', 'status'];

// Valid status values
const VALID_STATUSES = ['planned', 'cataloged', 'response_drafted', 'tested', 'verified'];

// Valid scope values
const VALID_SCOPES = ['global', 'account', 'symbol', 'instance'];

// Valid tier values
const VALID_TIERS = [0, 1, 2, 3];

// Registry state
let entries = new Map();          // id -> entry
let causeKeyIndex = new Map();    // cause_key -> entry
let loaded = false;

/**
 * Get the triage directory path.
 * Can be overridden for testing.
 */
let triageDir = path.join(__dirname, '..', '..', 'triage');

function setTriageDir(dir) {
  triageDir = dir;
  loaded = false;
  entries.clear();
  causeKeyIndex.clear();
}

/**
 * Load a single registry file.
 *
 * @param {string} moduleName - Module name (directory name)
 * @returns {Array} Array of failure mode entries
 */
function loadRegistryFile(moduleName) {
  const registryPath = path.join(triageDir, moduleName, 'registry.yaml');

  if (!fs.existsSync(registryPath)) {
    // Empty modules are allowed
    return [];
  }

  const content = fs.readFileSync(registryPath, 'utf8');
  const registry = yaml.load(content);

  if (!registry || !registry.failure_modes) {
    return [];
  }

  // Add module to each entry
  return registry.failure_modes.map(entry => ({
    ...entry,
    module: moduleName
  }));
}

/**
 * Validate an entry has all required fields.
 *
 * @param {Object} entry - Registry entry
 * @throws {Error} If validation fails
 */
function validateEntry(entry) {
  // Check required fields
  for (const field of REQUIRED_FIELDS) {
    if (entry[field] === undefined) {
      throw new Error(
        `Registry entry ${entry.id || '(no id)'} missing required field: ${field}`
      );
    }
  }

  // Validate id format
  if (typeof entry.id !== 'string' || !entry.id.match(/^[A-Z]+-\d+$/)) {
    throw new Error(
      `Registry entry id must match pattern MODULE-NNN: ${entry.id}`
    );
  }

  // Validate tier
  if (!VALID_TIERS.includes(entry.tier)) {
    throw new Error(
      `Registry entry ${entry.id} has invalid tier: ${entry.tier}. ` +
      `Must be one of: ${VALID_TIERS.join(', ')}`
    );
  }

  // Validate status
  if (!VALID_STATUSES.includes(entry.status)) {
    throw new Error(
      `Registry entry ${entry.id} has invalid status: ${entry.status}. ` +
      `Must be one of: ${VALID_STATUSES.join(', ')}`
    );
  }

  // Validate scope if present
  if (entry.scope !== undefined && !VALID_SCOPES.includes(entry.scope)) {
    throw new Error(
      `Registry entry ${entry.id} has invalid scope: ${entry.scope}. ` +
      `Must be one of: ${VALID_SCOPES.join(', ')}`
    );
  }

  // Validate cause_key is not parameterized (contains : followed by variable part)
  if (entry.cause_key) {
    // Parameterized keys typically have patterns like 'key:${var}' or 'key:something'
    // We allow underscores and alphanumerics, but warn if it looks parameterized
    if (entry.cause_key.includes(':') || entry.cause_key.includes('$')) {
      throw new Error(
        `Registry entry ${entry.id} has parameterized cause_key: ${entry.cause_key}. ` +
        `cause_key must be static. Use the 'resource' parameter for specific identifiers.`
      );
    }
  }
}

/**
 * Load all registry files and build indexes.
 * Throws on duplicate id or cause_key.
 *
 * @throws {Error} If validation fails or duplicates found
 */
function loadAll() {
  entries.clear();
  causeKeyIndex.clear();

  const allEntries = [];

  for (const moduleName of MODULES) {
    const moduleEntries = loadRegistryFile(moduleName);
    allEntries.push(...moduleEntries);
  }

  // Validate and index all entries
  for (const entry of allEntries) {
    validateEntry(entry);

    // Check for duplicate id
    if (entries.has(entry.id)) {
      const existing = entries.get(entry.id);
      throw new Error(
        `Duplicate registry id '${entry.id}' found in modules ` +
        `'${existing.module}' and '${entry.module}'. IDs must be unique.`
      );
    }

    // Check for duplicate cause_key (if present)
    if (entry.cause_key) {
      if (causeKeyIndex.has(entry.cause_key)) {
        const existing = causeKeyIndex.get(entry.cause_key);
        throw new Error(
          `Duplicate cause_key '${entry.cause_key}' found in entries ` +
          `'${existing.id}' and '${entry.id}'. cause_keys must be unique.`
        );
      }
      causeKeyIndex.set(entry.cause_key, entry);
    }

    entries.set(entry.id, entry);
  }

  loaded = true;

  return {
    total: entries.size,
    withCauseKey: causeKeyIndex.size
  };
}

/**
 * Look up an entry by cause_key.
 *
 * @param {string} causeKey - The cause_key to look up
 * @returns {Object|null} The registry entry or null if not found
 */
function lookup(causeKey) {
  if (!loaded) {
    loadAll();
  }

  return causeKeyIndex.get(causeKey) || null;
}

/**
 * Get an entry by id.
 *
 * @param {string} id - The entry id (e.g., 'CONN-001')
 * @returns {Object|null} The registry entry or null if not found
 */
function getById(id) {
  if (!loaded) {
    loadAll();
  }

  return entries.get(id) || null;
}

/**
 * Get all entries.
 *
 * @returns {Array} All registry entries
 */
function getAll() {
  if (!loaded) {
    loadAll();
  }

  return Array.from(entries.values());
}

/**
 * Get all cause_keys.
 *
 * @returns {Array} All cause_keys in the registry
 */
function getAllCauseKeys() {
  if (!loaded) {
    loadAll();
  }

  return Array.from(causeKeyIndex.keys());
}

/**
 * Get entries by module.
 *
 * @param {string} moduleName - Module name
 * @returns {Array} Entries for that module
 */
function getByModule(moduleName) {
  if (!loaded) {
    loadAll();
  }

  return Array.from(entries.values()).filter(e => e.module === moduleName);
}

/**
 * Get entries by status.
 *
 * @param {string} status - Status value
 * @returns {Array} Entries with that status
 */
function getByStatus(status) {
  if (!loaded) {
    loadAll();
  }

  return Array.from(entries.values()).filter(e => e.status === status);
}

/**
 * Get statistics about the registry.
 *
 * @returns {Object} Registry statistics
 */
function getStats() {
  if (!loaded) {
    loadAll();
  }

  const stats = {
    total: entries.size,
    withCauseKey: causeKeyIndex.size,
    byModule: {},
    byStatus: {},
    byTier: {}
  };

  for (const entry of entries.values()) {
    // By module
    stats.byModule[entry.module] = (stats.byModule[entry.module] || 0) + 1;

    // By status
    stats.byStatus[entry.status] = (stats.byStatus[entry.status] || 0) + 1;

    // By tier
    stats.byTier[entry.tier] = (stats.byTier[entry.tier] || 0) + 1;
  }

  return stats;
}

/**
 * Check if registry is loaded.
 *
 * @returns {boolean} True if loaded
 */
function isLoaded() {
  return loaded;
}

/**
 * Force reload of registry.
 */
function reload() {
  loaded = false;
  return loadAll();
}

module.exports = {
  // Loading
  loadAll,
  reload,
  isLoaded,
  setTriageDir,

  // Lookups
  lookup,
  getById,
  getAll,
  getAllCauseKeys,
  getByModule,
  getByStatus,
  getStats,

  // Constants
  MODULES,
  VALID_STATUSES,
  VALID_SCOPES,
  VALID_TIERS
};
