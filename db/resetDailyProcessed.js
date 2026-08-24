require('dotenv').config();
const { Pool } = require('pg');
const pool = require('../config/dbConfig');

const updateDailyProcessed = async (pool) => {
  const updateQuery = `
    UPDATE stock_data
    SET daily_processed = false
  `;

  try {
    await pool.query(updateQuery);
    console.log('Updated all rows in stock_data, set daily_processed to false');
  } catch (error) {
    console.error('Error updating daily_processed:', error.message);
  } finally {
    await pool.end();
    console.log('Database connection closed.');
  }
};

const main = async () => {
  try {
    await updateDailyProcessed(pool);
  } catch (error) {
    console.error('Error:', error);
  }
};

main();