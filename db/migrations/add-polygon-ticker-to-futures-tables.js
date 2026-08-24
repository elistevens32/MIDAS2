/**
 * Phase 1.3: Add polygon_ticker Column to Futures Tables
 * 
 * Adds polygon_ticker column to us_index_futures and futures tables if missing,
 * and populates with standard Polygon.io continuous contract ticker mappings.
 * 
 * Standard Mappings:
 * - US Index Futures: ES → ES1:COM, NQ → NQ1:COM, RTY → RTY1:COM, YM → YM1:COM
 * - Commodity Futures: CL → CL1:COM, GC → GC1:COM, NG → NG1:COM, SI → SI1:COM, etc.
 * 
 * Usage:
 *   node db/migrations/add-polygon-ticker-to-futures-tables.js
 *   node db/migrations/add-polygon-ticker-to-futures-tables.js --verify-api
 */

const pool = require('../../config/dbConfig');
const axios = require('axios');

/**
 * Standard polygon_ticker mappings
 */
const STANDARD_POLYGON_TICKERS = {
  // US Index Futures
  'ES': 'ES1:COM',
  'NQ': 'NQ1:COM',
  'RTY': 'RTY1:COM',
  'YM': 'YM1:COM',
  
  // Commodity Futures
  'CL': 'CL1:COM',  // Crude Oil
  'GC': 'GC1:COM',  // Gold
  'NG': 'NG1:COM',  // Natural Gas
  'SI': 'SI1:COM',  // Silver
  'ZC': 'ZC1:COM',  // Corn
  'ZS': 'ZS1:COM',  // Soybeans
  'ZW': 'ZW1:COM',  // Wheat
  'ZB': 'ZB1:COM',  // 30-Year Treasury Bond
  'ZN': 'ZN1:COM',  // 10-Year Treasury Note
  'ZF': 'ZF1:COM',  // 5-Year Treasury Note
  'ZT': 'ZT1:COM'   // 2-Year Treasury Note
};

/**
 * Get standard polygon_ticker for a symbol
 */
function getStandardPolygonTicker(symbol) {
  return STANDARD_POLYGON_TICKERS[symbol] || `${symbol}1:COM`;
}

/**
 * Check if column exists in table
 */
async function columnExists(tableName, columnName) {
  try {
    const result = await pool.query(
      `SELECT column_name 
       FROM information_schema.columns 
       WHERE table_schema = 'public' 
       AND table_name = $1 
       AND column_name = $2`,
      [tableName, columnName]
    );
    return result.rows.length > 0;
  } catch (error) {
    console.error(`Error checking column ${columnName} in ${tableName}:`, error.message);
    return false;
  }
}

/**
 * Check if table exists
 */
async function tableExists(tableName) {
  try {
    const result = await pool.query(
      `SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public' 
        AND table_name = $1
      )`,
      [tableName]
    );
    return result.rows[0].exists;
  } catch (error) {
    console.error(`Error checking table ${tableName}:`, error.message);
    return false;
  }
}

/**
 * Verify polygon_ticker via Polygon API (optional)
 */
async function verifyPolygonTicker(polygonTicker) {
  if (!process.env.MASSIVE_API_KEY) {
    console.warn('⚠️  MASSIVE_API_KEY not set, skipping API verification');
    return { verified: false, reason: 'API key not configured' };
  }

  try {
    // Test with a simple query for today's date
    const today = new Date().toISOString().split('T')[0];
    const url = `https://api.polygon.io/v2/aggs/ticker/${polygonTicker}/range/1/day/${today}/${today}`;
    
    const response = await axios.get(url, {
      params: {
        adjusted: 'true',
        sort: 'asc',
        limit: 1
      },
      headers: {
        'Authorization': `Bearer ${process.env.MASSIVE_API_KEY}`
      },
      timeout: 5000
    });

    if (response.data && response.data.resultsCount !== undefined) {
      return { verified: true, resultsCount: response.data.resultsCount };
    }
    
    return { verified: false, reason: 'Unexpected API response format' };
  } catch (error) {
    if (error.response && error.response.status === 404) {
      return { verified: false, reason: 'Ticker not found (404)' };
    } else if (error.response && error.response.status === 401) {
      return { verified: false, reason: 'API authentication failed' };
    } else {
      return { verified: false, reason: error.message };
    }
  }
}

/**
 * Add polygon_ticker column to a table
 */
async function addPolygonTickerColumn(tableName) {
  console.log(`\n📊 Processing table: ${tableName}`);
  
  // Check if table exists
  const exists = await tableExists(tableName);
  if (!exists) {
    console.log(`⚠️  Table ${tableName} does not exist, skipping`);
    return { added: false, reason: 'Table does not exist' };
  }

  // Check if column already exists
  const columnExistsResult = await columnExists(tableName, 'polygon_ticker');
  if (columnExistsResult) {
    console.log(`✅ polygon_ticker column already exists in ${tableName}`);
    return { added: false, alreadyExists: true };
  }

  // Add column
  try {
    await pool.query(`
      ALTER TABLE ${tableName}
      ADD COLUMN polygon_ticker VARCHAR(20);
    `);
    console.log(`✅ Added polygon_ticker column to ${tableName}`);
    return { added: true };
  } catch (error) {
    console.error(`❌ Failed to add polygon_ticker column to ${tableName}:`, error.message);
    throw error;
  }
}

/**
 * Populate polygon_ticker for all symbols in a table
 */
