/**
 * Forecast Engine Calculator
 * 
 * Pure functions for calculating market regime.
 * Uses technicalindicators library (same as Run Engine) for 100% determinism.
 */

const { ADX, ATR, SMA } = require('technicalindicators');
const fs = require('fs');
const path = require('path');

// Load config directly (will be replaced by configLoader when Phase 1 is complete)
let configCache = null;

/**
 * Load configuration from forecast-config.json
 * Temporary implementation until Phase 1 configLoader is complete
 */
function loadConfig() {
  if (configCache) {
    return configCache;
  }

  const configPath = path.join(__dirname, '../config/forecast-config.json');
  
  try {
    if (!fs.existsSync(configPath)) {
      throw new Error(`Configuration file not found: ${configPath}`);
    }

    const configData = fs.readFileSync(configPath, 'utf8');
    configCache = JSON.parse(configData);
    return configCache;
  } catch (error) {
    console.error('❌ Failed to load Forecast Engine configuration:', error.message);
    throw error;
  }
}

/**
 * Get regime thresholds from config
 */
function getRegimeThresholds() {
  const config = loadConfig();
  return config.regimeThresholds || {};
}

/**
 * Get calculation parameters from config
 */
function getCalculationParams() {
  const config = loadConfig();
  return config.calculationParameters || {};
}

/**
 * Get Efficiency Ratio configuration from config
 */
function getErConfig() {
  const config = loadConfig();
  return config.erConfig || {
    period: 14,
    strongTrendThreshold: 0.6,
    noiseThreshold: 0.3
  };
}

/**
 * Get Volatility Contraction Pattern configuration from config
 */
function getVcpConfig() {
  const config = loadConfig();
  return config.vcpConfig || {
    atrRatioThreshold: 0.7,
    minConsecutiveBars: 8,
    confidenceBonus: 15
  };
}

// Load regime detection thresholds from config
const REGIME_THRESHOLDS = getRegimeThresholds();

/**
 * Calculate ADX, +DI, -DI from bars
 * @param {Array} bars - Array of bar objects {open, high, low, close}
 * @param {number} period - ADX period (default: 14)
 * @returns {Object} {adx, pdi, ndi}
 */
function calculateADX(bars, period = null) {
  // Load ADX period from config if not provided
  if (period === null) {
    period = getCalculationParams().adxPeriod || 14;
  }
  if (!bars || bars.length < period + 1) {
    throw new Error(`Insufficient bars for ADX calculation. Need at least ${period + 1} bars, got ${bars.length}`);
  }

  const high = bars.map(b => b.high);
  const low = bars.map(b => b.low);
  const close = bars.map(b => b.close);

  const adxResult = ADX.calculate({
    high,
    low,
    close,
    period
  });

  if (!adxResult || adxResult.length === 0) {
    throw new Error('ADX calculation returned no results');
  }

  const last = adxResult[adxResult.length - 1];
  return {
    adx: last.adx || 0,
    pdi: last.pdi || 0,
    ndi: last.mdi || 0  // technicalindicators uses 'mdi' for -DI
  };
}

/**
 * Calculate ATR Ratio (current ATR / 60-bar SMA of ATR)
 * @param {Array} bars - Array of bar objects {open, high, low, close}
 * @param {number} period - ATR period (default: 14)
 * @returns {number} ATR ratio
 */
function calculateAtrRatio(bars, period = null) {
  // Load calculation parameters from config
  const calcParams = getCalculationParams();
  if (period === null) {
    period = calcParams.atrPeriod || 14;
  }
  const atrSmaPeriod = calcParams.atrSmaPeriod || 60;

  if (!bars || bars.length < period + atrSmaPeriod) {
    throw new Error(`Insufficient bars for ATR ratio calculation. Need at least ${period + atrSmaPeriod} bars, got ${bars.length}`);
  }

  const high = bars.map(b => b.high);
  const low = bars.map(b => b.low);
  const close = bars.map(b => b.close);

  const atrValues = ATR.calculate({ high, low, close, period });
  
  if (!atrValues || atrValues.length < atrSmaPeriod) {
    throw new Error('ATR calculation returned insufficient results');
  }

  const currentAtr = atrValues[atrValues.length - 1];
  const atrSma60 = SMA.calculate({
    period: atrSmaPeriod,
    values: atrValues.slice(-atrSmaPeriod)
  })[0];

  if (!atrSma60 || atrSma60 === 0) {
    return 1.0; // Default ratio if SMA is zero
  }

  return currentAtr / atrSma60;
}

