/**
 * Seed Futures Table Script - Phase 2.1.2
 * 
 * Populates the `futures` table from First Rate Data CSV file.
 * 
 * CSV Source: raw-data/first-rate-data/frd-futures-list.csv
 * CSV Structure:
 *   - Symbol → futures.symbol and futures.ticker
 *   - Full Name / Description → futures.name and futures.contract_type
 *   - Exchange / Venue → futures.exchange
 * 
 * Usage:
 *   node seed-app/seed-futures-table.js
 */

const path = require('path');
const fs = require('fs');
const csv = require('csv-parser');
const dotenvPath = path.join(__dirname, '..', '.env');

// Check if .env file exists
if (!fs.existsSync(dotenvPath)) {
  console.error(`❌ ERROR: .env file not found at: ${dotenvPath}`);
  console.error('💡 Make sure the .env file exists in the project root directory');
  process.exit(1);
}

// Load environment variables
require('dotenv').config({ path: dotenvPath });

const pool = require('../config/dbConfig');

/**
 * Read and parse CSV file
 */
function readCSVFile(filePath) {
  return new Promise((resolve, reject) => {
    const rows = [];
    
    if (!fs.existsSync(filePath)) {
      reject(new Error(`CSV file not found at: ${filePath}`));
      return;
    }

    fs.createReadStream(filePath)
      .pipe(csv())
      .on('data', (row) => {
        rows.push(row);
      })
      .on('end', () => {
        resolve(rows);
      })
      .on('error', (error) => {
        reject(error);
      });
  });
}

/**
 * Validate CSV structure
 */
function validateCSVStructure(rows) {
  if (rows.length === 0) {
    throw new Error('CSV file is empty or has no data rows');
  }

  const firstRow = rows[0];
  const requiredColumns = ['Symbol', 'Full Name / Description', 'Exchange / Venue'];
  
  for (const col of requiredColumns) {
    if (!(col in firstRow)) {
      throw new Error(`CSV missing required column: ${col}`);
    }
  }

  return true;
}

async function seedFuturesTable() {
  try {
    console.log('📊 Seeding Futures table from CSV...\n');
    
    // CSV file path
    const csvFilePath = path.join(__dirname, '..', 'raw-data', 'first-rate-data', 'frd-futures-list.csv');
    
    // Validate CSV file exists
    if (!fs.existsSync(csvFilePath)) {
      throw new Error(`CSV file not found at: ${csvFilePath}`);
    }

    console.log(`📂 Reading CSV file: ${csvFilePath}`);
    
    // Read CSV file
    const csvRows = await readCSVFile(csvFilePath);
    console.log(`✅ Read ${csvRows.length} rows from CSV`);
    
    // Validate CSV structure
    validateCSVStructure(csvRows);
    console.log('✅ CSV structure validated');
    
    let inserted = 0;
    let updated = 0;
    let errors = 0;
    
    console.log('\n📝 Processing futures...\n');
    
    for (const row of csvRows) {
      try {
        // Map CSV fields to database fields
        const ticker = (row.Symbol || '').trim();
        const symbol = ticker; // Same as ticker
        const name = (row['Full Name / Description'] || '').trim();
        const contract_type = name; // Same as name per spec
        const exchange = (row['Exchange / Venue'] || '').trim();
        const active = true;
        const currency_name = 'USD'; // Default to USD
        const high_priority = true; // All futures are high priority by default
        const root_symbol = ticker; // Phase 2.1.1: root_symbol maps to ticker/symbol

        // Validate required fields
        if (!ticker || !name || !exchange) {
          console.warn(`⚠️  Skipping row with missing data: ${JSON.stringify(row)}`);
          continue;
        }

        // Check if future already exists
        const existingResult = await pool.query(
          'SELECT id FROM futures WHERE ticker = $1',
          [ticker]
        );
        
        if (existingResult.rows.length > 0) {
          // Update existing record
          await pool.query(
            `UPDATE futures 
             SET name = $1, symbol = $2, contract_type = $3, exchange = $4, 
                 active = $5, currency_name = $6, high_priority = $7,
                 root_symbol = COALESCE(root_symbol, $8),
                 last_updated_utc = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE ticker = $9`,
            [
              name,
              symbol,
              contract_type,
              exchange,
              active,
              currency_name,
              high_priority,
              root_symbol,
              ticker
            ]
          );
          updated++;
          console.log(`✅ Updated: ${ticker} - ${name} (${exchange})`);
        } else {
          // Insert new record
          await pool.query(
            `INSERT INTO futures 
             (ticker, name, symbol, contract_type, exchange, active, currency_name, high_priority, root_symbol)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
              ticker,
              name,
              symbol,
              contract_type,
              exchange,
              active,
              currency_name,
              high_priority,
              root_symbol
            ]
          );
          inserted++;
          console.log(`✅ Inserted: ${ticker} - ${name} (${exchange})`);
        }
      } catch (error) {
        errors++;
        const productSymbol = row.Symbol || 'UNKNOWN';
        console.error(`❌ Error processing ${productSymbol}:`, error.message);
      }
    }
    
    console.log('\n📊 Summary:');
    console.log(`   ✅ Inserted: ${inserted} futures`);
    console.log(`   🔄 Updated: ${updated} futures`);
    console.log(`   ❌ Errors: ${errors} futures`);
    console.log(`   📦 Total processed: ${csvRows.length}`);
    
    // Verify final count
    const verifyResult = await pool.query(
      'SELECT COUNT(*) as count FROM futures WHERE active = true'
    );
    console.log(`   📈 Total active futures in database: ${verifyResult.rows[0].count}`);
    
    // Verify CSV mapping
    if (csvRows.length > 0 && parseInt(verifyResult.rows[0].count) >= csvRows.length - errors) {
      console.log('✅ CSV mapping verified: All futures from CSV are in database');
    } else {
      console.warn(`⚠️  CSV mapping check: Expected ~${csvRows.length} futures, found ${verifyResult.rows[0].count}`);
    }
    
    if (errors === 0) {
      console.log('\n✅ Successfully seeded Futures table from CSV!');
    } else {
      console.log(`\n⚠️  Completed with ${errors} error(s)`);
    }
    
  } catch (error) {
    console.error('❌ Error seeding Futures table:', error);
    throw error;
  } finally {
    await pool.end();
  }
}

// Run the script
seedFuturesTable()
  .then(() => {
    console.log('\n✅ Script completed successfully');
    process.exit(0);
  })
  .catch((error) => {
    console.error('\n❌ Script failed:', error);
    process.exit(1);
  });

