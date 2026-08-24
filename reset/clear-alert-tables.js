#!/usr/bin/env node

/**
 * Clear alert-related database tables
 * This script will:
 * 1. Clear ALL records from alert_escalations
 * 2. Clear ALL records from intelligent_alerts
 * 3. Clear ALL records from system_alerts
 */

const pool = require('../config/dbConfig');

async function clearAlertTables() {
    const client = await pool.connect();
    
    try {
        console.log('🗑️  Starting alert tables clear operation...');
        
        // Test database connection
        await client.query('SELECT 1');
        console.log('✅ Database connected');
        
        // Begin transaction
        await client.query('BEGIN');
        
        const tables = ['alert_escalations', 'intelligent_alerts', 'system_alerts'];
        const results = {};
        
        // Get counts before operations
        console.log('\n📊 Getting record counts before clearing...');
        for (const table of tables) {
            try {
                const beforeCount = await client.query(
                    `SELECT COUNT(*) as count FROM ${table}`
                );
                results[table] = {
                    before: parseInt(beforeCount.rows[0].count)
                };
                console.log(`   ${table}: ${results[table].before} records`);
            } catch (error) {
                console.error(`   ⚠️  Error counting ${table}:`, error.message);
                results[table] = {
                    before: 0,
                    error: error.message
                };
            }
        }
        
        // Clear all tables using TRUNCATE for better performance
        console.log('\n🗑️  Clearing tables...');
        for (const table of tables) {
            try {
                // Use TRUNCATE for better performance with large tables
                await client.query(`TRUNCATE TABLE ${table} CASCADE`);
                results[table].deleted = results[table].before;
                console.log(`   ✅ Cleared ${results[table].before} records from ${table}`);
            } catch (error) {
                console.error(`   ❌ Error clearing ${table}:`, error.message);
                results[table].error = error.message;
            }
        }
        
        // Commit transaction
        await client.query('COMMIT');
        console.log('\n✅ Transaction committed successfully');
        
        // Get counts after operations
        console.log('\n📊 Getting record counts after clearing...');
        for (const table of tables) {
            try {
                const afterCount = await client.query(
                    `SELECT COUNT(*) as count FROM ${table}`
                );
                results[table].after = parseInt(afterCount.rows[0].count);
                console.log(`   ${table}: ${results[table].after} records`);
            } catch (error) {
                console.error(`   ⚠️  Error counting ${table}:`, error.message);
                results[table].after = 0;
            }
        }
        
        // Summary
        console.log('\n📊 Summary:');
        for (const table of tables) {
            if (results[table].error) {
                console.log(`   ${table}: ❌ Error - ${results[table].error}`);
            } else {
                console.log(`   ${table}: ${results[table].before} → ${results[table].after} records (${results[table].deleted || 0} deleted)`);
            }
        }
        
        return {
            success: true,
            data: results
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
    clearAlertTables()
        .then(result => {
            if (result.success) {
                console.log('\n🎯 All operations completed successfully!');
                process.exit(0);
            } else {
                console.log('❌ Failed to complete operations');
                process.exit(1);
            }
        })
        .catch(error => {
            console.error('❌ Script failed:', error);
            process.exit(1);
        });
}

module.exports = clearAlertTables;