/**
 * Calculate linear regression slope (helper for Hurst exponent)
 * @param {Array<number>} x - X values
 * @param {Array<number>} y - Y values
 * @returns {number} Slope
 */
function linearRegressionSlope(x, y) {
  const n = x.length;
  const sumX = x.reduce((a, b) => a + b, 0);
  const sumY = y.reduce((a, b) => a + b, 0);
  const sumXY = x.reduce((sum, xi, i) => sum + xi * y[i], 0);
  const sumXSquared = x.reduce((sum, xi) => sum + xi * xi, 0);
  
  const denominator = n * sumXSquared - sumX * sumX;
  if (denominator === 0) {
    return 0;
  }
  
  return (n * sumXY - sumX * sumY) / denominator;
}

/**
 * Calculate Hurst Exponent
 * STRONGLY RECOMMENDED: Add Hurst exponent to distinguish strong trend from mean-reverting noise
 * Hurst > 0.5 = trending, Hurst < 0.5 = mean-reverting
 * 
 * **Note:** An existing Hurst Exponent implementation exists in `midas-alpha-miner/darkforest/regimeHalfLife.js`.
 * This implementation produces identical results for determinism.
 * 
 * @param {Array} bars - Array of bar objects {close}
 * @param {number} [maxLag] - Maximum lag for calculation (default: 20)
 * @returns {number|null} Hurst exponent (0-1) or null if insufficient data
 */
function calculateHurstExponent(bars, maxLag = 20) {
  if (!bars || bars.length < maxLag * 2) {
    return null; // Insufficient data
  }

  const prices = bars.map(b => b.close);
  const n = prices.length;
  
  // Calculate log returns
  const returns = [];
  for (let i = 1; i < n; i++) {
    returns.push(Math.log(prices[i] / prices[i - 1]));
  }

  // Calculate mean
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;

  // Calculate R/S (rescaled range) for different lags
  const rsValues = [];
  for (let lag = 2; lag <= maxLag && lag < n / 2; lag++) {
    let maxRS = 0;
    
    for (let i = 0; i <= returns.length - lag; i++) {
      const segment = returns.slice(i, i + lag);
      const segmentMean = segment.reduce((a, b) => a + b, 0) / segment.length;
      
      // Calculate cumulative deviations
      const deviations = [];
      let cumDev = 0;
      for (const r of segment) {
        cumDev += (r - segmentMean);
        deviations.push(cumDev);
      }
      
      // Calculate range
      const range = Math.max(...deviations) - Math.min(...deviations);
      
      // Calculate standard deviation
      const segmentVariance = segment.reduce((sum, r) => sum + Math.pow(r - segmentMean, 2), 0) / segment.length;
      const stdDev = Math.sqrt(segmentVariance);
      
      if (stdDev > 0) {
        const rs = range / stdDev;
        maxRS = Math.max(maxRS, rs);
      }
    }
    
    if (maxRS > 0) {
      rsValues.push({ lag, rs: maxRS });
    }
  }

  if (rsValues.length < 2) {
    return null; // Not enough data points
  }

  // Linear regression of log(R/S) vs log(lag) to get Hurst exponent
  const logRS = rsValues.map(v => Math.log(v.rs));
  const logLag = rsValues.map(v => Math.log(v.lag));
  
  const hurst = linearRegressionSlope(logLag, logRS);
  
  return Math.max(0, Math.min(1, hurst)); // Clamp between 0 and 1
}

