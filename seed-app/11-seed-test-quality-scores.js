require('dotenv').config();
const { Pool } = require('pg');
const { v4: uuidv4 } = require('uuid');

const pool = require('../config/dbConfig');  // Updated to use the correct config path

// Function to fetch stock IDs from the stock_data table where high_priority is true
const getHighPriorityStockIds = async () => {
  const query = `
    SELECT id
    FROM stock_data
    WHERE high_priority = true
  `;
  try {
    const { rows } = await pool.query(query);
    return rows.map(row => row.id);
  } catch (error) {
    console.error('Error fetching high-priority stock IDs:', error);
    return [];
  }
};

// Function to generate a random quality score between 0.10 and 1.00
const generateRandomQualityScore = () => {
  return (Math.random() * 0.9 + 0.1).toFixed(2);
};

// Function to insert quality score into stock_quality_scores table
const insertQualityScore = async (stockId, qualityScore) => {
  const query = `
    INSERT INTO stock_quality_scores (id, stock_id, quality_score, date_created)
    VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
  `;
  const values = [uuidv4(), stockId, qualityScore];
  try {
    await pool.query(query, values);
    console.log(`Inserted quality score for stock ID ${stockId}: ${qualityScore}`);
  } catch (error) {
    console.error(`Error inserting quality score for stock ID ${stockId}:`, error);
  }
};

// Main function
const main = async () => {
  try {
    const stockIds = await getHighPriorityStockIds();

    if (stockIds.length === 0) {
      console.log('No high-priority stock IDs found.');
      return;
    }

    for (const stockId of stockIds) {
      const qualityScore = generateRandomQualityScore();
      console.log(`Stock ID: ${stockId}, Quality Score: ${qualityScore}`);
      await insertQualityScore(stockId, qualityScore);
    }

    await pool.end();
  } catch (err) {
    console.error('Error executing query', err.stack);
  }
};

main();