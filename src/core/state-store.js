'use strict';

/**
 * State Store - Phase 14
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
   */
  delete(namespace, key) {
    const ns = this.state.get(namespace);
    if (ns) {
      const oldValue = ns.get(key);
      ns.delete(key);
      this.emit('change', { namespace, key, value: undefined, oldValue });
    }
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
   * Queue a write for batching.
   *
   * @param {string} table - Target table
   * @param {Object} data - Data to write
   */
  queueWrite(table, data) {
    this.writeQueue.push({ table, data, timestamp: Date.now() });

    // Start batch timer if not running
    if (!this.batchTimer) {
      this.batchTimer = setTimeout(() => this.flushWrites(), this.batchIntervalMs);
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
      clearTimeout(this.batchTimer);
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
  AUTONOMY: 'autonomy'
});

module.exports = {
  stateStore,
  NAMESPACES,
  // Export class for testing
  StateStore
};
