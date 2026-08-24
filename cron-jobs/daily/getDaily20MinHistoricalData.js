require('dotenv').config();
const axios = require('axios');
const { Pool } = require('pg');
const uuid = require('uuid');
const moment = require('moment-timezone');
const pool = require('../../config/dbConfig');
const logCronJob = require('../storeCronJobLogs');

const MASSIVE_API_KEY = process.env.MASSIVE_API_KEY;
const REQUEST_DELAY = 1000; // Increase delay to 1 second
const MAX_FAILURES = 20; // Maximum number of failures before the script stops
let failureCount = 0; // Initialize failure counter

// Function to fetch 20-minute aggregates from the Massive API
const fetchTwentyMinuteAggregates = async (ticker, startDate, endDate) => {
  const url = `https://api.polygon.io/v2/aggs/ticker/${ticker}/range/20/minute/${startDate}/${endDate}?adjusted=true&sort=asc&limit=50000&apiKey=${MASSIVE_API_KEY}`;
  try {
    console.log(`Requesting 20-minute data from Massive API for ${ticker} from ${startDate} to ${endDate}`);
    const response = await axios.get(url);
    if (response.data.status === 'OK' && response.data.resultsCount === 0) {
      console.log(`No data available for ${ticker} in the specified date range.`);
      return [];
    }
    if (response.data.results && response.data.results.length > 0) {
      console.log(`Received data for ${ticker}: ${response.data.results.length} 20-minute records`);
      return response.data.results;
    } else {
      console.error(`Unexpected API response format for ${ticker}:`, response.data);
      return [];
    }
  } catch (error) {
    console.error(`Error fetching data from Massive API for ${ticker}:`, error.message);
    return [];
  }
};

// Function to get all unique stock IDs and tickers with existing data in min20_massive_stock_history
const getStocksWithExistingData = async (pool) => {
  try {
    const query = `
      SELECT DISTINCT stock_id::uuid, stock_data.ticker 
      FROM min20_massive_stock_history 
      JOIN stock_data ON stock_data.id::uuid = min20_massive_stock_history.stock_id::uuid 
      ORDER BY stock_data.ticker
    `;
    const { rows } = await pool.query(query);
    return rows.length > 0 ? rows : null;
  } catch (error) {
    console.error('Error fetching stock ID and ticker from existing data:', error);
    throw new Error('Failed to fetch stock ID and ticker from the database.');
  }
};

// Function to get the last recorded date for a stock in min20_massive_stock_history
const getLastRecordedDate = async (pool, stockId) => {
  try {
    const query = `
      SELECT MAX(trade_date) AS last_date 
      FROM min20_massive_stock_history 
      WHERE stock_id = $1::uuid
    `;
    const { rows } = await pool.query(query, [stockId]);
    // Phase 1: Use EST timezone for date parsing and calculation
    return rows[0]?.last_date ? moment.tz(rows[0].last_date, 'America/New_York').add(1, 'days').format('YYYY-MM-DD') : null;
  } catch (error) {
    console.error(`Error fetching last recorded date for stock ID ${stockId}:`, error);
    throw new Error('Failed to fetch the last recorded date.');
  }
};

