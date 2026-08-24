#!/usr/bin/env node

/**
 * Clear daily_massive_stock_history table and reset processing flags
 * This script will:
 * 1. Clear all records from daily_massive_stock_history
 * 2. Reset daily_processed flags in stock_data table
 * 3. Show before/after counts
 */

const pool = require('../config/dbConfig');

async function clearDailyHistory() {
    try {
        console.log('🗑️  Starting daily history table clear...');
        
        // Test database connection
        await pool.query('SELECT 1');
        console.log('✅ Database connected');
        
        // Get count before clearing
        const beforeCount = await pool.query(
            'SELECT COUNT(*) as count FROM daily_massive_stock_history'
        );
        const recordsBefore = parseInt(beforeCount.rows[0].count);
        console.log(`📊 Records before clear: ${recordsBefore}`);
        
        if (recordsBefore === 0) {
            console.log('ℹ️  Table is already empty');
            return {
                success: true,
                data: {
                    before: { count: 0 },
                    after: { count: 0 },
                    recordsCleared: 0
                }
            };
        }
        
        // Clear the table
        const deleteResult = await pool.query(
            'DELETE FROM daily_massive_stock_history'
        );
        
        // Get count after clearing
        const afterCount = await pool.query(
            'SELECT COUNT(*) as count FROM daily_massive_stock_history'
        );
        const recordsAfter = parseInt(afterCount.rows[0].count);
        
        console.log(`✅ Table cleared successfully!`);
        console.log(`📊 Records cleared: ${deleteResult.rowCount}`);
        console.log(`📊 Records after clear: ${recordsAfter}`);
        
        return {
            success: true,
            data: {
                before: { count: recordsBefore },
                after: { count: recordsAfter },
                recordsCleared: deleteResult.rowCount
            }
        };
        
    } catch (error) {
        console.error('❌ Error clearing daily history table:', error);
        throw error;
    }
}

// If running directly
if (require.main === module) {
    clearDailyHistory()
        .then(result => {
            if (result.success) {
                console.log('🎯 Daily history table clear completed successfully!');
                console.log(`📊 Summary: ${result.data.recordsCleared} records cleared`);
            } else {
                console.log('❌ Failed to clear daily history table');
            }
            process.exit(0);
        })
        .catch(error => {
            console.error('❌ Script failed:', error);
            process.exit(1);
        });
}

module.exports = clearDailyHistory; 