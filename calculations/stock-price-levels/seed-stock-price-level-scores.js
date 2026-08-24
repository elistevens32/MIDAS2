const { v4: uuidv4 } = require('uuid'); // To generate UUID
const pool = require('../../config/dbConfig'); // Use your dbConfig for the pool

(async () => {
  try {
    // Step 1: Pull distinct stock_id from stock_price_buckets
    const stockPriceBucketsQuery = `
      SELECT DISTINCT stock_id 
      FROM stock_price_buckets 
      WHERE stock_id IS NOT NULL
    `;
    const stockPriceBucketsResult = await pool.query(stockPriceBucketsQuery);
    const stockPriceBucketStocks = stockPriceBucketsResult.rows;

    if (stockPriceBucketStocks.length === 0) {
      console.log('No stocks found in stock_price_buckets.');
      return;
    }

    // Step 2: Cycle through each stock_id and create new records in stock_price_level_scores
    for (const stock of stockPriceBucketStocks) {
      const stockId = stock.stock_id;

      // Step 3: Fetch stock_price_buckets records for the given stock_id
      const priceBucketsQuery = `
        SELECT *
        FROM stock_price_buckets
        WHERE stock_id = $1
      `;
      const priceBucketsResult = await pool.query(priceBucketsQuery, [stockId]);
      const priceBuckets = priceBucketsResult.rows;

      if (priceBuckets.length === 0) {
        console.log(`No price buckets found for stock ID: ${stockId}`);
        continue; // Skip to next stock if no price buckets found
      }

      // Step 4: Cycle through stock_price_buckets and create stock_price_level_scores records
      for (const bucket of priceBuckets) {
        // Use bucket.id for price_bucket_id
        const priceBucketId = bucket.id;

        const priceLevelId = uuidv4(); // Generate UUID for price_level_id

        console.log(`Processing stock ID: ${stockId}, price bucket ID: ${priceBucketId}`);

        const newPriceLevelScoreQuery = `
          INSERT INTO stock_price_level_scores (
            price_level_id, stock_id, price_bucket_id, price_range, high_price, low_price, created_at
          )
          VALUES (
            $1, $2, $3, $4, $5, $6, NOW()
          )
        `;
        
        // Step 5: Map the bucket data into stock_price_level_scores fields
        await pool.query(newPriceLevelScoreQuery, [
          priceLevelId, // price_level_id
          stockId, // stock_id
          priceBucketId, // price_bucket_id from bucket.id
          `${bucket.bucket_start}-${bucket.bucket_end}`, // price_range combining bucket_start and bucket_end
          null, // Skip high_price
          null, // Skip low_price
        ]);

        console.log(`Created new price level score for stock ID: ${stockId} and price bucket ID: ${priceBucketId}`);
      }
    }

    console.log('Completed processing stocks from stock_price_buckets and creating price level scores.');
  } catch (error) {
    console.error('Error processing stock price level scores:', error);
  } finally {
    await pool.end(); // Close the database connection
  }
})();