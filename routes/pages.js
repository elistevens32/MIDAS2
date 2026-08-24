const express = require('express');
const router = express.Router();
const { Pool } = require('pg');
const { userAuth } = require('../config/authConfig');
const http = require('http');
const { dashboardManager } = require('../jobs/dashboard');
const internalApiClient = require('../config/internalApiClient');
const moment = require('moment');
const SuperTrend = require('node-super-trend');

const pool = require('../config/dbConfig');
const { queryWithTimeout, QUERY_TIMEOUT_MS } = require('../config/dbConfig');

// Phase 4.3: Pagination helper function
/**
 * Parse and validate pagination parameters from request query
 * @param {Object} query - Express request query object
 * @param {Object} options - Options object
 * @param {number} options.defaultLimit - Default limit (default: 50)
 * @param {number} options.maxLimit - Maximum allowed limit (default: 1000)
 * @returns {Object} Pagination parameters: { page, limit, offset }
 */
function parsePaginationParams(query, options = {}) {
  const defaultLimit = options.defaultLimit || 50;
  const maxLimit = options.maxLimit || 1000;
  
  // Parse page (1-based)
  let page = parseInt(query.page, 10);
  if (isNaN(page) || page < 1) {
    page = 1;
  }
  
  // Parse limit
  let limit = parseInt(query.limit, 10);
  if (isNaN(limit) || limit < 1) {
    limit = defaultLimit;
  }
  
  // Enforce maximum limit
  if (limit > maxLimit) {
    limit = maxLimit;
  }
  
  // Calculate offset (0-based)
  const offset = (page - 1) * limit;
  
  return { page, limit, offset };
}

/**
 * Create pagination metadata object
 * @param {number} page - Current page (1-based)
 * @param {number} limit - Items per page
 * @param {number} total - Total number of items
 * @returns {Object} Pagination metadata
 */
function createPaginationMetadata(page, limit, total) {
  const totalPages = Math.ceil(total / limit);
  return {
    page,
    limit,
    total,
    totalPages,
    hasNext: page < totalPages,
    hasPrev: page > 1,
    hasMore: page < totalPages
  };
}

/**
 * Phase 1: Fetch heartbeat status from Heartbeat Service
 * @returns {Promise<string>} Returns 'Healthy', 'Critical', or 'Unavailable'
 */
async function getHeartbeatStatus() {
    const heartbeatPort = process.env.HEARTBEAT_PORT || 4000;
    const heartbeatHost = process.env.HEARTBEAT_HOST || 'localhost';
    
    return new Promise((resolve) => {
        const req = http.get(`http://${heartbeatHost}:${heartbeatPort}/status`, (res) => {
            // Check for successful HTTP status
            if (res.statusCode !== 200) {
                console.error(`Heartbeat service returned status ${res.statusCode}`);
                resolve('Unavailable');
                return;
            }
            
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                try {
                    const status = JSON.parse(data);
                    // Map 'healthy' to 'Healthy', 'unhealthy' to 'Critical'
                    resolve(status.overall === 'healthy' ? 'Healthy' : 'Critical');
                } catch (e) {
                    console.error('Error parsing heartbeat status:', e);
                    resolve('Unavailable');
                }
            });
        });
        
        req.on('error', (error) => {
            console.error('Error fetching heartbeat status:', error.message);
            resolve('Unavailable');
        });
        
        req.setTimeout(5000, () => {
            req.destroy();
            console.error('Heartbeat service timeout');
            resolve('Unavailable');
        });
    });
}

/**
 * Phase 3: Fetch validation status from a single data validation endpoint
 * @param {string} endpoint - The validation endpoint path
 * @returns {Promise<string|null>} Returns validation status or null on error
 */
async function fetchValidationStatus(endpoint) {
    try {
        // Use internal API client to make authenticated requests
        const result = await internalApiClient.makeCall(endpoint);
        
        if (result.success && result.data) {
            // Handle massive-daily endpoint which returns healthStatus with status field
            if (endpoint === '/api/data-validation/massive-daily' && result.data.healthStatus) {
                // Map healthStatus.status to validationStatus format
                const healthStatus = result.data.healthStatus.status || result.data.healthStatus;
                if (healthStatus === 'healthy') {
                    return 'passing';
                } else if (healthStatus === 'warning') {
                    return 'warning';
                } else if (healthStatus === 'failure') {
                    return 'failure';
                } else {
                    return 'unknown';
                }
            } else {
                // Handle both camelCase and snake_case formats for other endpoints
                return result.data.validationStatus || result.data.validation_status || null;
            }
        } else {
            return null;
        }
    } catch (error) {
        console.error(`Error fetching validation status from ${endpoint}:`, error.message);
        return null;
    }
}

