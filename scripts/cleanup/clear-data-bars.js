#!/usr/bin/env node
/**
 * Clear all records from data_bars table
 * 
 * WARNING: This will delete ALL data from the data_bars table.
 * This is a destructive operation that cannot be undone.
 * 
 * Usage:
 *   node scripts/cleanup/clear-data-bars.js
 */

require('dotenv').config();
const pool = require('../../config/dbConfig');

async function clearDataBars() {
  try {
    console.log('🗑️  Clearing all records from data_bars table...');
    
    // Test database connection
    await pool.query('SELECT 1');
    console.log('✅ Database connected');
    
    // Get count before deletion
    const countResult = await pool.query('SELECT COUNT(*) as count FROM data_bars');
    const recordCount = parseInt(countResult.rows[0].count || 0);
    
    if (recordCount === 0) {
      console.log('✅ Table is already empty. No records to delete.');
      return;
    }
    
    console.log(`   Found ${recordCount.toLocaleString()} records to delete...`);
    
    // Delete all records
    const deleteResult = await pool.query('DELETE FROM data_bars');
    
    // Verify deletion
    const verifyResult = await pool.query('SELECT COUNT(*) as count FROM data_bars');
    const remainingCount = parseInt(verifyResult.rows[0].count || 0);
    
    if (remainingCount === 0) {
      console.log(`✅ Successfully deleted ${recordCount.toLocaleString()} records from data_bars`);
    } else {
      console.log(`⚠️  Warning: ${remainingCount.toLocaleString()} records still remain in data_bars`);
    }
    
  } catch (error) {
    console.error('❌ Error clearing data_bars table:', error.message);
    console.error(error.stack);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

// Run script
clearDataBars();






