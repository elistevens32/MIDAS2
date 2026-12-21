'use strict';

/**
 * Rule Block Recorder - Phase 11.7
 *
 * Records every vetoed signal to `rule_blocks` table.
 *
 * CRITICAL: Records BOTH vetoers AND in-scope rules that passed.
 * This enables:
 * - Identifying redundant rules (always vetoes when another does)
 * - Attribution across the whole rule set
 */

const db = require('../core/db');
const clock = require('../core/clock');
const { accountForInstance } = require('../core/account-resolver');

/**
 * Record a rule evaluation result.
 *
 * @param {Object} params - Recording parameters
 * @param {string} params.signalId - Unique signal identifier
 * @param {string} params.instanceId - Instance ID
 * @param {string} params.symbol - Symbol
 * @param {string} params.direction - 'long' or 'short'
 * @param {number} params.normalizedTarget - Normalized target (-1 to 1)
 * @param {number} params.timestamp - Evaluation timestamp
 * @param {number} params.barOpenTime - Reference bar open time
 * @param {number} params.priceAtBlock - Price at time of block
 * @param {Object} params.evaluationResult - Result from engine.evaluate()
 * @returns {Object} Recording result
 */
function recordEvaluation(params) {
  const {
    signalId,
    instanceId,
    symbol,
    direction,
    normalizedTarget,
    timestamp,
    barOpenTime,
    priceAtBlock,
    evaluationResult
  } = params;

  const now = clock.now();

  // Always record to rule_evaluations (both vetoed and permitted)
  const evalId = recordToEvaluations({
    signalId,
    instanceId,
    symbol,
    direction,
    normalizedTarget,
    timestamp,
    vetoed: evaluationResult.vetoed,
    rulesEvaluated: evaluationResult.rulesEvaluated,
    exitGuardApplied: evaluationResult.exitGuardApplied || false,
    evaluationMs: evaluationResult.evaluationMs,
    createdAt: now
  });

  // If vetoed (and not overridden by exit guard), record to rule_blocks
  if (evaluationResult.vetoed && !evaluationResult.exitGuardApplied) {
    recordToBlocks({
      evalId,
      signalId,
      instanceId,
      symbol,
      direction,
      normalizedTarget,
      timestamp,
      barOpenTime,
      priceAtBlock,
      vetoingRules: evaluationResult.vetoingRules,
      passingRules: evaluationResult.passingRules,
      skippedRules: evaluationResult.skippedRules,
      createdAt: now
    });
  }

  return {
    recorded: true,
    evalId,
    vetoed: evaluationResult.vetoed,
    exitGuardOverride: evaluationResult.exitGuardApplied
  };
}

/**
 * Record to rule_evaluations table.
 *
 * @param {Object} data - Evaluation data
 * @returns {number} Inserted row ID
 */