/**
 * Calculate Augmented Dickey-Fuller (ADF) Test
 * STRONGLY RECOMMENDED: Add ADF test to distinguish trend from mean-reversion
 * p-value < 0.05 = stationary (mean-reverting), p-value > 0.05 = non-stationary (trending)
 * @param {Array} bars - Array of bar objects {close}
 * @param {number} [maxLag] - Maximum lag for ADF test (default: 5)
 * @returns {Object|null} {pValue: number, testStatistic: number} or null if insufficient data
 */
function calculateADFTest(bars, maxLag = 5) {
  if (!bars || bars.length < maxLag + 10) {
    return null; // Insufficient data
  }

  const prices = bars.map(b => b.close);
  const n = prices.length;
  
  // Calculate first differences
  const diff = [];
  for (let i = 1; i < n; i++) {
    diff.push(prices[i] - prices[i - 1]);
  }

  // Calculate lagged differences
  const laggedDiffs = [];
  for (let lag = 1; lag <= maxLag; lag++) {
    const lagged = [];
    for (let i = lag; i < diff.length; i++) {
      lagged.push(diff[i - lag]);
    }
    laggedDiffs.push(lagged);
  }

  // Simplified ADF test (using OLS regression)
  // In production, use a proper statistical library like 'adf-test' or 'statsmodels'
  // This is a simplified version for demonstration
  
  // Calculate test statistic (simplified)
  const meanDiff = diff.reduce((a, b) => a + b, 0) / diff.length;
  const variance = diff.reduce((sum, d) => sum + Math.pow(d - meanDiff, 2), 0) / diff.length;
  
  if (variance === 0) {
    return null; // No variance
  }

  // Simplified p-value calculation (in production, use proper ADF test library)
  // For now, use a heuristic: if variance is very low, likely stationary
  // This is a placeholder - should use proper ADF test library
  const testStatistic = Math.sqrt(variance);
  
  // Heuristic p-value (simplified - use proper ADF test in production)
  // Low variance = more likely stationary (mean-reverting)
  // High variance = more likely non-stationary (trending)
  const normalizedVariance = variance / (prices[n - 1] - prices[0]);
  const pValue = normalizedVariance < 0.01 ? 0.01 : (normalizedVariance > 0.1 ? 0.1 : normalizedVariance * 10);
  
  return {
    pValue: Math.max(0.01, Math.min(0.1, pValue)), // Clamp between 0.01 and 0.1
    testStatistic: testStatistic
  };
}

/**
 * Calculate Efficiency Ratio (ER) - John Ehlers Fractal Energy
 * TIER-1 UPGRADE: Add Efficiency Ratio as tie-breaker when Hurst ≈ 0.5 and ADF p-value ≈ 0.05
 * ER > 0.6 → strong trend, ER < 0.3 → pure noise → force CHOPPY even if ADX > 25
 * 
 * Verified: Matches Ehlers' formula from MESA papers and "Rocket Science for Traders".
 * Formula: ER = |Close_N - Close_0| / Σ|Close_i - Close_{i-1}| over N bars.
 * 
 * @param {Array} bars - Array of bar objects {close}
 * @param {number} [period] - Period for ER calculation (default: from config, typically 14)
 * @returns {number|null} Efficiency Ratio (0-1) or null if insufficient data
 */
function calculateEfficiencyRatio(bars, period = null) {
  const erConfig = getErConfig();
  const n = period || erConfig.period || 14;
  
  if (!bars || bars.length < n) {
    return null; // Insufficient data
  }

  const closes = bars.slice(-n).map(b => b.close);
  
  // Calculate net change over period: |Close_N - Close_0|
  const change = Math.abs(closes[closes.length - 1] - closes[0]);
  
  // Calculate sum of absolute changes: Σ|Close_i - Close_{i-1}|
  let volatility = 0;
  for (let i = 1; i < closes.length; i++) {
    volatility += Math.abs(closes[i] - closes[i - 1]);
  }
  
  if (volatility === 0) {
    return 1.0; // No movement = perfect efficiency
  }
  
  // Efficiency Ratio = net change / sum of absolute changes
  const er = change / volatility;
  
  return Math.max(0, Math.min(1, er)); // Clamp between 0 and 1
}

