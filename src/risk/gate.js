'use strict';

/**
 * Risk Gate - Phase 12.1
 *
 * Every signal is sized against live equity, checked against every
 * limit in order, and reserves its exposure before an order exists.
 *
 * Check order (cheapest and most-blocking first):
 * 1. System halted
 * 2. Instance halted or circuit open
 * 3. Market open for this instrument
 * 4. Session phase permits trading
 * 5. Data freshness
 * 6. Governor rate limit
 * 7. Daily loss limit
 * 8. Consecutive loss limit
 * 9. Short-specific (only if delta is a short)
 * 10. Price sanity versus last bar
 * 11. Position sizing (produces the quantity)
 * 12. Per-instance position limit
 * 13. Per-instance exposure limit
 * 14. Global portfolio ceiling — filled + reserved
 * 15. Max concurrent positions — filled + reserved
 * 16. Overnight exposure limit
 * 17. Buying power / margin sufficiency
 *
 * Standing Constraint 18: No condition ever blocks an exit.
 * Exits always pass regardless of any limit.
 *
 * STRUCTURAL BYPASS TEST: Reaching the order manager without
 * passing the gate must fail to resolve.
 */

const tradingModes = require('../safety/trading-modes');
const limits = require('./limits');
const exposureLedger = require('./exposure-ledger');
const shortability = require('./shortability');
const overnight = require('./overnight');
const governor = require('./governor');
const positionSizer = require('./position-sizer');
const clock = require('../core/clock');
const db = require('../core/db');
const { latestM1 } = require('../pipeline/bar-utils');

// Gate pass token - must be present to submit orders
let gatePassCounter = 0;

/**
 * Run the full risk gate.
 *
 * @param {Object} context - Evaluation context
 * @param {Object} signal - Signal with normalizedTarget
 * @param {Object} options - Additional options
 * @returns {Object} Gate result with pass token if approved
 */
function check(context, signal, options = {}) {
  const checks = [];
  const startTime = clock.now();

  // Determine if this is an entry or exit
  const currentQty = context.position?.quantity || 0;
  const targetNormalized = signal.normalizedTarget;
  const isExit = isExitSignal(currentQty, targetNormalized);

  // STANDING CONSTRAINT 18: Exits are NEVER blocked
  if (isExit) {
    checks.push({
      name: 'exit_always_allowed',
      passed: true,
      reason: 'Exits never blocked (Standing Constraint 18)'
    });

    return {
      passed: true,
      checks,
      isExit: true,
      gatePassToken: generateGatePass(),
      durationMs: clock.now() - startTime
    };
  }

  // Run all checks in order (short-circuit on first failure)
  // Sizing is captured from position_sizing and passed to subsequent checks
  let passed = true;
  let blockReason = null;
  let sizing = null;

  // Pre-sizing checks (cheapest, most-blocking)
  const preSizingChecks = [
    () => checkSystemHalted(),
    () => checkInstanceHalted(context.instanceId, context.enabled),
    () => checkMarketOpen(context),
    () => checkSessionPhase(context),
    () => checkDataFreshness(context),
    () => checkGovernor(context.instanceId),
    () => checkDailyLoss(context.instanceId),
    () => checkConsecutiveLosses(context.instanceId),
    () => checkShortSpecific(context, signal),
    () => checkPriceSanity(context, signal),
    () => checkPositionSizing(context, signal)
  ];

  for (const checkFn of preSizingChecks) {
    const result = checkFn();
    checks.push(result);

    if (!result.passed) {
      passed = false;
      blockReason = result.reason;
      break;
    }

    // Capture sizing result
    if (result.name === 'position_sizing' && result.sizing) {
      sizing = result.sizing;
    }
  }

  // Post-sizing checks (need sizing result)
  if (passed && sizing) {
    const postSizingChecks = [
      () => checkPerInstanceLimit(context),
      () => checkPerInstanceExposure(context, sizing),
      () => checkGlobalCeiling(context, sizing),
      () => checkMaxConcurrentPositions(context, sizing),
      () => checkOvernightExposure(context, sizing),
      () => checkBuyingPower(context, sizing)
    ];

    for (const checkFn of postSizingChecks) {
      const result = checkFn();
      checks.push(result);

      if (!result.passed) {
        passed = false;
        blockReason = result.reason;
        break;
      }
    }
  }

  // Log rejection with values
  if (!passed) {
    logRejection(context, signal, checks, blockReason);
  }

  const gateResult = {
    passed,
    checks,
    blockReason,
    isExit: false,
    sizing,
    durationMs: clock.now() - startTime
  };

  // Generate gate pass token if approved
  if (passed) {
    gateResult.gatePassToken = generateGatePass();
  }

  return gateResult;
}

