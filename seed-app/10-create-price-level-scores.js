require('dotenv').config(); // Ensure environment variables are loaded
const { Pool } = require('pg');
const { v4: uuidv4 } = require('uuid');  // For generating UUIDs
const moment = require('moment');

// Initialize PostgreSQL pool connection
const pool = require('../config/dbConfig');

// Fetch high-priority stock IDs from the stock_data table
const getHighPriorityStockIds = async () => {
  try {
    const query = `
      SELECT id AS stock_id
      FROM stock_data
      WHERE high_priority = true
    `;
    const result = await pool.query(query);
    return result.rows.map(record => record.stock_id);
  } catch (error) {
    console.error('Error fetching high-priority stock IDs:', error);
    return [];
  }
};

// Function to generate price buckets dynamically
const generatePriceBuckets = (minPrice, maxPrice, bucketSize = 0.5) => {
  const buckets = [];
  let bucketStart = Math.floor(minPrice / bucketSize) * bucketSize;
  let bucketEnd = bucketStart + bucketSize;
  let bucketNumber = 1;

  while (bucketStart < maxPrice) {
    buckets.push({
      bucketId: uuidv4(), // Generate a new UUID for each bucket
      bucketNumber: bucketNumber++,
      bucketStart: bucketStart,
      bucketEnd: bucketEnd,
      totalVolume: 0, // You can set this dynamically if volume data is available
      vwap: null,
      calculatedPrice: null,
      bucketDate: moment().format('YYYY-MM-DD'),
      createdAt: new Date(),
    });
    bucketStart = bucketEnd;
    bucketEnd += bucketSize;
  }
  return buckets;
};

// Insert new price buckets into the stock_price_buckets table
const insertPriceBuckets = async (stockId, buckets) => {
  const query = `
    INSERT INTO stock_price_buckets 
    (
      id, 
      stock_id, 
      bucket_number, 
      bucket_start, 
      bucket_end, 
      total_volume, 
      vwap, 
      calculated_price, 
      bucket_date, 
      created_at
    ) 
    VALUES 
    %L
  `;

  try {
    // Prepare the values for bulk insertion
    const values = buckets.map(bucket => [
      bucket.bucketId,      // id (new UUID for each bucket)
      stockId,              // stock_id
      bucket.bucketNumber,   // bucket_number
      bucket.bucketStart,    // bucket_start
      bucket.bucketEnd,      // bucket_end
      bucket.totalVolume,    // total_volume
      bucket.vwap,           // vwap (null since not calculated yet)
      bucket.calculatedPrice, // calculated_price (null since not calculated yet)
      bucket.bucketDate,     // bucket_date
      bucket.createdAt       // created_at (current timestamp)
    ]);

    // Use pg-format for safe bulk insertion
    const format = require('pg-format');
    const formattedQuery = format(query, values);

    await pool.query(formattedQuery);

    console.log(`Inserted price buckets into stock_price_buckets for stock_id ${stockId}.`);
  } catch (error) {
    console.error('Error inserting into stock_price_buckets:', error);
    throw error;
  }
};

// Function to check if price level scores already exist for a stock_id
const checkExistingPriceLevelScores = async (stockId) => {
  try {
    const query = `
      SELECT 1
      FROM stock_price_level_scores
      WHERE stock_id = $1
      LIMIT 1
    `;
    const result = await pool.query(query, [stockId]);
    return result.rows.length > 0;
  } catch (error) {
    console.error('Error checking existing price level scores:', error);
    return false;
  }
};

// Insert empty records into the stock_price_level_scores table
const insertEmptyPriceLevelScores = async (stockId, buckets) => {
  const query = `
    INSERT INTO stock_price_level_scores 
    (
      price_level_id, 
      stock_id, 
      price_bucket_id, 
      price_peak, 
      price_trough, 
      created_at
    ) 
    VALUES 
    %L
  `;

  try {
    // Prepare the values for bulk insertion
    const values = buckets.map(bucket => [
      uuidv4(),               // price_level_id (new UUID for each record)
      stockId,                // stock_id
      bucket.bucketId,        // price_bucket_id (from newly created buckets)
      null,                   // price_peak (null since no calculations yet)
      null,                   // price_trough (null since no calculations yet)
      new Date()              // created_at (current timestamp)
    ]);

    // Use pg-format for safe bulk insertion
    const format = require('pg-format');
    const formattedQuery = format(query, values);

    await pool.query(formattedQuery);

    console.log(`Inserted empty records into stock_price_level_scores for stock_id ${stockId}.`);
  } catch (error) {
    console.error('Error inserting into stock_price_level_scores:', error);
  }
};

// Main function to process high-priority stocks
const processHighPriorityStocks = async () => {
  const stockIds = await getHighPriorityStockIds();

  if (stockIds.length === 0) {
    console.log('No high-priority stocks found.');
    return;
  }

  for (const stockId of stockIds) {
    try {
      // Check if price level scores already exist for this stock_id
      const exists = await checkExistingPriceLevelScores(stockId);
      if (exists) {
        console.log(`Price level scores already exist for stock_id ${stockId}. Skipping.`);
        continue;
      }

      console.log(`Processing stock_id ${stockId}...`);

      // Determine price range dynamically (replace with your own logic)
      const minPrice = 100; // Example min price, replace with actual data
      const maxPrice = 200; // Example max price, replace with actual data

      // Generate price buckets dynamically
      const priceBuckets = generatePriceBuckets(minPrice, maxPrice);

      if (priceBuckets.length === 0) {
        console.log(`No price buckets found for stock_id ${stockId}. Skipping.`);
        continue;
      }

      // Insert new price buckets into the stock_price_buckets table
      await insertPriceBuckets(stockId, priceBuckets);

      // Insert empty records into the stock_price_level_scores table
      await insertEmptyPriceLevelScores(stockId, priceBuckets);

    } catch (error) {
      console.error(`Error processing stock_id ${stockId}:`, error);
    }
  }

  console.log('Processing of high-priority stocks completed.');

  // Close the database pool
  await pool.end();
};

// Execute the script
processHighPriorityStocks();