/**
 * Remove Alpha Miner & Run Engine Specific Tables
 * 
 * This migration removes tables that are specific to Alpha Miner and Run Engine:
 * - alpha_research_logs (Alpha Miner specific)
 * - runs (Run Engine specific - if exists)
 * - backtest_results (Run Engine specific - if exists)
 * - run_parameters (Run Engine specific - if exists)
 * 
 * ⚠️ CRITICAL: This does NOT remove shared infrastructure tables:
 * - data_bars (shared - used by Signal Gen, Backtester, Forecast Engine)
 * - data_snapshots (shared - used by Signal Gen, Backtester)
 * - strategies (used by Signal Gen via strategy_deployments)
 * - strategy_deployments (used by Signal Gen)
 * - All data ingestion tables (us_index_futures, futures, ingestion_runs, etc.)
 * 
 * Note: backtest_runs and backtest_trades are used by Signal Gen Backtester and should NOT be removed.
 */

const pool = require('../../config/dbConfig');

/**
 * Check if table exists
 */
async function tableExists(tableName) {
  const query = `
    SELECT EXISTS (
      SELECT FROM information_schema.tables 
      WHERE table_schema = 'public' 
      AND table_name = $1
    );
  `;
  try {
    const result = await pool.query(query, [tableName]);
    return result.rows[0].exists;
  } catch (error) {
    console.error(`Error checking if table ${tableName} exists:`, error);
    return false;
  }
}

/**
 * Drop table if it exists
 */
async function dropTableIfExists(tableName) {
  const exists = await tableExists(tableName);
  if (exists) {
    try {
      await pool.query(`DROP TABLE IF EXISTS ${tableName} CASCADE;`);
      console.log(`✅ Dropped table: ${tableName}`);
      return true;
    } catch (error) {
      console.error(`❌ Error dropping table ${tableName}:`, error);
      throw error;
    }
  } else {
    console.log(`ℹ️  Table ${tableName} does not exist, skipping`);
    return false;
  }
}

/**
 * Main migration function
 */
async function removeAlphaMinerRunEngineTables() {
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');
    
    console.log('🗑️  Removing Alpha Miner & Run Engine specific tables...\n');
    
    // Tables to remove
    const tablesToRemove = [
      // Alpha Miner specific
      'alpha_research_logs',
      
      // Run Engine specific (old naming - may not exist)
      'runs',
      'backtest_results',
      'run_parameters'
    ];
    
    const droppedTables = [];
    
    for (const tableName of tablesToRemove) {
      const dropped = await dropTableIfExists(tableName);
      if (dropped) {
        droppedTables.push(tableName);
      }
    }
    
    // Verify shared tables still exist
    console.log('\n✅ Verifying shared infrastructure tables are preserved...');
    const sharedTables = [
      'data_bars',
      'data_snapshots',
      'strategies',
      'strategy_deployments',
      'us_index_futures',
      'futures',
      'ingestion_runs'
    ];
    
    for (const tableName of sharedTables) {
      const exists = await tableExists(tableName);
      if (exists) {
        console.log(`  ✅ ${tableName} exists (preserved)`);
      } else {
        console.log(`  ⚠️  ${tableName} does not exist (may not have been created yet)`);
      }
    }
    
    await client.query('COMMIT');
    
    console.log('\n' + '='.repeat(80));
    console.log('Migration Summary:');
    console.log(`  Tables dropped: ${droppedTables.length}`);
    if (droppedTables.length > 0) {
      droppedTables.forEach(table => {
        console.log(`    - ${table}`);
      });
    }
    console.log('='.repeat(80) + '\n');
    
    console.log('✅ Migration completed successfully');
    
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Error during migration:', error);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Rollback function (recreates tables - for testing only)
 * 
 * ⚠️ WARNING: This rollback recreates tables with minimal schema.
 * It does NOT restore data. Use only for testing.
 */
async function rollbackAlphaMinerRunEngineTables() {
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');
    
    console.log('↩️  Rolling back Alpha Miner & Run Engine table removal...\n');
    console.log('⚠️  WARNING: This recreates tables with minimal schema. Data is NOT restored.\n');
    
    // Recreate alpha_research_logs (minimal schema)
    if (!(await tableExists('alpha_research_logs'))) {
      await client.query(`
        CREATE TABLE alpha_research_logs (
          id SERIAL PRIMARY KEY,
          research_type VARCHAR(50) NOT NULL DEFAULT 'weekly',
          triggered_at TIMESTAMPTZ NOT NULL,
          status VARCHAR(50) NOT NULL DEFAULT 'triggered',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      console.log('✅ Recreated table: alpha_research_logs');
    }
    
    // Note: Not recreating runs, backtest_results, run_parameters as they may not have existed
    // and their schema is complex. If needed, restore from backup.
    
    await client.query('COMMIT');
    console.log('\n✅ Rollback completed (minimal schema only)');
    
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Error during rollback:', error);
    throw error;
  } finally {
    client.release();
  }
}

// Run migration if called directly
if (require.main === module) {
  const args = process.argv.slice(2);
  const command = args[0] || 'migrate';
  
  if (command === 'rollback') {
    rollbackAlphaMinerRunEngineTables()
      .then(() => {
        console.log('✅ Rollback completed');
        process.exit(0);
      })
      .catch((error) => {
        console.error('❌ Rollback failed:', error);
        process.exit(1);
      });
  } else {
    removeAlphaMinerRunEngineTables()
      .then(() => {
        console.log('✅ Migration completed');
        process.exit(0);
      })
      .catch((error) => {
        console.error('❌ Migration failed:', error);
        process.exit(1);
      });
  }
}

module.exports = { 
  removeAlphaMinerRunEngineTables,
  rollbackAlphaMinerRunEngineTables
};
