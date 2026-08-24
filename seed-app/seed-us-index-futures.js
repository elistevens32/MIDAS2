/**
 * Seed US Index Futures Script
 * 
 * Populates the `us_index_futures` table with initial data for:
 * - ES (E-mini S&P 500)
 * - NQ (E-mini Nasdaq-100)
 * - YM (E-mini Dow Jones)
 * - RTY (E-mini Russell 2000)
 * 
 * Usage:
 *   node scripts/seed-us-index-futures.js
 */

const path = require('path');
const fs = require('fs');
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

// US Index Futures data
const usIndexFutures = [
  {
    ticker: 'ES',
    name: 'E-mini S&P 500',
    symbol: 'ES',
    contract_type: 'E-mini S&P 500',
    exchange: 'CME',
    active: true,
    currency_name: 'USD',
    high_priority: true
  },
  {
    ticker: 'NQ',
    name: 'E-mini Nasdaq-100',
    symbol: 'NQ',
    contract_type: 'E-mini Nasdaq-100',
    exchange: 'CME',
    active: true,
    currency_name: 'USD',
    high_priority: true
  },
  {
    ticker: 'YM',
    name: 'E-mini Dow Jones',
    symbol: 'YM',
    contract_type: 'E-mini Dow Jones Industrial Average',
    exchange: 'CME',
    active: true,
    currency_name: 'USD',
    high_priority: true
  },
  {
    ticker: 'RTY',
    name: 'E-mini Russell 2000',
    symbol: 'RTY',
    contract_type: 'E-mini Russell 2000',
    exchange: 'CME',
    active: true,
    currency_name: 'USD',
    high_priority: true
  }
];

async function seedUsIndexFutures() {
  try {
    console.log('📊 Seeding US Index Futures table...\n');
    
    let inserted = 0;
    let updated = 0;
    let errors = 0;
    
    for (const future of usIndexFutures) {
      try {
        // Check if future already exists
        const existingResult = await pool.query(
          'SELECT id FROM us_index_futures WHERE ticker = $1',
          [future.ticker]
        );
        
        if (existingResult.rows.length > 0) {
          // Update existing record
          await pool.query(
            `UPDATE us_index_futures 
             SET name = $1, symbol = $2, contract_type = $3, exchange = $4, 
                 active = $5, currency_name = $6, high_priority = $7,
                 last_updated_utc = CURRENT_TIMESTAMP
             WHERE ticker = $8`,
            [
              future.name,
              future.symbol,
              future.contract_type,
              future.exchange,
              future.active,
              future.currency_name,
              future.high_priority,
              future.ticker
            ]
          );
          updated++;
          console.log(`✅ Updated: ${future.ticker} - ${future.name}`);
        } else {
          // Insert new record
          await pool.query(
            `INSERT INTO us_index_futures 
             (ticker, name, symbol, contract_type, exchange, active, currency_name, high_priority)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              future.ticker,
              future.name,
              future.symbol,
              future.contract_type,
              future.exchange,
              future.active,
              future.currency_name,
              future.high_priority
            ]
          );
          inserted++;
          console.log(`✅ Inserted: ${future.ticker} - ${future.name}`);
        }
      } catch (error) {
        errors++;
        console.error(`❌ Error processing ${future.ticker}:`, error.message);
      }
    }
    
    console.log('\n📊 Summary:');
    console.log(`   ✅ Inserted: ${inserted} futures`);
    console.log(`   🔄 Updated: ${updated} futures`);
    console.log(`   ❌ Errors: ${errors} futures`);
    
    // Verify final count
    const verifyResult = await pool.query(
      'SELECT COUNT(*) as count FROM us_index_futures WHERE active = true'
    );
    console.log(`   📈 Total active futures: ${verifyResult.rows[0].count}`);
    
    if (errors === 0) {
      console.log('\n✅ Successfully seeded US Index Futures!');
    } else {
      console.log(`\n⚠️  Completed with ${errors} error(s)`);
    }
    
  } catch (error) {
    console.error('❌ Error seeding US Index Futures:', error);
    throw error;
  } finally {
    await pool.end();
  }
}

// Run the script
seedUsIndexFutures()
  .then(() => {
    console.log('\n✅ Script completed successfully');
    process.exit(0);
  })
  .catch((error) => {
    console.error('\n❌ Script failed:', error);
    process.exit(1);
  });

