/**
 * Signal Processor
 * Phase 1.3 + Phase 2: Processes signals from Signal Generator
 * 
 * Validates signals, implements OCA logic, checks strategy health and trading halt,
 * and applies global risk rules (portfolio heat, drawdown, correlation).
 * 
 * ⚠️ TIER-1 FIXES:
 * - Fix #2: Checks strategy health FIRST (before any other checks)
 * - Fix #4: Checks global trading halt flag
 * - Fix #3: Validates stopPrice is present (handled in subscriber)
 * 
 * ⚠️ TIER-2 FIXES:
 * - Fix #5: OCA fingerprint uses session-day + rounded 5-minute clock time (YYYY-MM-DD:HHMM)
 * 
 * Phase 2 Risk Checks:
 * - Portfolio Heat Check (dollar risk at stop)
 * - Max Drawdown Check (30-day rolling peak)
 * - Correlation Kill-Switch (dynamic factor exposure)
 * 
 * Note: Risk checks use default quantity=1 until Phase 3 (position sizing) is complete.
 * In Phase 3, position sizing will calculate proper quantity before these checks.
 */

const redis = require('../../config/redisConfig');
const { logger } = require('../../utils/logger');
const configLoader = require('../config/configLoader');

// Phase 2: Global Risk Rules
const { checkPortfolioHeat } = require('../risk/portfolioHeat');
const { checkMaxDrawdown } = require('../risk/drawdownHalt');
const { checkCorrelation } = require('../risk/correlationKill');

// Phase 7.3: Max Concurrent Positions Limit
const { checkMaxConcurrentPositions } = require('../risk/maxConcurrentPositions');

// Phase 4: Portfolio State Management
const { getPortfolioState } = require('../portfolio/stateManager');

// Redis key patterns (matching shared/constants/redisKeys.ts)
const TRADING_HALT_KEY = 'midas:trading:halted';
const getStrategyHealthKey = (strategyId) => `strategy:health:${strategyId}`;
const getOCAFingerprintKey = (fingerprint) => `midas:oca:fingerprint:${fingerprint}`;
const OCA_FINGERPRINT_TTL_SECONDS = 900; // 15 minutes

// Trading halt reasons (matching shared/constants/redisKeys.ts)
const TRADING_HALT_REASONS = {
  EMERGENCY_FLATTEN: 'EMERGENCY_FLATTEN',
  IBKR_DISCONNECTED: 'IBKR_DISCONNECTED',
  MANUAL_HALT: 'MANUAL_HALT'
};

/**
 * Check if trading is halted
 * @param {string|null|undefined} haltValue - Value from Redis
 * @returns {boolean} True if trading is halted
 */
function isTradingHalted(haltValue) {
  if (!haltValue) {
    return false;
  }
  return Object.values(TRADING_HALT_REASONS).includes(haltValue);
}

/**
 * Parse strategy health value from Redis
 * @param {string} jsonString - JSON string from Redis
 * @returns {Object|null} Parsed health object or null if invalid
 */
function parseStrategyHealthValue(jsonString) {
  try {
    const parsed = JSON.parse(jsonString);
    if (parsed.status !== 'HEALTHY' && parsed.status !== 'DECAYING') {
      return null;
    }
    return parsed;
  } catch (error) {
    logger.warn('Failed to parse strategy health value', { error: error.message });
    return null;
  }
}

/**
 * Generate OCA fingerprint
 * TIER-2 FIX #5: Uses session-day + rounded 5-minute clock time (YYYY-MM-DD:HHMM)
 * NOT actual bar timestamp (different timeframes have different bar times)
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} direction - Trade direction ('long' | 'short')
 * @param {number|Date} timestamp - Timestamp or Date object
 * @returns {string} OCA fingerprint (e.g., 'ES-long-2025-11-22:1430')
 */
function generateOCAFingerprint(symbol, direction, timestamp) {
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
  
  // Round to nearest 5-minute interval
  const minutes = date.getMinutes();
  const roundedMinutes = Math.floor(minutes / 5) * 5;
  
  // Format: YYYY-MM-DD
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const dateStr = `${year}-${month}-${day}`;
  
  // Format: HHMM (24-hour format, rounded to 5-minute interval)
  const hours = String(date.getHours()).padStart(2, '0');
  const mins = String(roundedMinutes).padStart(2, '0');
  const timeStr = `${hours}${mins}`;
  
  // Combine: {symbol}-{direction}-{YYYY-MM-DD}:{HHMM}
  return `${symbol}-${direction}-${dateStr}:${timeStr}`;
}

/**
 * Check and set OCA fingerprint atomically
 * Returns true if fingerprint was set (new signal), false if it already existed (duplicate)
 * 
 * @param {string} fingerprint - OCA fingerprint
 * @returns {Promise<boolean>} True if new signal, false if duplicate
 */
