const axios = require('axios');
const path = require('path');
const pool = require('../config/dbConfig');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const MASSIVE_API_KEY = process.env.MASSIVE_API_KEY;
const REQUEST_DELAY = 500; // Half-second delay between requests

// Function to fetch Market Cap and Index Membership from the Massive API
const fetchTickerDetails = async (ticker) => {
    const apiUrl = `https://api.polygon.io/v3/reference/tickers/${ticker}?apiKey=${MASSIVE_API_KEY}`;
  
    try {
        const response = await axios.get(apiUrl);
        const data = response.data.results;
        return {
            market_cap: data.market_cap,
            index: data.index, // Replace this with actual data if Polygon provides it or from another source
        };
    } catch (error) {
        console.error(`Error fetching detailed data for ticker ${ticker}:`, error.response ? error.response.data : error.message);
        return null;
    }
};

// Function to query the stock_data table and get all tickers
const getAllTickersFromDB = async () => {
    try {
        const result = await pool.query('SELECT ticker FROM stock_data');
        return result.rows.map(row => row.ticker);
    } catch (error) {
        console.error('Error fetching tickers from the database:', error);
        return [];
    }
};

// Main function to loop through tickers and fetch details
const main = async () => {
    const tickers = await getAllTickersFromDB();
    if (tickers.length === 0) {
        console.log('No tickers found in the database.');
        return;
    }

    for (const ticker of tickers) {
        const details = await fetchTickerDetails(ticker);
        if (details) {
            console.log(`Ticker: ${ticker}, Market Cap: $${(details.market_cap / 1e9).toFixed(2)} Billion, Index: ${details.index}`);
        }
        await new Promise(resolve => setTimeout(resolve, REQUEST_DELAY));
    }

    console.log('Completed fetching market cap and index data.');
};

main();