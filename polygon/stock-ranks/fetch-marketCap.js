const axios = require('axios');
const path = require('path');
const pool = require('../../config/dbConfig'); // Updated to use '../../'
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const MASSIVE_API_KEY = process.env.MASSIVE_API_KEY;
const TICKER_DETAILS_API_URL = 'https://api.polygon.io/v3/reference/tickers';

const updateMarketCapInDatabase = async (ticker, marketCap, currency) => {
  try {
    const query = `
      UPDATE stock_data
      SET market_cap = $1, market_cap_currency = $2
      WHERE ticker = $3
    `;
    await pool.query(query, [marketCap, currency, ticker]);
    console.log(`Updated market cap for ${ticker}: ${marketCap} ${currency}`);
  } catch (error) {
    console.error(`Error updating market cap for ticker ${ticker}:`, error);
  }
};

const fetchMarketCapForTicker = async (ticker) => {
  try {
    const response = await axios.get(`${TICKER_DETAILS_API_URL}/${ticker}`, {
      params: {
        apiKey: MASSIVE_API_KEY,
      },
    });

    let marketCap = response.data.results.market_cap;
    const locale = response.data.results.locale;

    // Format the market cap with commas
    const formattedMarketCap = marketCap.toLocaleString();
    
    // Determine the currency
    const currency = (locale === 'us') ? 'USD' : null;

    // Update the database
    await updateMarketCapInDatabase(ticker, formattedMarketCap, currency);
  } catch (error) {
    console.error(`Error fetching market cap for ticker ${ticker}:`, error);
  }
};

const main = async () => {
  try {
    // Query tickers with an empty market_cap
    const result = await pool.query("SELECT ticker FROM stock_data WHERE market_cap IS NULL");

    if (result.rows.length === 0) {
      console.log("No tickers with empty market_cap found.");
      return;
    }

    for (const row of result.rows) {
      const ticker = row.ticker;
      console.log(`Processing ticker: ${ticker}`);
      
      // Fetch and store market cap for each ticker
      await fetchMarketCapForTicker(ticker);
    }

    console.log("Market cap update process completed.");
  } catch (error) {
    console.error("Error processing tickers:", error);
  }
};

main();