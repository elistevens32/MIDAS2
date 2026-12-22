'use strict';

/**
 * Test helper: raise and clear mode causes directly.
 *
 * Production code raises causes through src/triage/enforcer.js, which takes
 * tier and scope from the triage registry. The trading-modes tests need to set
 * up arbitrary causes (any key, mode, scope, account) to exercise how
 * trading-modes RESOLVES them (effective mode, scope max, history), so they use
 * this helper instead. It is the old tradingModes.raiseCause()/clearCause()
 * (removed 2026-12-20 in favour of the enforcer), kept for tests only.
 */

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const tradingModes = require('../../src/safety/trading-modes');

const { CAUSE_MODES, VALID_SCOPES, SCOPES } = tradingModes;

function logModeEvent(eventData) {
  db.run(
    'INSERT INTO events (type, source, detail, created_at) VALUES (?, ?, ?, ?)',
    ['mode_change', 'trading-modes', JSON.stringify(eventData), clock.now()]
  );
}

function raiseCause({ causeKey, mode, sourceModule, detail, clearCondition, scope = 'global', accountId = null }) {
  if (!causeKey || typeof causeKey !== 'string') throw new Error('causeKey is required and must be a string');
  if (!CAUSE_MODES.includes(mode)) throw new Error(`Invalid mode: ${mode}. Must be one of: ${CAUSE_MODES.join(', ')}`);
  if (!sourceModule || typeof sourceModule !== 'string') throw new Error('sourceModule is required and must be a string');
  if (!clearCondition || typeof clearCondition !== 'string') throw new Error('clearCondition is required and must be a string');
  if (!VALID_SCOPES.includes(scope)) throw new Error(`Invalid scope: ${scope}. Must be one of: ${VALID_SCOPES.join(', ')}`);
  if (scope === SCOPES.ACCOUNT && !accountId) throw new Error('accountId is required for account-scoped causes');

  const now = clock.now();
  const existing = db.queryOne('SELECT id, mode, cleared_at FROM mode_causes WHERE cause_key = ?', [causeKey]);

  if (existing && existing.cleared_at === null) {
    return { wasRaised: false, alreadyActive: true, cause: { id: existing.id, causeKey, mode: existing.mode, scope } };
  }

  if (existing) {
    db.run(`
      UPDATE mode_causes
      SET mode = ?, source_module = ?, detail = ?, clear_condition = ?, scope = ?, account_id = ?,
          raised_at = ?, cleared_at = NULL, cleared_by = NULL, clear_reason = NULL
      WHERE cause_key = ?
    `, [mode, sourceModule, detail || null, clearCondition, scope, accountId, now, causeKey]);
    return { wasRaised: true, reactivated: true, cause: { id: existing.id, causeKey, mode, scope, accountId } };
  }

  const result = db.run(`
    INSERT INTO mode_causes (cause_key, mode, source_module, detail, clear_condition, scope, account_id, raised_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `, [causeKey, mode, sourceModule, detail || null, clearCondition, scope, accountId, now]);

  return { wasRaised: true, cause: { id: result.lastInsertRowid, causeKey, mode, scope, accountId } };
}

function clearCause({ causeKey, clearedBy, reason }) {
  if (!causeKey || typeof causeKey !== 'string') throw new Error('causeKey is required and must be a string');
  if (!clearedBy || typeof clearedBy !== 'string') throw new Error('clearedBy is required and must be a string');
  if (!reason || typeof reason !== 'string') throw new Error('reason is required and must be a string');

  const modeBefore = tradingModes.getCurrentMode();
  const existing = db.queryOne('SELECT id, mode, cleared_at FROM mode_causes WHERE cause_key = ?', [causeKey]);

  if (!existing) return { wasCleared: false, notFound: true, modeBefore, modeAfter: modeBefore };
  if (existing.cleared_at !== null) return { wasCleared: false, alreadyCleared: true, modeBefore, modeAfter: modeBefore };

  db.run('UPDATE mode_causes SET cleared_at = ?, cleared_by = ?, clear_reason = ? WHERE cause_key = ?',
    [clock.now(), clearedBy, reason, causeKey]);

  const modeAfter = tradingModes.getCurrentMode();
  logModeEvent({ type: 'cause_cleared', causeKey, clearedBy, reason, modeBefore, modeAfter });

  return {
    wasCleared: true,
    modeBefore,
    modeAfter,
    restrictionDecreased: tradingModes.MODE_ORDER[modeAfter] < tradingModes.MODE_ORDER[modeBefore]
  };
}

module.exports = { raiseCause, clearCause };