async function checkAndSetOCAFingerprint(fingerprint) {
  try {
    const key = getOCAFingerprintKey(fingerprint);
    
    // Use SET with NX (only set if not exists) and EX (expiration)
    // Returns 'OK' if key was set, null if key already existed
    const result = await redis.set(key, '1', 'EX', OCA_FINGERPRINT_TTL_SECONDS, 'NX');
    
    return result === 'OK';
  } catch (error) {
    logger.error('Error checking/setting OCA fingerprint', {
      fingerprint,
      error: error.message
    });
    // On error, allow signal to proceed (fail open for safety)
    return true;
  }
}

/**
 * Check strategy health from Dark Forest Monitor
 * TIER-1 FIX #2: MUST be checked FIRST before any other logic
 * 
 * @param {string} strategyId - Strategy ID
 * @returns {Promise<Object>} { allowed: boolean, reason: string }
 */
async function checkStrategyHealth(strategyId) {
  try {
    const healthKey = getStrategyHealthKey(strategyId);
    const healthJson = await redis.get(healthKey);
    
    if (!healthJson) {
      // No health data - default to healthy (allow trading)
      return { allowed: true, reason: 'NO_HEALTH_DATA' };
    }
    
    const health = parseStrategyHealthValue(healthJson);
    if (!health) {
      // Invalid health data - default to healthy (allow trading)
      return { allowed: true, reason: 'INVALID_HEALTH_DATA' };
    }
    
    if (health.status === 'DECAYING') {
      logger.warn('Strategy marked as decaying by Dark Forest Monitor', {
        strategyId,
        halfLifeMonths: health.halfLifeMonths,
        toxicity: health.toxicity
      });
      
      return {
        allowed: false,
        reason: 'DARKFOREST_KILL',
        details: {
          status: health.status,
          halfLifeMonths: health.halfLifeMonths,
          toxicity: health.toxicity
        }
      };
    }
    
    return { allowed: true, reason: 'HEALTHY' };
  } catch (error) {
    logger.error('Error checking strategy health', {
      strategyId,
      error: error.message
    });
    // On error, allow signal to proceed (fail open for safety)
    return { allowed: true, reason: 'HEALTH_CHECK_ERROR' };
  }
}

/**
 * Check if trading is globally halted
 * TIER-1 FIX #4: MUST be checked immediately after Dark Forest check
 * 
 * @returns {Promise<Object>} { allowed: boolean, reason: string }
 */
async function checkTradingHalt() {
  try {
    const haltValue = await redis.get(TRADING_HALT_KEY);
    
    if (isTradingHalted(haltValue)) {
      logger.warn('Trading is globally halted', {
        reason: haltValue
      });
      
      return {
        allowed: false,
        reason: 'TRADING_HALTED',
        details: {
          haltReason: haltValue
        }
      };
    }
    
    return { allowed: true, reason: 'TRADING_ACTIVE' };
  } catch (error) {
    logger.error('Error checking trading halt', {
      error: error.message
    });
    // On error, allow signal to proceed (fail open for safety)
    return { allowed: true, reason: 'HALT_CHECK_ERROR' };
  }
}

/**
 * Check OCA (One-Cancels-All) logic for duplicate signals
 * TIER-2 FIX #5: Uses session-day + rounded 5-minute clock time
 * 
 * @param {Object} signal - Signal object
 * @returns {Promise<Object>} { allowed: boolean, reason: string, fingerprint: string }
 */
async function checkOCA(signal) {
  try {
    const config = configLoader.loadConfig();
    const ocaConfig = configLoader.getOcaConfig();
    
    if (!ocaConfig.enabled) {
      // OCA disabled - allow all signals
      return { allowed: true, reason: 'OCA_DISABLED' };
    }
    
    // Generate fingerprint using session-day + rounded 5-minute clock time
    // Use barTime if available (ISO string), otherwise use timestamp
    const timestamp = signal.barTime ? new Date(signal.barTime) : signal.timestamp;
    const fingerprint = generateOCAFingerprint(signal.symbol, signal.direction, timestamp);
    
    // Atomically check and set fingerprint
    // Returns true if new signal, false if duplicate
    const isNew = await checkAndSetOCAFingerprint(fingerprint);
    
    if (!isNew) {
      logger.debug('OCA: Duplicate signal blocked', {
        fingerprint,
        strategyId: signal.strategyId,
        symbol: signal.symbol,
        direction: signal.direction
      });
      
      return {
        allowed: false,
        reason: 'OCA_DUPLICATE',
        fingerprint
      };
    }
    
    return {
      allowed: true,
      reason: 'OCA_NEW',
      fingerprint
    };
  } catch (error) {
    logger.error('Error checking OCA', {
      signal: signal.strategyId,
      error: error.message
    });
    // On error, allow signal to proceed (fail open for safety)
    return { allowed: true, reason: 'OCA_CHECK_ERROR' };
  }
}

