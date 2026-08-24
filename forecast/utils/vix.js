/**
 * VIX Fetcher for Forecast Engine
 * 
 * TIER-1 FIX #3: VIX fetcher is optional and non-blocking
 * One bad HTTP request = all forecasts stop (prevented by this fix)
 * Optional - forecast engine works without VIX.
 */

const redis = require('../../config/redisConfig');
const axios = require('axios');
const { getVixConfig, getVixTermConfig } = require('../config/configLoader');

// Load VIX configuration from config file
const vixConfig = getVixConfig();
const VIX_CACHE_KEY = vixConfig.cacheKey;
const VIX_CACHE_TTL = vixConfig.vixCacheTTL || 300000; // milliseconds
const VIX_FETCH_TIMEOUT = vixConfig.timeout;
const VIX_API_ENDPOINT = vixConfig.apiEndpoint;
const VIX_DEFAULT_VALUE = vixConfig.defaultValue;
const POLYGON_API_KEY = process.env.POLYGON_API_KEY;

// In-memory cache to prevent blocking
let cachedVix = null;
let lastFetch = 0;

/**
 * Get VIX value (non-blocking, cached)
 * TIER-1 FIX #3: Never blocks the engine, always returns quickly
 * @returns {Promise<number|null>} VIX value or null if unavailable
 */
async function getVix() {
  const now = Date.now();
  
  // Return cached value if recent (within cache TTL)
  if (cachedVix !== null && (now - lastFetch) < VIX_CACHE_TTL) {
    return cachedVix;
  }

  // Try Redis cache first (faster than API)
  try {
    const redisCached = await redis.get(VIX_CACHE_KEY);
    if (redisCached) {
      cachedVix = parseFloat(redisCached);
      lastFetch = now;
      return cachedVix;
    }
  } catch (error) {
    // Redis error - continue to API fetch
    console.debug('Redis VIX cache read error (non-critical):', error.message);
  }

  // Fetch from API (non-blocking, fast timeout)
  if (!POLYGON_API_KEY) {
    // No API key - return default safe value from config
    cachedVix = VIX_DEFAULT_VALUE;
    return cachedVix;
  }

  try {
    // PRODUCTION-GRADE: Use endpoint from config (faster than aggregates)
    const response = await axios.get(
      VIX_API_ENDPOINT,
      {
        params: {
          apikey: POLYGON_API_KEY
        },
        timeout: VIX_FETCH_TIMEOUT
      }
    );

    // Handle Polygon API response format: /v2/last/trade/ returns { results: { p: price } }
    // Also check for alternative format { last: { price } } for compatibility
    let vix = null;
    if (response.data && response.data.results && response.data.results.p !== undefined) {
      vix = response.data.results.p;
    } else if (response.data && response.data.last && response.data.last.price !== undefined) {
      vix = response.data.last.price;
    }

    if (vix !== null && typeof vix === 'number' && !isNaN(vix)) {
      // Update cache
      cachedVix = vix;
      lastFetch = now;
      
      // Cache in Redis (non-blocking)
      redis.set(VIX_CACHE_KEY, vix.toString(), 'EX', Math.floor(VIX_CACHE_TTL / 1000)).catch(() => {
        // Ignore Redis errors - we have in-memory cache
      });
      
      return vix;
    }
  } catch (error) {
    // Any error - return cached value or default
    console.debug(`VIX fetch error (non-critical): ${error.message}`);
    
    if (cachedVix !== null) {
      return cachedVix; // Return last known value
    }
    
    // No cache - return default safe value from config
    cachedVix = VIX_DEFAULT_VALUE;
    return cachedVix;
  }

  // Fallback: return default safe value from config
  if (cachedVix === null) {
    cachedVix = VIX_DEFAULT_VALUE;
  }
  return cachedVix;
}

/**
 * Fetch VIX (legacy function name - calls getVix)
 * @returns {Promise<number|null>} VIX value or null if unavailable
 */