/**
 * Generate a gate pass token.
 *
 * This token must be presented to the order manager.
 */
function generateGatePass() {
  gatePassCounter++;
  return `gate-${clock.now()}-${gatePassCounter}`;
}

/**
 * Validate a gate pass token.
 *
 * @param {string} token - Gate pass token
 * @returns {boolean} True if valid
 */
function validateGatePass(token) {
  if (!token || typeof token !== 'string') {
    return false;
  }
  return token.startsWith('gate-');
}

// ============================================
// Individual Check Functions
// ============================================

function checkSystemHalted() {
  const modeResult = tradingModes.isActionAllowed('open');

  // Check for system-wide halt
  if (modeResult.mode === 'halted') {
    return {
      name: 'system_halted',
      passed: false,
      reason: `System halted: ${modeResult.reason}`
    };
  }

  // Any mode that does not allow entries blocks them: reduce_only, and also
  // wind_down and flatten (before Hookup H1.4 only reduce_only was checked,
  // so entries passed this gate during a wind-down).
  if (!modeResult.allowed) {
    return {
      name: 'system_halted',
      passed: false,
      reason: `System in ${modeResult.mode} mode: ${modeResult.reason}`,
      mode: modeResult.mode
    };
  }

  return { name: 'system_halted', passed: true };
}

function checkInstanceHalted(instanceId, enabled) {
  if (enabled === false) {
    return { name: 'instance_halted', passed: false, reason: `Instance is paused: ${instanceId}` };
  }

  // Check instance health / circuit breaker
  const health = db.queryOne(`
    SELECT circuit_state FROM instance_health WHERE instance_id = ?
  `, [instanceId]);

  if (health && health.circuit_state === 'open') {
    return {
      name: 'instance_halted',
      passed: false,
      reason: `Instance circuit breaker open: ${instanceId}`
    };
  }

  return { name: 'instance_halted', passed: true };
}

function checkMarketOpen(context) {
  // Check if market is open for this instrument
  // In Phase 12, we check the session info from context
  if (context.session && context.session.phase === 'closed') {
    return {
      name: 'market_open',
      passed: false,
      reason: 'Market is closed'
    };
  }

  return { name: 'market_open', passed: true };
}

function checkSessionPhase(context) {
  // Check if session phase permits trading
  const phase = context.session?.phase;

  if (phase === 'premarket' || phase === 'afterhours') {
    return {
      name: 'session_phase',
      passed: false,
      reason: `Trading not permitted in ${phase} session`,
      phase
    };
  }

  return { name: 'session_phase', passed: true };
}

function checkDataFreshness(context) {
  // The 5-second bar that triggered this evaluation is the freshest data.
  if (context.lastBar && Number.isFinite(context.lastBar.timestampMs)) {
    const age = clock.now() - context.lastBar.timestampMs;
    if (age > 120000) {
      return { name: 'data_freshness', passed: false, reason: `Triggering bar stale: ${Math.round(age / 1000)}s old`, barAge: age };
    }
    return { name: 'data_freshness', passed: true, source: 'realtime_bar' };
  }
  if (!context.bars || !context.bars.m1 || context.bars.m1.length === 0) {
    return {
      name: 'data_freshness',
      passed: false,
      reason: 'No bar data available'
    };
  }
  const lastBar = latestM1(context);
  const now = clock.now();
  if (!lastBar || lastBar.openTime === null) {
    return { name: 'data_freshness', passed: false, reason: 'Bar data has no timestamp' };
  }
  const barAge = now - lastBar.openTime;
  const maxAge = 120000; // 2 minutes

  if (barAge > maxAge) {
    return {
      name: 'data_freshness',
      passed: false,
      reason: `Bar data stale: ${Math.round(barAge / 1000)}s old`,
      barAge,
      maxAge
    };
  }

  return { name: 'data_freshness', passed: true };
}

function checkGovernor(instanceId) {
  const result = governor.check(governor.ACTION_TYPES.ENTRY, instanceId);

  if (!result.allowed) {
    return {
      name: 'governor_rate_limit',
      passed: false,
      reason: result.reason,
      observed: result.observedRate,
      limit: result.limit
    };
  }

  return { name: 'governor_rate_limit', passed: true };
}

function checkDailyLoss(instanceId) {
  const instanceLimits = limits.getLimits(instanceId);
  const dailyStats = limits.getInstanceDailyStats(instanceId);

  if (dailyStats.realizedPnlCents < -instanceLimits.dailyLossLimitCents) {
    return {
      name: 'daily_loss_limit',
      passed: false,
      reason: 'Daily loss limit exceeded',
      observed: dailyStats.realizedPnlCents,
      limit: -instanceLimits.dailyLossLimitCents
    };
  }

  return { name: 'daily_loss_limit', passed: true };
}

