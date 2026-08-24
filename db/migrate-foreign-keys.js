#!/usr/bin/env node

/**
 * Foreign Key Constraints Migration Script for MIDAS Phase 2
 * 
 * This script adds foreign key constraints to ensure data integrity
 * and prevent orphaned records in the database.
 */

const pool = require('../config/dbConfig');

console.log('🔗 MIDAS Foreign Key Constraints Migration');
console.log('==========================================\n');

// Foreign key constraints to add
const foreignKeys = [
  {
    name: 'fk_daily_massive_stock_history_stock_id',
    table: 'daily_massive_stock_history',
    column: 'stock_id',
    referencedTable: 'stock_data',
    referencedColumn: 'id',
    description: 'Ensure stock history references valid stocks'
  },
  {
    name: 'fk_volume_price_buckets_stock_id',
    table: 'volume_price_buckets',
    column: 'stock_id',
    referencedTable: 'stock_data',
    referencedColumn: 'id',
    description: 'Ensure volume buckets reference valid stocks'
  },
  {
    name: 'fk_volume_levels_stock_id',
    table: 'volume_levels',
    column: 'stock_id',
    referencedTable: 'stock_data',
    referencedColumn: 'id',
    description: 'Ensure volume levels reference valid stocks'
  },
  {
    name: 'fk_volume_levels_volume_price_bucket_id',
    table: 'volume_levels',
    column: 'volume_price_bucket_id',
    referencedTable: 'volume_price_buckets',
    referencedColumn: 'id',
    description: 'Ensure volume levels reference valid buckets'
  },
  {
    name: 'fk_volume_levels_volume_limits_id',
    table: 'volume_levels',
    column: 'volume_limits_id',
    referencedTable: 'volume_limits',
    referencedColumn: 'id',
    description: 'Ensure volume levels reference valid limits'
  },
  {
    name: 'fk_stock_quality_scores_stock_id',
    table: 'stock_quality_scores',
    column: 'stock_id',
    referencedTable: 'stock_data',
    referencedColumn: 'id',
    description: 'Ensure quality scores reference valid stocks'
  },
  {
    name: 'fk_option_cycle_calculations_option_cycle_id',
    table: 'option_cycle_calculations',
    column: 'option_cycle_id',
    referencedTable: 'option_cycles',
    referencedColumn: 'id',
    description: 'Ensure option calculations reference valid cycles',
    optional: true // This table might not exist yet
  }
];

// Function to check if foreign key exists
async function foreignKeyExists(constraintName) {
  try {
    const query = `
      SELECT EXISTS (
        SELECT FROM information_schema.table_constraints 
        WHERE constraint_name = $1 
        AND constraint_type = 'FOREIGN KEY'
      );
    `;
    const result = await pool.query(query, [constraintName]);
    return result.rows[0].exists;
  } catch (error) {
    console.error(`❌ Error checking foreign key ${constraintName}:`, error.message);
    return false;
  }
}

// Function to check if referenced table exists
async function tableExists(tableName) {
  try {
    const query = `
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_name = $1 
        AND table_schema = 'public'
      );
    `;
    const result = await pool.query(query, [tableName]);
    return result.rows[0].exists;
  } catch (error) {
    console.error(`❌ Error checking table ${tableName}:`, error.message);
    return false;
  }
}

// Function to check for orphaned records
async function checkOrphanedRecords(fk) {
  try {
    const query = `
      SELECT COUNT(*) as orphaned_count
      FROM ${fk.table} t1
      LEFT JOIN ${fk.referencedTable} t2 ON t1.${fk.column} = t2.${fk.referencedColumn}
      WHERE t1.${fk.column} IS NOT NULL 
      AND t2.${fk.referencedColumn} IS NULL
    `;
    
    const result = await pool.query(query);
    return parseInt(result.rows[0].orphaned_count);
  } catch (error) {
    console.error(`❌ Error checking orphaned records for ${fk.name}:`, error.message);
    return -1;
  }
}

