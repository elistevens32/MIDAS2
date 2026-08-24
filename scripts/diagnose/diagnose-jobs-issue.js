#!/usr/bin/env node

/**
 * Diagnostic script to check why polygon jobs aren't processing
 */

const { dataIngestionQueue } = require('../../jobs/queues');
const pool = require('../../config/dbConfig');

async function diagnose() {
    console.log('🔍 Diagnosing Polygon Jobs Issue...\n');
    
    try {
        // 1. Check queue status
        console.log('1️⃣  Checking Queue Status:');
        const counts = await dataIngestionQueue.getJobCounts();
        console.log(`   Waiting: ${counts.waiting || 0}`);
        console.log(`   Active: ${counts.active || 0}`);
        console.log(`   Completed: ${counts.completed || 0}`);
        console.log(`   Failed: ${counts.failed || 0}`);
        console.log(`   Delayed: ${counts.delayed || 0}`);
        
        // 2. Check if workers are running
        console.log('\n2️⃣  Checking Workers:');
        try {
            const { dataIngestionWorker } = require('../../jobs/workers');
            if (dataIngestionWorker) {
                console.log('   ✅ dataIngestionWorker module loaded');
                // Check if worker is actually processing
                console.log('   ℹ️  Note: Workers now start via the unified jobs/start-workers.js entrypoint (or PM2 midas-workers process)');
            }
        } catch (err) {
            console.log(`   ❌ Error loading workers: ${err.message}`);
        }
        
        // 3. Check database for daily_massive_stock_history
        console.log('\n3️⃣  Checking Database:');
        const historyCount = await pool.query('SELECT COUNT(*) as count FROM daily_massive_stock_history');
        console.log(`   Records in daily_massive_stock_history: ${parseInt(historyCount.rows[0].count)}`);
        
        // 4. Check stock_data daily_processed flags
        const processedCount = await pool.query('SELECT COUNT(*) as count FROM stock_data WHERE daily_processed = true');
        const unprocessedCount = await pool.query('SELECT COUNT(*) as count FROM stock_data WHERE daily_processed = false AND high_priority = true');
        console.log(`   Stocks with daily_processed = true: ${parseInt(processedCount.rows[0].count)}`);
        console.log(`   High-priority stocks with daily_processed = false: ${parseInt(unprocessedCount.rows[0].count)}`);
        
        // 5. Check recent jobs in Redis (if accessible)
        console.log('\n4️⃣  Checking Redis Keys:');
        try {
            const redis = require('../../config/redisConfig');
            const client = redis.createClient ? redis.createClient() : redis;
            
            if (client && typeof client.keys === 'function') {
                // Try to get keys (this might require auth)
                console.log('   ℹ️  Redis connection available');
            } else {
                console.log('   ℹ️  Redis connection check skipped');
            }
        } catch (err) {
            console.log(`   ⚠️  Redis check skipped: ${err.message}`);
        }
        
        // 6. Check for completed/failed jobs
        console.log('\n5️⃣  Checking Recent Job History:');
        const completed = await dataIngestionQueue.getJobs(['completed'], 0, 10);
        const failed = await dataIngestionQueue.getJobs(['failed'], 0, 10);
        
        console.log(`   Recently completed: ${completed.length}`);
        completed.forEach((job, i) => {
            if (i < 3) {
                console.log(`     - ${job.id}: ${job.name} (${job.data?.type || 'N/A'})`);
            }
        });
        
        console.log(`   Recently failed: ${failed.length}`);
        failed.forEach((job, i) => {
            if (i < 3) {
                console.log(`     - ${job.id}: ${job.name} - ${job.failedReason || 'Unknown error'}`);
            }
        });
        
        // Summary
        console.log('\n📊 Summary:');
        if (counts.waiting === 0 && counts.active === 0 && counts.completed === 0) {
            console.log('   ⚠️  ISSUE: No jobs in queue at all');
            console.log('   💡 Possible causes:');
            console.log('      1. Jobs were never created (check provider logs)');
            console.log('      2. Jobs were processed and cleaned up (check removeOnComplete settings)');
            console.log('      3. Jobs failed and were cleaned up');
            console.log('      4. Workers processed jobs but they were removed');
        } else if (counts.waiting > 0) {
            console.log('   ⚠️  ISSUE: Jobs are waiting but not being processed');
            console.log('   💡 Possible causes:');
            console.log('      1. Workers are not running');
            console.log('      2. Workers are not connected to Redis');
            console.log('      3. Workers are paused');
        } else if (counts.completed > 0 && parseInt(historyCount.rows[0].count) === 0) {
            console.log('   ⚠️  ISSUE: Jobs completed but no data in database');
            console.log('   💡 Possible causes:');
            console.log('      1. Jobs completed but failed to insert data');
            console.log('      2. Data insertion had errors');
            console.log('      3. Transaction rollback occurred');
        }
        
        process.exit(0);
        
    } catch (error) {
        console.error('❌ Diagnostic error:', error);
        process.exit(1);
    }
}

diagnose();







