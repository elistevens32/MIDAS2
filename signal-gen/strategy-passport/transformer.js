/**
 * Strategy Passport Transformer
 * 
 * Maps Strategy Passport JSON → MIDAS `strategies` table format
 * 
 * Phase 1.2: Strategy Passport Transformer
 * 
 * Usage:
 *   const transformer = require('./transformer');
 *   const midasStrategy = transformer.transformPassportToMidas(passportJson);
 */

/**
 * Convert timeframe from Strategy Passport format to MIDAS bar_type format
 * 
 * Strategy Passport: "5min", "1h", "1d", "daily", "weekly"
 * MIDAS bar_type: "5m", "1h", "1d", "daily", "weekly"
 * 
 * @param {string} timeframe - Timeframe from passport (e.g., "5min")
 * @returns {string} - MIDAS bar_type format (e.g., "5m")
 */
function convertTimeframeToBarType(timeframe) {
  if (!timeframe) {
    throw new Error('timeframe is required');
  }
  
  // Handle common formats
  const conversions = {
    'daily': 'daily',
    'weekly': 'weekly',
    '1d': '1d',
    '1h': '1h',
    '1m': '1m'
  };
  
  // If already in correct format, return as-is
  if (conversions[timeframe]) {
    return conversions[timeframe];
  }
  
  // Convert "5min" → "5m", "15min" → "15m", etc.
  if (timeframe.endsWith('min')) {
    const minutes = timeframe.replace('min', '');
    return `${minutes}m`;
  }
  
  // Convert "2h" → "2h" (already correct)
  if (timeframe.endsWith('h')) {
    return timeframe;
  }
  
  // Convert "2d" → "2d" (already correct)
  if (timeframe.endsWith('d')) {
    return timeframe;
  }
  
  // If no conversion found, return original (will be validated by schema)
  return timeframe;
}

/**
 * Extract strategy file name from strategy_name
 * 
 * Strategy Passport strategy_name: "triple_ma_rsi"
 * MIDAS strategy_file: "triple-ma-rsi.js" or "tripleMaRsi.js"
 * 
 * For now, we'll use snake_case → kebab-case.js conversion
 * The actual file existence will be validated in Phase 1.3
 * 
 * @param {string} strategyName - Strategy name from passport (e.g., "triple_ma_rsi")
 * @returns {string} - Strategy file name (e.g., "triple-ma-rsi.js")
 */
function extractStrategyFileName(strategyName) {
  if (!strategyName) {
    throw new Error('strategy_name is required');
  }
  
  // Convert snake_case to kebab-case and add .js extension
  const fileName = strategyName.replace(/_/g, '-') + '.js';
  return fileName;
}

/**
 * Transform Strategy Passport JSON to MIDAS strategies table format
 * 
 * @param {Object} passportJson - Validated Strategy Passport JSON object
 * @returns {Object} - MIDAS strategy object ready for database insertion
 * 
 * @example
 *   const passport = {
 *     strategy_id: "triple-ma-rsi-es-5min-20250115-a3f7b2c1",
 *     strategy_name: "triple_ma_rsi",
 *     symbol: "ES",
 *     timeframe: "5min",
 *     parameters: { fast_ma: 12, ... },
 *     key_metrics: { sharpe: 1.8, ... },
 *     validation_summary: { slippage_degradation_pct: 4.2, ... }
 *   };
 *   
 *   const midasStrategy = transformPassportToMidas(passport);
 *   // Returns object with: name, strategy_file, bar_type, parameters, sharpe, etc.
 */