// Function to create foreign key constraint
async function createForeignKey(fk) {
  try {
    const exists = await foreignKeyExists(fk.name);
    
    if (exists) {
      console.log(`   ⏭️  Foreign key ${fk.name} already exists, skipping`);
      return { success: true, skipped: true };
    }
    
    // Check if referenced table exists
    const referencedTableExists = await tableExists(fk.referencedTable);
    if (!referencedTableExists) {
      if (fk.optional) {
        console.log(`   ⏭️  Referenced table ${fk.referencedTable} doesn't exist, skipping optional constraint`);
        return { success: true, skipped: true };
      } else {
        throw new Error(`Referenced table ${fk.referencedTable} does not exist`);
      }
    }
    
    // Check for orphaned records
    const orphanedCount = await checkOrphanedRecords(fk);
    if (orphanedCount > 0) {
      console.log(`   ⚠️  Found ${orphanedCount} orphaned records in ${fk.table}`);
      console.log(`   💡 Consider cleaning up orphaned records before adding constraint`);
      
      // For now, we'll proceed but log the warning
      console.log(`   🔨 Proceeding with constraint creation (orphaned records will cause constraint violation)`);
    }
    
    const createQuery = `
      ALTER TABLE ${fk.table} 
      ADD CONSTRAINT ${fk.name} 
      FOREIGN KEY (${fk.column}) 
      REFERENCES ${fk.referencedTable}(${fk.referencedColumn})
    `;
    
    console.log(`   🔨 Creating foreign key: ${fk.name}`);
    console.log(`      Query: ${createQuery}`);
    
    await pool.query(createQuery);
    
    console.log(`   ✅ Foreign key ${fk.name} created successfully`);
    return { success: true, created: true };
    
  } catch (error) {
    console.error(`   ❌ Error creating foreign key ${fk.name}:`, error.message);
    return { success: false, error: error.message };
  }
}

// Function to clean up orphaned records
async function cleanupOrphanedRecords(fk) {
  try {
    const orphanedCount = await checkOrphanedRecords(fk);
    
    if (orphanedCount <= 0) {
      console.log(`   ✅ No orphaned records found in ${fk.table}`);
      return { success: true, cleaned: 0 };
    }
    
    console.log(`   🧹 Cleaning up ${orphanedCount} orphaned records in ${fk.table}`);
    
    const deleteQuery = `
      DELETE FROM ${fk.table} 
      WHERE ${fk.column} NOT IN (
        SELECT ${fk.referencedColumn} FROM ${fk.referencedTable}
      )
    `;
    
    const result = await pool.query(deleteQuery);
    
    console.log(`   ✅ Cleaned up ${result.rowCount} orphaned records`);
    return { success: true, cleaned: result.rowCount };
    
  } catch (error) {
    console.error(`   ❌ Error cleaning up orphaned records for ${fk.name}:`, error.message);
    return { success: false, error: error.message };
  }
}

// Main migration function
async function runMigration(options = {}) {
  console.log('🚀 Starting foreign key constraints migration...\n');
  
  const results = {
    total: foreignKeys.length,
    created: 0,
    skipped: 0,
    failed: 0,
    cleaned: 0,
    errors: []
  };
  
  for (const fk of foreignKeys) {
    console.log(`🔗 Processing: ${fk.name}`);
    console.log(`   Description: ${fk.description}`);
    console.log(`   Constraint: ${fk.table}.${fk.column} -> ${fk.referencedTable}.${fk.referencedColumn}`);
    
    // Clean up orphaned records if requested
    if (options.cleanupOrphaned) {
      const cleanupResult = await cleanupOrphanedRecords(fk);
      if (cleanupResult.success) {
        results.cleaned += cleanupResult.cleaned;
      }
    }
    
    const result = await createForeignKey(fk);
    
    if (result.success) {
      if (result.created) {
        results.created++;
      } else if (result.skipped) {
        results.skipped++;
      }
    } else {
      results.failed++;
      results.errors.push({
        constraint: fk.name,
        error: result.error
      });
    }
    
    console.log(''); // Empty line for readability
  }
  
  // Summary
  console.log('📊 Migration Summary');
  console.log('===================');
  console.log(`Total constraints: ${results.total}`);
  console.log(`✅ Created: ${results.created}`);
  console.log(`⏭️  Skipped: ${results.skipped}`);
  console.log(`❌ Failed: ${results.failed}`);
  console.log(`🧹 Cleaned: ${results.cleaned} orphaned records`);
  
  if (results.errors.length > 0) {
    console.log('\n❌ Errors encountered:');
    results.errors.forEach(error => {
      console.log(`   ${error.constraint}: ${error.error}`);
    });
  }
  
  // Data integrity benefits
  console.log('\n🛡️ Data Integrity Benefits:');
  console.log('   • Prevents orphaned records');
  console.log('   • Ensures referential integrity');
  console.log('   • Prevents data corruption');
  console.log('   • Improves data quality');
  console.log('   • Enables cascade operations');
  
  return results;
}

// Run migration if called directly
if (require.main === module) {
  const args = process.argv.slice(2);
  const options = {
    cleanupOrphaned: args.includes('--cleanup')
  };
  
  if (options.cleanupOrphaned) {
    console.log('🧹 Cleanup mode enabled - will remove orphaned records\n');
  }
  
  runMigration(options)
    .then((results) => {
      if (results.failed === 0) {
        console.log('\n🎉 Foreign key constraints migration completed successfully!');
        process.exit(0);
      } else {
        console.log('\n⚠️ Migration completed with errors. Please review and fix.');
        process.exit(1);
      }
    })
    .catch((error) => {
      console.error('\n❌ Migration failed:', error.message);
      process.exit(1);
    });
}

module.exports = { runMigration, foreignKeys };
