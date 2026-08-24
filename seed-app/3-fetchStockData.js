// Load environment variables first (before requiring dbConfig)
// Use explicit path to ensure .env is loaded from project root
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const axios = require('axios');
const pool = require('../config/dbConfig');
const { v4: uuidv4 } = require('uuid'); // Import the uuid package

const MASSIVE_API_KEY = process.env.MASSIVE_API_KEY;
const REQUEST_DELAY = 500; // Half-second delay between requests
const STOCK_LIMIT = 1000; // Number of stocks per page (Polygon API limit)

// Function to generate a valid UUID
function generateID() {
  return uuidv4(); // Generate a valid UUID
}

const fetchAndInsertStockTickers = async (url) => {
  console.log(`Fetching URL: ${url}`);

  try {
    const response = await axios.get(url);
    const tickers = response.data.results;
    const nextUrl = response.data.next_url;

    if (!tickers || tickers.length === 0) {
      console.log('No more tickers found.');
      return null;
    }

    // Check for existing tickers and add new ones
    for (const ticker of tickers) {
      const exists = await pool.query('SELECT 1 FROM stock_data WHERE ticker = $1 LIMIT 1', [ticker.ticker]);
      if (exists.rows.length === 0) {
        const id = generateID();
        const query = `
          INSERT INTO stock_data (
            id, ticker, name, market, locale, primary_exchange, type, active,
            currency_name, central_index_key, composite_figi, share_class_figi,
            last_updated_utc, backfill_processed, daily_processed, create_date
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, CURRENT_TIMESTAMP)
        `;
        const values = [
          id, ticker.ticker, ticker.name, ticker.market, ticker.locale, ticker.primary_exchange,
          ticker.type, ticker.active, ticker.currency_name, ticker.cik, ticker.composite_figi,
          ticker.share_class_figi, ticker.last_updated_utc, false, false
        ];

        try {
          await pool.query(query, values);
          console.log(`Inserted data for ticker: ${ticker.ticker}`);
        } catch (error) {
          console.error(`Error inserting data for ticker ${ticker.ticker}:`, error);
        }
      } else {
        console.log(`Ticker ${ticker.ticker} already exists in the database. Skipping...`);
      }
    }

    console.log(`Fetched ${tickers.length} tickers`);
    return nextUrl ? `${nextUrl}&apiKey=${MASSIVE_API_KEY}` : null;
  } catch (error) {
    console.error('Error fetching data from Massive API:', error);
    return null;
  }
};

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const main = async () => {
  let url = `https://api.polygon.io/v3/reference/tickers?market=stocks&locale=us&active=true&limit=${STOCK_LIMIT}&apiKey=${MASSIVE_API_KEY}`;

  while (url) {
    url = await fetchAndInsertStockTickers(url);
    await delay(REQUEST_DELAY);
  }

  console.log('Stock ticker fetching and inserting completed.');
};

main();