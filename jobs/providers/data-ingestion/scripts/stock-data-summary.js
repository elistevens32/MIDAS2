const pool = require('../../../../config/dbConfig');

async function getStockDataSummary() {
    try {
        console.log('Querying stock_data table for summary statistics...\n');
        console.log('='.repeat(80));

        // Query for comprehensive summary statistics
        // Using separate queries for each column to handle type casting issues
        const baseQuery = `
            SELECT 
                COUNT(*) as total_records,
                COUNT(market_cap) as market_cap_count,
                COUNT(*) - COUNT(market_cap) as market_cap_null_count,
                COUNT(avg_volume) as avg_volume_count,
                COUNT(*) - COUNT(avg_volume) as avg_volume_null_count,
                COUNT(mar_cap_rank) as mar_cap_rank_count,
                COUNT(*) - COUNT(mar_cap_rank) as mar_cap_rank_null_count,
                COUNT(volume_rank) as volume_rank_count,
                COUNT(*) - COUNT(volume_rank) as volume_rank_null_count
            FROM stock_data
        `;

        const marketCapQuery = `
            SELECT 
                MIN(CAST(market_cap AS BIGINT)) as min_val,
                MAX(CAST(market_cap AS BIGINT)) as max_val,
                AVG(CAST(market_cap AS BIGINT)) as avg_val,
                PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY CAST(market_cap AS BIGINT)) as median_val
            FROM stock_data
            WHERE market_cap IS NOT NULL 
            AND market_cap != ''
            AND market_cap ~ '^-?[0-9]+$'
        `;

        const avgVolumeQuery = `
            SELECT 
                MIN(avg_volume) as min_val,
                MAX(avg_volume) as max_val,
                AVG(avg_volume) as avg_val,
                PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY avg_volume) as median_val
            FROM stock_data
            WHERE avg_volume IS NOT NULL
        `;

        const marCapRankQuery = `
            SELECT 
                MIN(mar_cap_rank) as min_val,
                MAX(mar_cap_rank) as max_val,
                AVG(mar_cap_rank) as avg_val,
                PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY mar_cap_rank) as median_val
            FROM stock_data
            WHERE mar_cap_rank IS NOT NULL
        `;

        const volumeRankQuery = `
            SELECT 
                MIN(volume_rank) as min_val,
                MAX(volume_rank) as max_val,
                AVG(volume_rank) as avg_val,
                PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY volume_rank) as median_val
            FROM stock_data
            WHERE volume_rank IS NOT NULL
        `;

        // Execute all queries
        const [baseResult, marketCapResult, avgVolumeResult, marCapRankResult, volumeRankResult] = await Promise.all([
            pool.query(baseQuery),
            pool.query(marketCapQuery).catch(() => ({ rows: [{}] })),
            pool.query(avgVolumeQuery).catch(() => ({ rows: [{}] })),
            pool.query(marCapRankQuery).catch(() => ({ rows: [{}] })),
            pool.query(volumeRankQuery).catch(() => ({ rows: [{}] }))
        ]);

        const stats = baseResult.rows[0];
        const marketCapStats = marketCapResult.rows[0] || {};
        const avgVolumeStats = avgVolumeResult.rows[0] || {};
        const marCapRankStats = marCapRankResult.rows[0] || {};
        const volumeRankStats = volumeRankResult.rows[0] || {};

        // Format and display results
        console.log('\n📊 STOCK_DATA TABLE SUMMARY');
        console.log('='.repeat(80));
        console.log(`Total Records: ${parseInt(stats.total_records).toLocaleString()}\n`);

        // Market Cap
        console.log('📈 MARKET_CAP');
        console.log('-'.repeat(80));
        console.log(`  Records with data: ${parseInt(stats.market_cap_count).toLocaleString()} (${((stats.market_cap_count / stats.total_records) * 100).toFixed(2)}%)`);
        console.log(`  NULL values: ${parseInt(stats.market_cap_null_count).toLocaleString()} (${((stats.market_cap_null_count / stats.total_records) * 100).toFixed(2)}%)`);
        if (marketCapStats.min_val !== null && marketCapStats.min_val !== undefined) {
            console.log(`  Minimum: ${parseInt(marketCapStats.min_val).toLocaleString()}`);
            console.log(`  Maximum: ${parseInt(marketCapStats.max_val).toLocaleString()}`);
            console.log(`  Average: ${parseInt(marketCapStats.avg_val).toLocaleString()}`);
            console.log(`  Median: ${parseInt(marketCapStats.median_val).toLocaleString()}`);
        } else {
            console.log('  No data available');
        }

        // Average Volume
        console.log('\n📊 AVG_VOLUME');
        console.log('-'.repeat(80));
        console.log(`  Records with data: ${parseInt(stats.avg_volume_count).toLocaleString()} (${((stats.avg_volume_count / stats.total_records) * 100).toFixed(2)}%)`);
        console.log(`  NULL values: ${parseInt(stats.avg_volume_null_count).toLocaleString()} (${((stats.avg_volume_null_count / stats.total_records) * 100).toFixed(2)}%)`);
        if (avgVolumeStats.min_val !== null && avgVolumeStats.min_val !== undefined) {
            console.log(`  Minimum: ${parseInt(avgVolumeStats.min_val).toLocaleString()}`);
            console.log(`  Maximum: ${parseInt(avgVolumeStats.max_val).toLocaleString()}`);
            console.log(`  Average: ${parseInt(avgVolumeStats.avg_val).toLocaleString()}`);
            console.log(`  Median: ${parseInt(avgVolumeStats.median_val).toLocaleString()}`);
        } else {
            console.log('  No data available');
        }

        // Market Cap Rank (note: column name is mar_cap_rank)
        console.log('\n🏆 MARKET_CAP_RANK (mar_cap_rank)');
        console.log('-'.repeat(80));
        console.log(`  Records with data: ${parseInt(stats.mar_cap_rank_count).toLocaleString()} (${((stats.mar_cap_rank_count / stats.total_records) * 100).toFixed(2)}%)`);
        console.log(`  NULL values: ${parseInt(stats.mar_cap_rank_null_count).toLocaleString()} (${((stats.mar_cap_rank_null_count / stats.total_records) * 100).toFixed(2)}%)`);
        if (marCapRankStats.min_val !== null && marCapRankStats.min_val !== undefined) {
            console.log(`  Minimum (best rank): ${parseInt(marCapRankStats.min_val)}`);
            console.log(`  Maximum (worst rank): ${parseInt(marCapRankStats.max_val)}`);
            console.log(`  Average: ${parseFloat(marCapRankStats.avg_val).toFixed(2)}`);
            console.log(`  Median: ${parseInt(marCapRankStats.median_val)}`);
        } else {
            console.log('  No data available');
        }

        // Volume Rank
        console.log('\n📊 VOLUME_RANK');
        console.log('-'.repeat(80));
        console.log(`  Records with data: ${parseInt(stats.volume_rank_count).toLocaleString()} (${((stats.volume_rank_count / stats.total_records) * 100).toFixed(2)}%)`);
        console.log(`  NULL values: ${parseInt(stats.volume_rank_null_count).toLocaleString()} (${((stats.volume_rank_null_count / stats.total_records) * 100).toFixed(2)}%)`);
        if (volumeRankStats.min_val !== null && volumeRankStats.min_val !== undefined) {
            console.log(`  Minimum (best rank): ${parseInt(volumeRankStats.min_val)}`);
            console.log(`  Maximum (worst rank): ${parseInt(volumeRankStats.max_val)}`);
            console.log(`  Average: ${parseFloat(volumeRankStats.avg_val).toFixed(2)}`);
            console.log(`  Median: ${parseInt(volumeRankStats.median_val)}`);
        } else {
            console.log('  No data available');
        }

        console.log('\n' + '='.repeat(80));
        console.log('✅ Summary complete!\n');

    } catch (error) {
        console.error('❌ Error querying stock_data:', error.message);
        console.error('Stack:', error.stack);
    } finally {
        await pool.end();
    }
}

getStockDataSummary();