/**
 * Phase 3: Get Data Validation Summary
 * @returns {Promise<Object>} Returns { passing: number, total: number, percentage: number }
 */
async function getDataValidationSummary() {
    const validationEndpoints = [
        '/api/data-validation/massive-daily',
        '/api/data-validation/min20-polygon',
        '/api/data-validation/stock-data',
        '/api/data-validation/option-ohlc',
        '/api/data-validation/option-cycle-dates',
        '/api/data-validation/stock-quality-scores',
        '/api/data-validation/stock-price-level-scores',
        '/api/data-validation/stock-price-buckets',
        '/api/data-validation/stock-patterns'
    ];
    
    // Fetch all validation endpoints in parallel
    const statusPromises = validationEndpoints.map(endpoint => fetchValidationStatus(endpoint));
    const statuses = await Promise.all(statusPromises);
    
    // Count passing validations (exclude 'warning', 'failure', 'fail', 'no-data', 'no_data', 'unknown', null)
    // Only count endpoints that returned a valid status (not null)
    let passing = 0;
    let total = 0;
    
    statuses.forEach((status, index) => {
        if (status !== null && status !== undefined) {
            total++;
            if (status === 'passing') {
                passing++;
            }
            console.log(`Validation endpoint ${validationEndpoints[index]}: ${status}`);
        } else {
            console.log(`Validation endpoint ${validationEndpoints[index]}: null/undefined`);
        }
    });
    
    const percentage = total > 0 ? Math.round((passing / total) * 100) : 0;
    
    return {
        passing,
        total,
        percentage
    };
}

// Phase 2.2: IMPORTANT - Apply authentication BEFORE any route definitions
// This ensures all routes are protected and prevents accidental skips
router.use(userAuth);

