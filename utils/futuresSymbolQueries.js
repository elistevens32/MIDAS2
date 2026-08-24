/**
 * Phase 2.2: Shared Symbol Query Utility
 * 
 * Single source of truth for querying futures symbols from:
 * - us_index_futures table (ES, NQ, RTY, YM, etc.)
 * - futures table (CL, GC, NG, SI, ZC, ZS, etc.)
 * 
 * Used by:
 * - Phase 2 script (fetch-data-snapshots-futures.js)
 * - Phase 2-B orchestrator (seed-alpha-miner-20yr-bullmq.js)
 * - Phase 4 provider (futuresDataIngestion.js)
 * 
 * Prevents code duplication across multiple ingestion scripts.
 */

require('dotenv').config();
const pool = require('../config/dbConfig');
const { logger } = require('../utils/logger');

/**
 * Check if polygon_ticker column exists in a table
 * 
 * @param {string} tableName - Table name
 * @returns {Promise<boolean>} True if column exists
 */
async function columnExists(tableName, columnName) {
  try {
    const result = await pool.query(
      `SELECT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = $1
          AND column_name = $2
      )`,
      [tableName, columnName]
    );
    return result.rows[0].exists;
  } catch (error) {
    logger.error(`Error checking column existence: ${error.message}`, {
      type: 'futures_symbol_query_error',
      tableName,
      columnName,
      error: error.message
    });
    return false;
  }
}

/**
 * Get active futures symbols from both us_index_futures and futures tables
 * 
 * Combines results from both tables and returns standardized format.
 * Handles missing polygon_ticker column gracefully (returns null if not present).
 * 
 * @param {Object} options - Query options
 * @param {boolean} options.activeOnly - Only return active symbols (default: true)
 * @param {boolean} options.highPriorityOnly - Only return high priority symbols (default: false)
 * @param {Array<string>} options.tickers - Filter by specific tickers (optional)
 * @param {Array<string>} options.symbols - Filter by specific symbols (optional)
 * @returns {Promise<Array<Object>>} Array of symbol objects with structure:
 *   {
 *     id: UUID,
 *     ticker: string,           // e.g., 'ES', 'NQ', 'CL'
 *     symbol: string,           // e.g., 'ES', 'NQ', 'CL'
 *     polygonTicker: string,    // e.g., 'ES1:COM', 'CL1:COM' (null if column doesn't exist)
 *     name: string,             // Full name
 *     contractType: string,      // Contract type
 *     exchange: string,          // Exchange (CME, NYMEX, etc.)
 *     active: boolean,
 *     highPriority: boolean,
 *     sourceTable: string       // 'us_index_futures' or 'futures'
 *   }
 */
