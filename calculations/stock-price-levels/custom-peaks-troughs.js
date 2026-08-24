const { Pool } = require('pg');
const moment = require('moment');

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

// Simple Moving Average (SMA) calculation (optional)
const calculateSMA = (data, period) => {
  const sma = [];
  for (let i = 0; i < data.length; i++) {
    if (i < period - 1) {
      sma.push(null); // Not enough data to calculate SMA
    } else {
      const sum = data.slice(i - period + 1, i + 1).reduce((acc, val) => acc + val, 0);
      sma.push(sum / period);
    }
  }
  return sma;
};

// Function to identify peaks and troughs
const findPeaksAndTroughs = (priceData, windowSize = 2, threshold = 0) => {
  const peaks = [];
  const troughs = [];

  for (let i = windowSize; i < priceData.length - windowSize; i++) {
    const currentPrice = priceData[i];

    // Skip if currentPrice is null (due to SMA)
    if (currentPrice === null) continue;

    const leftWindow = priceData.slice(i - windowSize, i);
    const rightWindow = priceData.slice(i + 1, i + windowSize + 1);

    // Skip if any value in the window is null
    if (leftWindow.includes(null) || rightWindow.includes(null)) continue;

    const isPeak = leftWindow.every((price) => currentPrice > price) &&
                   rightWindow.every((price) => currentPrice > price);

    const isTrough = leftWindow.every((price) => currentPrice < price) &&
                     rightWindow.every((price) => currentPrice < price);

    if (isPeak) {
      // Apply threshold filter for peaks
      const minNeighborPrice = Math.min(...leftWindow.concat(rightWindow));
      if (threshold === 0 || currentPrice - minNeighborPrice >= threshold) {
        peaks.push({ index: i, price: currentPrice });
      }
    }

    if (isTrough) {
      // Apply threshold filter for troughs
      const maxNeighborPrice = Math.max(...leftWindow.concat(rightWindow));
      if (threshold === 0 || maxNeighborPrice - currentPrice >= threshold) {
        troughs.push({ index: i, price: currentPrice });
      }
    }
  }

  return { peaks, troughs };
};

// Main function to process the stock data
const processStockData = async () => {
  const stockId = 'c2a0b94a-2625-419f-a179-c27575035db8';

  try {
    console.log(`Processing stock_id ${stockId}...`);
    const ohlcData = await getOHLCData(stockId);

    if (ohlcData.length === 0) {
      console.log(`No OHLC data available for stock_id ${stockId}.`);
      return;
    }

    // Extract the closing prices
    const closePrices = ohlcData.map((data) => data.close);

    // Optional: Smooth the data using SMA
    const period = 5; // Adjust the period as needed
    const smoothedPrices = calculateSMA(closePrices, period);

    // Use smoothedPrices or closePrices depending on whether you want smoothing
    const priceData = smoothedPrices; // or use closePrices if you prefer raw data

    // Set parameters for peak/trough detection
    const windowSize = 2; // Number of neighboring points to compare
    const threshold = 0; // Minimum price difference to consider (set to 0 to disable)

    // Find peaks and troughs
    const { peaks, troughs } = findPeaksAndTroughs(priceData, windowSize, threshold);

    // Map peaks and troughs back to the original data
    const mappedPeaks = peaks.map((peak) => ({
      price: peak.price,
      timestamp: ohlcData[peak.index].timestamp,
      date: moment(ohlcData[peak.index].timestamp).format('YYYY-MM-DD'),
    }));

    const mappedTroughs = troughs.map((trough) => ({
      price: trough.price,
      timestamp: ohlcData[trough.index].timestamp,
      date: moment(ohlcData[trough.index].timestamp).format('YYYY-MM-DD'),
    }));

    console.log('Identified Peaks:', mappedPeaks);
    console.log('Identified Troughs:', mappedTroughs);

    console.log('Processing of stock completed.');
  } catch (error) {
    console.error(`Error processing stock_id ${stockId}:`, error);
  }
};

// Execute the script
processStockData();