// Specific route for home page with dashboard data
router.get('/home', async (req, res) => {
    try {
        // Get total stocks count
        let totalStocks = 0;
        try {
            const totalStocksResult = await pool.query('SELECT COUNT(*) as count FROM stock_data');
            totalStocks = totalStocksResult.rows[0].count;
        } catch (error) {
            console.error('[HOME] Error fetching total stocks:', error.message);
            totalStocks = 0;
        }

        // Get stocks with history count
        let stocksWithHistoryCount = 0;
        try {
            const stocksWithHistoryResult = await pool.query(`
                SELECT COUNT(DISTINCT s.id) as count 
                FROM stock_data s 
                INNER JOIN daily_massive_stock_history sh ON s.id = sh.stock_id
            `);
            stocksWithHistoryCount = stocksWithHistoryResult.rows[0].count;
        } catch (error) {
            console.error('[HOME] Error fetching stocks with history:', error.message);
            stocksWithHistoryCount = 0;
        }

        // Get total options count
        let totalOptions = 0;
        try {
            const totalOptionsResult = await pool.query('SELECT COUNT(*) as count FROM option_ohlc_data');
            totalOptions = totalOptionsResult.rows[0].count;
        } catch (error) {
            console.error('[HOME] Error fetching options count:', error.message);
            totalOptions = 0;
        }

        // Get total flows count
        let totalFlows = 0;
        try {
            const totalFlowsResult = await pool.query('SELECT COUNT(*) as count FROM flows');
            totalFlows = totalFlowsResult.rows[0].count;
        } catch (error) {
            console.error('[HOME] Error fetching flows count:', error.message);
            totalFlows = 0;
        }

        // Phase 5: Get quality scores data for the table (top 50)
        let qualityScores = [];
        try {
            // Simple test query first - just get basic data
            const qualityScoresQuery = `
                SELECT 
                    sd.id as stock_id,
                    sd.ticker,
                    sqs.quality_score::text as quality_score,
                    sqs.date_created
                FROM stock_quality_scores sqs
                INNER JOIN stock_data sd ON sqs.stock_id = sd.id
                ORDER BY sqs.quality_score DESC
                LIMIT 50
            `;
            const qualityScoresResult = await pool.query(qualityScoresQuery);
            qualityScores = qualityScoresResult.rows;
            console.log(`[HOME] Quality scores fetched: ${qualityScores.length} rows`);
            if (qualityScores.length > 0) {
                console.log(`[HOME] First quality score: ${JSON.stringify(qualityScores[0])}`);
            } else {
                console.log(`[HOME] No quality scores returned from query`);
            }
        } catch (error) {
            console.error('[HOME] Error fetching quality scores:', error.message);
            console.error('[HOME] Error stack:', error.stack);
            qualityScores = [];
        }
        
        // TEMPORARY: Add test data if query returns empty
        if (qualityScores.length === 0) {
            console.log('[HOME] Adding test data for debugging');
            qualityScores = [
                { ticker: 'TEST1', quality_score: '95.5', date_created: new Date() },
                { ticker: 'TEST2', quality_score: '90.0', date_created: new Date() },
                { ticker: 'TEST3', quality_score: '85.5', date_created: new Date() }
            ];
        }

        // Legacy: Keep stocks query for backward compatibility (not used in Phase 5 table)
        let stocks = [];
        try {
            const stocksResult = await pool.query('SELECT id, ticker, name FROM stock_data ORDER BY ticker LIMIT 10');
            stocks = stocksResult.rows;
        } catch (error) {
            console.error('[HOME] Error fetching stocks:', error.message);
            stocks = [];
        }

        // Phase 1: System Health from Heartbeat Service
        let systemHealth = 'Unavailable';
        try {
            systemHealth = await getHeartbeatStatus();
        } catch (error) {
            console.error('Error fetching heartbeat status:', error.message);
            systemHealth = 'Unavailable';
        }

        // Phase 2: Jobs Monitor Health from Dashboard Manager
        let jobsMonitorHealth = 'Unavailable';
        try {
            // Check if dashboardManager is initialized
            if (!dashboardManager || typeof dashboardManager.getSystemOverview !== 'function') {
                console.error('Dashboard manager not initialized');
                jobsMonitorHealth = 'Unavailable';
            } else {
                const systemOverview = await dashboardManager.getSystemOverview();
                if (systemOverview && systemOverview.systemHealth) {
                    // Map 'healthy' to 'Healthy', 'warning' to 'Warning', 'critical' to 'Critical'
                    const health = systemOverview.systemHealth;
                    jobsMonitorHealth = health.charAt(0).toUpperCase() + health.slice(1);
                } else {
                    console.warn('System overview missing systemHealth field');
                }
            }
        } catch (error) {
            console.error('Error fetching jobs monitor health:', error.message);
            console.error('Error stack:', error.stack);
            jobsMonitorHealth = 'Unavailable';
        }

        // Phase 3: Data Validation Summary
        let dataValidationSummary = { passing: 0, total: 0, percentage: 0 };
        try {
            dataValidationSummary = await getDataValidationSummary();
            console.log('Data validation summary:', dataValidationSummary);
        } catch (error) {
            console.error('Error fetching data validation summary:', error.message);
            console.error('Error stack:', error.stack);
            // Keep default values
        }

        // Phase 4: Trade Hub Status (placeholder)
        const tradeHubStatus = 'TBD';

        // Phase 6: Trade Summary (placeholder - 5 fictional trades)
        const tradeSummary = [
            {
                ticker: 'AAPL',
                status: 'Open',
                entryPrice: 175.50,
                currentPrice: 178.25,
                quantity: 100,
                profitLoss: 275.00,
                winRate: null // N/A for open trades
            },
            {
                ticker: 'MSFT',
                status: 'Closed',
                entryPrice: 380.00,
                exitPrice: 395.50,
                quantity: 50,
                profitLoss: 775.00,
                winRate: 100.00
            },
            {
                ticker: 'GOOGL',
                status: 'Open',
                entryPrice: 142.30,
                currentPrice: 140.15,
                quantity: 75,
                profitLoss: -161.25,
                winRate: null
            },
            {
                ticker: 'TSLA',
                status: 'Closed',
                entryPrice: 245.00,
                exitPrice: 238.50,
                quantity: 200,
                profitLoss: -1300.00,
                winRate: 0.00
            },
            {
                ticker: 'NVDA',
                status: 'Open',
                entryPrice: 485.75,
                currentPrice: 492.10,
                quantity: 25,
                profitLoss: 158.75,
                winRate: null
            }
        ];

        console.log(`[HOME] Rendering page with qualityScores.length: ${qualityScores.length}`);
        res.render('pages/home', {
            title: 'Dashboard',
            totalStocks: totalStocks,
            stocksWithHistoryCount: stocksWithHistoryCount,
            totalOptions: totalOptions,
            totalFlows: totalFlows,
            stocks: stocks,
            qualityScores: qualityScores,
            systemHealth: systemHealth,
            jobsMonitorHealth: jobsMonitorHealth,
            dataValidationSummary: dataValidationSummary,
            tradeHubStatus: tradeHubStatus,
            tradeSummary: tradeSummary
        });
    } catch (error) {
        console.error('[HOME] Error fetching dashboard data:', error);
        console.error('[HOME] Error message:', error.message);
        console.error('[HOME] Error stack:', error.stack);
        // Fallback with default values
        // Phase 6: Default empty trade summary for error fallback
        const defaultTradeSummary = [];

        res.render('pages/home', {
            title: 'Dashboard',
            totalStocks: 0,
            stocksWithHistoryCount: 0,
            totalOptions: 0,
            totalFlows: 0,
            stocks: [],
            qualityScores: [],
            systemHealth: 'Unavailable',
            jobsMonitorHealth: 'Unavailable',
            dataValidationSummary: { passing: 0, total: 0, percentage: 0 },
            tradeHubStatus: 'TBD',
            tradeSummary: defaultTradeSummary
        });
    }
});

