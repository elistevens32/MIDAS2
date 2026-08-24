/**
 * Add Signal Generator columns to strategy_deployments table
 * 
 * Adds columns required for Signal Generator integration:
 * - snapshot_id (TIER-1 FIX #2)
 * - current_position (TIER-1 FIX #3)
 * - entry_bar_index (TIER-1 FIX #3)
 * - bars_since_entry (TIER-1 FIX #4)
 * - bullmq_job_id (Phase 4.3)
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
 * Add Signal Generator columns to strategy_deployments table
 */
async function addSignalGenColumns() {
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

    console.log(`Adding Signal Generator columns to ${tableName}...`);

    // Add snapshot_id (TIER-1 FIX #2)
    // NOTE: data_snapshots.id is UUID, not INTEGER
    if (!(await columnExists(tableName, 'snapshot_id'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN snapshot_id UUID REFERENCES data_snapshots(id)`
      );
      console.log('✅ Added snapshot_id column (UUID)');
    } else {
      console.log('✅ snapshot_id column already exists');
    }

    // Add current_position (TIER-1 FIX #3)
    if (!(await columnExists(tableName, 'current_position'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN current_position VARCHAR(20) DEFAULT 'flat'`
      );
      console.log('✅ Added current_position column');
    } else {
      console.log('✅ current_position column already exists');
    }

    // Add entry_bar_index (TIER-1 FIX #3)
    if (!(await columnExists(tableName, 'entry_bar_index'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN entry_bar_index INTEGER`
      );
      console.log('✅ Added entry_bar_index column');
    } else {
      console.log('✅ entry_bar_index column already exists');
    }

    // Add bars_since_entry (TIER-1 FIX #4)
    if (!(await columnExists(tableName, 'bars_since_entry'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN bars_since_entry INTEGER DEFAULT 0`
      );
      console.log('✅ Added bars_since_entry column');
    } else {
      console.log('✅ bars_since_entry column already exists');
    }

    // Add bullmq_job_id (Phase 4.3)
    if (!(await columnExists(tableName, 'bullmq_job_id'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN bullmq_job_id VARCHAR(255)`
      );
      console.log('✅ Added bullmq_job_id column');
    } else {
      console.log('✅ bullmq_job_id column already exists');
    }

    // Add strategy_id if missing (for foreign key)
    if (!(await columnExists(tableName, 'strategy_id'))) {
      // Check if strategies table exists first
      const strategiesTableCheck = await pool.query(
        `SELECT EXISTS (
          SELECT FROM information_schema.tables 
          WHERE table_schema = 'public' 
          AND table_name = 'strategies'
        )`
      );

      if (strategiesTableCheck.rows[0].exists) {
        await pool.query(
          `ALTER TABLE ${tableName} 
           ADD COLUMN strategy_id INTEGER REFERENCES strategies(id) ON DELETE CASCADE`
        );
        console.log('✅ Added strategy_id column');
      } else {
        console.log('⚠️  strategies table does not exist, skipping strategy_id column');
      }
    } else {
      console.log('✅ strategy_id column already exists');
    }

    // Create indexes
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_strategy_deployments_snapshot_id ON ${tableName}(snapshot_id)`
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_strategy_deployments_current_position ON ${tableName}(current_position)`
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_strategy_deployments_bullmq_job_id ON ${tableName}(bullmq_job_id)`
    );

    console.log('✅ Created indexes for Signal Generator columns');
    console.log('✅ Signal Generator columns added successfully');

  } catch (error) {
    console.error(`❌ Error adding Signal Generator columns:`, error.message);
    throw error;
  }
}

/**
 * Main function
 */
async function main() {
  try {
    await addSignalGenColumns();
    process.exit(0);
  } catch (error) {
    console.error('Migration failed:', error);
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
  addSignalGenColumns
};

