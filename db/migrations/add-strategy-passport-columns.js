/**
 * Add Strategy Passport Columns to Strategies Table
 * 
 * Phase 5: Database Schema Updates
 * 
 * This migration adds columns to the strategies table to support Strategy Passport ingestion:
 * - passport_id: Unique identifier from Strategy Passport JSON (for idempotency)
 * - passport_version: Schema version of the Strategy Passport
 * - passport_created_at: Timestamp when passport was created in Python Alpha Miner
 * - raw_passport_json: Full Strategy Passport JSON for audit/debugging
 * - status: Strategy status (draft, active, archived)
 * 
 * ⚠️ CRITICAL: This does NOT modify existing columns or data.
 * All existing strategies will have NULL values for new columns (backward compatible).
 */

const pool = require('../../config/dbConfig');

/**
 * Check if a column exists in a table
 */
async function columnExists(tableName, columnName) {
  const query = `
    SELECT EXISTS (
      SELECT FROM information_schema.columns 
      WHERE table_schema = 'public' 
      AND table_name = $1
      AND column_name = $2
    );
  `;
  try {
    const result = await pool.query(query, [tableName, columnName]);
    return result.rows[0].exists;
  } catch (error) {
    console.error(`Error checking if column ${tableName}.${columnName} exists:`, error);
    return false;
  }
}

/**
 * Check if a table exists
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
 * Add column if it doesn't exist
 */
async function addColumnIfNotExists(tableName, columnName, columnDefinition) {
  const exists = await columnExists(tableName, columnName);
  if (exists) {
    console.log(`  ℹ️  Column ${tableName}.${columnName} already exists, skipping`);
    return false;
  }
  
  try {
    await pool.query(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDefinition};`);
    console.log(`  ✅ Added column: ${tableName}.${columnName}`);
    return true;
  } catch (error) {
    console.error(`  ❌ Error adding column ${tableName}.${columnName}:`, error);
    throw error;
  }
}

/**
 * Add index if it doesn't exist
 */
async function addIndexIfNotExists(indexName, indexDefinition) {
  try {
    await pool.query(`CREATE INDEX IF NOT EXISTS ${indexName} ON ${indexDefinition};`);
    console.log(`  ✅ Created/verified index: ${indexName}`);
    return true;
  } catch (error) {
    console.error(`  ❌ Error creating index ${indexName}:`, error);
    throw error;
  }
}

/**
 * Main migration function
 */
async function addStrategyPassportColumns() {
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');
    
    console.log('📊 Adding Strategy Passport columns to strategies table...\n');
    
    // Verify strategies table exists
    if (!(await tableExists('strategies'))) {
      throw new Error('strategies table does not exist. Run create_strategies_table.js first.');
    }
    
    // Add passport_id column (unique identifier for idempotency)
    await addColumnIfNotExists(
      'strategies',
      'passport_id',
      'VARCHAR(255) UNIQUE'
    );
    
    // Add passport_version column (schema version tracking)
    await addColumnIfNotExists(
      'strategies',
      'passport_version',
      'VARCHAR(50)'
    );
    
    // Add passport_created_at column (timestamp from Python Alpha Miner)
    await addColumnIfNotExists(
      'strategies',
      'passport_created_at',
      'TIMESTAMP WITH TIME ZONE'
    );
    
    // Add raw_passport_json column (full passport for audit/debugging)
    await addColumnIfNotExists(
      'strategies',
      'raw_passport_json',
      'JSONB'
    );
    
    // Add status column with constraint
    await addColumnIfNotExists(
      'strategies',
      'status',
      "VARCHAR(20) DEFAULT 'draft'"
    );
    
    // Add status constraint if it doesn't exist
    try {
      await client.query(`
        ALTER TABLE strategies 
        ADD CONSTRAINT check_status 
        CHECK (status IN ('draft', 'active', 'archived'));
      `);
      console.log(`  ✅ Added status constraint`);
    } catch (error) {
      // Constraint might already exist, check error message
      if (error.message.includes('already exists') || error.message.includes('duplicate')) {
        console.log(`  ℹ️  Status constraint already exists, skipping`);
      } else {
        throw error;
      }
    }
    
    // Create indexes for fast lookups
    console.log('\n📊 Creating indexes...');
    await addIndexIfNotExists(
      'idx_strategies_passport_id',
      'strategies(passport_id)'
    );
    await addIndexIfNotExists(
      'idx_strategies_status',
      'strategies(status)'
    );
    
    await client.query('COMMIT');
    
    console.log('\n' + '='.repeat(80));
    console.log('✅ Migration completed successfully');
    console.log('='.repeat(80) + '\n');
    
    // Verify columns were added
    console.log('📊 Verifying added columns...');
    const columns = [
      'passport_id',
      'passport_version',
      'passport_created_at',
      'raw_passport_json',
      'status'
    ];
    
    for (const column of columns) {
      const exists = await columnExists('strategies', column);
      if (exists) {
        console.log(`  ✅ Column '${column}' exists`);
      } else {
        console.log(`  ⚠️  Column '${column}' NOT found (unexpected)`);
      }
    }
    
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Error during migration:', error);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Rollback function (removes columns - for testing only)
 * 
 * ⚠️ WARNING: This removes columns and any data in them.
 * Use only for testing.
 */
async function rollbackStrategyPassportColumns() {
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');
    
    console.log('↩️  Rolling back Strategy Passport columns...\n');
    console.log('⚠️  WARNING: This removes columns and any data in them.\n');
    
    // Remove constraint first
    try {
      await client.query(`ALTER TABLE strategies DROP CONSTRAINT IF EXISTS check_status;`);
      console.log('  ✅ Removed status constraint');
    } catch (error) {
      console.log(`  ℹ️  Status constraint does not exist or already removed`);
    }
    
    // Remove indexes
    try {
      await client.query(`DROP INDEX IF EXISTS idx_strategies_passport_id;`);
      console.log('  ✅ Removed index: idx_strategies_passport_id');
    } catch (error) {
      console.log(`  ℹ️  Index idx_strategies_passport_id does not exist`);
    }
    
    try {
      await client.query(`DROP INDEX IF EXISTS idx_strategies_status;`);
      console.log('  ✅ Removed index: idx_strategies_status');
    } catch (error) {
      console.log(`  ℹ️  Index idx_strategies_status does not exist`);
    }
    
    // Remove columns
    const columns = [
      'passport_id',
      'passport_version',
      'passport_created_at',
      'raw_passport_json',
      'status'
    ];
    
    for (const column of columns) {
      try {
        await client.query(`ALTER TABLE strategies DROP COLUMN IF EXISTS ${column};`);
        console.log(`  ✅ Removed column: ${column}`);
      } catch (error) {
        console.log(`  ⚠️  Error removing column ${column}: ${error.message}`);
      }
    }
    
    await client.query('COMMIT');
    console.log('\n✅ Rollback completed');
    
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
    rollbackStrategyPassportColumns()
      .then(() => {
        console.log('✅ Rollback completed');
        process.exit(0);
      })
      .catch((error) => {
        console.error('❌ Rollback failed:', error);
        process.exit(1);
      });
  } else {
    addStrategyPassportColumns()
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
  addStrategyPassportColumns,
  rollbackStrategyPassportColumns
};