// Specific route for jobs-monitor page
router.get('/jobs-monitor', (req, res) => {
    res.render('pages/jobs-monitor', {
        title: 'Jobs Monitor',
        dashboardPath: '/admin/queues'  // Bull Board dashboard path
    });
});

// Specific route for signal-gen dashboard page
router.get('/signal-gen', (req, res) => {
    res.render('pages/signal-gen', {
        title: 'Signal Gen Dashboard',
        user: req.user
    });
});

// Specific route for signal-gen backtests page
router.get('/signal-gen/backtests', (req, res) => {
    res.render('pages/signal-gen-backtests', {
        title: 'Signal Gen Backtests',
        user: req.user
    });
});

// Specific route for signal-gen TSN filters page
router.get('/signal-gen/tsn-filters', (req, res) => {
    res.render('pages/signal-gen-tsn-filters', {
        title: 'Thou Shalt Not Filters',
        user: req.user
    });
});

// Phase 4.3: Alpha Miner Process page route
// Alpha Miner Process route - REMOVED (Phase 3: Alpha Miner Removal)

// Specific route for data-validation page
router.get('/data-validation', (req, res) => {
    res.render('pages/data-validation', {
        title: 'Data Validation',
        dashboardPath: '/admin/queues'  // Provide dashboard path expected by client JS
    });
});

// Phase 9.1: Forecast Dashboard page route
/**
 * GET /forecast
 * Render Forecast Dashboard page
 */
router.get('/forecast', async (req, res) => {
    try {
        // Optionally load initial forecast data
        // Forecasts will be loaded via API/WebSocket in frontend
        
        res.render('pages/forecast', {
            title: 'Forecast Dashboard',
            user: req.user
        });
    } catch (error) {
        const { logger } = require('../utils/logger');
        logger.error('Error rendering Forecast Dashboard:', {
            error: error.message,
            stack: error.stack
        });
        res.status(500).render('pages/404', { 
            title: 'Error',
            error: 'Error loading Forecast Dashboard' 
        });
    }
});

// Phase 2.6: Specific route for alerts page
router.get('/alerts', (req, res) => {
    res.render('pages/alerts', {
        title: 'Alerts'
    });
});

// Specific route for database-management page
router.get('/database-management', async (req, res) => {
    try {
        // Query to get list of tables from the public schema
        const tablesQuery = `
            SELECT table_name
            FROM information_schema.tables
            WHERE table_schema = 'public'
                AND table_type = 'BASE TABLE';
        `;
        const tablesResult = await pool.query(tablesQuery);
        let tables = tablesResult.rows.map(row => row.table_name);

        // Filter out deprecated tables that have been removed from the application
        const deprecatedTables = [
            'alert_escalations',
            'intelligent_alerts',
            'job_alerts',
            'system_alerts',
            'heal_notifications'
        ];
        tables = tables.filter(table => !deprecatedTables.includes(table));

        // For each table, get the record count
        const tableData = [];
        for (const table of tables) {
            try {
                const countResult = await pool.query(`SELECT COUNT(*) AS count FROM "${table}"`);
                tableData.push({
                    name: table,
                    count: parseInt(countResult.rows[0].count, 10) || 0
                });
            } catch (err) {
                tableData.push({ name: table, count: 0 });
            }
        }
        // Sort alphabetically
        tableData.sort((a, b) => a.name.localeCompare(b.name));

        res.render('pages/database-management', { tables: tableData });
    } catch (err) {
        console.error('Error fetching table list:', err);
        // Fallback with empty tables array
        res.render('pages/database-management', { tables: [] });
    }
});