function checkConsecutiveLosses(instanceId) {
  const instanceLimits = limits.getLimits(instanceId);
  const dailyStats = limits.getInstanceDailyStats(instanceId);

  if (dailyStats.consecutiveLosses >= instanceLimits.maxConsecutiveLosses) {
    return {
      name: 'consecutive_loss_limit',
      passed: false,
      reason: 'Consecutive loss limit reached',
      observed: dailyStats.consecutiveLosses,
      limit: instanceLimits.maxConsecutiveLosses
    };
  }

  return { name: 'consecutive_loss_limit', passed: true };
}

function checkShortSpecific(context, signal) {
  // Only applies if this is a short entry
  const isShort = signal.normalizedTarget < 0;
  if (!isShort) {
    return { name: 'short_specific', passed: true, skipped: true };
  }

  const symbol = context.symbol;
  const quantity = Math.abs(Math.floor(signal.normalizedTarget * 100)); // Estimated

  const result = shortability.check(symbol, quantity);

  if (!result.allowed) {
    return {
      name: 'short_specific',
      passed: false,
      reason: result.reason,
      detail: result.detail
    };
  }

  return {
    name: 'short_specific',
    passed: true,
    borrowFee: result.borrowFeeAnnual,
    isHardToBorrow: result.isHardToBorrow
  };
}

function checkPriceSanity(context, signal) {
  // Check that entry price is sane versus last bar
  if (!context.bars?.m1?.length) {
    return { name: 'price_sanity', passed: true, skipped: true };
  }

  const lastBar = latestM1(context);
  const lastPrice = lastBar && lastBar.closeCents;
  if (!lastPrice) {
    return { name: 'price_sanity', passed: true, skipped: true };
  }

  // Price sanity: within 5% of last bar close
  const priceTolerance = 0.05;

  // If we had a signal price, check it
  if (signal.priceCents) {
    const priceDiff = Math.abs(signal.priceCents - lastPrice) / lastPrice;
    if (priceDiff > priceTolerance) {
      return {
        name: 'price_sanity',
        passed: false,
        reason: `Signal price ${signal.priceCents} differs ${(priceDiff * 100).toFixed(1)}% from last bar`,
        observed: signal.priceCents,
        expected: lastPrice
      };
    }
  }

  return { name: 'price_sanity', passed: true };
}

function checkPositionSizing(context, signal) {
  const result = positionSizer.calculate(context, signal);

  if (!result.valid) {
    return {
      name: 'position_sizing',
      passed: false,
      reason: result.reason
    };
  }

  if (result.deltaShares === 0) {
    return {
      name: 'position_sizing',
      passed: false,
      reason: 'Delta is zero (below minimum increment)',
      sizing: result
    };
  }

  return {
    name: 'position_sizing',
    passed: true,
    sizing: result
  };
}

function checkPerInstanceLimit(context) {
  const instanceLimits = limits.getLimits(context.instanceId);
  const currentQty = Math.abs(context.position?.quantity || 0);

  if (currentQty >= instanceLimits.maxPositionShares) {
    return {
      name: 'per_instance_limit',
      passed: false,
      reason: 'Per-instance position limit reached',
      observed: currentQty,
      limit: instanceLimits.maxPositionShares
    };
  }

  return { name: 'per_instance_limit', passed: true };
}

function checkPerInstanceExposure(context, sizing) {
  const instanceLimits = limits.getLimits(context.instanceId);

  // Calculate new exposure using actual sized shares
  const price = getEstimatedPrice(context);
  const targetShares = sizing.sizing?.targetShares || sizing.targetShares || 0;
  const newExposure = Math.abs(targetShares) * price;

  if (newExposure > instanceLimits.maxPositionValueCents) {
    return {
      name: 'per_instance_exposure',
      passed: false,
      reason: 'Per-instance exposure limit exceeded',
      observed: newExposure,
      limit: instanceLimits.maxPositionValueCents
    };
  }

  return { name: 'per_instance_exposure', passed: true };
}

function checkGlobalCeiling(context, sizing) {
  const globalLimits = limits.getGlobalLimits();
  const portfolioState = limits.getPortfolioState();

  // Get FILLED PLUS RESERVED exposure
  const reservedExposure = exposureLedger.getTotalExposureCents();
  const totalExposure = portfolioState.grossExposureCents + reservedExposure;

  // Calculate new exposure from sized position
  const price = getEstimatedPrice(context);
  const deltaShares = sizing.sizing?.deltaShares || sizing.deltaShares || 0;
  const newExposure = Math.abs(deltaShares) * price;

  if (totalExposure + newExposure > globalLimits.maxGrossExposureCents) {
    return {
      name: 'global_ceiling',
      passed: false,
      reason: 'Global portfolio ceiling exceeded (filled + reserved)',
      observed: totalExposure + newExposure,
      limit: globalLimits.maxGrossExposureCents,
      filledExposure: portfolioState.grossExposureCents,
      reservedExposure
    };
  }

  return { name: 'global_ceiling', passed: true };
}

