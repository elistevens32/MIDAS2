require('dotenv').config();
const { Pool } = require('pg');
const moment = require('moment-timezone');
const { v4: uuidv4 } = require('uuid');

// Use the correct dbConfig path
const pool = require('../../config/dbConfig');

// Function to get high-priority stock IDs from stock_data table
const getHighPriorityStockIds = async () => {
  const query = 'SELECT id FROM stock_data WHERE high_priority = $1';
  try {
    const { rows } = await pool.query(query, ['t']);
    return rows.map(row => row.id);
  } catch (error) {
    console.error('Error fetching high-priority stock IDs:', error);
    throw error;
  }
};

// Function to get stock history data by stock_id from min20_massive_stock_history table
const getStockHistory = async (stockId) => {
  const query = 'SELECT * FROM min20_massive_stock_history WHERE stock_id = $1';
  try {
    const { rows } = await pool.query(query, [stockId]);
    return rows;
  } catch (error) {
    console.error(`Error fetching stock history for stock ID ${stockId}:`, error);
    throw error;
  }
};

// Function to determine the price range dynamically
const determinePriceRange = (data) => {
  let minPrice = Infinity;
  let maxPrice = -Infinity;

  data.forEach(record => {
    const vw = parseFloat(record.vw);
    if (vw < minPrice) minPrice = vw;
    if (vw > maxPrice) maxPrice = vw;
  });

  return { minPrice, maxPrice };
};

// Function to fetch existing price_bucket_id from stock_price_buckets
const getPriceBucketId = async (stockId, bucketStart, bucketEnd) => {
  const query = `
    SELECT id FROM stock_price_buckets 
    WHERE stock_id = $1 
      AND bucket_start = $2 
      AND bucket_end = $3
  `;
  try {
    const { rows } = await pool.query(query, [stockId, bucketStart, bucketEnd]);
    return rows.length > 0 ? rows[0].id : null;
  } catch (error) {
    console.error(`Error fetching price_bucket_id for stock ID ${stockId}:`, error);
    throw error;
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
      bucketNumber: bucketNumber++,
      bucketStart: bucketStart,
      bucketEnd: bucketEnd,
    });
    bucketStart = bucketEnd;
    bucketEnd += bucketSize;
  }
  console.log(`Generated ${buckets.length} price buckets.`);
  return buckets;
};

// Function to calculate total trading volume within each price bucket range
const calculateVolumeAtPrice = (data, bucketStart, bucketEnd) => {
  let totalVolume = 0;

  data.forEach(record => {
    const vw = parseFloat(record.vw);
    if (vw >= bucketStart && vw < bucketEnd) {
      const volume = parseFloat(record.volume);
      totalVolume += volume;
    }
  });

  return totalVolume;
};

// Function to calculate the scores based on volume using logarithmic scaling
const calculateScores = (buckets) => {
  const nonZeroVolumes = buckets.map(bucket => bucket.totalVolume).filter(v => v > 0);

  if (nonZeroVolumes.length === 0) {
    return buckets.map(bucket => ({ ...bucket, score: '0.00' }));
  }

  const logVolumes = nonZeroVolumes.map(v => Math.log(v));
  const logMin = Math.min(...logVolumes);
  const logMax = Math.max(...logVolumes);

  const scoredBuckets = buckets.map(bucket => {
    let score = 0;
    if (bucket.totalVolume > 0) {
      const logVolume = Math.log(bucket.totalVolume);
      if (logMax === logMin) {
        score = 100;
      } else {
        score = ((logVolume - logMin) / (logMax - logMin)) * 99 + 1; // Scale between 1 and 100
      }
    }
    return { ...bucket, score: score.toFixed(2) };
  });

  return scoredBuckets;
};

// Function to delete existing scores for a given stock_id
const deleteExistingScores = async (stockId) => {
  const query = 'DELETE FROM stock_price_level_scores WHERE stock_id = $1';
  try {
    await pool.query(query, [stockId]);
    console.log(`Deleted existing records for stock ID ${stockId}`);
  } catch (error) {
    console.error(`Error deleting records for stock ID ${stockId}:`, error);
    throw error;
  }
};