// Specific route for stock-list page
// Phase 4.3: Added pagination support
router.get('/stock-list', async (req, res) => {
    try {
        console.time('fetching stock data'); // Start the timer for performance logging

        // Phase 4.3: Parse pagination parameters
        const { page, limit, offset } = parsePaginationParams(req.query, {
            defaultLimit: 50,
            maxLimit: 1000
        });

        // Phase 4.3: Get total count for pagination metadata
        // Phase 4.4: Use queryWithTimeout for explicit timeout handling
        const countQuery = `
            SELECT COUNT(*) AS total
            FROM stock_data s
        `;
        const countResult = await queryWithTimeout(countQuery, [], { timeoutMs: QUERY_TIMEOUT_MS });
        const total = parseInt(countResult.rows[0].total, 10);

        // Phase 4.3: Query with LIMIT and OFFSET for pagination
        // Phase 4.4: Use queryWithTimeout for explicit timeout handling
        const query = `
            SELECT s.id, s.ticker, s.name, s.market, s.locale, s.primary_exchange, s.type, s.active,
                   s.currency_name, s.central_index_key, s.composite_figi, s.share_class_figi, s.last_updated_utc,
                   s.backfill_processed, s.min20_processed, s.daily_processed, COALESCE(sqs.quality_score, NULL) AS quality_score
            FROM stock_data s
            LEFT JOIN (
                SELECT DISTINCT ON (stock_id) stock_id, quality_score, date_created
                FROM stock_quality_scores
                ORDER BY stock_id, date_created DESC
            ) sqs ON s.id = sqs.stock_id
            ORDER BY s.ticker ASC
            LIMIT $1 OFFSET $2
        `;
        const { rows } = await queryWithTimeout(query, [limit, offset], { timeoutMs: QUERY_TIMEOUT_MS });

        console.timeEnd('fetching stock data'); // End the timer for performance logging

        console.log(`Stock Data: ${rows.length} records (page ${page}, limit ${limit})`); // Log the query results

        // Phase 4.3: Create pagination metadata
        const pagination = createPaginationMetadata(page, limit, total);

        res.render('pages/stock-list', { 
            stockData: rows,
            pagination // Phase 4.3: Pass pagination metadata to view
        }); // Render stock-list.ejs
    } catch (error) {
        // Phase 4.4: Handle query timeout errors specifically
        if (error.name === 'QueryTimeoutError' || error.code === 'ETIMEDOUT' || (error.message && error.message.includes('timeout'))) {
            console.error('Query timeout error:', error.message);
            res.status(504).send(`Query timeout: The request took longer than ${QUERY_TIMEOUT_MS / 1000} seconds to complete. Please try again or reduce the query scope.`);
            return;
        }
        console.error('Error fetching data:', error);
        res.status(500).send('Error fetching data');
    }
});