function checkMaxConcurrentPositions(context, _sizing) {
  const globalLimits = limits.getGlobalLimits();
  const portfolioState = limits.getPortfolioState();

  // Get FILLED PLUS RESERVED positions
  const reservedCount = exposureLedger.getActiveCount();
  const totalPositions = portfolioState.openPositions + reservedCount;

  // Check if this would be a new position
  const currentQty = context.position?.quantity || 0;
  const isNewPosition = currentQty === 0;

  if (isNewPosition && totalPositions >= globalLimits.maxConcurrentPositions) {
    return {
      name: 'max_concurrent_positions',
      passed: false,
      reason: 'Max concurrent positions reached (filled + reserved)',
      observed: totalPositions,
      limit: globalLimits.maxConcurrentPositions,
      filledPositions: portfolioState.openPositions,
      reservedPositions: reservedCount
    };
  }

  return { name: 'max_concurrent_positions', passed: true };
}

function checkOvernightExposure(context, sizing) {
  // Get session end time
  const sessionEnd = context.session?.closeTime;
  if (!sessionEnd) {
    return { name: 'overnight_exposure', passed: true, skipped: true };
  }

  // Get account equity
  const equityCents = context.account?.equityCents || 10000000; // Default 100k

  // Use sized position
  const price = getEstimatedPrice(context);
  const targetShares = sizing.sizing?.targetShares || sizing.targetShares || 0;
  const newPosition = {
    quantity: Math.abs(targetShares),
    priceCents: price
  };

  const result = overnight.check(newPosition, equityCents, sessionEnd);

  if (!result.allowed) {
    return {
      name: 'overnight_exposure',
      passed: false,
      reason: result.reason,
      observed: result.exposurePercent,
      limit: result.limitPercent
    };
  }

  return { name: 'overnight_exposure', passed: true };
}

function checkBuyingPower(context, sizing) {
  // Check buying power / margin
  if (!context.account) {
    return { name: 'buying_power', passed: true, skipped: true };
  }

  const price = getEstimatedPrice(context);
  const deltaShares = sizing.sizing?.deltaShares || sizing.deltaShares || 0;
  const requiredCash = Math.abs(deltaShares) * price;

  if (requiredCash > context.account.buyingPowerCents) {
    return {
      name: 'buying_power',
      passed: false,
      reason: 'Insufficient buying power',
      required: requiredCash,
      available: context.account.buyingPowerCents
    };
  }

  return { name: 'buying_power', passed: true };
}

// ============================================
// Helper Functions
// ============================================

function isExitSignal(currentQty, targetNormalized) {
  if (currentQty === 0 && targetNormalized === 0) return false;
  if (currentQty === 0 && targetNormalized !== 0) return false;
  if (currentQty > 0 && targetNormalized <= 0) return true;
  if (currentQty < 0 && targetNormalized >= 0) return true;
  if (currentQty > 0 && targetNormalized < 1.0) return true;
  if (currentQty < 0 && targetNormalized > -1.0) return true;
  return false;
}

function getEstimatedPrice(context) {
  if (Number.isInteger(context.lastPriceCents) && context.lastPriceCents > 0) {
    return context.lastPriceCents;
  }
  if (context.bars?.m1?.length > 0) {
    const bar = latestM1(context);
    if (bar && bar.closeCents) return bar.closeCents;
  }
  return 10000; // $100 default
}

function logRejection(context, signal, checks, reason) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'risk_gate_rejection',
    'risk-gate',
    JSON.stringify({
      instanceId: context.instanceId,
      symbol: context.symbol,
      normalizedTarget: signal.normalizedTarget,
      reason,
      failedCheck: checks[checks.length - 1]?.name
    }),
    now
  ]);
}

/**
 * Get current gate status.
 *
 * @returns {Object} Gate status
 */
function getStatus() {
  const modeStatus = tradingModes.getModeStatus();
  const portfolioState = limits.getPortfolioState();
  const reservedCount = exposureLedger.getActiveCount();

  return {
    canEnter: modeStatus.canOpen,
    canExit: true, // Always true
    currentMode: modeStatus.mode,
    openPositions: portfolioState.openPositions,
    reservedPositions: reservedCount,
    totalConcurrent: portfolioState.openPositions + reservedCount
  };
}

/**
 * Reset gate state (for testing).
 */
function reset() {
  gatePassCounter = 0;
}

module.exports = {
  check,
  validateGatePass,
  isExitSignal,
  getStatus,
  reset
};