function transformPassportToMidas(passportJson) {
  if (!passportJson || typeof passportJson !== 'object') {
    throw new Error('passportJson must be a valid object');
  }
  
  // Required fields validation (should already be validated by validator, but double-check)
  if (!passportJson.strategy_id) {
    throw new Error('strategy_id is required');
  }
  if (!passportJson.strategy_name) {
    throw new Error('strategy_name is required');
  }
  if (!passportJson.timeframe) {
    throw new Error('timeframe is required');
  }
  if (!passportJson.parameters) {
    throw new Error('parameters is required');
  }
  if (!passportJson.key_metrics) {
    throw new Error('key_metrics is required');
  }
  if (!passportJson.validation_summary) {
    throw new Error('validation_summary is required');
  }
  
  // Build MIDAS strategy object
  const midasStrategy = {
    // Basic identification
    name: passportJson.strategy_id, // Use strategy_id as unique name
    strategy_file: extractStrategyFileName(passportJson.strategy_name),
    bar_type: convertTimeframeToBarType(passportJson.timeframe),
    
    // Parameters (stored as JSONB)
    parameters: passportJson.parameters,
    
    // Performance metrics from key_metrics
    sharpe: passportJson.key_metrics.sharpe ?? null,
    darkforest_score: passportJson.key_metrics.darkforest_score ?? null,
    half_life_months: passportJson.key_metrics.half_life_months ?? null,
    total_trades: passportJson.key_metrics.total_trades_oos ?? null,
    // Convert win_rate from percentage (0-100) to decimal (0-1)
    // Database stores as DECIMAL(5,4) which expects 0-1 range
    win_rate: passportJson.key_metrics.win_rate_oos !== null && passportJson.key_metrics.win_rate_oos !== undefined
      ? passportJson.key_metrics.win_rate_oos > 1 
        ? passportJson.key_metrics.win_rate_oos / 100  // Convert percentage to decimal
        : passportJson.key_metrics.win_rate_oos  // Already decimal
      : null,
    profit_factor: passportJson.key_metrics.profit_factor_oos ?? null,
    toxicity_score: passportJson.key_metrics.darkforest_toxicity ?? null,
    predator_score: passportJson.key_metrics.darkforest_predator_score ?? null,
    
    // Validation metrics
    oos_is_ratio: passportJson.key_metrics.oos_is_sharpe_ratio ?? null,
    slippage_sharpe_degradation: passportJson.validation_summary.slippage_degradation_pct ?? null,
    
    // Strategy Passport metadata (new columns from migration)
    passport_id: passportJson.strategy_id,
    passport_version: passportJson.json_schema_version ?? null,
    passport_created_at: passportJson.created_at ? new Date(passportJson.created_at) : null,
    raw_passport_json: passportJson, // Store full original passport JSON
    status: 'draft', // Default status
    
    // Optional fields that may not exist in passport
    max_drawdown: null, // Not in passport, leave null
    trades_per_year: null, // Not in passport, leave null
    regime_half_life_low_vix: null,
    regime_half_life_high_vix: null,
    regime_half_life_trending: null,
    regime_half_life_mean_reverting: null,
    spoofing_test_passed: passportJson.validation_summary.brutal_oos_passed ?? false,
    spoofing_sharpe_degradation: null, // Not in passport
    dna_fingerprint: null, // Will be generated later if needed
    active: false // Default to inactive
  };
  
  // Extract regime performance breakdown if available
  if (passportJson.regime_performance_breakdown) {
    const regimeBreakdown = passportJson.regime_performance_breakdown;
    
    // Map regime-specific half-life if available
    // Note: This assumes the breakdown structure - may need adjustment based on actual data
    if (regimeBreakdown.low_vix?.half_life_months) {
      midasStrategy.regime_half_life_low_vix = regimeBreakdown.low_vix.half_life_months;
    }
    if (regimeBreakdown.high_vix?.half_life_months) {
      midasStrategy.regime_half_life_high_vix = regimeBreakdown.high_vix.half_life_months;
    }
    if (regimeBreakdown.trending?.half_life_months) {
      midasStrategy.regime_half_life_trending = regimeBreakdown.trending.half_life_months;
    }
    if (regimeBreakdown.mean_reverting?.half_life_months) {
      midasStrategy.regime_half_life_mean_reverting = regimeBreakdown.mean_reverting.half_life_months;
    }
  }
  
  return midasStrategy;
}

module.exports = {
  transformPassportToMidas,
  convertTimeframeToBarType,
  extractStrategyFileName
};