// Specific route for high-ranked-stocks page
// Phase 4.3: Added pagination support
router.get('/high-ranked-stocks', async (req, res) => {
    try {
        console.time('fetching stock data'); // Start the timer for performance logging

        // Phase 4.3: Parse pagination parameters
        const { page, limit, offset } = parsePaginationParams(req.query, {
            defaultLimit: 50,
            maxLimit: 1000
        });

        // Phase 4.3: Get total count for pagination metadata
        // Phase 4.4: Use queryWithTimeout for explicit timeout handling
        const countQuery = `
            SELECT COUNT(*) AS total
            FROM stock_data s
            WHERE s.high_priority = true
        `;
        const countResult = await queryWithTimeout(countQuery, [], { timeoutMs: QUERY_TIMEOUT_MS });
        const total = parseInt(countResult.rows[0].total, 10);

        // Phase 4.3: Query with LIMIT and OFFSET for pagination
        // Phase 4.4: Use queryWithTimeout for explicit timeout handling
        const query = `
            SELECT 
                s.id, 
                s.ticker, 
                s.name, 
                s.market, 
                s.locale, 
                s.primary_exchange, 
                s.type, 
                s.active,
                s.currency_name, 
                s.central_index_key, 
                s.composite_figi, 
                s.share_class_figi, 
                s.last_updated_utc,
                s.backfill_processed, 
                s.min20_processed, 
                s.daily_processed, 
                s.option_ohlc_processed,
                s.daily_last_date, 
                s.min20_last_date, 
                s.sp_500_index, 
                s.dow_jones_index,
                s.nasdaq_index,
                s.russell_3000_index,
                COALESCE(sqs.quality_score, 0) AS quality_score
            FROM 
                stock_data s
            LEFT JOIN (
                SELECT DISTINCT ON (stock_id) stock_id, quality_score, date_created
                FROM stock_quality_scores
                ORDER BY stock_id, date_created DESC
            ) sqs 
            ON s.id = sqs.stock_id
            WHERE 
                s.high_priority = true
            ORDER BY 
                quality_score DESC, 
                s.ticker ASC
            LIMIT $1 OFFSET $2
        `;

        const { rows } = await queryWithTimeout(query, [limit, offset], { timeoutMs: QUERY_TIMEOUT_MS });

        console.timeEnd('fetching stock data'); // End the timer for performance logging

        console.log(`Number of records fetched: ${rows.length} (page ${page}, limit ${limit})`); // Log the number of records

        // Phase 4.3: Create pagination metadata
        const pagination = createPaginationMetadata(page, limit, total);

        if (rows.length === 0) {
            console.log('No data found in stock_data table');
            res.status(404).send('No data found');
            return;
        }

        res.render('pages/high-ranked-stocks', { 
            stockData: rows,
            pagination // Phase 4.3: Pass pagination metadata to view
        }); // Render high-ranked-stocks.ejs
    } catch (error) {
        // Phase 4.4: Handle query timeout errors specifically
        if (error.name === 'QueryTimeoutError' || error.code === 'ETIMEDOUT' || (error.message && error.message.includes('timeout'))) {
            console.error('Query timeout error:', error.message);
            res.status(504).send(`Query timeout: The request took longer than ${QUERY_TIMEOUT_MS / 1000} seconds to complete. Please try again or reduce the query scope.`);
            return;
        }
        console.error('Error fetching data:', error.message);
        console.error('Stack trace:', error.stack);
        res.status(500).send('Error fetching data');
    }
});

