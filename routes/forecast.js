/**
 * Forecast API Routes
 * 
 * Phase 6.1: Provides REST API endpoints for forecast data.
 * 
 * Endpoints:
 * - GET /api/forecast/:symbol - Get all timeframes for a symbol
 * - GET /api/forecast/:symbol/:timeframe - Get specific forecast
 * - GET /api/forecast - Get all forecasts (all symbols, all timeframes)
 */

const express = require('express');
const router = express.Router();
const redis = require('../config/redisConfig');
const { userAuth } = require('../config/authConfig');
const { logger } = require('../utils/logger');

// Apply authentication to all routes
router.use(userAuth);

/**
 * GET /api/forecast/:symbol
 * Get all timeframes for a symbol
 * 
 * Response:
 * {
 *   symbol: string,
 *   forecasts: Array<Forecast>,
 *   count: number,
 *   updatedAt: number
 * }
 */
router.get('/:symbol', async (req, res) => {
  try {
    const { symbol } = req.params;
    
    // Normalize symbol to uppercase
    const normalizedSymbol = symbol.toUpperCase();
    
    // Get all forecast keys for this symbol
    const keys = await redis.keys(`forecast:${normalizedSymbol}:*`);
    
    if (keys.length === 0) {
      return res.json({
        symbol: normalizedSymbol,
        forecasts: [],
        count: 0,
        message: 'No forecasts found for this symbol',
        updatedAt: Date.now()
      });
    }

    // Fetch all forecasts
    const forecasts = await Promise.all(
      keys.map(async (key) => {
        try {
          const data = await redis.get(key);
          return data ? JSON.parse(data) : null;
        } catch (error) {
          logger.warn('Error parsing forecast data:', {
            key,
            error: error.message
          });
          return null;
        }
      })
    );

    // Filter out nulls and sort by timeframe
    const validForecasts = forecasts.filter(f => f !== null && f !== undefined);
    
    // Sort by timeframe order
    const timeframeOrder = ['5min', '15min', '1hour', '4hour', 'daily', 'weekly', 'monthly', 'quarterly', 'yearly'];
    validForecasts.sort((a, b) => {
      const aIndex = timeframeOrder.indexOf(a.timeframe);
      const bIndex = timeframeOrder.indexOf(b.timeframe);
      // If timeframe not in order list, put at end
      if (aIndex === -1 && bIndex === -1) return 0;
      if (aIndex === -1) return 1;
      if (bIndex === -1) return -1;
      return aIndex - bIndex;
    });

    res.json({
      symbol: normalizedSymbol,
      forecasts: validForecasts,
      count: validForecasts.length,
      updatedAt: Date.now()
    });
  } catch (error) {
    logger.error('Error fetching forecasts by symbol:', {
      error: error.message,
      stack: error.stack,
      symbol: req.params.symbol
    });
    res.status(500).json({
      success: false,
      error: 'Failed to fetch forecasts',
      message: error.message
    });
  }
});

/**
 * GET /api/forecast/:symbol/:timeframe
 * Get specific forecast for symbol/timeframe
 * 
 * Response:
 * Forecast object or 404 if not found
 */
router.get('/:symbol/:timeframe', async (req, res) => {
  try {
    const { symbol, timeframe } = req.params;
    
    // Normalize symbol to uppercase and timeframe to lowercase
    const normalizedSymbol = symbol.toUpperCase();
    const normalizedTimeframe = timeframe.toLowerCase();
    
    // Validate timeframe
    const validTimeframes = ['5min', '15min', '1hour', '4hour', 'daily', 'weekly', 'monthly', 'quarterly', 'yearly'];
    if (!validTimeframes.includes(normalizedTimeframe)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid timeframe',
        timeframe: normalizedTimeframe,
        validTimeframes
      });
    }
    
    const key = `forecast:${normalizedSymbol}:${normalizedTimeframe}`;
    
    const data = await redis.get(key);
    
    if (!data) {
      return res.status(404).json({
        success: false,
        error: 'Forecast not found',
        symbol: normalizedSymbol,
        timeframe: normalizedTimeframe
      });
    }

    const forecast = JSON.parse(data);
    res.json({
      success: true,
      data: forecast
    });
  } catch (error) {
    logger.error('Error fetching forecast:', {
      error: error.message,
      stack: error.stack,
      symbol: req.params.symbol,
      timeframe: req.params.timeframe
    });
    res.status(500).json({
      success: false,
      error: 'Failed to fetch forecast',
      message: error.message
    });
  }
});

