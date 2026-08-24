require('dotenv').config();
const { Pool } = require('pg');
const pool = require('../config/dbConfig');

const updateMin20Processed = async (pool) => {
  const updateQuery = `
    UPDATE stock_data
    SET min20_processed = false
  `;

  try {
    await pool.query(updateQuery);
    console.log('Updated all rows in stock_data, set min20_processed to false');
  } catch (error) {
    console.error('Error updating min20_processed:', error.message);
  } finally {
    await pool.end();
    console.log('Database connection closed.');
  }
};

const main = async () => {
  try {
    await updateMin20Processed(pool);
  } catch (error) {
    console.error('Error:', error);
  }
};

main();