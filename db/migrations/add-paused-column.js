/**
 * Phase 1.5: Add paused column to strategy_deployments table
 * 
 * This migration adds the `paused` boolean column that is referenced
 * in signal-gen/monitoring/prometheusMetrics.js but may not exist due to
 * schema drift between dev and prod environments.
 * 
 * Uses IF NOT EXISTS to be safe for environments where column already exists.
 */

const pool = require('../../config/dbConfig');

/**
 * Check if column exists in table
 */
async function columnExists(tableName, columnName) {
  try {
    const result = await pool.query(
      `SELECT column_name 
       FROM information_schema.columns 
       WHERE table_name = $1 AND column_name = $2`,
      [tableName, columnName]
    );
    return result.rows.length > 0;
  } catch (error) {
    console.error(`Error checking column ${columnName}:`, error.message);
    return false;
  }
}

/**
 * Add paused column to strategy_deployments table
 */
async function addPausedColumn() {
  const tableName = 'strategy_deployments';
  
  try {
    // Check if table exists
    const tableCheck = await pool.query(
      `SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public' 
        AND table_name = $1
      )`,
      [tableName]
    );

    if (!tableCheck.rows[0].exists) {
      console.log(`⚠️  Table ${tableName} does not exist. Run create_strategy_deployments_table.js first.`);
      return;
    }

    console.log(`Adding paused column to ${tableName}...`);

    // Add paused column (Phase 1.5)
    if (!(await columnExists(tableName, 'paused'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN paused BOOLEAN DEFAULT false`
      );
      console.log('✅ Added paused column');
    } else {
      console.log('✅ paused column already exists');
    }

    // Also check and add status column if missing (used in many queries)
    if (!(await columnExists(tableName, 'status'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN status VARCHAR(20) DEFAULT 'active'`
      );
      console.log('✅ Added status column');
    } else {
      console.log('✅ status column already exists');
    }

    // Create index on paused column for performance
    try {
      await pool.query(
        `CREATE INDEX IF NOT EXISTS idx_strategy_deployments_paused ON ${tableName}(paused)`
      );
      console.log('✅ Created index on paused column');
    } catch (indexError) {
      // Index might already exist, which is fine
      console.log('ℹ️  Index on paused column already exists or could not be created');
    }

    console.log('✅ Phase 1.5 migration completed successfully');

  } catch (error) {
    console.error(`❌ Error adding paused column:`, error.message);
    throw error;
  }
}

/**
 * Main function
 */
async function main() {
  try {
    console.log('🚀 Starting Phase 1.5: Add paused column migration...');
    
    // Setup EST timezone first (per MIDAS standards)
    await pool.query("SET timezone TO 'America/New_York';");
    
    await addPausedColumn();
    
    console.log('✅ Phase 1.5 migration completed successfully');
    process.exit(0);
  } catch (error) {
    console.error('❌ Migration failed:', error);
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
  addPausedColumn
};
