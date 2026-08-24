// Load environment variables first (before requiring dbConfig)
// Use explicit path to ensure .env is loaded from project root
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const fs = require('fs');
const csv = require('csv-parser');
const pool = require('../config/dbConfig');

// CSV files with index information
const CSV_FILES = [
  { filePath: '../raw-data/constituents-sp500.csv', indexField: 'sp_500_index', tickerColumn: 'Symbol' },
  { filePath: '../raw-data/constituents-dowjones.csv', indexField: 'dow_jones_index', tickerColumn: 'Symbol' },
  { filePath: '../raw-data/constituents-nasdaq100.csv', indexField: 'nasdaq_index', tickerColumn: 'Symbol' },
  { filePath: '../raw-data/Russell-3000-ETF.csv', indexField: 'russell_3000_index', tickerColumn: 'Ticker' }
];

// Function to reset high_priority to false for all tickers and clear index fields
const resetHighPriorityField = async () => {
  try {
    const resetQuery = `
      UPDATE stock_data
      SET high_priority = false,
          sp_500_index = false,
          dow_jones_index = false,
          nasdaq_index = false,
          russell_3000_index = false;
    `;
    await pool.query(resetQuery);
    console.log('Reset high_priority and all index fields to false for all tickers');
  } catch (error) {
    console.error('Error resetting high_priority:', error);
  }
};

// Function to update index fields and set high_priority to true, or insert new record if ticker not found
const upsertStockIndexField = async (ticker, indexField, name) => {
  try {
    const updateQuery = `
      UPDATE stock_data
      SET ${indexField} = true, high_priority = true
      WHERE TRIM(ticker) ILIKE $1;
    `;
    const result = await pool.query(updateQuery, [ticker]);

    if (result.rowCount > 0) {
      console.log(`Updated ${indexField} and set high_priority for ${ticker} to true`);
    } else {
      // If no record was found, insert a new one
      console.log(`No record found for ticker: ${ticker}, inserting new record.`);
      const insertQuery = `
        INSERT INTO stock_data (id, ticker, name, ${indexField}, high_priority, create_date)
        VALUES (gen_random_uuid(), $1, $2, true, true, NOW());
      `;
      await pool.query(insertQuery, [ticker, name]);
      console.log(`Inserted new record for ticker: ${ticker}`);
    }
  } catch (error) {
    console.error(`Error updating/inserting ${indexField} for ${ticker}:`, error);
  }
};

// Function to process each CSV file
const processCSVFile = (filePath, indexField, tickerColumn) => {
  return new Promise((resolve, reject) => {
    const rows = [];
    fs.createReadStream(filePath)
      .pipe(csv())
      .on('data', (row) => {
        rows.push(row);
      })
      .on('end', async () => {
        console.log(`Processing ${rows.length} rows from ${filePath}`);
        for (const row of rows) {
          const ticker = row[tickerColumn].trim();
          const name = row.Name ? row.Name.trim() : ticker; // Using ticker as name if 'Name' column is not available
          await upsertStockIndexField(ticker, indexField, name);
        }
        console.log(`Finished processing ${filePath}`);
        resolve();
      })
      .on('error', (error) => {
        console.error(`Error processing ${filePath}:`, error);
        reject(error);
      });
  });
};

// Main function to run the index update process
const runIndexUpdate = async () => {
  await resetHighPriorityField(); // Step 1: Reset high_priority and all index fields to false

  for (const { filePath, indexField, tickerColumn } of CSV_FILES) {
    const absolutePath = path.resolve(__dirname, filePath);
    await processCSVFile(absolutePath, indexField, tickerColumn);
  }

  console.log('All CSV files have been processed and index fields updated.');
};

runIndexUpdate();