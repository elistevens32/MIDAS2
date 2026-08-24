/**
 * Seed Major ETFs Script
 * 
 * Populates the `major_etfs` table with initial data for:
 * - SPY (SPDR S&P 500 ETF Trust)
 * - QQQ (Invesco QQQ Trust)
 * - IWM (iShares Russell 2000 ETF)
 * 
 * Usage:
 *   node scripts/seed-major-etfs.js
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

// Major ETFs data
const majorEtfs = [
  {
    ticker: 'SPY',
    name: 'SPDR S&P 500 ETF Trust',
    symbol: 'SPY',
    etf_type: 'S&P 500 ETF',
    exchange: 'NYSE',
    active: true,
    currency_name: 'USD',
    high_priority: true
  },
  {
    ticker: 'QQQ',
    name: 'Invesco QQQ Trust',
    symbol: 'QQQ',
    etf_type: 'Nasdaq-100 ETF',
    exchange: 'NASDAQ',
    active: true,
    currency_name: 'USD',
    high_priority: true
  },
  {
    ticker: 'IWM',
    name: 'iShares Russell 2000 ETF',
    symbol: 'IWM',
    etf_type: 'Russell 2000 ETF',
    exchange: 'NYSE',
    active: true,
    currency_name: 'USD',
    high_priority: true
  }
];

async function seedMajorEtfs() {
  try {
    console.log('📊 Seeding Major ETFs table...\n');
    
    let inserted = 0;
    let updated = 0;
    let errors = 0;
    
    for (const etf of majorEtfs) {
      try {
        // Check if ETF already exists
        const existingResult = await pool.query(
          'SELECT id FROM major_etfs WHERE ticker = $1',
          [etf.ticker]
        );
        
        if (existingResult.rows.length > 0) {
          // Update existing record
          await pool.query(
            `UPDATE major_etfs 
             SET name = $1, symbol = $2, etf_type = $3, exchange = $4, 
                 active = $5, currency_name = $6, high_priority = $7,
                 last_updated_utc = CURRENT_TIMESTAMP
             WHERE ticker = $8`,
            [
              etf.name,
              etf.symbol,
              etf.etf_type,
              etf.exchange,
              etf.active,
              etf.currency_name,
              etf.high_priority,
              etf.ticker
            ]
          );
          updated++;
          console.log(`✅ Updated: ${etf.ticker} - ${etf.name}`);
        } else {
          // Insert new record
          await pool.query(
            `INSERT INTO major_etfs 
             (ticker, name, symbol, etf_type, exchange, active, currency_name, high_priority)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              etf.ticker,
              etf.name,
              etf.symbol,
              etf.etf_type,
              etf.exchange,
              etf.active,
              etf.currency_name,
              etf.high_priority
            ]
          );
          inserted++;
          console.log(`✅ Inserted: ${etf.ticker} - ${etf.name}`);
        }
      } catch (error) {
        errors++;
        console.error(`❌ Error processing ${etf.ticker}:`, error.message);
      }
    }
    
    console.log('\n📊 Summary:');
    console.log(`   ✅ Inserted: ${inserted} ETFs`);
    console.log(`   🔄 Updated: ${updated} ETFs`);
    console.log(`   ❌ Errors: ${errors} ETFs`);
    
    // Verify final count
    const verifyResult = await pool.query(
      'SELECT COUNT(*) as count FROM major_etfs WHERE active = true'
    );
    console.log(`   📈 Total active ETFs: ${verifyResult.rows[0].count}`);
    
    if (errors === 0) {
      console.log('\n✅ Successfully seeded Major ETFs!');
    } else {
      console.log(`\n⚠️  Completed with ${errors} error(s)`);
    }
    
  } catch (error) {
    console.error('❌ Error seeding Major ETFs:', error);
    throw error;
  } finally {
    await pool.end();
  }
}

// Run the script
seedMajorEtfs()
  .then(() => {
    console.log('\n✅ Script completed successfully');
    process.exit(0);
  })
  .catch((error) => {
    console.error('\n❌ Script failed:', error);
    process.exit(1);
  });

