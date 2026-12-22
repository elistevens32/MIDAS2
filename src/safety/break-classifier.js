'use strict';

/**
 * Break Classifier - Phase 6.2
 *
 * Ordered chain of registered classifiers. Each classifier returns
 * a classification or null. A break claimed by no classifier is
 * GENUINE and escalates to reduce_only.
 *
 * CRITICAL INVARIANTS:
 * - Classification is a chain of registered modules
 * - Adding a class requires adding a module and registering it
 * - NO EDIT to break-classifier.js itself needed for new classifiers
 * - A break claimed by no classifier is genuine (fail-closed)
 * - A classifier that throws does not swallow the break
 * - Classifier order is explicit and deterministic
 *
 * Standing Constraints applied:
 * - #13: The broker is truth. Local state is never auto-corrected.
 */

const db = require('../core/db');
const clock = require('../core/clock');
const enforcer = require('../triage/enforcer');

// Registered classifiers in order of evaluation
const classifiers = [];

// Classifications
const CLASSIFICATION = {
  TIMING: 'timing',       // May resolve on its own
  EXPECTED: 'expected',   // Matches registered expectation
  GENUINE: 'genuine'      // Real mismatch - escalate
};

// Cause key for genuine breaks (matches triage registry RECON-008)
const GENUINE_BREAK_CAUSE_KEY = 'genuine_reconciliation_break';

/**
 * Register a classifier.
 *
 * Classifiers are evaluated in registration order.
 * Each classifier must export a function: classify(break) => { classification, reason } | null
 *
 * @param {Object} classifier - Classifier module
 * @param {string} classifier.name - Classifier name (for logging)
 * @param {Function} classifier.classify - Classification function
 */
function registerClassifier(classifier) {
  if (!classifier.name || typeof classifier.name !== 'string') {
    throw new Error('Classifier must have a name');
  }
  if (typeof classifier.classify !== 'function') {
    throw new Error('Classifier must have a classify function');
  }

  // Check for duplicate
  if (classifiers.some(c => c.name === classifier.name)) {
    throw new Error(`Classifier ${classifier.name} already registered`);
  }

  classifiers.push(classifier);
}

/**
 * Unregister a classifier (for testing).
 *
 * @param {string} name - Classifier name
 * @returns {boolean} True if removed
 */
function unregisterClassifier(name) {
  const index = classifiers.findIndex(c => c.name === name);
  if (index >= 0) {
    classifiers.splice(index, 1);
    return true;
  }
  return false;
}

/**
 * Clear all classifiers (for testing).
 */
function clearClassifiers() {
  classifiers.length = 0;
}

/**
 * Get registered classifiers.
 *
 * @returns {Array<Object>} Registered classifiers
 */
function getClassifiers() {
  return classifiers.map(c => ({ name: c.name }));
}

/**
 * Classify a break.
 *
 * Runs through the classifier chain. First classifier to return
 * a non-null classification wins. If no classifier claims the break,
 * it is classified as GENUINE.
 *
 * @param {Object} breakData - The break to classify
 * @returns {Object} Classification result
 */
function classifyBreak(breakData) {
  const now = clock.now();
  const errors = [];

  for (const classifier of classifiers) {
    try {
      const result = classifier.classify(breakData);

      if (result !== null && result !== undefined) {
        // This classifier claims the break
        // Spread result to preserve extra properties like expectationId
        return {
          ...result,
          classifiedBy: classifier.name,
          classifiedAt: now,
          isGenuine: false
        };
      }
    } catch (err) {
      // Classifier threw - log but continue to next classifier
      errors.push({
        classifierName: classifier.name,
        error: err.message
      });

      // Log the error
      db.run(`
        INSERT INTO events (type, source, detail, created_at)
        VALUES (?, ?, ?, ?)
      `, [
        'classifier_error',
        'break-classifier',
        JSON.stringify({
          classifierName: classifier.name,
          error: err.message,
          breakType: breakData.type
        }),
        now
      ]);
    }
  }

  // No classifier claimed the break - it's genuine
  // A classifier that throws does NOT swallow the break
  return {
    classification: CLASSIFICATION.GENUINE,
    reason: 'No classifier matched this break',
    classifiedBy: null,
    classifiedAt: now,
    isGenuine: true,
    classifierErrors: errors.length > 0 ? errors : undefined
  };
}

/**
 * Process a break: classify it and take appropriate action.
 *
 * @param {Object} breakData - The break to process
 * @returns {Object} Processing result
 */
function processBreak(breakData) {
  const result = classifyBreak(breakData);
  const now = clock.now();

  // Record the break
  const breakId = recordBreak({
    ...breakData,
    classification: result.classification,
    classifiedBy: result.classifiedBy
  });

  // Take action based on classification
  if (result.isGenuine) {
    // Genuine break - escalate to reduce_only (tier/scope from registry)
    // Registry RECON-008 is account-scoped: the resource is the ACCOUNT, so a
    // paper break never stops another account (it was the break id, which the
    // enforcer then stored as the account id).
    require('./trading-mode-policy').applyPolicy({
      detectorId: GENUINE_BREAK_CAUSE_KEY,
      resource: breakData.accountId,
      sourceModule: 'break-classifier',
      detail: `Genuine break #${breakId} detected: ${breakData.type} - ${result.reason}`
    });
  }

  return {
    breakId,
    ...result,
    action: result.isGenuine ? 'escalated' : 'classified'
  };
}

