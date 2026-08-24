/**
 * Phase 3.2: Database-Side Optimizations
 * 
 * Verify/create indexes on data_bars table for optimal query performance
 * 
 * This migration ensures:
 * - idx_data_bars_lookup index exists (symbol, timeframe, ts DESC)
 * - idx_data_bars_future_id index exists (for joins)
 * - Query performance is optimized for research jobs
 */

const pool = require('../../config/dbConfig');

/**
 * Check if an index exists
 */
const indexExists = async (pool, indexName) => {
  const query = `
    SELECT EXISTS (
      SELECT FROM pg_indexes 
      WHERE schemaname = 'public' 
      AND indexname = $1
    );
  `;
  try {
    const result = await pool.query(query, [indexName]);
    return result.rows[0].exists;
  } catch (error) {
    console.error(`Error checking if index ${indexName} exists:`, error);
    return false;
  }
};

/**
 * Verify/create idx_data_bars_lookup index
 */
const ensureDataBarsLookupIndex = async (pool) => {
  const indexName = 'idx_data_bars_lookup';
  const tableName = 'data_bars';
  
  // Check if table exists first
  const tableExistsQuery = `
    SELECT EXISTS (
      SELECT FROM information_schema.tables 
      WHERE table_schema = 'public'
      AND table_name = $1
    );
  `;
  const tableResult = await pool.query(tableExistsQuery, [tableName]);
  
  if (!tableResult.rows[0].exists) {
    console.log(`⚠️  Table ${tableName} does not exist - skipping index creation`);
    return;
  }
  
  if (await indexExists(pool, indexName)) {
    console.log(`✅ Index ${indexName} already exists`);
    
    // Verify index definition is correct
    const indexDefQuery = `
      SELECT indexdef 
      FROM pg_indexes 
      WHERE schemaname = 'public' 
      AND indexname = $1;
    `;
    const indexDefResult = await pool.query(indexDefQuery, [indexName]);
    
    if (indexDefResult.rows.length > 0) {
      const indexDef = indexDefResult.rows[0].indexdef;
      console.log(`   Index definition: ${indexDef}`);
      
      // Check if index includes the correct columns
      if (indexDef.includes('symbol') && indexDef.includes('timeframe') && indexDef.includes('ts')) {
        console.log(`   ✅ Index structure is correct`);
      } else {
        console.warn(`   ⚠️  Index structure may not be optimal - consider recreating`);
      }
    }
    return;
  }
  
  // Create index
  const createIndexQuery = `
    CREATE INDEX ${indexName} 
    ON ${tableName} (symbol, timeframe, ts DESC);
  `;
  
  try {
    console.log(`📊 Creating index ${indexName}...`);
    await pool.query(createIndexQuery);
    console.log(`✅ Created index ${indexName}`);
  } catch (error) {
    console.error(`❌ Error creating index ${indexName}:`, error.message);
    throw error;
  }
};

/**
 * Verify/create idx_data_bars_future_id index
 */
const ensureDataBarsFutureIdIndex = async (pool) => {
  const indexName = 'idx_data_bars_future_id';
  const tableName = 'data_bars';
  
  // Check if table exists first
  const tableExistsQuery = `
    SELECT EXISTS (
      SELECT FROM information_schema.tables 
      WHERE table_schema = 'public'
      AND table_name = $1
    );
  `;
  const tableResult = await pool.query(tableExistsQuery, [tableName]);
  
  if (!tableResult.rows[0].exists) {
    console.log(`⚠️  Table ${tableName} does not exist - skipping index creation`);
    return;
  }
  
  if (await indexExists(pool, indexName)) {
    console.log(`✅ Index ${indexName} already exists`);
    return;
  }
  
  // Create index
  const createIndexQuery = `
    CREATE INDEX ${indexName} 
    ON ${tableName} (future_id) 
    WHERE future_id IS NOT NULL;
  `;
  
  try {
    console.log(`📊 Creating index ${indexName}...`);
    await pool.query(createIndexQuery);
    console.log(`✅ Created index ${indexName}`);
  } catch (error) {
    console.error(`❌ Error creating index ${indexName}:`, error.message);
    throw error;
  }
};

/**
 * Analyze table statistics for query planner
 */
const analyzeTable = async (pool) => {
  const tableName = 'data_bars';
  
  try {
    console.log(`📊 Analyzing table ${tableName} for query planner...`);
    await pool.query(`ANALYZE ${tableName};`);
    console.log(`✅ Analyzed table ${tableName}`);
  } catch (error) {
    console.warn(`⚠️  Could not analyze table ${tableName}:`, error.message);
    // Don't throw - analysis is optional
  }
};

/**
 * Main function to run the migration
 */
const main = async () => {
  try {
    console.log('🚀 Starting Phase 3.2: Database-Side Optimizations...');
    console.log('='.repeat(60));
    
    // Setup EST timezone first (per MIDAS standards)
    await pool.query("SET timezone TO 'America/New_York';");
    
    // Verify/create indexes
    await ensureDataBarsLookupIndex(pool);
    await ensureDataBarsFutureIdIndex(pool);
    
    // Analyze table for query planner
    await analyzeTable(pool);
    
    console.log('='.repeat(60));
    console.log('✅ Phase 3.2 migration completed successfully');
    console.log('\n📊 Next Steps:');
    console.log('   1. Run EXPLAIN ANALYZE script to verify query performance');
    console.log('   2. Monitor slow queries in dataBarsLoader.js (queries >5 seconds)');
    console.log('   3. Consider partitioning if table grows very large (>100M rows)');
    
  } catch (error) {
    console.error('❌ Migration failed:', error);
    process.exit(1);
  } finally {
    await pool.end();
  }
};

// Run migration if called directly
if (require.main === module) {
  main();
}

module.exports = {
  ensureDataBarsLookupIndex,
  ensureDataBarsFutureIdIndex,
  analyzeTable,
  main
};