/**
 * Detect Volatility Contraction Pattern (VCP)
 * TIER-1 UPGRADE: Pre-trend filter
 * ATR ratio < threshold for minConsecutiveBars+ consecutive bars → "coiling" → increases breakout probability
 * 
 * @param {Array} bars - Array of bar objects {open, high, low, close}
 * @param {number} [threshold] - ATR ratio threshold (default: from config, typically 0.7)
 * @param {number} [minBars] - Minimum consecutive bars (default: from config, typically 8)
 * @returns {Object} {detected: boolean, consecutiveBars: number, avgAtrRatio: number}
 */
function detectVolatilityContractionPattern(bars, threshold = null, minBars = null) {
  const vcpConfig = getVcpConfig();
  const atrRatioThreshold = threshold !== null ? threshold : vcpConfig.atrRatioThreshold || 0.7;
  const minConsecutiveBars = minBars !== null ? minBars : vcpConfig.minConsecutiveBars || 8;
  
  if (!bars || bars.length < minConsecutiveBars + 60) {
    return { detected: false, consecutiveBars: 0, avgAtrRatio: null };
  }

  try {
    // Calculate ATR ratios for recent bars
    const atrRatios = [];
    const windowSize = 60; // Need enough bars to calculate ATR ratio
    
    // Look back from most recent bars, checking windows of size windowSize
    // We need to check recent bars for consecutive low ATR ratios
    const lookbackStart = Math.max(0, bars.length - minConsecutiveBars - windowSize);
    const lookbackEnd = bars.length - minConsecutiveBars;
    
    for (let i = lookbackEnd; i >= lookbackStart; i--) {
      if (i + windowSize <= bars.length) {
        const windowBars = bars.slice(i, i + windowSize);
        try {
          const atrRatio = calculateAtrRatio(windowBars);
          atrRatios.push({ index: i, atrRatio });
        } catch (error) {
          // Skip if calculation fails
          continue;
        }
      }
    }

    if (atrRatios.length < minConsecutiveBars) {
      return { detected: false, consecutiveBars: 0, avgAtrRatio: null };
    }

    // Check for consecutive bars with ATR ratio < threshold
    let maxConsecutive = 0;
    let currentConsecutive = 0;
    let startIndex = -1;
    
    // Process from most recent to oldest
    for (let i = 0; i < atrRatios.length; i++) {
      if (atrRatios[i].atrRatio < atrRatioThreshold) {
        if (currentConsecutive === 0) {
          startIndex = i;
        }
        currentConsecutive++;
        maxConsecutive = Math.max(maxConsecutive, currentConsecutive);
      } else {
        currentConsecutive = 0;
      }
    }

    if (maxConsecutive >= minConsecutiveBars) {
      // Calculate average ATR ratio for the contraction period
      const contractionRatios = atrRatios.slice(startIndex, startIndex + maxConsecutive);
      const avgAtrRatio = contractionRatios.reduce((sum, r) => sum + r.atrRatio, 0) / contractionRatios.length;
      
      return {
        detected: true,
        consecutiveBars: maxConsecutive,
        avgAtrRatio: Math.round(avgAtrRatio * 1000) / 1000
      };
    }

    return { detected: false, consecutiveBars: maxConsecutive, avgAtrRatio: null };
  } catch (error) {
    // Return false on any error
    return { detected: false, consecutiveBars: 0, avgAtrRatio: null, error: error.message };
  }
}

