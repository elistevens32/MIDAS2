/**
 * Phase 2-B: Seed Alpha Miner 20-Year Bulk Ingest Jobs
 * 
 * One-time orchestrator script that creates jobs in bulkIngestQueue for 20-year
 * historical data ingestion (2005-2025). Uses shared utilities to prevent duplication.
 * 
 * This script:
 * - Gets active futures symbols from both us_index_futures and futures tables
 * - Splits 2005-2025 date range into 60-day chunks
 * - Creates one job per symbol/timeframe/chunk combination in bulkIngestQueue
 * - Provides progress monitoring instructions
 * 
 * Usage:
 *   node seed-app/seed-alpha-miner-20yr-bullmq.js
 *   node seed-app/seed-alpha-miner-20yr-bullmq.js --dry-run
 *   node seed-app/seed-alpha-miner-20yr-bullmq.js --symbols=ES,NQ --timeframes=1m,5m
 * 
 * Environment Variables:
 *   BULK_INGEST_START_DATE - Override start date (default: 2005-01-01)
 *   BULK_INGEST_END_DATE - Override end date (default: today)
 *   BULK_INGEST_CHUNK_DAYS - Override chunk size (default: 60)
 */

const path = require('path');
const fs = require('fs');
const dotenvPath = path.join(__dirname, '..', '.env');

// Check if .env file exists
if (!fs.existsSync(dotenvPath)) {
  console.error(`❌ ERROR: .env file not found at: ${dotenvPath}`);
  console.error('💡 Make sure the .env file exists in the project root directory');
  process.exit(1);
}

// Load environment variables
require('dotenv').config({ path: dotenvPath });

const { bulkIngestQueue } = require('../jobs/queues');
const futuresSymbolQueries = require('../utils/futuresSymbolQueries');
const polygonDataIngestion = require('../services/polygonDataIngestion');
const moment = require('moment-timezone');
const { logger } = require('../utils/logger');

// Set timezone to EST for all operations
moment.tz.setDefault('America/New_York');

/**
 * Parse command-line arguments
 */
function parseArgs() {
  const args = {
    dryRun: false,
    symbols: null,
    timeframes: null,
    startDate: process.env.BULK_INGEST_START_DATE || '2005-01-01',
    endDate: process.env.BULK_INGEST_END_DATE || moment().tz('America/New_York').format('YYYY-MM-DD'),
    chunkDays: parseInt(process.env.BULK_INGEST_CHUNK_DAYS || '60', 10)
  };

  process.argv.slice(2).forEach(arg => {
    if (arg === '--dry-run') {
      args.dryRun = true;
    } else if (arg.startsWith('--symbols=')) {
      args.symbols = arg.split('=')[1].split(',').map(s => s.trim());
    } else if (arg.startsWith('--timeframes=')) {
      args.timeframes = arg.split('=')[1].split(',').map(t => t.trim());
    } else if (arg.startsWith('--start-date=')) {
      args.startDate = arg.split('=')[1];
    } else if (arg.startsWith('--end-date=')) {
      args.endDate = arg.split('=')[1];
    } else if (arg.startsWith('--chunk-days=')) {
      args.chunkDays = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--help' || arg === '-h') {
      console.log(`
Usage: node seed-app/seed-alpha-miner-20yr-bullmq.js [options]

Options:
  --dry-run              Preview jobs without creating them
  --symbols=SYMBOLS      Comma-separated list of symbols (e.g., ES,NQ,CL)
  --timeframes=TIMES     Comma-separated list of timeframes (e.g., 1m,5m,daily)
  --start-date=DATE      Start date (YYYY-MM-DD, default: 2005-01-01)
  --end-date=DATE        End date (YYYY-MM-DD, default: today)
  --chunk-days=DAYS      Days per chunk (default: 60)
  --help, -h             Show this help message

Environment Variables:
  BULK_INGEST_START_DATE - Override start date
  BULK_INGEST_END_DATE   - Override end date
  BULK_INGEST_CHUNK_DAYS - Override chunk size

Examples:
  node seed-app/seed-alpha-miner-20yr-bullmq.js
  node seed-app/seed-alpha-miner-20yr-bullmq.js --dry-run
  node seed-app/seed-alpha-miner-20yr-bullmq.js --symbols=ES,NQ --timeframes=1m,5m
      `);
      process.exit(0);
    }
  });

  return args;
}

