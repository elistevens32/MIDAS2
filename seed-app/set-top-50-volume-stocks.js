/**
 * Set Top 50 Volume Stocks Script
 * 
 * Phase 0.2.1: Populates the `top_50` field in the `stock_data` table
 * for the top 50 stocks by daily volume.
 * 
 * This script uses a static list of top 50 tickers (quick start approach).
 * Future enhancement: Dynamic volume-based ranking (Phase 1).
 * 
 * Usage:
 *   node scripts/set-top-50-volume-stocks.js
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

// Top 50 stocks by daily volume (static list - quick start)
// Based on typical high-volume stocks. Rankings change daily.
const top50Tickers = [
  'TSLA', 'AAPL', 'NVDA', 'SPY', 'AMD', 'QQQ', 'AMZN', 'MSFT', 'META',
  'GOOGL', 'GOOG', 'PLTR', 'NIO', 'RIVN', 'SOFI', 'LCID', 'F', 'TQQQ',
  'SQQQ', 'SAVA', 'AMC', 'GME', 'INTC', 'MU', 'SMCI', 'COIN', 'ROKU',
  'HOOD', 'UPST', 'ABNB', 'UBER', 'SNAP', 'BABA', 'JD', 'PDD', 'TSM',
  'ASML', 'AVGO', 'CRM', 'ORCL', 'ADBE', 'NFLX', 'DIS', 'JPM', 'BAC',
  'WFC', 'C', 'XOM', 'CVX', 'MARA', 'RIOT'
];

async function setTop50Stocks() {
  try {
    console.log('📊 Phase 0.2.1: Setting top 50 volume stocks...\n');
    
    // Step 1: Reset all stocks to top_50 = false
    const resetResult = await pool.query('UPDATE stock_data SET top_50 = false');
    console.log(`✅ Reset ${resetResult.rowCount} stocks to top_50 = false`);
    
    // Step 2: Set top_50 = true for matching tickers
    let found = 0;
    let notFound = [];
    
    console.log(`\n🔍 Processing ${top50Tickers.length} tickers...\n`);
    
    for (const ticker of top50Tickers) {
      const result = await pool.query(
        'UPDATE stock_data SET top_50 = true WHERE ticker = $1 RETURNING id, ticker',
        [ticker]
      );
      
      if (result.rowCount > 0) {
        found++;
        console.log(`✅ Set top_50 = true for ${ticker}`);
      } else {
        notFound.push(ticker);
        console.log(`⚠️  Ticker not found in database: ${ticker}`);
      }
    }
    
    // Step 3: Report summary
    console.log('\n📊 Summary:');
    console.log(`   ✅ Found and updated: ${found} stocks`);
    console.log(`   ⚠️  Not found: ${notFound.length} tickers`);
    if (notFound.length > 0) {
      console.log(`   Missing tickers: ${notFound.join(', ')}`);
    }
    
    // Verify final count
    const verifyResult = await pool.query(
      'SELECT COUNT(*) as count FROM stock_data WHERE top_50 = true'
    );
    console.log(`   📈 Total stocks with top_50 = true: ${verifyResult.rows[0].count}`);
    
    if (found > 0) {
      console.log('\n✅ Successfully set top 50 volume stocks!');
    } else {
      console.log('\n⚠️  Warning: No stocks were updated. Check if tickers exist in stock_data table.');
    }
    
  } catch (error) {
    console.error('❌ Error setting top 50 stocks:', error);
    throw error;
  } finally {
    await pool.end();
  }
}

// Run the script
setTop50Stocks()
  .then(() => {
    console.log('\n✅ Script completed successfully');
    process.exit(0);
  })
  .catch((error) => {
    console.error('\n❌ Script failed:', error);
    process.exit(1);
  });