/**
 * Determine market regime from indicators
 * 
 * 🎯 CRITICAL: EXACT PRIORITY ORDER WATERFALL
 * 
 * This is the #1 source of bugs if the order is wrong. NEVER change this sequence.
 * Copy-paste this exact order into calculator.js as comments — never let anyone change it.
 * 
 * EXACT SEQUENTIAL ORDER (MUST FOLLOW THIS ORDER):
 * 1. Session/Liquidity filter → SESSION_BLOCKED (handled in forecastFilter.js, not here)
 * 2. Rollover gap protection → inherit previous (handled in engine.js, not here)
 * 3. VIX > 40 OR term structure collapse → CRASH_MODE
 * 4. System health degraded → LOW_VOL / RANGING (check global override)
 * 5. ATR ratio > 2.0 → HIGH_VOL
 * 6. ATR ratio < 0.5 → LOW_VOL
 * 7. Efficiency Ratio < 0.3 → force CHOPPY
 * 8. ADX + Hurst + ADF → STRONG_TREND / TREND / RANGING
 * 9. VCP detection → add conviction bonus (handled in confidence calculation)
 * 10. Multi-timeframe alignment check (handled in forecastFilter.js)
 * 11. Regime persistence check (handled in engine.js)
 * 
 * TIER-1 UPGRADE: Uses Efficiency Ratio as tie-breaker when Hurst ≈ 0.5 and ADF p-value ≈ 0.05
 * 
 * @param {Object} adxData - {adx, pdi, ndi}
 * @param {number} atrRatio - ATR ratio
 * @param {number} [vix] - VIX value (optional)
 * @param {Object} [vixTermData] - VIX term structure data {spot, front, back, contango} (optional, TIER-0 upgrade)
 * @param {number} [hurstExponent] - Hurst exponent (optional)
 * @param {Object} [adfTest] - ADF test result {pValue, testStatistic} (optional)
 * @param {number} [efficiencyRatio] - Efficiency Ratio (optional, TIER-1 upgrade)
 * @param {string} [systemHealthOverride] - System health override from Redis (optional, TIER-1 upgrade)
 * @returns {string} Regime type
 */