/**
 * GET /api/forecast
 * Get all forecasts (all symbols, all timeframes)
 * 
 * Query parameters:
 * - symbol: Optional filter by symbol
 * - timeframe: Optional filter by timeframe
 * 
 * Response:
 * {
 *   forecasts: Array<Forecast>,
 *   count: number,
 *   updatedAt: number
 * }
 */
router.get('/', async (req, res) => {
  try {
    const { symbol, timeframe } = req.query;
    
    // Build Redis key pattern
    let keyPattern = 'forecast:*:*';
    if (symbol && timeframe) {
      keyPattern = `forecast:${symbol.toUpperCase()}:${timeframe.toLowerCase()}`;
    } else if (symbol) {
      keyPattern = `forecast:${symbol.toUpperCase()}:*`;
    } else if (timeframe) {
      keyPattern = `forecast:*:${timeframe.toLowerCase()}`;
    }
    
    // Get all forecast keys matching pattern
    const keys = await redis.keys(keyPattern);
    
    if (keys.length === 0) {
      return res.json({
        success: true,
        forecasts: [],
        count: 0,
        message: 'No forecasts found',
        updatedAt: Date.now()
      });
    }

    // Fetch all forecasts
    const forecasts = await Promise.all(
      keys.map(async (key) => {
        try {
          const data = await redis.get(key);
          return data ? JSON.parse(data) : null;
        } catch (error) {
          logger.warn('Error parsing forecast data:', {
            key,
            error: error.message
          });
          return null;
        }
      })
    );

    // Filter out nulls
    const validForecasts = forecasts.filter(f => f !== null && f !== undefined);
    
    // Sort by symbol, then timeframe
    const timeframeOrder = ['5min', '15min', '1hour', '4hour', 'daily', 'weekly', 'monthly', 'quarterly', 'yearly'];
    validForecasts.sort((a, b) => {
      // First sort by symbol
      if (a.symbol !== b.symbol) {
        return (a.symbol || '').localeCompare(b.symbol || '');
      }
      // Then sort by timeframe
      const aIndex = timeframeOrder.indexOf(a.timeframe);
      const bIndex = timeframeOrder.indexOf(b.timeframe);
      if (aIndex === -1 && bIndex === -1) return 0;
      if (aIndex === -1) return 1;
      if (bIndex === -1) return -1;
      return aIndex - bIndex;
    });

    res.json({
      success: true,
      forecasts: validForecasts,
      count: validForecasts.length,
      updatedAt: Date.now()
    });
  } catch (error) {
    logger.error('Error fetching all forecasts:', {
      error: error.message,
      stack: error.stack,
      query: req.query
    });
    res.status(500).json({
      success: false,
      error: 'Failed to fetch forecasts',
      message: error.message
    });
  }
});

/**
 * GET /api/forecast/health
 * Get forecast health status
 * 
 * Response:
 * {
 *   healthy: boolean,
 *   totalForecasts: number,
 *   staleCount: number,
 *   missingCount: number,
 *   coverage: number,
 *   staleForecasts: Array,
 *   missingForecasts: Array
 * }
 */
router.get('/health', async (req, res) => {
  try {
    const { getHealthSummary } = require('../forecast/utils/healthMonitor');
    const health = await getHealthSummary();
    
    res.json({
      success: true,
      ...health
    });
  } catch (error) {
    logger.error('Error fetching forecast health:', {
      error: error.message,
      stack: error.stack
    });
    res.status(500).json({
      success: false,
      error: 'Failed to fetch forecast health',
      message: error.message
    });
  }
});

module.exports = router;