/**
 * Record a break in the database.
 *
 * @param {Object} breakData - Break data
 * @returns {number} Break ID
 */
function recordBreak(breakData) {
  const now = clock.now();

  // Check for existing break (for aging)
  const existing = db.queryOne(`
    SELECT id, first_detected_at, cycle_count
    FROM reconciliation_breaks
    WHERE type = ? AND symbol IS ? AND resolved_at IS NULL
      AND (? IS NULL OR account_id = ?)
  `, [breakData.type, breakData.symbol || null, breakData.accountId || null, breakData.accountId || null]);

  if (existing) {
    // Update existing break
    db.run(`
      UPDATE reconciliation_breaks
      SET detected_at = ?, cycle_count = ?, broker_value = ?, local_value = ?,
          envelope_min = ?, envelope_max = ?, classification = ?
      WHERE id = ?
    `, [
      now,
      existing.cycle_count + 1,
      JSON.stringify(breakData.brokerValue ?? null),
      JSON.stringify(breakData.localValue ?? null),
      breakData.envelopeMin ?? null,
      breakData.envelopeMax ?? null,
      breakData.classification,
      existing.id
    ]);

    return existing.id;
  }

  // New break (account-scoped since migration 201)
  if (!breakData.accountId) {
    throw new Error('recordBreak: accountId is required');
  }
  const result = db.run(`
    INSERT INTO reconciliation_breaks (
      account_id, type, symbol, detected_at, first_detected_at, cycle_count,
      broker_value, local_value, envelope_min, envelope_max, classification
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    breakData.accountId,
    breakData.type,
    breakData.symbol || null,
    now,
    now,
    1,
    JSON.stringify(breakData.brokerValue ?? null),
    JSON.stringify(breakData.localValue ?? null),
    breakData.envelopeMin ?? null,
    breakData.envelopeMax ?? null,
    breakData.classification
  ]);

  return result.lastInsertRowid;
}

/**
 * Resolve a break.
 *
 * @param {number} breakId - Break ID
 * @param {string} resolution - Resolution description
 */
function resolveBreak(breakId, resolution) {
  const now = clock.now();

  // Get the break first to calculate duration
  const breakData = db.queryOne(
    'SELECT first_detected_at FROM reconciliation_breaks WHERE id = ?',
    [breakId]
  );

  if (breakData) {
    const durationMs = now - breakData.first_detected_at;

    db.run(`
      UPDATE reconciliation_breaks
      SET resolved_at = ?, duration_ms = ?, resolution = ?
      WHERE id = ?
    `, [now, durationMs, resolution, breakId]);
  }
}

/**
 * Get active (unresolved) breaks.
 *
 * @returns {Array<Object>} Active breaks
 */
function getActiveBreaks() {
  return db.query(`
    SELECT * FROM reconciliation_breaks
    WHERE resolved_at IS NULL
    ORDER BY first_detected_at DESC
  `);
}

/**
 * Get break by ID.
 *
 * @param {number} breakId - Break ID
 * @returns {Object|null} Break data
 */
function getBreak(breakId) {
  return db.queryOne(
    'SELECT * FROM reconciliation_breaks WHERE id = ?',
    [breakId]
  );
}

/**
 * Check if a break is persisting (aged).
 *
 * @param {number} breakId - Break ID
 * @param {number} maxCycles - Maximum cycles before escalation
 * @returns {boolean} True if aged
 */
function isAged(breakId, maxCycles) {
  const breakData = getBreak(breakId);
  if (!breakData) return false;
  return breakData.cycle_count >= maxCycles;
}

/**
 * Escalate an aged timing break to genuine.
 *
 * @param {number} breakId - Break ID
 */
function escalateTimingBreak(breakId) {
  const now = clock.now();

  db.run(`
    UPDATE reconciliation_breaks
    SET classification = ?
    WHERE id = ?
  `, [CLASSIFICATION.GENUINE, breakId]);

  // Raise cause (tier/scope from registry)
  const row = db.queryOne('SELECT account_id FROM reconciliation_breaks WHERE id = ?', [breakId]);
  require('./trading-mode-policy').applyPolicy({
    detectorId: GENUINE_BREAK_CAUSE_KEY,
    resource: row ? row.account_id : null,
    sourceModule: 'break-classifier',
    detail: `Timing break #${breakId} escalated to genuine after persisting`
  });
}

module.exports = {
  // Registration
  registerClassifier,
  unregisterClassifier,
  clearClassifiers,
  getClassifiers,

  // Classification
  classifyBreak,
  processBreak,

  // Break management
  recordBreak,
  resolveBreak,
  getActiveBreaks,
  getBreak,
  isAged,
  escalateTimingBreak,

  // Constants
  CLASSIFICATION,
  GENUINE_BREAK_CAUSE_KEY
};