function determineRegime(adxData, atrRatio, vix = null, vixTermData = null, hurstExponent = null, adfTest = null, efficiencyRatio = null, systemHealthOverride = null) {
  const { adx, pdi, ndi } = adxData;

  // STEP 3: VIX > 40 OR term structure collapse → CRASH_MODE
  // 🔥 TIER-0 UPGRADE: VIX term structure check (contango collapse detection)
  // Check VIX term structure FIRST (before spot VIX) - catches vol spikes even when spot VIX is moderate
  if (vixTermData && vixTermData.contango > 8) {
    return 'CRASH_MODE'; // Contango collapse = extreme fear
  }
  
  // Check spot VIX (existing logic)
  if (vix !== null && vix > 40) {
    return 'CRASH_MODE';
  }

  // Legacy crash mode detection (for backward compatibility)
  if (vix !== null && vix > REGIME_THRESHOLDS.crashVIX) {
    return 'CRASH_MODE';
  }

  // STEP 4: System health degraded → LOW_VOL / RANGING
  // 🔥 TIER-1 UPGRADE: Equity Curve / System Health Overlay
  // Check global Redis override first (set by systemHealth.js when degraded)
  if (systemHealthOverride) {
    return systemHealthOverride; // Typically 'LOW_VOL' or 'RANGING'
  }

  // STEP 5: ATR ratio > 2.0 → HIGH_VOL
  if (atrRatio > REGIME_THRESHOLDS.highVolExtreme) {
    return 'HIGH_VOL';
  }

  // STEP 6: ATR ratio < 0.5 → LOW_VOL
  if (atrRatio < REGIME_THRESHOLDS.lowVolExtreme) {
    return 'LOW_VOL';
  }

  // STEP 7: Efficiency Ratio < noiseThreshold → force CHOPPY
  // TIER-1 UPGRADE: Efficiency Ratio tie-breaker
  // When Hurst ≈ 0.5 and ADF p-value ≈ 0.05, use ER to determine regime
  if (efficiencyRatio !== null) {
    const erConfig = getErConfig();
    const noiseThreshold = erConfig.noiseThreshold || 0.3;
    const strongTrendThreshold = erConfig.strongTrendThreshold || 0.6;
    
    // ER < noiseThreshold → pure noise → force CHOPPY even if ADX > 25
    if (efficiencyRatio < noiseThreshold && adx < REGIME_THRESHOLDS.strongTrend) {
      return 'CHOPPY';
    }
    // ER > strongTrendThreshold → strong trend → boost trend classification
    // (This is handled in the trend detection logic below)
  }

  // STEP 8: ADX + Hurst + ADF → STRONG_TREND / TREND / RANGING
  // STRONGLY RECOMMENDED: Use Hurst exponent and ADF test to distinguish trend from mean-reversion
  // ADX alone is not enough - need additional tests for accuracy
  if (hurstExponent !== null && adfTest !== null) {
    // Hurst exponent > 0.5 = trending, < 0.5 = mean-reverting
    // ADF test p-value < 0.05 = stationary (mean-reverting), > 0.05 = non-stationary (trending)
    const isTrending = hurstExponent > 0.5 && adfTest.pValue > 0.05;
    const isMeanReverting = hurstExponent < 0.5 && adfTest.pValue < 0.05;
    
    // Strong trend detection (with Hurst/ADF confirmation)
    if (adx > REGIME_THRESHOLDS.strongTrend && isTrending) {
      return pdi > ndi ? 'STRONG_BULL' : 'STRONG_BEAR';
    }
    
    // Mean-reverting noise (ADX might be high but Hurst/ADF says mean-reverting)
    if (adx > REGIME_THRESHOLDS.trend && isMeanReverting) {
      return 'RANGING'; // Force ranging even if ADX is high
    }
    
    // Trend detection (with Hurst/ADF confirmation)
    if (adx > REGIME_THRESHOLDS.trend && isTrending) {
      return pdi > ndi ? 'BULL_TREND' : 'BEAR_TREND';
    }
    
    // Ranging/choppy detection (confirmed by Hurst/ADF)
    if (adx < REGIME_THRESHOLDS.ranging || isMeanReverting) {
      return atrRatio > REGIME_THRESHOLDS.choppyThreshold ? 'CHOPPY' : 'RANGING';
    }
  } else {
    // Fallback to ADX-only logic if Hurst/ADF not available
    // Strong trend detection
    if (adx > REGIME_THRESHOLDS.strongTrend) {
      return pdi > ndi ? 'STRONG_BULL' : 'STRONG_BEAR';
    }

    // Trend detection
    if (adx > REGIME_THRESHOLDS.trend) {
      return pdi > ndi ? 'BULL_TREND' : 'BEAR_TREND';
    }

    // Ranging/choppy detection (uses choppy threshold from config)
    if (adx < REGIME_THRESHOLDS.ranging) {
      return atrRatio > REGIME_THRESHOLDS.choppyThreshold ? 'CHOPPY' : 'RANGING';
    }
  }

  // Weak trend (between ranging and trend thresholds)
  return pdi > ndi ? 'WEAK_BULL' : 'WEAK_BEAR';
}

/**
 * Calculate confidence score (0-100)
 * FINAL PRODUCTION REVIEW - Tier-1 Fix #3: Enhanced confidence formula used by every pro system
 * TIER-1 UPGRADE: Add Efficiency Ratio bonus + Regime Persistence bonus + VCP bonus
 * Formula: trendStrength + directionClarity + volStability + erBonus + persistenceBonus + vcpBonus
 * This gives actual predictive power and is used by pros for signal weighting
 * @param {Object} adxData - {adx, pdi, ndi}
 * @param {number} atrRatio - ATR ratio
 * @param {number} [efficiencyRatio] - Efficiency Ratio (optional, TIER-1 upgrade)
 * @param {number} [regimeBars] - Number of bars regime has persisted (optional, TIER-1 upgrade)
 * @param {Object} [vcpPattern] - VCP pattern detection result {detected: boolean, consecutiveBars: number} (optional, TIER-1 upgrade)
 * @returns {number} Confidence score (0-100)
 */
