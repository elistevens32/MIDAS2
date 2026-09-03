'use strict';

/**
 * State Store - Phase 14/15/16
 *
 * Centralized runtime state for all components.
 * The UI reads from here, never SQLite directly.
 *
 * Key invariants:
 * - Single source of runtime truth
 * - Write-behind batching for decision log
 * - Namespaced by component
 * - Observable for reactive updates
 */

const EventEmitter = require('events');
const clock = require('./clock');
const resourceRegistry = require('./resource-registry');

class StateStore extends EventEmitter {
  constructor() {
    super();
    this.state = new Map();
    this.writeQueue = [];
    this.batchTimer = null;
    this.batchIntervalMs = 100; // Batch writes every 100ms
  }

  /**
   * Get a value from the store.
   *
   * @param {string} namespace - Component namespace
   * @param {string} key - State key
   * @returns {*} Value or undefined
   */
  get(namespace, key) {
    const ns = this.state.get(namespace);
    if (!ns) return undefined;
    return ns.get(key);
  }

  /**
   * Get all values in a namespace.
   *
   * @param {string} namespace - Component namespace
   * @returns {Object} All values in namespace
   */
  getAll(namespace) {
    const ns = this.state.get(namespace);
    if (!ns) return {};
    return Object.fromEntries(ns);
  }

  /**
   * Check if a key exists.
   *
   * @param {string} namespace - Component namespace
   * @param {string} key - State key
   * @returns {boolean} True if exists
   */
  has(namespace, key) {
    const ns = this.state.get(namespace);
    return ns ? ns.has(key) : false;
  }

  /**
   * Set a value in the store.
   *
   * @param {string} namespace - Component namespace
   * @param {string} key - State key
   * @param {*} value - Value to store
   */
  set(namespace, key, value) {
    if (!this.state.has(namespace)) {
      this.state.set(namespace, new Map());
    }
    const ns = this.state.get(namespace);
    const oldValue = ns.get(key);
    ns.set(key, value);

    // Emit change event
    if (oldValue !== value) {
      this.emit('change', { namespace, key, value, oldValue });
      this.emit(`${namespace}:${key}`, value, oldValue);
    }
  }

  /**
   * Update multiple values in a namespace.
   *
   * @param {string} namespace - Component namespace
   * @param {Object} values - Key-value pairs to update
   */
  update(namespace, values) {
    for (const [key, value] of Object.entries(values)) {
      this.set(namespace, key, value);
    }
  }

  /**
   * Delete a value from the store.
   *
   * @param {string} namespace - Component namespace
   * @param {string} key - State key
   * @returns {boolean} True if deleted
   */
  del(namespace, key) {
    const ns = this.state.get(namespace);
    if (ns) {
      const oldValue = ns.get(key);
      const deleted = ns.delete(key);
      if (deleted) {
        this.emit('change', { namespace, key, value: undefined, oldValue });
      }
      return deleted;
    }
    return false;
  }

  /**
   * Clear all values in a namespace.
   *
   * @param {string} namespace - Component namespace
   */
  clear(namespace) {
    this.state.delete(namespace);
    this.emit('clear', { namespace });
  }

  /**
   * Clear all namespaces.
   */
  clearAll() {
    this.state.clear();
    this.emit('clearAll');
  }

  /**
   * Subscribe to changes in a namespace.
   *
   * @param {string} namespace - Namespace to watch
   * @param {Function} callback - Called with (key, newValue, oldValue)
   * @returns {Function} Unsubscribe function
   */
  subscribe(namespace, callback) {
    const handler = (data) => {
      if (data.namespace === namespace) {
        callback(data.key, data.value, data.oldValue);
      }
    };
    this.on('change', handler);
    return () => this.off('change', handler);
  }

  /**
   * Increment a numeric value.
   *
   * @param {string} namespace - Component namespace
   * @param {string} key - State key
   * @param {number} amount - Amount to increment (default 1)
   * @returns {number} New value
   */
  increment(namespace, key, amount = 1) {
    const current = this.get(namespace, key) || 0;
    const newValue = current + amount;
    this.set(namespace, key, newValue);
    return newValue;
  }

  /**
   * Push to an array value.
   *
   * @param {string} namespace - Component namespace
   * @param {string} key - State key
   * @param {*} value - Value to push
   * @param {number} maxLength - Maximum array length (0 = unlimited)
   */
  push(namespace, key, value, maxLength = 0) {
    const arr = this.get(namespace, key) || [];
    arr.push(value);
    if (maxLength > 0 && arr.length > maxLength) {
      arr.shift();
    }
    this.set(namespace, key, arr);
  }

  /**
   * Queue a write for batching.
   *
   * @param {string} table - Target table
   * @param {Object} data - Data to write
   */
  queueWrite(table, data) {
    this.writeQueue.push({ table, data, timestamp: clock.now() });

    // Start batch timer if not running
    if (!this.batchTimer) {
      this.batchTimer = resourceRegistry.registerTimeout('state-store-batch-flush', () => this.flushWrites(), this.batchIntervalMs);
    }
  }

  /**
   * Flush queued writes.
   *
   * @returns {Array} Flushed items
   */
  flushWrites() {
    this.batchTimer = null;
    const items = this.writeQueue.splice(0);
    if (items.length > 0) {
      this.emit('flush', items);
    }
    return items;
  }

  /**
   * Get pending write count.
   *
   * @returns {number} Count of pending writes
   */
  getPendingWriteCount() {
    return this.writeQueue.length;
  }

  /**
   * Configure batch interval.
   *
   * @param {number} ms - Batch interval in milliseconds
   */
  setBatchInterval(ms) {
    this.batchIntervalMs = ms;
  }

  /**
   * Get store statistics.
   *
   * @returns {Object} Stats
   */
  getStats() {
    return {
      namespaces: this.state.size,
      totalKeys: Array.from(this.state.values()).reduce((sum, ns) => sum + ns.size, 0),
      pendingWrites: this.writeQueue.length,
      listeners: this.listenerCount('change')
    };
  }

  /**
   * Get snapshot of all state.
   *
   * @returns {Object} Full state snapshot
   */
  snapshot() {
    const result = {};
    for (const [namespace, ns] of this.state) {
      result[namespace] = Object.fromEntries(ns);
    }
    return result;
  }

  /**
   * Reset the store (for testing).
   */
  reset() {
    this.state.clear();
    this.writeQueue = [];
    if (this.batchTimer) {
      resourceRegistry.clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    this.removeAllListeners();
  }
}

// Singleton instance
const stateStore = new StateStore();

// Namespace constants
const NAMESPACES = Object.freeze({
  DECISION_LOG: 'decision_log',
  ATTRIBUTION: 'attribution',
  HEALTH: 'health',
  PIPELINE: 'pipeline',
  IBKR: 'ibkr',
  SCHEDULER: 'scheduler',
  AUTONOMY: 'autonomy',
  GATEWAY: 'gateway',   // Per-account Gateway connection status
  BROKER: 'broker'      // Per-account broker/trading status
});

module.exports = {
  stateStore,
  NAMESPACES,
  // Export class for testing
  StateStore
};