async function populatePolygonTickers(tableName, verifyApi = false) {
  console.log(`\n📝 Populating polygon_ticker mappings in ${tableName}...`);

  // Get all symbols
  const symbols = await pool.query(`
    SELECT id, ticker, symbol, polygon_ticker
    FROM ${tableName}
    ORDER BY ticker;
  `);

  if (symbols.rows.length === 0) {
    console.log(`   ⚠️  No symbols found in ${tableName}`);
    return { updated: 0, skipped: 0, errors: 0 };
  }

  console.log(`   Found ${symbols.rows.length} symbol(s)`);

  let updated = 0;
  let skipped = 0;
  let errors = 0;
  const verificationResults = [];

  for (const symbol of symbols.rows) {
    // Skip if already has polygon_ticker
    if (symbol.polygon_ticker && symbol.polygon_ticker.trim() !== '') {
      console.log(`   ⏭️  Skipping ${symbol.ticker}: already has polygon_ticker (${symbol.polygon_ticker})`);
      skipped++;
      continue;
    }

    // Get standard mapping
    const standardTicker = getStandardPolygonTicker(symbol.symbol || symbol.ticker);
    
    // Verify via API if requested
    if (verifyApi) {
      console.log(`   🔍 Verifying ${standardTicker} via Polygon API...`);
      const verification = await verifyPolygonTicker(standardTicker);
      verificationResults.push({
        symbol: symbol.ticker,
        polygonTicker: standardTicker,
        verified: verification.verified,
        reason: verification.reason
      });

      if (!verification.verified) {
        console.log(`   ⚠️  API verification failed for ${standardTicker}: ${verification.reason}`);
        console.log(`   ⚠️  Proceeding anyway with standard mapping...`);
      } else {
        console.log(`   ✅ API verification passed for ${standardTicker}`);
      }
    }

    // Update polygon_ticker
    try {
      await pool.query(`
        UPDATE ${tableName}
        SET polygon_ticker = $1
        WHERE id = $2
      `, [standardTicker, symbol.id]);

      console.log(`   ✅ Updated ${symbol.ticker}: ${standardTicker}`);
      updated++;
    } catch (error) {
      console.error(`   ❌ Failed to update ${symbol.ticker}: ${error.message}`);
      errors++;
    }
  }

  if (verifyApi && verificationResults.length > 0) {
    const verifiedCount = verificationResults.filter(r => r.verified).length;
    console.log(`\n   📊 API Verification Summary:`);
    console.log(`      Verified: ${verifiedCount}/${verificationResults.length}`);
    if (verifiedCount < verificationResults.length) {
      console.log(`      ⚠️  Some tickers failed verification - check mappings`);
    }
  }

  return { updated, skipped, errors, verificationResults };
}

/**
 * Main migration function
 */
async function addPolygonTickerToFuturesTables(options = {}) {
  const { verifyApi = false } = options;
  
  console.log('🚀 Adding polygon_ticker to Futures Tables');
  console.log('='.repeat(60));
  console.log('Phase 1.3: Add Missing Polygon Tickers');
  console.log('='.repeat(60));

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const tables = ['us_index_futures', 'futures'];
    const results = {};

    // Step 1: Add columns if missing
    console.log('\n📊 Step 1: Adding polygon_ticker columns...');
    for (const tableName of tables) {
      const result = await addPolygonTickerColumn(tableName);
      results[tableName] = { columnAdded: result };
    }

    // Step 2: Populate polygon_ticker mappings
    console.log('\n📊 Step 2: Populating polygon_ticker mappings...');
    for (const tableName of tables) {
      const populateResult = await populatePolygonTickers(tableName, verifyApi);
      results[tableName].population = populateResult;
    }

    // Commit transaction
    await client.query('COMMIT');

    // Summary
    console.log(`\n${'='.repeat(60)}`);
    console.log('📊 Migration Summary');
    console.log('='.repeat(60));

    let totalUpdated = 0;
    let totalSkipped = 0;
    let totalErrors = 0;

    for (const [tableName, result] of Object.entries(results)) {
      const pop = result.population || {};
      totalUpdated += pop.updated || 0;
      totalSkipped += pop.skipped || 0;
      totalErrors += pop.errors || 0;

      console.log(`\n${tableName}:`);
      console.log(`   Column added: ${result.columnAdded?.added ? '✅' : result.columnAdded?.alreadyExists ? 'Already exists' : '❌'}`);
      console.log(`   Updated: ${pop.updated || 0}`);
      console.log(`   Skipped: ${pop.skipped || 0}`);
      console.log(`   Errors: ${pop.errors || 0}`);
    }

    console.log(`\n📊 Overall:`);
    console.log(`   Total updated: ${totalUpdated}`);
    console.log(`   Total skipped: ${totalSkipped}`);
    console.log(`   Total errors: ${totalErrors}`);

    if (totalErrors === 0) {
      console.log(`\n✅ Migration completed successfully!`);
      console.log(`\n📋 Next Steps:`);
      console.log(`   1. Run: node scripts/verify-symbol-registry.js`);
      console.log(`   2. Verify all symbols have valid polygon_ticker mappings`);
    } else {
      console.log(`\n⚠️  Migration completed with ${totalErrors} error(s)`);
    }

    return results;

  } catch (error) {
    await client.query('ROLLBACK');
    console.error('\n❌ Migration failed:', error.message);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Main execution
 */
async function main() {
  try {
    const verifyApi = process.argv.includes('--verify-api');
    
    await addPolygonTickerToFuturesTables({ verifyApi });
    process.exit(0);
  } catch (error) {
    console.error('\n❌ Migration script failed:', error);
    if (process.env.NODE_ENV !== 'production') {
      console.error(error.stack);
    }
    process.exit(1);
  } finally {
    await pool.end();
  }
}

// Run migration if called directly
if (require.main === module) {
  main();
}

module.exports = {
  addPolygonTickerToFuturesTables,
  getStandardPolygonTicker,
  STANDARD_POLYGON_TICKERS
};