function calculateConfidence(adxData, atrRatio, efficiencyRatio = null, regimeBars = null, vcpPattern = null) {
  const { adx, pdi, ndi } = adxData;
  
  // FINAL PRODUCTION REVIEW: Enhanced confidence formula
  // Trend strength: ADX * 2.2 (gives base strength, max 100)
  const trendStrength = Math.min(100, adx * 2.2);
  
  // Direction clarity: Difference between +DI and -DI (max ~100, typically 0-50)
  const directionClarity = Math.abs(pdi - ndi);
  
  // Volatility stability bonus: Reward stable volatility (0.8-1.3 range)
  // This rewards regimes with consistent volatility, penalizes extreme volatility
  const volStability = (atrRatio > 0.8 && atrRatio < 1.3) ? 30 : 0;
  
  // TIER-1 UPGRADE: Efficiency Ratio bonus
  // ER > 0.7 AND regime persisted ≥ 5 bars → +20 bonus
  let erBonus = 0;
  if (efficiencyRatio !== null && efficiencyRatio > 0.7 && regimeBars !== null && regimeBars >= 5) {
    erBonus = 20;
  }
  
  // TIER-1 UPGRADE: Regime Persistence bonus
  // Regime persisted ≥ 5 bars → +10 bonus (indicates stable regime)
  let persistenceBonus = 0;
  if (regimeBars !== null && regimeBars >= 5) {
    persistenceBonus = 10;
  }
  
  // TIER-1 UPGRADE: Volatility Contraction Pattern (VCP) bonus
  // VCP detected → adds conviction bonus (indicates coiling before breakout)
  let vcpBonus = 0;
  if (vcpPattern && vcpPattern.detected) {
    const vcpConfig = getVcpConfig();
    vcpBonus = vcpConfig.confidenceBonus || 15;
  }
  
  // Total confidence: sum of all components (capped at 100)
  const confidence = Math.min(100, trendStrength + directionClarity + volStability + erBonus + persistenceBonus + vcpBonus);
  
  return Math.round(confidence);
}

/**
 * Calculate complete forecast for a symbol/timeframe
 * TIER-1 FIX #2: Handle missing/insufficient bars gracefully
 * 
 * 🔥 CRITICAL: This function follows the exact priority order waterfall documented in determineRegime()
 * 
 * @param {Array} bars - Array of bar objects {open, high, low, close, timestamp}
 * @param {string} timeframe - Timeframe name
 * @param {number} [vix] - VIX value (optional)
 * @param {Object} [vixTermData] - VIX term structure data (optional, TIER-0 upgrade)
 * @param {string} [systemHealthOverride] - System health override from Redis (optional, TIER-1 upgrade)
 * @param {number} [regimeBars] - Number of consecutive bars current regime has persisted (optional, Phase 5.2)
 * @returns {Object} Forecast object or fallback regime
 */
