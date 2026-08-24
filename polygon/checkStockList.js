require('dotenv').config();
const { Pool } = require('pg');
const path = require('path');

// Database configuration
const pool = new Pool({
  user: process.env.DB_USER,
  host: process.env.DB_HOST,
  database: process.env.DB_NAME,
  password: process.env.DB_PASSWORD,
  port: process.env.DB_PORT,
});

const queryStockDataCount = async () => {
  try {
    // Query to get the total count of rows and the final stock ticker
    const query = `
      SELECT COUNT(*) as total_count, MAX(ticker) as final_ticker
      FROM stock_data
    `;
    const result = await pool.query(query);

    const totalCount = result.rows[0].total_count;
    const finalTicker = result.rows[0].final_ticker;

    console.log(`Total number of rows: ${totalCount}`);
    console.log(`Final stock ticker: ${finalTicker}`);
  } catch (error) {
    console.error('Error fetching data:', error);
  } finally {
    pool.end();
  }
};

// Execute the function
queryStockDataCount();