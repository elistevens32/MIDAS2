#!/usr/bin/env node

/**
 * Migration: Fix rank column constraints
 * 
 * Issue: The mar_cap_rank, volume_rank, and price_rank columns have 
 * CHECK constraints requiring values between 100-999, but the ranking 
 * logic assigns ranks starting from 1 (where 1 = highest rank).
 * 
 * Solution: Modify the constraints to allow ranks >= 1 (or remove them).
 * We'll allow ranks from 1 to 99999 to accommodate any number of stocks.
 */

require('dotenv').config();
const pool = require('../../config/dbConfig');

async function fixRankConstraints() {
  console.log('\n🔧 Fixing Rank Column Constraints');
  console.log('='.repeat(80));
  
  try {
    // Step 1: Drop existing constraints
    console.log('\n📋 Step 1: Dropping existing rank constraints...');
    
    const dropConstraints = [
      'ALTER TABLE stock_data DROP CONSTRAINT IF EXISTS stock_data_mar_cap_rank_check;',
      'ALTER TABLE stock_data DROP CONSTRAINT IF EXISTS stock_data_volume_rank_check;',
      'ALTER TABLE stock_data DROP CONSTRAINT IF EXISTS stock_data_price_rank_check;'
    ];
    
    for (const query of dropConstraints) {
      try {
        await pool.query(query);
        console.log(`   ✅ Dropped constraint: ${query.split('DROP CONSTRAINT IF EXISTS')[1].split(';')[0].trim()}`);
      } catch (error) {
        if (error.message.includes('does not exist')) {
          console.log(`   ℹ️  Constraint already removed: ${error.message.split("constraint")[1]?.trim() || 'unknown'}`);
        } else {
          throw error;
        }
      }
    }
    
    // Step 2: Add new constraints allowing ranks >= 1
    console.log('\n📋 Step 2: Adding new rank constraints (>= 1)...');
    
    const addConstraints = [
      'ALTER TABLE stock_data ADD CONSTRAINT stock_data_mar_cap_rank_check CHECK (mar_cap_rank IS NULL OR mar_cap_rank >= 1);',
      'ALTER TABLE stock_data ADD CONSTRAINT stock_data_volume_rank_check CHECK (volume_rank IS NULL OR volume_rank >= 1);',
      'ALTER TABLE stock_data ADD CONSTRAINT stock_data_price_rank_check CHECK (price_rank IS NULL OR price_rank >= 1);'
    ];
    
    for (const query of addConstraints) {
      await pool.query(query);
      const constraintName = query.split('ADD CONSTRAINT')[1].split('CHECK')[0].trim();
      console.log(`   ✅ Added constraint: ${constraintName}`);
    }
    
    // Step 3: Verify constraints
    console.log('\n📋 Step 3: Verifying constraints...');
    
    const verifyQuery = `
      SELECT 
        conname AS constraint_name,
        pg_get_constraintdef(oid) AS constraint_definition
      FROM pg_constraint
      WHERE conrelid = 'stock_data'::regclass
        AND conname LIKE '%_rank_check'
      ORDER BY conname;
    `;
    
    const verifyResult = await pool.query(verifyQuery);
    
    if (verifyResult.rows.length > 0) {
      console.log('   ✅ Active rank constraints:');
      verifyResult.rows.forEach(row => {
        console.log(`      - ${row.constraint_name}: ${row.constraint_definition}`);
      });
    } else {
      console.log('   ⚠️  No rank constraints found');
    }
    
    console.log('\n' + '='.repeat(80));
    console.log('✅ Migration complete!');
    console.log('\n   Rank constraints now allow values >= 1 (standard ranking)');
    console.log('   You can now run the market-cap-volume-high-priority.js script');
    
  } catch (error) {
    console.error('\n❌ Migration error:', error.message);
    console.error('Stack:', error.stack);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

// Run migration if executed directly
if (require.main === module) {
  fixRankConstraints()
    .then(() => process.exit(0))
    .catch(error => {
      console.error('Fatal error:', error);
      process.exit(1);
    });
}

module.exports = { fixRankConstraints };

