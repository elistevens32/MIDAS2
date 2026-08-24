/**
 * Data Routes
 * Phase 1.3: Added authentication to all routes
 */

const express = require('express');
const router = express.Router();
const { userAuth } = require('../config/authConfig');
const { Pool } = require('pg');
const { exec } = require('child_process');
const path = require('path');
const fs = require('fs');
const moment = require('moment');
const pool = require('../config/dbConfig');
const { queryWithTimeout, QUERY_TIMEOUT_MS } = require('../config/dbConfig');
const axios = require('axios');
const SuperTrend = require('node-super-trend');

// Phase 1.3: Apply authentication to all routes
router.use(userAuth);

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

const backupDirectory = path.join(__dirname, '../backups');

// Ensure the backups directory exists
if (!fs.existsSync(backupDirectory)) {
  fs.mkdirSync(backupDirectory);
}

// Home Page - DEPRECATED: This route is legacy and should redirect to /home
// The actual home page is handled by routes/pages.js
router.get('/', async (req, res) => {
  // Redirect to the proper home route
  res.redirect('/home');
});

// Jobs Monitor
router.get('/jobs-monitor', async (req, res) => {
  try {
    // Get count of total number of stocks in the "stock_data" table
    const totalStocksQuery = 'SELECT COUNT(*) AS total_stocks FROM stock_data';
    const totalStocksResult = await pool.query(totalStocksQuery);
    const totalStocks = parseInt(totalStocksResult.rows[0].total_stocks, 10);

    // Get count of stocks with at least 2 or more records in the "min20_massive_stock_history" table
    const stocksWithHistoryQuery = `
      SELECT stock_id, COUNT(*) AS record_count 
      FROM min20_massive_stock_history 
      GROUP BY stock_id 
      HAVING COUNT(*) >= 2
    `;
    const stocksWithHistoryResult = await pool.query(stocksWithHistoryQuery);
    const stocksWithHistoryCount = stocksWithHistoryResult.rows.length;

    // Phase 4.3: Parse pagination parameters for stocks query
    const { page, limit, offset } = parsePaginationParams(req.query, {
      defaultLimit: 50,
      maxLimit: 1000
    });

    // Phase 4.3: Get total count for pagination metadata
    // Phase 4.4: Use queryWithTimeout for explicit timeout handling
    const stocksCountQuery = `
      SELECT COUNT(*) AS total
      FROM stock_data sd
      JOIN stock_quality_scores sqs ON sd.id = sqs.stock_id
      WHERE sd.min20_processed = 't'
    `;
    const stocksCountResult = await queryWithTimeout(stocksCountQuery, [], { timeoutMs: QUERY_TIMEOUT_MS });
    const stocksTotal = parseInt(stocksCountResult.rows[0].total, 10);

    // Phase 4.3: Fetch stocks with pagination (LIMIT and OFFSET)
    // Phase 4.4: Use queryWithTimeout for explicit timeout handling
    const stocksQuery = `
      SELECT sd.ticker, sd.name, sqs.quality_score, sqs.date_created, sd.id
      FROM stock_data sd
      JOIN stock_quality_scores sqs ON sd.id = sqs.stock_id
      WHERE sd.min20_processed = 't'
      ORDER BY sqs.quality_score DESC, sqs.date_created DESC
      LIMIT $1 OFFSET $2
    `;
    const stocksResult = await queryWithTimeout(stocksQuery, [limit, offset], { timeoutMs: QUERY_TIMEOUT_MS });
    const stocks = stocksResult.rows;

    // Phase 4.3: Create pagination metadata for stocks
    const stocksPagination = createPaginationMetadata(page, limit, stocksTotal);

    // Query to get list of tables from the public schema
    const tablesQuery = `
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_type = 'BASE TABLE';
    `;
    const tablesResult = await pool.query(tablesQuery);
    const tables = tablesResult.rows.map(row => row.table_name);

    // Array to hold table statistics
    const tableStats = [];

    // Fetch record count for each table
    for (const tableName of tables) {
      try {
        // Use parameterized queries to prevent SQL injection
        const countQuery = `SELECT COUNT(*) AS count FROM "${tableName}"`;
        const countResult = await pool.query(countQuery);
        const count = parseInt(countResult.rows[0].count, 10) || 0;

        tableStats.push({
          table_name: tableName,
          has_records: count > 0,
          record_count: count
        });
      } catch (error) {
        console.error(`Error counting records in table ${tableName}:`, error.message);

        // Handle the error by setting count to 0
        tableStats.push({
          table_name: tableName,
          has_records: false,
          record_count: 0
        });
      }
    }

    // **New Code Starts Here**

    // 1. Get the number of records in "stock_data" where "high_priority" is true
    const highPriorityQuery = `
      SELECT COUNT(*) AS high_priority_count
      FROM stock_data
      WHERE high_priority = true
    `;
    const highPriorityResult = await pool.query(highPriorityQuery);
    const highPriorityCount = parseInt(highPriorityResult.rows[0].high_priority_count, 10);

    // 2. Get the number of unique "stock_id" records from "min20_massive_stock_history"
    const uniqueStockIdsQuery = `
      SELECT COUNT(DISTINCT stock_id) AS unique_stock_ids
      FROM min20_massive_stock_history
    `;
    const uniqueStockIdsResult = await pool.query(uniqueStockIdsQuery);
    const uniqueStockIdsCount = parseInt(uniqueStockIdsResult.rows[0].unique_stock_ids, 10);

    // 3. Calculate the percentage
    let percentageProcessed = 0;
    if (highPriorityCount > 0) {
      percentageProcessed = (uniqueStockIdsCount / highPriorityCount) * 100;
      percentageProcessed = Math.round(percentageProcessed * 100) / 100; // Round to 2 decimal places
    }

    // **New Code Ends Here**

    // Phase 4.3: Render the template with pagination metadata
    res.render('pages/jobs-monitor', {
      totalStocks,
      stocksWithHistoryCount,
      stocks,
      stocksPagination, // Phase 4.3: Pass pagination metadata to view
      tableStats,
      highPriorityCount,
      uniqueStockIdsCount,
      percentageProcessed,
      moment // Pass moment to the template if needed
    });
  } catch (err) {
    // Phase 4.4: Handle query timeout errors specifically
    if (err.name === 'QueryTimeoutError' || err.code === 'ETIMEDOUT' || (err.message && err.message.includes('timeout'))) {
      console.error('Query timeout error:', err.message);
      res.status(504).send(`Query timeout: The request took longer than ${QUERY_TIMEOUT_MS / 1000} seconds to complete. Please try again or reduce the query scope.`);
      return;
    }
    console.error('Error executing query', err);
    res.status(500).send('Error fetching data from database');
  }
});

