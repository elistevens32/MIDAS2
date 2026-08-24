/**
 * Clear all records from min5_massive_future_history table
 * 
 * Usage:
 *   node scripts/cleanup/clear-min5-futures-history.js
 */

require('dotenv').config();
const pool = require('../../config/dbConfig');

async function clearTable() {
  try {
    console.log('🗑️  Clearing all records from min5_massive_future_history...');
    
    // Get count before deletion
    const countResult = await pool.query('SELECT COUNT(*) as count FROM min5_massive_future_history');
    const recordCount = parseInt(countResult.rows[0].count || 0);
    
    if (recordCount === 0) {
      console.log('✅ Table is already empty. No records to delete.');
      return;
    }
    
    console.log(`   Found ${recordCount.toLocaleString()} records to delete...`);
    
    // Delete all records
    const deleteResult = await pool.query('DELETE FROM min5_massive_future_history');
    
    console.log(`✅ Successfully deleted ${recordCount.toLocaleString()} records from min5_massive_future_history`);
    
  } catch (error) {
    console.error('❌ Error clearing table:', error.message);
    console.error(error.stack);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

// Run script
clearTable();

