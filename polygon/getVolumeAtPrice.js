require('dotenv').config();
const axios = require('axios');
const { Pool } = require('pg');
const uuid = require('uuid');

const MASSIVE_API_KEY = process.env.MASSIVE_API_KEY;
const START_DATE = '2024-01-01'; // YYYY-MM-DD
const END_DATE = '2024-06-27'; // YYYY-MM-DD
const REQUEST_DELAY = 500; // Half-second delay between requests

const fetchMinuteAggregates = async (ticker, startDate, endDate) => {
  const url = `https://api.polygon.io/v2/aggs/ticker/${ticker}/range/1/minute/${startDate}/${endDate}?adjusted=true&sort=asc&limit=50000&apiKey=${MASSIVE_API_KEY}`;
  try {
    console.log(`Requesting data from Massive API for ${ticker} from ${startDate} to ${endDate}`);
    const response = await axios.get(url);
    console.log(`Received data for ${ticker}: ${response.data.results.length} minute-by-minute records`);
    return response.data.results;
  } catch (error) {
    console.error(`Error fetching data from Massive API for ${ticker}:`, error.message);
    return null;
  }
};

const insertPolygonStockHistory = async (pool, stockId, ticker, data) => {
  const query = `
    INSERT INTO polygon_stock_history 
    (id, stock_id, trade_date, price_bucket, volume, ticker, vw, open, close, high, low, timestamp, num_trades, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, CURRENT_TIMESTAMP)
  `;

  for (const record of data) {
    const tradeDate = new Date(record.t).toISOString().split('T')[0];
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
      record.n
    ];

    try {
      await pool.query(query, values);
      console.log(`Inserted record for ${ticker} on ${tradeDate}: Price ${record.vw}, Volume ${record.v}`);
    } catch (error) {
      console.error(`Error inserting data for ${ticker} on ${tradeDate}:`, error.message);
    }
  }
};

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const getAvailableStocks = async (pool) => {
  const query = `
    SELECT id, ticker FROM stock_data
    WHERE id NOT IN (
      SELECT DISTINCT stock_id FROM polygon_stock_history
    )
    LIMIT 5
  `;
  try {
    const { rows } = await pool.query(query);
    return rows;
  } catch (error) {
    console.error('Error fetching available stocks:', error.message);
    return [];
  }
};

const main = async () => {
  const pool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: process.env.DB_PORT,
  });

  try {
    const stocks = await getAvailableStocks(pool);
    if (stocks.length === 0) {
      console.log('No available stocks to process.');
      return;
    }

    for (const stock of stocks) {
      const { id: stockId, ticker } = stock;
      console.log(`Starting data fetch and insert process for ${ticker}`);

      const minuteAggregates = await fetchMinuteAggregates(ticker, START_DATE, END_DATE);
      if (minuteAggregates && minuteAggregates.length > 0) {
        console.log(`Processing ${minuteAggregates.length} records for ${ticker}`);
        await insertPolygonStockHistory(pool, stockId, ticker, minuteAggregates);
        console.log(`Completed data insert for ${ticker}`);
      } else {
        console.log(`No data found for ${ticker}`);
      }

      console.log(`Waiting for ${REQUEST_DELAY}ms before the next request...`);
      await delay(REQUEST_DELAY);
    }
  } catch (error) {
    console.error('Error:', error.message);
  } finally {
    await pool.end();
    console.log('Database connection closed.');
  }
};

main();