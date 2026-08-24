const { Pool } = require('pg');
const moment = require('moment');
const { v4: uuidv4 } = require('uuid'); // For generating UUIDs

// Initialize PostgreSQL pool connection
const pool = require('../../config/dbConfig');

// Fetch OHLC data from the daily_massive_stock_history table
const getOHLCData = async (stockId) => {
  try {
    const query = `
      SELECT 
        EXTRACT(EPOCH FROM trade_date) * 1000 AS timestamp,  -- Convert to milliseconds
        open, 
        high, 
        low, 
        close
      FROM daily_massive_stock_history
      WHERE stock_id = $1
      ORDER BY trade_date ASC
    `;
    const result = await pool.query(query, [stockId]);
    return result.rows.map((record) => ({
      timestamp: Number(record.timestamp), // Ensure the timestamp is a number
      open: parseFloat(record.open),
      high: parseFloat(record.high),
      low: parseFloat(record.low),
      close: parseFloat(record.close),
    }));
  } catch (error) {
    console.error('Error fetching OHLC data:', error);
    return [];
  }
};

// Fetch stock price buckets data
const getPriceBuckets = async (stockId) => {
  try {
    const query = `
      SELECT 
        id AS price_bucket_id,
        bucket_start, 
        bucket_end
      FROM stock_price_buckets
      WHERE stock_id = $1
    `;
    const result = await pool.query(query, [stockId]);
    return result.rows.map((record) => ({
      price_bucket_id: record.price_bucket_id,
      bucket_start: parseFloat(record.bucket_start),
      bucket_end: parseFloat(record.bucket_end),
    }));
  } catch (error) {
    console.error('Error fetching price buckets:', error);
    return [];
  }
};

// Function to calculate ATR (Average True Range)
const calculateATR = (ohlcData, period) => {
  let trs = []; // True Ranges
  for (let i = 1; i < ohlcData.length; i++) {
    const currentHigh = ohlcData[i].high;
    const currentLow = ohlcData[i].low;
    const previousClose = ohlcData[i - 1].close;

    const tr = Math.max(
      currentHigh - currentLow,
      Math.abs(currentHigh - previousClose),
      Math.abs(currentLow - previousClose)
    );
    trs.push(tr);
  }

  // Calculate ATR using Wilder's smoothing method
  let atrs = [];
  let sumTR = 0;
  for (let i = 0; i < trs.length; i++) {
    sumTR += trs[i];
    if (i === period - 1) {
      // First ATR value is simple average of TRs
      atrs.push(sumTR / period);
    } else if (i >= period) {
      // Subsequent ATR values
      const prevATR = atrs[atrs.length - 1];
      const atr = (prevATR * (period - 1) + trs[i]) / period;
      atrs.push(atr);
    }
  }

  // Align ATR array with OHLC data
  // Since ATR calculation starts from index 'period', we need to pad initial values
  atrs = Array(period).fill(null).concat(atrs);

  return atrs;
};

// Function to calculate SuperTrend
const calculateSuperTrendIndicator = (ohlcData, period, multiplier) => {
  const atrs = calculateATR(ohlcData, period);
  let superTrendData = [];

  let finalUpperBand = [];
  let finalLowerBand = [];
  let superTrend = [];
  let trend = [];

  for (let i = 0; i < ohlcData.length; i++) {
    if (i < period) {
      // Not enough data to calculate SuperTrend
      superTrendData.push({
        timestamp: ohlcData[i].timestamp,
        supertrend: null,
        trend: null,
      });
      continue;
    }

    const hl2 = (ohlcData[i].high + ohlcData[i].low) / 2;
    const atr = atrs[i];
    const basicUpperBand = hl2 + multiplier * atr;
    const basicLowerBand = hl2 - multiplier * atr;

    // Calculate Final Upper Band
    if (i === period) {
      finalUpperBand[i] = basicUpperBand;
      finalLowerBand[i] = basicLowerBand;
    } else {
      finalUpperBand[i] =
        basicUpperBand < finalUpperBand[i - 1] || ohlcData[i - 1].close > finalUpperBand[i - 1]
          ? basicUpperBand
          : finalUpperBand[i - 1];
      finalLowerBand[i] =
        basicLowerBand > finalLowerBand[i - 1] || ohlcData[i - 1].close < finalLowerBand[i - 1]
          ? basicLowerBand
          : finalLowerBand[i - 1];
    }

    // Determine SuperTrend value
    if (i === period) {
      superTrend[i] = finalUpperBand[i];
      trend[i] = 'down';
    } else {
      if (superTrend[i - 1] === finalUpperBand[i - 1]) {
        if (ohlcData[i].close <= finalUpperBand[i]) {
          superTrend[i] = finalUpperBand[i];
          trend[i] = 'down';
        } else {
          superTrend[i] = finalLowerBand[i];
          trend[i] = 'up';
        }
      } else {
        if (ohlcData[i].close >= finalLowerBand[i]) {
          superTrend[i] = finalLowerBand[i];
          trend[i] = 'up';
        } else {
          superTrend[i] = finalUpperBand[i];
          trend[i] = 'down';
        }
      }
    }

    superTrendData.push({
      timestamp: ohlcData[i].timestamp,
      supertrend: superTrend[i],
      trend: trend[i],
    });
  }

  return superTrendData;
};