function recordToEvaluations(data) {
  const result = db.run(`
    INSERT INTO rule_evaluations (
      signal_id, instance_id, symbol, direction, normalized_target,
      timestamp, vetoed, rules_evaluated, exit_guard_applied,
      evaluation_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    data.signalId,
    data.instanceId,
    data.symbol,
    data.direction,
    data.normalizedTarget,
    data.timestamp,
    data.vetoed ? 1 : 0,
    data.rulesEvaluated,
    data.exitGuardApplied ? 1 : 0,
    data.evaluationMs,
    data.createdAt
  ]);

  return result.lastInsertRowid;
}

/**
 * Record to rule_blocks table.
 *
 * @param {Object} data - Block data
 */
function recordToBlocks(data) {
  // Main block record
  const accountId = data.accountId || accountForInstance(data.instanceId);
  if (!accountId) {
    throw new Error(`rule_blocks: no account_id for instance ${data.instanceId}`);
  }

  const blockResult = db.run(`
    INSERT INTO rule_blocks (
      account_id, eval_id, signal_id, instance_id, symbol, direction,
      normalized_target, timestamp, bar_open_time, price_at_block,
      vetoing_rules_json, passing_rules_json, skipped_rules_json,
      created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    accountId,
    data.evalId,
    data.signalId,
    data.instanceId,
    data.symbol,
    data.direction,
    data.normalizedTarget,
    data.timestamp,
    data.barOpenTime,
    data.priceAtBlock,
    JSON.stringify(data.vetoingRules),
    JSON.stringify(data.passingRules),
    JSON.stringify(data.skippedRules),
    data.createdAt
  ]);

  const blockId = blockResult.lastInsertRowid;

  // Individual veto records for indexing
  for (const rule of data.vetoingRules) {
    db.run(`
      INSERT INTO rule_block_details (
        block_id, rule_id, rule_version, content_hash,
        result, reason, detail_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [
      blockId,
      rule.id,
      rule.version,
      rule.contentHash,
      'veto',
      rule.reason,
      JSON.stringify(rule.detail || {})
    ]);
  }

  // Individual pass records
  for (const rule of data.passingRules) {
    db.run(`
      INSERT INTO rule_block_details (
        block_id, rule_id, rule_version, content_hash,
        result, reason, detail_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [
      blockId,
      rule.id,
      rule.version,
      rule.contentHash,
      'pass',
      null,
      null
    ]);
  }
}

/**
 * Get recent blocks for a symbol.
 *
 * @param {string} symbol - Symbol
 * @param {number} limit - Max records
 * @returns {Array<Object>} Recent blocks
 */
function getRecentBlocks(symbol, limit = 100) {
  return db.query(`
    SELECT * FROM rule_blocks
    WHERE symbol = ?
    ORDER BY timestamp DESC
    LIMIT ?
  `, [symbol, limit]);
}

/**
 * Get block statistics by rule.
 *
 * @param {Object} options - Query options
 * @param {number} options.since - Start timestamp
 * @param {number} [options.until] - End timestamp
 * @returns {Array<Object>} Stats per rule
 */
function getBlockStatsByRule({ since, until }) {
  const untilTime = until || clock.now();

  return db.query(`
    SELECT
      rule_id,
      rule_version,
      result,
      COUNT(*) as count
    FROM rule_block_details rbd
    JOIN rule_blocks rb ON rb.id = rbd.block_id
    WHERE rb.timestamp >= ? AND rb.timestamp <= ?
    GROUP BY rule_id, rule_version, result
    ORDER BY rule_id, result
  `, [since, untilTime]);
}

/**
 * Get veto reasons distribution.
 *
 * @param {Object} options - Query options
 * @param {string} [options.ruleId] - Filter by rule
 * @param {number} options.since - Start timestamp
 * @returns {Array<Object>} Reason counts
 */
function getVetoReasons({ ruleId, since }) {
  let sql = `
    SELECT
      rbd.rule_id,
      rbd.reason,
      COUNT(*) as count
    FROM rule_block_details rbd
    JOIN rule_blocks rb ON rb.id = rbd.block_id
    WHERE rb.timestamp >= ?
      AND rbd.result = 'veto'
  `;

  const params = [since];

  if (ruleId) {
    sql += ' AND rbd.rule_id = ?';
    params.push(ruleId);
  }

  sql += ' GROUP BY rbd.rule_id, rbd.reason ORDER BY count DESC';

  return db.query(sql, params);
}

/**
 * Record rule health metrics.
 *
 * @param {Object} health - Health data
 */
function recordRuleHealth(health) {
  const now = clock.now();

  for (const [ruleId, metrics] of Object.entries(health)) {
    db.run(`
      INSERT INTO rule_health (
        rule_id, consecutive_failures, total_failures, total_successes,
        circuit_state, last_failure_time, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(rule_id) DO UPDATE SET
        consecutive_failures = excluded.consecutive_failures,
        total_failures = excluded.total_failures,
        total_successes = excluded.total_successes,
        circuit_state = excluded.circuit_state,
        last_failure_time = excluded.last_failure_time,
        recorded_at = excluded.recorded_at
    `, [
      ruleId,
      metrics.consecutiveFailures,
      metrics.totalFailures,
      metrics.totalSuccesses,
      metrics.state,
      metrics.lastFailureTime,
      now
    ]);
  }
}

/**
 * Get rule health status.
 *
 * @returns {Array<Object>} Health records
 */
function getRuleHealth() {
  return db.query(`
    SELECT * FROM rule_health
    ORDER BY rule_id
  `);
}

module.exports = {
  recordEvaluation,
  getRecentBlocks,
  getBlockStatsByRule,
  getVetoReasons,
  recordRuleHealth,
  getRuleHealth
};