/**
 * Main function to seed 20-year bulk ingest jobs
 */
async function seed20YearBulkIngest() {
  const args = parseArgs();
  
  console.log('🌱 Seeding Alpha Miner 20-Year Bulk Ingest Jobs');
  console.log('='.repeat(80));
  console.log(`Phase 2-B: One-Time Orchestrator Script`);
  console.log('='.repeat(80));

  if (args.dryRun) {
    console.log('⚠️  DRY RUN MODE - No jobs will be created');
  }

  try {
    // Get active futures symbols using shared utility
    console.log('\n📊 Step 1: Fetching active futures symbols...');
    const symbolOptions = {
      activeOnly: true,
      highPriorityOnly: false
    };
    
    if (args.symbols && args.symbols.length > 0) {
      symbolOptions.symbols = args.symbols;
    }

    const symbols = await futuresSymbolQueries.getActiveFuturesSymbols(symbolOptions);
    
    if (symbols.length === 0) {
      console.error('❌ No active futures symbols found');
      console.error('   Run: node seed-app/seed-us-index-futures.js');
      console.error('   Run: node seed-app/seed-futures-table.js');
      process.exit(1);
    }

    // Filter symbols that have polygon_ticker
    const symbolsWithPolygonTicker = symbols.filter(s => s.polygonTicker);
    const symbolsWithoutPolygonTicker = symbols.filter(s => !s.polygonTicker);

    if (symbolsWithoutPolygonTicker.length > 0) {
      console.warn(`⚠️  ${symbolsWithoutPolygonTicker.length} symbol(s) missing polygon_ticker:`);
      symbolsWithoutPolygonTicker.forEach(s => {
        console.warn(`   - ${s.ticker} (${s.sourceTable})`);
      });
      console.warn('   Run: node db/migrations/add-polygon-ticker-to-futures-tables.js');
    }

    if (symbolsWithPolygonTicker.length === 0) {
      console.error('❌ No symbols with polygon_ticker found');
      process.exit(1);
    }

    console.log(`✅ Found ${symbolsWithPolygonTicker.length} active symbol(s) with polygon_ticker`);

    // Define timeframes
    const timeframes = args.timeframes || ['1m', '5m', '15m', '1h', 'daily'];
    console.log(`\n📊 Step 2: Processing timeframes: ${timeframes.join(', ')}`);

    // Parse dates
    const startDate = moment.tz(args.startDate, 'America/New_York').startOf('day');
    const endDate = moment.tz(args.endDate, 'America/New_York').endOf('day');
    
    console.log(`\n📊 Step 3: Date range: ${startDate.format('YYYY-MM-DD')} to ${endDate.format('YYYY-MM-DD')}`);
    console.log(`   Chunk size: ${args.chunkDays} days`);

    // Use shared service helper for chunking
    const chunks = polygonDataIngestion.chunkDateRange(startDate, endDate, args.chunkDays);
    console.log(`   Total chunks: ${chunks.length}`);

    // Calculate total jobs
    const totalJobs = symbolsWithPolygonTicker.length * timeframes.length * chunks.length;
    console.log(`\n📊 Step 4: Job creation summary:`);
    console.log(`   Symbols: ${symbolsWithPolygonTicker.length}`);
    console.log(`   Timeframes: ${timeframes.length}`);
    console.log(`   Chunks: ${chunks.length}`);
    console.log(`   Total jobs: ${totalJobs}`);

    if (args.dryRun) {
      console.log('\n📋 Preview of jobs that would be created:');
      let previewCount = 0;
      for (const symbolData of symbolsWithPolygonTicker.slice(0, 2)) {
        for (const timeframe of timeframes.slice(0, 2)) {
          for (const chunk of chunks.slice(0, 2)) {
            console.log(`   - ${symbolData.symbol} ${timeframe} ${chunk.start.format('YYYY-MM-DD')} to ${chunk.end.format('YYYY-MM-DD')}`);
            previewCount++;
            if (previewCount >= 10) break;
          }
          if (previewCount >= 10) break;
        }
        if (previewCount >= 10) break;
      }
      if (totalJobs > 10) {
        console.log(`   ... and ${totalJobs - 10} more jobs`);
      }
      console.log('\n✅ Dry run complete - no jobs created');
      return { success: true, totalJobs, created: 0 };
    }

    // Create jobs
    console.log('\n📊 Step 5: Creating jobs in bulkIngestQueue...');
    let created = 0;
    let skipped = 0;
    let errors = 0;

    for (const symbolData of symbolsWithPolygonTicker) {
      const { symbol, polygonTicker } = symbolData;

      for (const timeframe of timeframes) {
        for (const chunk of chunks) {
          try {
            await bulkIngestQueue.add('download-chunk', {
              symbol,
              polygonTicker,
              timeframe,
              startDate: chunk.start.format('YYYY-MM-DD'),
              endDate: chunk.end.format('YYYY-MM-DD')
            }, {
              priority: 1, // High priority
              attempts: 5,
              backoff: {
                type: 'exponential',
                delay: 3000
              }
            });

            created++;

            // Progress indicator
            if (created % 100 === 0) {
              process.stdout.write(`\r   Created ${created}/${totalJobs} jobs...`);
            }
          } catch (error) {
            logger.error(`Failed to create job for ${symbol} ${timeframe} ${chunk.start.format('YYYY-MM-DD')}`, {
              type: 'bulk_ingest_seed_error',
              symbol,
              timeframe,
              startDate: chunk.start.format('YYYY-MM-DD'),
              endDate: chunk.end.format('YYYY-MM-DD'),
              error: error.message
            });
            errors++;
          }
        }
      }
    }

    console.log(`\r   Created ${created}/${totalJobs} jobs`);
    console.log(`\n✅ Job creation complete!`);

    // Summary
    console.log('\n' + '='.repeat(80));
    console.log('📊 Summary');
    console.log('='.repeat(80));
    console.log(`   Total jobs created: ${created}`);
    if (skipped > 0) {
      console.log(`   Skipped: ${skipped}`);
    }
    if (errors > 0) {
      console.log(`   Errors: ${errors}`);
    }

    // Monitoring instructions
    console.log('\n📊 Monitoring Instructions:');
    console.log('='.repeat(80));
    console.log('   1. Monitor queue status:');
    console.log('      - BullMQ Arena: http://localhost:3000/arena');
    console.log('      - Queue: bulk-ingest-queue');
    console.log('   2. Check worker logs for progress');
    console.log('   3. Monitor parquet-load-queue for file loading progress');
    console.log('   4. Verify data in data_snapshots table:');
    console.log(`      SELECT COUNT(*) FROM data_snapshots WHERE symbol='ES' AND timeframe='1m';`);

    logger.info(`Seeded ${created} bulk ingest jobs`, {
      type: 'bulk_ingest_seed_complete',
      totalJobs: created,
      symbols: symbolsWithPolygonTicker.length,
      timeframes: timeframes.length,
      chunks: chunks.length,
      startDate: startDate.format('YYYY-MM-DD'),
      endDate: endDate.format('YYYY-MM-DD')
    });

    return {
      success: true,
      totalJobs: created,
      created,
      skipped,
      errors
    };

  } catch (error) {
    console.error('\n❌ Seed script failed:', error.message);
    logger.error('Bulk ingest seed script failed', {
      type: 'bulk_ingest_seed_error',
      error: error.message,
      stack: error.stack
    });
    
    if (process.env.NODE_ENV !== 'production') {
      console.error(error.stack);
    }
    
    throw error;
  }
}

// Execute script
if (require.main === module) {
  seed20YearBulkIngest()
    .then((result) => {
      if (result && result.success) {
        console.log('\n✅ Script completed successfully');
        process.exit(0);
      } else {
        console.error('\n❌ Script completed with errors');
        process.exit(1);
      }
    })
    .catch((error) => {
      console.error('\n❌ Unhandled error:', error);
      process.exit(1);
    });
} else {
  module.exports = { seed20YearBulkIngest };
}