/**
 * Validate signal format
 * @param {Object} signal - Signal object
 * @returns {Object} { valid: boolean, errors: string[] }
 */
function validateSignal(signal) {
  const errors = [];
  
  if (!signal) {
    errors.push('Signal is null or undefined');
    return { valid: false, errors };
  }
  
  if (!signal.strategyId) {
    errors.push('Missing strategyId');
  }
  
  if (!signal.symbol) {
    errors.push('Missing symbol');
  }
  
  if (!signal.direction || (signal.direction !== 'long' && signal.direction !== 'short')) {
    errors.push('Missing or invalid direction (must be "long" or "short")');
  }
  
  // ⚠️ TIER-1 FIX #3: stopPrice is mandatory (validated in subscriber, but double-check here)
  if (!signal.stopPrice && !signal.stopTicks) {
    errors.push('Missing stopPrice or stopTicks (TIER-1 FIX #3)');
  }
  
  if (typeof signal.confidence !== 'number' || signal.confidence < 0 || signal.confidence > 100) {
    errors.push('Invalid confidence (must be number between 0-100)');
  }
  
  if (!signal.timestamp && !signal.barTime) {
    errors.push('Missing timestamp or barTime');
  }
  
  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * Enrich signal with portfolio context
 * Adds additional context that will be used by risk engine
 * 
 * @param {Object} signal - Signal object
 * @returns {Object} Enriched signal object
 */
function enrichSignal(signal) {
  return {
    ...signal,
    // Add processing metadata
    processedAt: Date.now(),
    processorVersion: 1,
    // Ensure timestamp is a number
    timestamp: signal.timestamp || (signal.barTime ? new Date(signal.barTime).getTime() : Date.now()),
    // Normalize direction
    direction: signal.direction.toLowerCase()
  };
}

/**
 * Process signal through all checks
 * 
 * Order of checks (CRITICAL - must follow this order):
 * 1. TIER-1 FIX #2: Strategy health check (FIRST)
 * 2. TIER-1 FIX #4: Trading halt check
 * 3. Signal validation
 * 4. TIER-2 FIX #5: OCA check
 * 5. Phase 2: Global Risk Rules (portfolio heat, drawdown, correlation)
 * 6. Signal enrichment
 * 
 * @param {Object} signal - Signal object from Signal Generator
 * @param {number} [quantity] - Proposed position quantity (optional, for risk checks)
 * @returns {Promise<Object>} Processing result:
 *   {
 *     allowed: boolean,
 *     reason: string,
 *     signal: Object (enriched signal if allowed),
 *     checks: Object (results of all checks),
 *     fingerprint: string (OCA fingerprint if applicable)
 *   }
 */
async function processSignal(signal, quantity = null) {
  const startTime = Date.now();
  const checks = {};
  
  try {
    // Step 1: TIER-1 FIX #2 - Check strategy health FIRST (before any other checks)
    const healthCheck = await checkStrategyHealth(signal.strategyId);
    checks.strategyHealth = healthCheck;
    
    if (!healthCheck.allowed) {
      logger.info('Signal blocked by strategy health check', {
        strategyId: signal.strategyId,
        reason: healthCheck.reason,
        details: healthCheck.details
      });
      
      return {
        allowed: false,
        reason: healthCheck.reason,
        checks,
        processingTimeMs: Date.now() - startTime
      };
    }
    
    // Step 2: TIER-1 FIX #4 - Check global trading halt
    const haltCheck = await checkTradingHalt();
    checks.tradingHalt = haltCheck;
    
    if (!haltCheck.allowed) {
      logger.info('Signal blocked by trading halt', {
        strategyId: signal.strategyId,
        reason: haltCheck.reason,
        details: haltCheck.details
      });
      
      return {
        allowed: false,
        reason: haltCheck.reason,
        checks,
        processingTimeMs: Date.now() - startTime
      };
    }
    
    // Step 3: Validate signal format
    const validation = validateSignal(signal);
    checks.validation = validation;
    
    if (!validation.valid) {
      logger.warn('Signal validation failed', {
        strategyId: signal.strategyId,
        errors: validation.errors
      });
      
      return {
        allowed: false,
        reason: 'VALIDATION_FAILED',
        errors: validation.errors,
        checks,
        processingTimeMs: Date.now() - startTime
      };
    }
    
    // Step 4: TIER-2 FIX #5 - Check OCA (One-Cancels-All)
    const ocaCheck = await checkOCA(signal);
    checks.oca = ocaCheck;
    
    if (!ocaCheck.allowed) {
      logger.debug('Signal blocked by OCA check', {
        strategyId: signal.strategyId,
        fingerprint: ocaCheck.fingerprint,
        reason: ocaCheck.reason
      });
      
      return {
        allowed: false,
        reason: ocaCheck.reason,
        fingerprint: ocaCheck.fingerprint,
        checks,
        processingTimeMs: Date.now() - startTime
      };
    }
    
    // Step 5: Phase 2 - Global Risk Rules
    // Note: These checks require a quantity. If quantity not provided, use a default of 1
    // In Phase 3, position sizing will calculate the proper quantity before these checks
    const riskQuantity = quantity || 1;
    
    // Phase 4.1: Get portfolio state once and reuse for all risk checks
    const portfolioState = await getPortfolioState();
    
    // 5a. Phase 7.3 - Check max concurrent positions (BEFORE position sizing)
    // ⚠️ TIER-2 FIX #7: Must check BEFORE position sizing
    // This is a simple hard cap - if we already have N positions, block everything
    const maxConcurrentCheck = await checkMaxConcurrentPositions(portfolioState);
    checks.maxConcurrentPositions = maxConcurrentCheck;
    
    if (!maxConcurrentCheck.allowed) {
      logger.info('Signal blocked by max concurrent positions limit', {
        strategyId: signal.strategyId,
        reason: maxConcurrentCheck.reason,
        currentPositions: maxConcurrentCheck.currentPositions,
        maxPositions: maxConcurrentCheck.maxPositions
      });
      
      return {
        allowed: false,
        reason: maxConcurrentCheck.reason,
        checks,
        processingTimeMs: Date.now() - startTime
      };
    }
    
    // 5b. Check max drawdown (doesn't require quantity)
    const drawdownCheck = await checkMaxDrawdown(portfolioState);
    checks.drawdown = drawdownCheck;
    
    if (!drawdownCheck.allowed) {
      logger.info('Signal blocked by drawdown check', {
        strategyId: signal.strategyId,
        reason: drawdownCheck.reason,
        drawdown: drawdownCheck.drawdownPercent
      });
      
      return {
        allowed: false,
        reason: drawdownCheck.reason,
        checks,
        processingTimeMs: Date.now() - startTime
      };
    }
    
    // 5c. Check portfolio heat (requires quantity)
    const portfolioHeatCheck = await checkPortfolioHeat(signal, riskQuantity, portfolioState);
    checks.portfolioHeat = portfolioHeatCheck;
    
    if (!portfolioHeatCheck.allowed) {
      logger.info('Signal blocked by portfolio heat check', {
        strategyId: signal.strategyId,
        reason: portfolioHeatCheck.reason,
        portfolioHeat: portfolioHeatCheck.portfolioHeat,
        action: portfolioHeatCheck.action
      });
      
      return {
        allowed: false,
        reason: portfolioHeatCheck.reason,
        checks,
        processingTimeMs: Date.now() - startTime
      };
    }
    
    // 5d. Check correlation/factor exposure (requires quantity)
    const correlationCheck = await checkCorrelation(signal, riskQuantity, portfolioState);
    checks.correlation = correlationCheck;
    
    if (!correlationCheck.allowed) {
      logger.info('Signal blocked by correlation check', {
        strategyId: signal.strategyId,
        reason: correlationCheck.reason,
        factorExposure: correlationCheck.factorExposure,
        factorType: correlationCheck.factorType
      });
      
      return {
        allowed: false,
        reason: correlationCheck.reason,
        checks,
        processingTimeMs: Date.now() - startTime
      };
    }
    
    // Step 6: Enrich signal with portfolio context
    const enrichedSignal = enrichSignal(signal);
    
    logger.debug('Signal processed successfully - all checks passed', {
      strategyId: signal.strategyId,
      symbol: signal.symbol,
      direction: signal.direction,
      fingerprint: ocaCheck.fingerprint,
      portfolioHeat: portfolioHeatCheck.portfolioHeat,
      drawdown: drawdownCheck.drawdownPercent,
      factorExposure: correlationCheck.factorExposure,
      processingTimeMs: Date.now() - startTime
    });
    
    return {
      allowed: true,
      reason: 'ALL_CHECKS_PASSED',
      signal: enrichedSignal,
      fingerprint: ocaCheck.fingerprint,
      checks,
      processingTimeMs: Date.now() - startTime
    };
    
  } catch (error) {
    logger.error('Error processing signal', {
      strategyId: signal?.strategyId,
      error: error.message,
      stack: error.stack
    });
    
    // On error, block signal (fail closed for safety)
    return {
      allowed: false,
      reason: 'PROCESSING_ERROR',
      error: error.message,
      checks,
      processingTimeMs: Date.now() - startTime
    };
  }
}

module.exports = {
  processSignal,
  validateSignal,
  enrichSignal,
  checkStrategyHealth,
  checkTradingHalt,
  checkOCA,
  generateOCAFingerprint
};