// Stock Page x 16-digit ID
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

module.exports = router;

function numberWithCommas(x) {
  return x.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function getTradingDays(startDate, endDate) {
  let count = 0;
  const curDate = new Date(startDate);
  while (curDate <= endDate) {
    const dayOfWeek = curDate.getDay();
    if (dayOfWeek !== 0 && dayOfWeek !== 6) count++; // Count only weekdays (Mon-Fri)
    curDate.setDate(curDate.getDate() + 1);
  }
  return count;
}

// Live Current Price Request
router.get('/api/stock/:ticker/price', async (req, res) => {
  const ticker = req.params.ticker;
  const massiveApiKey = process.env.MASSIVE_API_KEY;

  const massiveApiUrl = `https://api.polygon.io/v2/snapshot/locale/us/markets/stocks/tickers/${ticker}?apiKey=${massiveApiKey}`;

  console.log(`Fetching current price for ticker: ${ticker}`);

  try {
    const response = await axios.get(massiveApiUrl);
    console.log('Massive API response status:', response.status);
    console.log('Massive API response data:', response.data);

    if (response.status === 403) {
      console.error('Forbidden access: Please check your API plan and permissions.');
      return res.status(403).json({ error: 'Forbidden access: Please check your API plan and permissions.' });
    }

    const currentPrice = response.data.ticker.min.c; // Using the close price of the most recent minute
    const timestamp = response.data.ticker.min.t; // Timestamp of the most recent minute
    console.log('Current price:', currentPrice);
    console.log('Timestamp:', timestamp);

    res.json({ currentPrice, timestamp });
  } catch (error) {
    console.error('Error fetching current price from Massive API', error);
    res.status(500).json({ error: 'Error fetching current price from Massive API' });
  }
});

// Admin Page
router.get('/admin', async (req, res) => {
  try {
    // Query to fetch data from option_cycle_dates
    const optionCycleDatesQuery = `
      SELECT * 
      FROM option_cycle_dates
      ORDER BY year DESC, month DESC
    `;

    // Execute the query
    const optionCycleDatesResult = await pool.query(optionCycleDatesQuery);
    const optionCycleDates = optionCycleDatesResult.rows;

    // Render the admin page with the fetched data
    res.render('pages/admin', {
      optionCycleDates: optionCycleDates,
      moment: moment // Pass moment to the template
    });
  } catch (err) {
    console.error('Error executing queries:', err.message, err.stack);
    res.status(500).send('Error fetching data from database');
  }
});

// Route to render the database management page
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
    res.status(500).send('Error fetching table list');
  }
});

// Dynamic route to display all records from a table
router.get('/database/:tableName', async (req, res) => {
  const { tableName } = req.params;
  try {
    // Get all records from the specified table (limit to 1000 for safety)
    const recordsResult = await pool.query(`SELECT * FROM "${tableName}" LIMIT 1000`);
    const records = recordsResult.rows;
    // Get column names
    const columns = recordsResult.fields.map(field => field.name);
    res.render('pages/database-table', { tableName, columns, records });
  } catch (err) {
    console.error(`Error fetching records for table ${tableName}:`, err);
    res.status(500).send(`Error fetching records for table ${tableName}`);
  }
});

// Route to generate database backup
router.get('/generate-database-backup', (req, res) => {
  const backupFileName = `backup_${Date.now()}.sql`;
  const backupFilePath = path.join(backupDirectory, backupFileName);

  const dumpCommand = `pg_dump -U ${process.env.DB_USER} -h ${process.env.DB_HOST} -d ${process.env.DB_NAME} -F c -b -v -f ${backupFilePath}`;

  exec(dumpCommand, { env: { ...process.env, PGPASSWORD: process.env.DB_PASSWORD } }, (error, stdout, stderr) => {
    if (error) {
      console.error(`Error generating backup: ${stderr}`);
      res.status(500).json({ error: 'Error generating backup' });
    } else {
      console.log(`Backup generated: ${stdout}`);
      res.json({ downloadLink: `/backups/${backupFileName}` });
    }
  });
});

// Route to render the strats dashboard with database tables
router.get('/strats-dashboard', async (req, res) => {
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

    res.render('pages/strats-dashboard', { tables: tableData });
  } catch (err) {
    console.error('Error fetching table list for strats-dashboard:', err);
    res.status(500).send('Error fetching table list for strats-dashboard');
  }
});

module.exports = router;