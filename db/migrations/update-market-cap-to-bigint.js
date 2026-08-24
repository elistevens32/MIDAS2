#!/usr/bin/env node

/**
 * Database Migration: Update market_cap Column Type
 * 
 * This migration converts the market_cap column from VARCHAR(25) to BIGINT
 * to support numeric ranking operations as required by the Market Cap & Volume
 * High Priority implementation plan.
 * 
 * Phase 0.1 of MARKET_CAP_VOLUME_HIGH_PRIORITY.md
 */

require('dotenv').config();
const pool = require('../../config/dbConfig');

// Function to check if a column exists and get its data type
const getColumnType = async (pool, tableName, columnName) => {
  const query = `
    SELECT data_type, character_maximum_length
    FROM information_schema.columns 
    WHERE table_schema = 'public'
      AND table_name = $1
      AND column_name = $2
  `;
  try {
    const result = await pool.query(query, [tableName, columnName]);
    if (result.rows.length === 0) {
      return null;
    }
    return {
      dataType: result.rows[0].data_type,
      maxLength: result.rows[0].character_maximum_length
    };
  } catch (error) {
    console.error(`Error checking column ${columnName}:`, error);
    return null;
  }
};

/**
 * Main migration function
 */
const runMigration = async () => {
  console.log('🚀 Starting market_cap Column Type Migration...');
  console.log('='.repeat(60));
  
  try {
    const tableName = 'stock_data';
    const columnName = 'market_cap';
    
    // Step 1: Check current column type
    console.log(`\n📊 Step 1: Checking current ${columnName} column type...`);
    const columnInfo = await getColumnType(pool, tableName, columnName);
    
    if (!columnInfo) {
      console.log(`❌ Column ${columnName} does not exist in ${tableName}`);
      console.log('   Run seed-app/1-create-db-tables.js first to create the table.');
      return;
    }
    
    console.log(`   Current type: ${columnInfo.dataType}${columnInfo.maxLength ? `(${columnInfo.maxLength})` : ''}`);
    
    // Step 2: Check if already BIGINT
    if (columnInfo.dataType === 'bigint') {
      console.log(`✅ Column ${columnName} is already BIGINT - no migration needed`);
      return;
    }
    
    // Step 3: Convert VARCHAR to BIGINT
    if (columnInfo.dataType === 'character varying' || columnInfo.dataType === 'varchar') {
      console.log(`\n📊 Step 2: Converting ${columnName} from VARCHAR to BIGINT...`);
      console.log('   Note: This will attempt to convert existing values.');
      console.log('   Values that cannot be converted will be set to NULL.');
      
      try {
        // First, set invalid values to NULL
        await pool.query(`
          UPDATE ${tableName}
          SET ${columnName} = NULL
          WHERE ${columnName} IS NOT NULL
            AND ${columnName} !~ '^[0-9]+$'
        `);
        
        console.log('   ✅ Cleaned invalid non-numeric values');
        
        // Convert to BIGINT using USING clause
        await pool.query(`
          ALTER TABLE ${tableName}
          ALTER COLUMN ${columnName} TYPE BIGINT
          USING CASE 
            WHEN ${columnName} ~ '^[0-9]+$' THEN ${columnName}::BIGINT
            ELSE NULL
          END
        `);
        
        console.log(`✅ Successfully converted ${columnName} to BIGINT`);
        
      } catch (error) {
        console.error(`❌ Error converting column:`, error.message);
        throw error;
      }
    } else {
      console.log(`⚠️  Column ${columnName} has unexpected type: ${columnInfo.dataType}`);
      console.log('   Expected VARCHAR or BIGINT. Manual intervention may be required.');
      return;
    }
    
    // Step 4: Verify conversion
    console.log(`\n📊 Step 3: Verifying conversion...`);
    const newColumnInfo = await getColumnType(pool, tableName, columnName);
    if (newColumnInfo && newColumnInfo.dataType === 'bigint') {
      console.log(`✅ Verification successful: ${columnName} is now BIGINT`);
      
      // Count records with market_cap
      const countResult = await pool.query(`
        SELECT 
          COUNT(*) as total_records,
          COUNT(${columnName}) as records_with_market_cap
        FROM ${tableName}
      `);
      
      console.log(`   Total records: ${countResult.rows[0].total_records}`);
      console.log(`   Records with market_cap: ${countResult.rows[0].records_with_market_cap}`);
      
    } else {
      console.error(`❌ Verification failed: column type is ${newColumnInfo?.dataType || 'unknown'}`);
      throw new Error('Column type conversion verification failed');
    }
    
    console.log('\n✅ Migration completed successfully!');
    
  } catch (error) {
    console.error('\n❌ Migration failed:', error);
    throw error;
  } finally {
    await pool.end();
  }
};

// Run the migration
if (require.main === module) {
  runMigration().then(() => {
    console.log('🎉 Market cap column migration completed successfully!');
    process.exit(0);
  }).catch(error => {
    console.error('❌ Migration failed:', error);
    process.exit(1);
  });
}

module.exports = { runMigration };