// Function to identify peaks and troughs using SuperTrend results
const identifyPeaksAndTroughs = (ohlcData, superTrendResults) => {
  let peaks = [];
  let troughs = [];

  for (let i = 1; i < superTrendResults.length; i++) {
    const prevTrend = superTrendResults[i - 1].trend;
    const currTrend = superTrendResults[i].trend;

    // Check for trend reversal
    if (prevTrend && currTrend && prevTrend !== currTrend) {
      if (currTrend === 'up') {
        // Trend changed from down to up (trough)
        troughs.push({
          price: ohlcData[i].low,
          timestamp: ohlcData[i].timestamp,
        });
      } else if (currTrend === 'down') {
        // Trend changed from up to down (peak)
        peaks.push({
          price: ohlcData[i].high,
          timestamp: ohlcData[i].timestamp,
        });
      }
    }
  }

  return { peaks, troughs };
};

// Calculate SuperTrend and output peaks/troughs within price bucket ranges
const calculateSuperTrend = async (stockId) => {
  const ohlcData = await getOHLCData(stockId);
  const priceBuckets = await getPriceBuckets(stockId);

  if (ohlcData.length > 0 && priceBuckets.length > 0) {
    try {
      const period = 7;
      const multiplier = 3;

      // Perform SuperTrend calculation
      const superTrendResults = calculateSuperTrendIndicator(ohlcData, period, multiplier);

      // Check if superTrendResults is valid
      if (!superTrendResults || superTrendResults.length === 0) {
        console.error('SuperTrend calculation did not produce any results.');
        return;
      }

      // Output first few SuperTrend results for debugging
      console.log('First 5 SuperTrend Results:', superTrendResults.slice(0, 5));

      // Identify peaks and troughs using SuperTrend results
      const peaksAndTroughs = identifyPeaksAndTroughs(ohlcData, superTrendResults);

      // Output peaks and troughs
      console.log('Identified Peaks:', peaksAndTroughs.peaks);
      console.log('Identified Troughs:', peaksAndTroughs.troughs);

      let totalPeaks = peaksAndTroughs.peaks.length;
      let totalTroughs = peaksAndTroughs.troughs.length;

      // Adjustment factor: Total Peaks and Troughs divided by 50
      const adjustmentFactor = (totalPeaks + totalTroughs) / 50 || 1; // Avoid division by zero
      console.log(`Adjustment Factor for stock_id ${stockId}: ${adjustmentFactor}`);

      // Count peaks and troughs in each price bucket range and output
      for (const bucket of priceBuckets) {
        const peaksInBucket = peaksAndTroughs.peaks.filter(
          (peak) => peak.price >= bucket.bucket_start && peak.price <= bucket.bucket_end
        ).length;

        const troughsInBucket = peaksAndTroughs.troughs.filter(
          (trough) => trough.price >= bucket.bucket_start && trough.price <= bucket.bucket_end
        ).length;

        // Apply the adjustment factor and cap at 100
        const adjustedPeaks = Math.min(peaksInBucket * adjustmentFactor, 100).toFixed(2);
        const adjustedTroughs = Math.min(troughsInBucket * adjustmentFactor, 100).toFixed(2);

        // Log for debugging: which peaks and troughs are added to which buckets
        console.log(`Stock ID: ${stockId}`);
        console.log(`Bucket Range: ${bucket.bucket_start} - ${bucket.bucket_end}`);
        console.log(`Peaks in Bucket: ${peaksInBucket}, Adjusted Peaks: ${adjustedPeaks}`);
        console.log(`Troughs in Bucket: ${troughsInBucket}, Adjusted Troughs: ${adjustedTroughs}`);
      }

      // Log total peaks and troughs for debugging purposes
      console.log(`\nTotal Peaks for stock_id ${stockId}: ${totalPeaks}`);
      console.log(`Total Troughs for stock_id ${stockId}: ${totalTroughs}`);
    } catch (error) {
      console.error(`Error calculating SuperTrend for stock_id ${stockId}:`, error);
    }
  } else {
    console.log(`No OHLC data or price buckets available for stock_id ${stockId}.`);
  }
};

// Main function to process a single stock
const processSingleStock = async () => {
  const stockId = 'c2a0b94a-2625-419f-a179-c27575035db8';
  try {
    console.log(`Processing stock_id ${stockId}...`);
    await calculateSuperTrend(stockId);
  } catch (error) {
    console.error(`Error processing stock_id ${stockId}:`, error);
  }

  console.log('Processing of stock completed.');
};

// Execute the script
processSingleStock();