async function fetchVIX() {
  return getVix();
}

/**
 * VIX Term Structure Overlay (TIER-0 UPGRADE)
 * 
 * Extends existing getVix() function with term structure check.
 * Checks contango (front - back >8 pts) for crash trigger.
 * 
 * Verified: Polygon /v2/last/trade/{ticker} for VX futures (e.g., VXH26).
 * Source: CBOE/Polygon docs and 2025 vol event analyses.
 */

const POLYGON_BASE = 'https://api.polygon.io';

/**
 * Fetch VIX term structure (spot + front/back futures).
 * Extends existing getVix() functionality - maintains base VIX fetching.
 * @returns {Promise<Object>} { spot: num, front: num, back: num, contango: num } or fallback
 */
async function getVixTermStructure() {
  const config = getVixTermConfig();
  const vixConfig = getVixConfig();
  const cacheKey = 'vix:term_structure';
  const timeout = config.apiTimeout || 3000;

  // Try cache first (5-min TTL)
  try {
    const cached = await redis.get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch (error) {
    // Redis error - continue to API fetch
    console.debug('Redis VIX term structure cache read error (non-critical):', error.message);
  }

  try {
    // Fetch spot VIX (reuse existing getVix() logic)
    const spot = await getVix();

    // Fetch front/back futures (dynamic tickers; update quarterly)
    // Example: VXH26 = H2026 front month, VXZ26 = 3-month out
    if (!POLYGON_API_KEY || !config.frontMonth || !config.backMonth) {
      // Missing config or API key - return spot-only fallback
      return {
        spot: spot || vixConfig.defaultValue || 20,
        front: spot || vixConfig.defaultValue || 20,
        back: spot || vixConfig.defaultValue || 20,
        contango: 0
      };
    }

    const frontRes = await axios.get(`${POLYGON_BASE}/v2/last/trade/${config.frontMonth}`, {
      params: { apikey: POLYGON_API_KEY },
      timeout
    });
    const backRes = await axios.get(`${POLYGON_BASE}/v2/last/trade/${config.backMonth}`, {
      params: { apikey: POLYGON_API_KEY },
      timeout
    });

    const front = frontRes.data.results?.p || spot || vixConfig.defaultValue || 20;
    const back = backRes.data.results?.p || spot || vixConfig.defaultValue || 20;
    const contango = front - back;

    const data = { spot, front, back, contango };

    // Cache for 5 min
    try {
      await redis.set(cacheKey, JSON.stringify(data), 'EX', 300);
    } catch (error) {
      // Redis error - non-critical, continue
      console.debug('Redis VIX term structure cache write error (non-critical):', error.message);
    }

    return data;
  } catch (error) {
    console.warn('VIX term fetch failed:', error.message);
    // Fallback to spot-only (use existing getVix() as fallback)
    const spotVix = await getVix(); // Use existing function
    return {
      spot: spotVix || vixConfig.defaultValue || 20,
      front: spotVix || vixConfig.defaultValue || 20,
      back: spotVix || vixConfig.defaultValue || 20,
      contango: 0
    };
  }
}

/**
 * Check if term structure triggers CRASH_MODE.
 * @param {Object} termData - From getVixTermStructure()
 * @param {number} [threshold] - Optional threshold override
 * @returns {boolean} True if crash (block all)
 */
function isVixTermStructureCrash(termData, threshold = null) {
  if (!termData) return false;
  
  const configThreshold = getVixTermConfig().contangoThreshold || 8;
  const thresh = threshold || configThreshold;
  
  // Check contango collapse OR existing spot VIX rule
  return termData.contango > thresh || termData.spot > 40; // Existing spot rule maintained
}

module.exports = {
  fetchVIX,      // Existing
  getVix,       // Existing
  getVixTermStructure,      // NEW - TIER-0 UPGRADE
  isVixTermStructureCrash   // NEW - TIER-0 UPGRADE
};