// Function to insert Massive stock history into the database
const insertMassiveStockHistory = async (pool, stockId, ticker, data) => {
  const insertQuery = `
    INSERT INTO min20_massive_stock_history 
    (id, stock_id, trade_date, price_bucket, volume, ticker, vw, open, close, high, low, timestamp, num_trades, formatted_timestamp, trading_hours, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, CURRENT_TIMESTAMP)
  `;

  for (const record of data) {
    const tradeDate = moment(record.t).tz('America/New_York').format('YYYY-MM-DD');
    const formattedTimestamp = moment(record.t).tz('America/New_York').format('MM/DD/YYYY HH:mm:ss');

    let tradingHours = 'after-hours';
    const hour = moment(record.t).tz('America/New_York').hour();
    const minute = moment(record.t).tz('America/New_York').minute();
    if ((hour >= 4 && hour < 9) || (hour === 9 && minute < 30)) {
      tradingHours = 'pre-market';
    } else if ((hour > 9 || (hour === 9 && minute >= 30)) && hour < 16) {
      tradingHours = 'regular-market';
    }

    const values = [
      uuid.v4(),
      stockId,
      tradeDate,
      Math.round(record.vw * 100) / 100,
      record.v,
      ticker,
      record.vw,
      record.o,
      record.c,
      record.h,
      record.l,
      record.t,
      record.n,
      formattedTimestamp,
      tradingHours
    ];

    try {
      await pool.query(insertQuery, values);
      console.log(`Inserted record for ${ticker} on ${tradeDate}: Price ${record.vw}, Volume ${record.v}`);
    } catch (error) {
      console.error(`Error inserting data for ${ticker} on ${tradeDate}:`, error.message);
      failureCount++;
      if (failureCount >= MAX_FAILURES) {
        console.error('Maximum number of failures reached. Stopping the script.');
        await logCronJob('Failure', `Exceeded maximum failures of ${MAX_FAILURES}.`, 'getDaily20MinHistoricalData.js');
        throw new Error('Exceeded maximum number of failures');
      }
    }
  }
};

// Function to mark a stock as processed in stock_data
const markAsProcessed = async (pool, stockId, lastDate) => {
  try {
    const updateQuery = `
      UPDATE stock_data 
      SET min20_processed = true, min20_last_date = $2 
      WHERE id = $1::uuid
    `;
    await pool.query(updateQuery, [stockId, lastDate]);
    console.log(`Marked stock ID ${stockId} as processed`);
  } catch (error) {
    console.error(`Error marking stock ID ${stockId} as processed:`, error);
  }
};

// Function to introduce delay between API calls
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const main = async () => {
  const startTime = moment();
  try {
    const stocks = await getStocksWithExistingData(pool);
    if (stocks) {
      for (const stock of stocks) {
        const { stock_id: stockId, ticker } = stock;

        const lastRecordedDate = await getLastRecordedDate(pool, stockId);
        if (!lastRecordedDate) {
          console.log(`No existing data found for ${ticker} (${stockId}), skipping...`);
          continue;
        }

        // Phase 3: Use EST timezone for date calculations
        const endDate = moment.tz('America/New_York').subtract(1, 'days').format('YYYY-MM-DD'); // End date is yesterday
        console.log(`Fetching data for ${ticker} (${stockId}) from ${lastRecordedDate} to ${endDate}`);
        const stockData = await fetchTwentyMinuteAggregates(ticker, lastRecordedDate, endDate);
        if (stockData && stockData.length > 0) {
          console.log(`Processing ${stockData.length} records for ${ticker}`);
          await insertMassiveStockHistory(pool, stockId, ticker, stockData);
          const lastDate = moment(stockData[stockData.length - 1].t).tz('America/New_York').format('YYYY-MM-DD');
          await markAsProcessed(pool, stockId, lastDate); // Mark as processed after successful insertion
        } else {
          console.log(`No stock data found in the API response for ${ticker}`);
        }

        console.log(`Waiting for ${REQUEST_DELAY}ms before the next request...`);
        await delay(REQUEST_DELAY);
      }
    } else {
      console.log('No stock data found in the database');
    }

    const duration = moment().diff(startTime, 'seconds');
    await logCronJob('Success', 'Data processed successfully', 'getDaily20MinHistoricalData.js', `${duration} seconds`);
  } catch (error) {
    const duration = moment().diff(startTime, 'seconds');
    console.error('Error in main process:', error);
    await logCronJob('Failure', error.message, 'getDaily20MinHistoricalData.js', `${duration} seconds`);
  } finally {
    await pool.end();
    console.log('Database connection closed.');
  }
};

// Export the main function for module use
module.exports = { main };

// For standalone execution
if (require.main === module) {
  main().catch(console.error);
}