// Stock Page route - Must be before catch-all route
router.get('/stock/:stock_id', async (req, res) => {
  const stockId = req.params.stock_id;

  try {
    // Fetch basic stock data including the name
    const stockDataQuery = 'SELECT * FROM stock_data WHERE id = $1';
    const stockDataResult = await pool.query(stockDataQuery, [stockId]);
    if (stockDataResult.rows.length === 0) {
      return res.status(404).send('Stock data not found');
    }

    const stockData = stockDataResult.rows[0];
    const stockName = stockData.name; // Explicitly fetching the name
    const ticker = stockData.ticker;

    // Fetch quality score and date created for the stock
    const qualityScoreQuery = `
      SELECT quality_score, date_created
      FROM stock_quality_scores
      WHERE stock_id = $1
      ORDER BY date_created DESC
      LIMIT 1
    `;
    const qualityScoreResult = await pool.query(qualityScoreQuery, [stockId]);
    const qualityScore = qualityScoreResult.rows.length > 0 ? qualityScoreResult.rows[0].quality_score : null;
    const dateCreated = qualityScoreResult.rows.length > 0 ? qualityScoreResult.rows[0].date_created : null;

  // Fetch daily stock history
  const dailyHistoryQuery = `
    SELECT 
      open, 
      high, 
      low, 
      close, 
      volume, 
      vw AS volume_weighted, 
      num_trades AS number_of_trades, 
      EXTRACT(EPOCH FROM trade_date) AS timestamp
    FROM daily_massive_stock_history 
    WHERE stock_id = $1 
    ORDER BY trade_date ASC
  `;
    const dailyHistoryResult = await pool.query(dailyHistoryQuery, [stockId]);
    const dailyRecords = dailyHistoryResult.rows.length > 0;

    const stockHistory = dailyHistoryResult.rows;
  
    // Format the data for SuperTrend
    const ohlcData = stockHistory.map(record => [
      record.timestamp * 1000, // timestamp in milliseconds
      record.open,
      record.high,
      record.low,
      record.close
    ]);

    console.log('OHLC Data');

    // Calculate SuperTrend
    const superTrendInstance = new SuperTrend(ohlcData, 7, 3);  // Instantiate SuperTrend class
    const superTrendResults = superTrendInstance.calculate();  // Call the calculate method

    // Fetch 20-min stock history
    const min20HistoryQuery = `
      SELECT 
        formatted_timestamp AS stock_date, 
        open, 
        high, 
        low, 
        close, 
        volume, 
        vw AS volume_weighted, 
        num_trades AS number_of_trades
      FROM min20_massive_stock_history 
      WHERE stock_id = $1 
      ORDER BY trade_date DESC, timestamp DESC
    `;
    const min20HistoryResult = await pool.query(min20HistoryQuery, [stockId]);
    const min20Records = min20HistoryResult.rows.length > 0;

    // Fetch data for the candlestick chart from the daily table
    const chartDataQuery = `
      SELECT 
        formatted_timestamp AS date, 
        open, 
        high, 
        low, 
        close, 
        volume
      FROM daily_massive_stock_history 
      WHERE stock_id = $1 
      ORDER BY formatted_timestamp ASC
    `;
    const chartDataResult = await pool.query(chartDataQuery, [stockId]);
    const chartData = chartDataResult.rows;

    const safeChartData = JSON.stringify(chartData)
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029')
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/&/g, '\\u0026');

    // Fetch volume price buckets data
    const stockPriceBucketsQuery = `
      SELECT 
        bucket_number, 
        bucket_start, 
        bucket_end, 
        total_volume, 
        vwap, 
        calculated_price, 
        bucket_date
      FROM stock_price_buckets 
      WHERE stock_id = $1 
      ORDER BY bucket_number ASC
    `;
    const stockPriceBucketsResult = await pool.query(stockPriceBucketsQuery, [stockId]);
    const stockPriceBucketsRecords = stockPriceBucketsResult.rows.length > 0;

  // Fetch volume levels data
  const volumeLevelsQuery = `
    SELECT 
      volume_level, 
      volume_quantity, 
      price_range, 
      vwap 
    FROM volume_levels 
    WHERE stock_id = $1 
    ORDER BY created_at ASC
  `;
  const volumeLevelsResult = await pool.query(volumeLevelsQuery, [stockId]);
  const volumeLevels = volumeLevelsResult.rows;

  // Fetch volume limits data
  const volumeLimitsQuery = `
    SELECT 
      ignore_limit, 
      low_limit, 
      moderate_limit, 
      high_limit
    FROM volume_limits 
    WHERE stock_id = $1 
    LIMIT 1
  `;
  const volumeLimitsResult = await pool.query(volumeLimitsQuery, [stockId]);
  const volumeLimits = volumeLimitsResult.rows[0];

  // Fetch option OHLC data
  const optionOhlcQuery = `
    SELECT 
      high_price, 
      low_price, 
      range_value,
      avg_range_cycles_36,
      avg_range_cycles_24,
      avg_range_cycles_12,
      date_recorded
    FROM option_ohlc_data
    WHERE stock_id = $1
    ORDER BY date_recorded DESC
  `;
  const optionOhlcResult = await pool.query(optionOhlcQuery, [stockId]);
  const optionOhlcRecords = optionOhlcResult.rows.length > 0;

  // Fetch stock price level scores with bucket ranges
  const stockPriceLevelScoresQuery = `
    SELECT 
      pl.price_level_id, 
      pl.stock_id, 
      pl.price_bucket_id,  -- Ensure this refers to the correct column in stock_price_level_scores
      pl.price_peak, 
      pl.price_trough, 
      pl.volume_score, 
      pl.shift_in_bias, 
      pl.moving_averages, 
      pl.relative_strength_index, 
      pl.candlestick_patterns, 
      pl.gap_score, 
      pb.bucket_start, 
      pb.bucket_end,
      pl.created_at 
    FROM stock_price_level_scores pl
    JOIN stock_price_buckets pb 
      ON pl.price_bucket_id = pb.id  -- Updated join condition to reflect the correct column name
    WHERE pl.stock_id = $1 
    ORDER BY pl.created_at DESC
  `;

  const stockPriceLevelScoresResult = await pool.query(stockPriceLevelScoresQuery, [stockId]);
  const stockPriceLevelScoresRecords = stockPriceLevelScoresResult.rows.length > 0;
  const stockPriceLevelScores = stockPriceLevelScoresResult.rows;

  res.render('pages/stock', {
    stockData: stockData,
    stockName: stockName,
    ticker: ticker,
    qualityScore: qualityScore,
    dateCreated: dateCreated,
    dailyHistory: dailyHistoryResult.rows,
    min20History: min20HistoryResult.rows,
    chartData: JSON.stringify(chartData),
    safeChartData: safeChartData,
    dailyRecords: dailyRecords,
    superTrendData: superTrendResults,
    min20Records: min20Records,
    stockPriceBuckets: stockPriceBucketsResult.rows,
    stockPriceBucketsRecords: stockPriceBucketsRecords,
    volumeLevels: volumeLevels,
    volumeLimits: volumeLimits,
    optionOhlcResult: optionOhlcResult.rows,
    optionOhlcRecords: optionOhlcRecords,
    stockPriceLevelScores: stockPriceLevelScores,
    stockPriceLevelScoresRecords: stockPriceLevelScoresRecords,
    stock_id: stockId,
    moment: moment
  });
  } catch (err) {
    console.error('Error executing query', err.stack);  // Log the error stack if possible
    res.status(500).send(`Error fetching data from database: ${err.message}`);
  }
});