async function getActiveFuturesSymbols(options = {}) {
  const {
    activeOnly = true,
    highPriorityOnly = false,
    tickers = null,
    symbols = null
  } = options;

  try {
    // Check if polygon_ticker column exists in both tables
    const usIndexHasPolygonTicker = await columnExists('us_index_futures', 'polygon_ticker');
    const futuresHasPolygonTicker = await columnExists('futures', 'polygon_ticker');

    // Build WHERE clause
    const whereConditions = [];
    if (activeOnly) {
      whereConditions.push('active = true');
    }
    if (highPriorityOnly) {
      whereConditions.push('high_priority = true');
    }
    if (tickers && tickers.length > 0) {
      const tickerList = tickers.map(t => `'${t}'`).join(',');
      whereConditions.push(`ticker IN (${tickerList})`);
    }
    if (symbols && symbols.length > 0) {
      const symbolList = symbols.map(s => `'${s}'`).join(',');
      whereConditions.push(`symbol IN (${symbolList})`);
    }

    const whereClause = whereConditions.length > 0 
      ? `WHERE ${whereConditions.join(' AND ')}`
      : '';

    // Query us_index_futures table
    const usIndexSelect = usIndexHasPolygonTicker
      ? 'id, ticker, symbol, name, contract_type, exchange, active, high_priority, polygon_ticker'
      : 'id, ticker, symbol, name, contract_type, exchange, active, high_priority, NULL as polygon_ticker';

    const usIndexQuery = `
      SELECT 
        ${usIndexSelect},
        'us_index_futures' as source_table
      FROM us_index_futures
      ${whereClause}
      ORDER BY ticker
    `;

    // Query futures table
    const futuresSelect = futuresHasPolygonTicker
      ? 'id, ticker, symbol, name, contract_type, exchange, active, high_priority, polygon_ticker'
      : 'id, ticker, symbol, name, contract_type, exchange, active, high_priority, NULL as polygon_ticker';

    const futuresQuery = `
      SELECT 
        ${futuresSelect},
        'futures' as source_table
      FROM futures
      ${whereClause}
      ORDER BY ticker
    `;

    // Execute both queries
    const [usIndexResult, futuresResult] = await Promise.all([
      pool.query(usIndexQuery),
      pool.query(futuresQuery)
    ]);

    // Combine and normalize results
    const allSymbols = [
      ...usIndexResult.rows,
      ...futuresResult.rows
    ].map(row => ({
      id: row.id,
      ticker: row.ticker,
      symbol: row.symbol,
      polygonTicker: row.polygon_ticker || null,
      name: row.name,
      contractType: row.contract_type,
      exchange: row.exchange,
      active: row.active,
      highPriority: row.high_priority,
      sourceTable: row.source_table
    }));

    logger.info(`Retrieved ${allSymbols.length} futures symbols (${usIndexResult.rows.length} from us_index_futures, ${futuresResult.rows.length} from futures)`, {
      type: 'futures_symbols_retrieved',
      totalCount: allSymbols.length,
      usIndexCount: usIndexResult.rows.length,
      futuresCount: futuresResult.rows.length,
      activeOnly,
      highPriorityOnly,
      hasPolygonTicker: usIndexHasPolygonTicker && futuresHasPolygonTicker
    });

    return allSymbols;
  } catch (error) {
    logger.error(`Error retrieving futures symbols: ${error.message}`, {
      type: 'futures_symbols_error',
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Get polygon_ticker for a specific symbol
 * 
 * Searches both us_index_futures and futures tables.
 * Returns null if symbol not found or polygon_ticker column doesn't exist.
 * 
 * @param {string} symbol - Symbol (e.g., 'ES', 'NQ', 'CL')
 * @returns {Promise<string|null>} Polygon ticker (e.g., 'ES1:COM') or null
 */
async function getPolygonTicker(symbol) {
  try {
    // Check if polygon_ticker column exists
    const usIndexHasPolygonTicker = await columnExists('us_index_futures', 'polygon_ticker');
    const futuresHasPolygonTicker = await columnExists('futures', 'polygon_ticker');

    if (!usIndexHasPolygonTicker && !futuresHasPolygonTicker) {
      logger.warn(`polygon_ticker column does not exist in either table`, {
        type: 'polygon_ticker_column_missing',
        symbol
      });
      return null;
    }

    // Try us_index_futures first
    if (usIndexHasPolygonTicker) {
      const usIndexResult = await pool.query(
        `SELECT polygon_ticker 
         FROM us_index_futures 
         WHERE (symbol = $1 OR ticker = $1) 
           AND active = true
         LIMIT 1`,
        [symbol]
      );

      if (usIndexResult.rows.length > 0 && usIndexResult.rows[0].polygon_ticker) {
        return usIndexResult.rows[0].polygon_ticker;
      }
    }

    // Try futures table
    if (futuresHasPolygonTicker) {
      const futuresResult = await pool.query(
        `SELECT polygon_ticker 
         FROM futures 
         WHERE (symbol = $1 OR ticker = $1) 
           AND active = true
         LIMIT 1`,
        [symbol]
      );

      if (futuresResult.rows.length > 0 && futuresResult.rows[0].polygon_ticker) {
        return futuresResult.rows[0].polygon_ticker;
      }
    }

    logger.warn(`No polygon_ticker found for symbol: ${symbol}`, {
      type: 'polygon_ticker_not_found',
      symbol
    });

    return null;
  } catch (error) {
    logger.error(`Error getting polygon_ticker for ${symbol}: ${error.message}`, {
      type: 'polygon_ticker_error',
      symbol,
      error: error.message
    });
    return null;
  }
}

/**
 * Get a single symbol by ticker or symbol
 * 
 * @param {string} identifier - Ticker or symbol (e.g., 'ES', 'NQ')
 * @returns {Promise<Object|null>} Symbol object or null if not found
 */
async function getSymbolByIdentifier(identifier) {
  try {
    const symbols = await getActiveFuturesSymbols({
      activeOnly: false // Include inactive to find the symbol
    });

    const found = symbols.find(s => 
      s.ticker === identifier || s.symbol === identifier
    );

    return found || null;
  } catch (error) {
    logger.error(`Error getting symbol by identifier ${identifier}: ${error.message}`, {
      type: 'get_symbol_by_identifier_error',
      identifier,
      error: error.message
    });
    return null;
  }
}

/**
 * Validate that all symbols have polygon_ticker mappings
 * 
 * @param {Array<Object>} symbols - Array of symbol objects
 * @returns {Object} Validation result with missing symbols list
 */
function validatePolygonTickers(symbols) {
  const missing = symbols.filter(s => !s.polygonTicker);
  
  return {
    total: symbols.length,
    withPolygonTicker: symbols.length - missing.length,
    missing: missing.map(s => ({
      ticker: s.ticker,
      symbol: s.symbol,
      sourceTable: s.sourceTable
    })),
    isValid: missing.length === 0
  };
}

module.exports = {
  getActiveFuturesSymbols,
  getPolygonTicker,
  getSymbolByIdentifier,
  validatePolygonTickers
};