// Function to insert new scores into stock_price_level_scores table
const insertScores = async (stockId, scoredBuckets) => {
  const query = `
    INSERT INTO stock_price_level_scores (
      price_level_id, stock_id, price_bucket_id, volume_score, created_at
    ) VALUES (
      $1, $2, $3, $4, $5
    )
  `;
  const timestamp = moment().format('YYYY-MM-DD HH:mm:ss');

  try {
    for (const bucket of scoredBuckets) {
      const priceBucketId = await getPriceBucketId(stockId, bucket.bucketStart, bucket.bucketEnd); // Lookup price_bucket_id

      if (!priceBucketId) {
        console.error(`No matching price_bucket_id found for stock ID ${stockId} and bucket range ${bucket.bucketStart} - ${bucket.bucketEnd}`);
        continue; // Skip if no matching price_bucket_id is found
      }

      const priceLevelId = uuidv4(); // Generate a unique UUID for each record
      await pool.query(query, [
        priceLevelId,
        stockId,
        priceBucketId, // Use existing price_bucket_id
        bucket.score,
        timestamp
      ]);

      // Console.log the values being inserted
      console.log(`Inserting record: 
        price_level_id = ${priceLevelId}, 
        stock_id = ${stockId}, 
        price_bucket_id = ${priceBucketId}, 
        volume_score = ${bucket.score}, 
        created_at = ${timestamp}`);
    }
  } catch (error) {
    console.error(`Error inserting records for stock ID ${stockId}:`, error);
    throw error;
  }
};

// Main function
const main = async () => {
  try {
    const stockIds = await getHighPriorityStockIds();

    if (stockIds.length === 0) {
      console.log('No high-priority stocks found.');
      return;
    }

    for (const stockId of stockIds) {
      console.log(`Processing stock ID: ${stockId}`);

      const stockHistory = await getStockHistory(stockId);
      if (stockHistory.length === 0) {
        console.log(`No data found for stock ID ${stockId} in min20_massive_stock_history, moving to next.`);
        continue; // Skip to the next stock if no history is found
      }

      const { minPrice, maxPrice } = determinePriceRange(stockHistory);
      console.log(`Price Range for stock ID ${stockId}: ${minPrice.toFixed(2)} - ${maxPrice.toFixed(2)}`);

      // Generate price buckets dynamically
      const priceBuckets = generatePriceBuckets(minPrice, maxPrice, 0.5);

      // Process each bucket, calculate total volume
      console.log(`Calculating volumes for stock ID ${stockId}...`);
      const bucketsWithVolume = priceBuckets.map(bucket => {
        const { bucketStart, bucketEnd, bucketNumber } = bucket;
        const totalVolume = calculateVolumeAtPrice(stockHistory, bucketStart, bucketEnd);
        console.log(`Bucket ${bucketNumber}: Start = ${bucketStart}, End = ${bucketEnd}, Total Volume = ${totalVolume}`);
        return {
          ...bucket,
          totalVolume,
        };
      });

      // Calculate scores based on total volumes using logarithmic scaling
      console.log(`Calculating volume scores for stock ID ${stockId}...`);
      const scoredBuckets = calculateScores(bucketsWithVolume);
      scoredBuckets.forEach(bucket => {
        console.log(`Bucket ${bucket.bucketNumber}: Volume = ${bucket.totalVolume}, Score = ${bucket.score}`);
      });

      // Delete existing records in stock_price_level_scores
      await deleteExistingScores(stockId);

      // Insert new records with volume_score and log the values
      console.log(`Inserting volume scores into stock_price_level_scores for stock ID ${stockId}...`);
      await insertScores(stockId, scoredBuckets);

      console.log(`Completed processing for stock ID ${stockId}`);
    }

    await pool.end();
  } catch (error) {
    console.error('An error occurred:', error);
  }
};

main();