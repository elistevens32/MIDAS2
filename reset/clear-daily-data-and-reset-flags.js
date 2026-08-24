#!/usr/bin/env node

/**
 * Clear daily_massive_stock_history table and reset daily_processed flags
 * This script will:
 * 1. Clear ALL records from daily_massive_stock_history
 * 2. Set ALL daily_processed values to 'false' in stock_data table
 */

const pool = require('../config/dbConfig');

async function clearDailyDataAndResetFlags() {
    const client = await pool.connect();
    
    try {
        console.log('🗑️  Starting database operations...');
        
        // Test database connection
        await client.query('SELECT 1');
        console.log('✅ Database connected');
        
        // Begin transaction
        await client.query('BEGIN');
        
        // Get counts before operations
        const beforeHistoryCount = await client.query(
            'SELECT COUNT(*) as count FROM daily_massive_stock_history'
        );
        const recordsBeforeHistory = parseInt(beforeHistoryCount.rows[0].count);
        console.log(`📊 Records in daily_massive_stock_history before clear: ${recordsBeforeHistory}`);
        
        const beforeProcessedCount = await client.query(
            `SELECT COUNT(*) as count FROM stock_data WHERE daily_processed = true`
        );
        const recordsBeforeProcessed = parseInt(beforeProcessedCount.rows[0].count);
        console.log(`📊 Records with daily_processed = true before reset: ${recordsBeforeProcessed}`);
        
        // Clear all records from daily_massive_stock_history
        console.log('🗑️  Clearing all records from daily_massive_stock_history...');
        const deleteResult = await client.query(
            'DELETE FROM daily_massive_stock_history'
        );
        console.log(`✅ Cleared ${deleteResult.rowCount} records from daily_massive_stock_history`);
        
        // Set all daily_processed values to false in stock_data
        console.log('🔄 Resetting all daily_processed flags to false...');
        const updateResult = await client.query(
            "UPDATE stock_data SET daily_processed = false"
        );
        console.log(`✅ Updated ${updateResult.rowCount} records in stock_data`);
        
        // Commit transaction
        await client.query('COMMIT');
        console.log('✅ Transaction committed successfully');
        
        // Get counts after operations
        const afterHistoryCount = await client.query(
            'SELECT COUNT(*) as count FROM daily_massive_stock_history'
        );
        const recordsAfterHistory = parseInt(afterHistoryCount.rows[0].count);
        
        const afterProcessedCount = await client.query(
            `SELECT COUNT(*) as count FROM stock_data WHERE daily_processed = true`
        );
        const recordsAfterProcessed = parseInt(afterProcessedCount.rows[0].count);
        
        console.log('\n📊 Summary:');
        console.log(`   daily_massive_stock_history: ${recordsBeforeHistory} → ${recordsAfterHistory} records`);
        console.log(`   stock_data daily_processed=true: ${recordsBeforeProcessed} → ${recordsAfterProcessed} records`);
        
        return {
            success: true,
            data: {
                historyCleared: deleteResult.rowCount,
                flagsReset: updateResult.rowCount
            }
        };
        
    } catch (error) {
        // Rollback transaction on error
        await client.query('ROLLBACK');
        console.error('❌ Error during operations:', error);
        throw error;
    } finally {
        client.release();
    }
}

// If running directly
if (require.main === module) {
    clearDailyDataAndResetFlags()
        .then(result => {
            if (result.success) {
                console.log('\n🎯 All operations completed successfully!');
                console.log(`   ✅ Cleared ${result.data.historyCleared} records from daily_massive_stock_history`);
                console.log(`   ✅ Reset ${result.data.flagsReset} daily_processed flags in stock_data`);
            } else {
                console.log('❌ Failed to complete operations');
            }
            process.exit(0);
        })
        .catch(error => {
            console.error('❌ Script failed:', error);
            process.exit(1);
        });
}

module.exports = clearDailyDataAndResetFlags;

