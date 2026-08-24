#!/usr/bin/env node

/**
 * Reset Daily Processing Flags
 * 
 * This script resets all daily_processed flags to false in the stock_data table
 * This allows the daily data ingestion script to run again.
 */

require('dotenv').config();
const pool = require('./config/dbConfig');

const resetDailyProcessing = async () => {
  try {
    console.log('🔄 Resetting daily processing flags...\n');
    
    // Get current state
    const beforeQuery = `
      SELECT 
        COUNT(*) as total,
        SUM(CASE WHEN daily_processed = true THEN 1 ELSE 0 END) as processed,
        SUM(CASE WHEN daily_processed = false THEN 1 ELSE 0 END) as unprocessed
      FROM stock_data 
      WHERE high_priority = true
    `;
    
    const beforeResult = await pool.query(beforeQuery);
    const before = beforeResult.rows[0];
    
    console.log('📊 Before reset:');
    console.log(`   Total high-priority stocks: ${before.total}`);
    console.log(`   Already processed: ${before.processed}`);
    console.log(`   Unprocessed: ${before.unprocessed}\n`);
    
    // Reset all daily_processed flags to false
    const resetQuery = `
      UPDATE stock_data 
      SET daily_processed = false 
      WHERE high_priority = true
    `;
    
    const resetResult = await pool.query(resetQuery);
    
    console.log(`✅ Reset ${resetResult.rowCount} stocks\n`);
    
    // Get state after reset
    const afterQuery = `
      SELECT 
        COUNT(*) as total,
        SUM(CASE WHEN daily_processed = true THEN 1 ELSE 0 END) as processed,
        SUM(CASE WHEN daily_processed = false THEN 1 ELSE 0 END) as unprocessed
      FROM stock_data 
      WHERE high_priority = true
    `;
    
    const afterResult = await pool.query(afterQuery);
    const after = afterResult.rows[0];
    
    console.log('📊 After reset:');
    console.log(`   Total high-priority stocks: ${after.total}`);
    console.log(`   Already processed: ${after.processed}`);
    console.log(`   Unprocessed: ${after.unprocessed}\n`);
    
    console.log('🎯 Ready for daily data ingestion!');
    console.log('💡 You can now run the daily data ingestion script from the Jobs Monitor.');
    
  } catch (error) {
    console.error('❌ Error resetting daily processing flags:', error);
    throw error;
  } finally {
    await pool.end();
  }
};

// Run the reset
resetDailyProcessing().catch(console.error); 