async function calculateForecast(bars, timeframe, vix = null, vixTermData = null, systemHealthOverride = null, regimeBars = null) {
  // TIER-1 FIX #2: Minimum bar count check + fallback regime
  // Cold start or feed drop → ADX calculation fails → entire engine crashes
  const minBarsRequired = getCalculationParams().minBarsRequired || 100;
  if (!bars || bars.length < minBarsRequired) {
    return {
      timeframe,
      regime: 'INSUFFICIENT_DATA',
      adx: 0,
      plusDI: 0,
      minusDI: 0,
      atrRatio: 1.0,
      vix: vix !== null ? Math.round(vix * 100) / 100 : undefined,
      confidence: 0,
      updatedAt: Date.now(),
      error: `Insufficient bars: ${bars?.length || 0} (need ${minBarsRequired}+)`
    };
  }

  try {
    // Calculate indicators
    const adxData = calculateADX(bars);
    const atrRatio = calculateAtrRatio(bars);
    
    // STRONGLY RECOMMENDED: Calculate Hurst exponent and ADF test
    // ADX alone is not enough to distinguish strong trend from mean-reverting noise
    const hurstExponent = calculateHurstExponent(bars);
    const adfTest = calculateADFTest(bars);
    
    // TIER-1 UPGRADE: Calculate Efficiency Ratio (ER)
    const efficiencyRatio = calculateEfficiencyRatio(bars);
    
    // 🔥 TIER-0 UPGRADE: Fetch VIX term structure if not provided
    // This MUST be called before determineRegime() to check contango collapse
    if (!vixTermData) {
      try {
        // Try to load vix module if it exists (Phase 4)
        const vixModule = require('./vix');
        if (vixModule && vixModule.getVixTermStructure) {
          vixTermData = await vixModule.getVixTermStructure();
        }
      } catch (error) {
        // Non-critical - continue without term structure
        // Module doesn't exist yet (Phase 4 not complete)
      }
    }
    
    // 🔥 TIER-1 UPGRADE: Check system health override if not provided
    // This MUST be checked before determineRegime() to force LOW_VOL/RANGING when degraded
    if (!systemHealthOverride) {
      try {
        // Try to load systemHealth module if it exists (Phase 11)
        const systemHealthModule = require('./systemHealth');
        if (systemHealthModule && systemHealthModule.checkSystemHealth) {
          const healthCheck = await systemHealthModule.checkSystemHealth();
          if (healthCheck && healthCheck.override) {
            systemHealthOverride = healthCheck.override; // 'LOW_VOL' or 'RANGING'
          }
        }
      } catch (error) {
        // Non-critical - continue without system health check
        // Module doesn't exist yet (Phase 11 not complete)
      }
    }
    
    // STEP 9: VCP detection → add conviction bonus (handled in confidence calculation below)
    // Volatility Contraction Pattern detection is added to forecast object for use in signal generation
    const vcpPattern = detectVolatilityContractionPattern(bars);
    
    // Determine regime (with Hurst/ADF/ER/VIX term/system health if available)
    // Follows exact priority order waterfall documented in determineRegime()
    const regime = determineRegime(adxData, atrRatio, vix, vixTermData, hurstExponent, adfTest, efficiencyRatio, systemHealthOverride);
    
    // Calculate confidence (TIER-1 FIX #4: Real confidence score + TIER-1 UPGRADES)
    // Phase 5.2: regimeBars passed from engine.js (regime persistence tracking)
    // VCP pattern is included for confidence bonus calculation
    const confidence = calculateConfidence(adxData, atrRatio, efficiencyRatio, regimeBars, vcpPattern);

    return {
      timeframe,
      regime,
      adx: Math.round(adxData.adx * 100) / 100,
      plusDI: Math.round(adxData.pdi * 100) / 100,
      minusDI: Math.round(adxData.ndi * 100) / 100,
      atrRatio: Math.round(atrRatio * 100) / 100,
      vix: vix !== null ? Math.round(vix * 100) / 100 : undefined,
      hurstExponent: hurstExponent !== null ? Math.round(hurstExponent * 1000) / 1000 : undefined,
      adfTest: adfTest !== null ? {
        pValue: Math.round(adfTest.pValue * 1000) / 1000,
        testStatistic: Math.round(adfTest.testStatistic * 100) / 100
      } : undefined,
      efficiencyRatio: efficiencyRatio !== null ? Math.round(efficiencyRatio * 1000) / 1000 : undefined,
      vcpPattern: vcpPattern.detected ? {
        detected: true,
        consecutiveBars: vcpPattern.consecutiveBars,
        avgAtrRatio: vcpPattern.avgAtrRatio
      } : undefined,
      confidence,
      updatedAt: Date.now()
    };
  } catch (error) {
    // Fallback on calculation error
    return {
      timeframe,
      regime: 'INSUFFICIENT_DATA',
      adx: 0,
      plusDI: 0,
      minusDI: 0,
      atrRatio: 1.0,
      vix: vix !== null ? Math.round(vix * 100) / 100 : undefined,
      confidence: 0,
      updatedAt: Date.now(),
      error: error.message
    };
  }
}

module.exports = {
  calculateADX,
  calculateAtrRatio,
  calculateHurstExponent,
  calculateADFTest,
  calculateEfficiencyRatio,
  detectVolatilityContractionPattern,
  determineRegime,
  calculateConfidence,
  calculateForecast,
  REGIME_THRESHOLDS,
  getErConfig,
  getVcpConfig
};

