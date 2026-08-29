'use strict';

/**
 * State Store - Phase 14/15
 *
 * Centralized runtime state management.
 * The UI reads from here, never from SQLite directly.
 *
 * Critical invariants:
 * - In-memory only, not persisted
 * - Namespaced to prevent collisions
 * - Observable for reactive updates
 */

// Namespace constants
const NAMESPACES = Object.freeze({
  IBKR: 'ibkr',
  SCHEDULER: 'scheduler',
  PIPELINE: 'pipeline',
  HEALTH: 'health',
  AUTONOMY: 'autonomy',
  DECISION_LOG: 'decision_log'
});

// Store state by namespace
const store = new Map();

// Observers for reactive updates
const observers = new Map();

/**
 * Get namespaced key.
 *
 * @param {string} namespace - The namespace
 * @param {string} key - The key
 * @returns {string} Combined key
 */
function getNamespacedKey(namespace, key) {
  return `${namespace}:${key}`;
}

/**
 * Get a value from the store.
 *
 * @param {string} namespace - The namespace
 * @param {string} key - The key
 * @returns {*} The value or undefined
 */
function get(namespace, key) {
  const ns = store.get(namespace) || new Map();
  return ns.get(key);
}

/**
 * Set a value in the store.
 *
 * @param {string} namespace - The namespace
 * @param {string} key - The key
 * @param {*} value - The value
 */
function set(namespace, key, value) {
  if (!store.has(namespace)) {
    store.set(namespace, new Map());
  }
  const ns = store.get(namespace);
  const oldValue = ns.get(key);
  ns.set(key, value);

  // Notify observers
  notifyObservers(namespace, key, value, oldValue);
}

/**
 * Get all values in a namespace.
 *
 * @param {string} namespace - The namespace
 * @returns {Object} All key-value pairs or empty object
 */
function getAll(namespace) {
  const ns = store.get(namespace);
  if (!ns) return {};

  const result = {};
  for (const [key, value] of ns) {
    result[key] = value;
  }
  return result;
}

/**
 * Clear a namespace.
 *
 * @param {string} namespace - The namespace to clear
 */
function clear(namespace) {
  store.delete(namespace);
}

/**
 * Clear all namespaces.
 */
function clearAll() {
  store.clear();
}

/**
 * Check if a key exists.
 *
 * @param {string} namespace - The namespace
 * @param {string} key - The key
 * @returns {boolean} True if exists
 */
function has(namespace, key) {
  const ns = store.get(namespace);
  return ns ? ns.has(key) : false;
}

/**
 * Delete a key.
 *
 * @param {string} namespace - The namespace
 * @param {string} key - The key
 * @returns {boolean} True if deleted
 */
function del(namespace, key) {
  const ns = store.get(namespace);
  if (ns) {
    const deleted = ns.delete(key);
    if (deleted) {
      notifyObservers(namespace, key, undefined, undefined);
    }
    return deleted;
  }
  return false;
}

/**
 * Subscribe to changes.
 *
 * @param {string} namespace - The namespace to watch
 * @param {Function} callback - Called with (key, newValue, oldValue)
 * @returns {Function} Unsubscribe function
 */
function subscribe(namespace, callback) {
  if (!observers.has(namespace)) {
    observers.set(namespace, new Set());
  }
  observers.get(namespace).add(callback);

  return () => {
    const obs = observers.get(namespace);
    if (obs) {
      obs.delete(callback);
    }
  };
}

/**
 * Notify observers of a change.
 *
 * @param {string} namespace - The namespace
 * @param {string} key - The key that changed
 * @param {*} newValue - New value
 * @param {*} oldValue - Previous value
 */
function notifyObservers(namespace, key, newValue, oldValue) {
  const obs = observers.get(namespace);
  if (obs) {
    for (const callback of obs) {
      try {
        callback(key, newValue, oldValue);
      } catch (err) {
        // Don't let observer errors break the store
        console.error('State store observer error:', err);
      }
    }
  }
}

/**
 * Increment a numeric value.
 *
 * @param {string} namespace - The namespace
 * @param {string} key - The key
 * @param {number} amount - Amount to increment (default 1)
 * @returns {number} New value
 */
function increment(namespace, key, amount = 1) {
  const current = get(namespace, key) || 0;
  const newValue = current + amount;
  set(namespace, key, newValue);
  return newValue;
}

/**
 * Push to an array value.
 *
 * @param {string} namespace - The namespace
 * @param {string} key - The key
 * @param {*} value - Value to push
 * @param {number} maxLength - Maximum array length (default unlimited)
 */
function push(namespace, key, value, maxLength = 0) {
  const arr = get(namespace, key) || [];
  arr.push(value);

  if (maxLength > 0 && arr.length > maxLength) {
    arr.shift();
  }

  set(namespace, key, arr);
}

/**
 * Get store statistics.
 *
 * @returns {Object} Stats
 */
function getStats() {
  const stats = {
    namespaces: store.size,
    totalKeys: 0,
    observers: 0
  };

  for (const ns of store.values()) {
    stats.totalKeys += ns.size;
  }

  for (const obs of observers.values()) {
    stats.observers += obs.size;
  }

  return stats;
}

// Export the store interface
const stateStore = {
  get,
  set,
  getAll,
  clear,
  clearAll,
  has,
  del,
  subscribe,
  increment,
  push,
  getStats
};

module.exports = {
  stateStore,
  NAMESPACES
};