// Generic route to render pages dynamically
router.get('/:page', (req, res) => {
    const page = req.params.page;
    
    // Skip API routes - they're handled by API routers
    // If this catch-all route is matching an API route, it means the API route wasn't found
    // Return a JSON 404 response for API routes, or let it fall through to render a page for non-API routes
    if (req.path.startsWith('/api/')) {
        return res.status(404).json({ success: false, error: 'API endpoint not found' });
    }
    
    // Skip health route - it's handled by health router
    if (page === 'health') {
        return res.status(404).send('Health endpoint not found');
    }
    
    // Skip auth routes - they're handled by auth router
    if (page === 'login' || page === 'logout') {
        return res.status(404).send('Auth route not found');
    }
    
    // Skip home route - it's handled by specific home route above
    if (page === 'home') {
        return res.status(404).send('Home route not found');
    }
    
    // Skip jobs-monitor route - it's handled by specific jobs-monitor route above
    if (page === 'jobs-monitor') {
        return res.status(404).send('Jobs Monitor route not found');
    }
    
    // Skip data-validation route - it's handled by specific route above
    if (page === 'data-validation') {
        return res.status(404).send('Data Validation route not found');
    }
    
    // Skip alerts route - it's handled by specific route above
    if (page === 'alerts') {
        return res.status(404).send('Alerts route not found');
    }
    
    // Skip database-management route - it's handled by specific route above
    if (page === 'database-management') {
        return res.status(404).send('Database Management route not found');
    }
    
    // Skip stock-list route - it's handled by specific route above
    if (page === 'stock-list') {
        return res.status(404).send('Stock List route not found');
    }
    
    // Skip high-ranked-stocks route - it's handled by specific route above
    if (page === 'high-ranked-stocks') {
        return res.status(404).send('High-Ranked Stocks route not found');
    }
    
    // Skip stock route - it's handled by specific route above
    if (page === 'stock') {
        return res.status(404).send('Stock route not found');
    }
    
    // Skip signal-gen route - it's handled by specific route above
    if (page === 'signal-gen') {
        return res.status(404).send('Signal Gen route not found');
    }
    
    // Removed routes (Phase 3-4: Alpha Miner & Run Engine Removal):
    // - runs (Run Engine - removed)
    // - alpha-miner-process (Alpha Miner - removed)
    
    // Try to render the page, but catch errors if the view doesn't exist
    // Express render() errors are asynchronous, so we use the callback pattern
    res.render(`pages/${page}`, { title: page.charAt(0).toUpperCase() + page.slice(1) }, (err, html) => {
        if (err) {
            // If view doesn't exist or any other render error, show 404 page
            console.warn(`⚠️ Page not found: ${page}`, err.message);
            res.status(404).render('pages/404', { title: 'Page Not Found' });
        } else {
            // View rendered successfully, send the HTML
            res.send(html);
        }
    });
});

module.exports = router;