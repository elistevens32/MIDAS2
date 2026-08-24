/**
 * First Rate Data Ingestion CLI - Phase 2.1.2
 * 
 * CLI entrypoint for ingesting First Rate Data CSV files into data_bars table.
 * 
 * Usage:
 *   # Dry run
 *   node seed-app/seed-first-rate-data.js --symbol ES --dry-run
 * 
 *   # Ingest specific symbol/timeframe
 *   node seed-app/seed-first-rate-data.js --symbol ES --timeframe 5min
 * 
 *   # Bulk ingestion
 *   node seed-app/seed-first-rate-data.js --all --priority
 * 
 *   # Force re-ingestion
 *   node seed-app/seed-first-rate-data.js --symbol ES --timeframe 1min --force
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

const { dataIngestionQueue } = require('../jobs/queues');
const pool = require('../config/dbConfig');
const { logger } = require('../utils/logger');

// Parse command line arguments
function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    symbol: null,
    timeframe: null,
    all: false,
    priority: false,
    dryRun: false,
    force: false
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    
    if (arg === '--symbol' && i + 1 < args.length) {
      options.symbol = args[++i];
    } else if (arg === '--timeframe' && i + 1 < args.length) {
      options.timeframe = args[++i];
    } else if (arg === '--all') {
      options.all = true;
    } else if (arg === '--priority') {
      options.priority = true;
    } else if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--force') {
      options.force = true;
    } else if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    }
  }

  return options;
}

function printHelp() {
  console.log(`
First Rate Data Ingestion CLI - Phase 2.1.2

Usage:
  node seed-app/seed-first-rate-data.js [OPTIONS]

Options:
  --symbol SYMBOL       Symbol to ingest (e.g., ES, NQ, CL)
  --timeframe TIMEFRAME Timeframe to ingest (e.g., 1min, 5min, 30min, 1hour, 1day)
  --all                 Ingest all symbols/timeframes
  --priority            Only ingest high-priority futures
  --dry-run             Show what would be ingested without actually ingesting
  --force               Force re-ingestion even if already processed
  --help, -h            Show this help message

Examples:
  # Dry run for ES 5min
  node seed-app/seed-first-rate-data.js --symbol ES --timeframe 5min --dry-run

  # Ingest ES 1min
  node seed-app/seed-first-rate-data.js --symbol ES --timeframe 1min

  # Ingest all high-priority futures
  node seed-app/seed-first-rate-data.js --all --priority

Environment Variables:
  FIRST_RATE_DATA_PATH  Path to First Rate Data directory (default: ./raw-data/first-rate-data)
  
Note: Timeframe can be specified in shorthand (5m, 1h) or full format (5min, 1hour, 1day)
  `);
}

/**
 * Get First Rate Data path from environment or use default
 */
function getFirstRateDataPath() {
  const defaultPath = path.join(__dirname, '..', 'raw-data', 'first-rate-data');
  return process.env.FIRST_RATE_DATA_PATH || defaultPath;
}

/**
 * Normalize timeframe input (e.g., 5m -> 5min, 1h -> 1hour)
 */
function normalizeTimeframe(timeframe) {
  if (!timeframe) return null;
  
  // Handle shorthand formats
  if (timeframe.endsWith('m') && !timeframe.endsWith('min')) {
    return timeframe.replace('m', 'min');
  }
  if (timeframe.endsWith('h') && !timeframe.endsWith('hour')) {
    return timeframe.replace('h', 'hour');
  }
  if (timeframe === 'd' || timeframe === 'day') {
    return '1day';
  }
  
  return timeframe;
}

/**
 * Get timeframe directory name from normalized timeframe
 */
function getTimeframeDirectory(timeframe) {
  const normalized = normalizeTimeframe(timeframe);
  if (!normalized) return null;
  
  // Map normalized timeframes to directory names
  if (normalized === '1hour') return '1hour';
  if (normalized === '1day') return '1day';
  if (normalized.endsWith('min')) return normalized;
  
  return normalized;
}

/**
 * Discover files for a symbol and timeframe
 */
async function discoverCSVFiles(symbol, timeframe = null) {
  const dataPath = getFirstRateDataPath();
  const dataFilesPath = path.join(dataPath, 'data-files');
  
  if (!fs.existsSync(dataFilesPath)) {
    return [];
  }

  const files = [];
  
  // If timeframe is specified, only look in that directory
  if (timeframe) {
    const normalizedTf = normalizeTimeframe(timeframe);
    const tfDir = getTimeframeDirectory(normalizedTf);
    if (tfDir) {
      const timeframePath = path.join(dataFilesPath, tfDir);
      if (fs.existsSync(timeframePath)) {
        const dirFiles = fs.readdirSync(timeframePath);
        const matchingFiles = dirFiles.filter(f => 
          (f.endsWith('.txt') || f.endsWith('.csv')) && 
          f.startsWith(`${symbol}_`)
        );
  
        matchingFiles.forEach(file => {
          const filePath = path.join(timeframePath, file);
          const extractedTf = extractTimeframe(file);
          if (extractedTf) {
            files.push({
              file,
              path: filePath,
              timeframe: extractedTf
            });
          }
        });
      }
    }
  } else {
    // If no timeframe specified, search all timeframe directories
    const timeframeDirs = fs.readdirSync(dataFilesPath).filter(f => {
      const fullPath = path.join(dataFilesPath, f);
      return fs.statSync(fullPath).isDirectory();
    });
    
    for (const tfDir of timeframeDirs) {
      const timeframePath = path.join(dataFilesPath, tfDir);
      const dirFiles = fs.readdirSync(timeframePath);
      const matchingFiles = dirFiles.filter(f => 
        (f.endsWith('.txt') || f.endsWith('.csv')) && 
        f.startsWith(`${symbol}_`)
      );
      
      matchingFiles.forEach(file => {
        const filePath = path.join(timeframePath, file);
        const extractedTf = extractTimeframe(file);
        if (extractedTf) {
          files.push({
    file,
            path: filePath,
            timeframe: extractedTf
          });
        }
      });
    }
  }
  
  return files;
}

/**
 * Extract timeframe from filename (e.g., ES_full_5min_continuous_absolute_adjusted.txt -> 5min)
 */
function extractTimeframe(filename) {
  // Try to match pattern: SYMBOL_full_TIMEFRAME_continuous_absolute_adjusted.txt
  let match = filename.match(/_full_(\d+min|\d+hour|1day)_continuous_absolute_adjusted\.(txt|csv)$/);
  if (match) {
    return match[1];
  }
  
  // Fallback: try to match pattern: SYMBOL_TIMEFRAME.csv
  match = filename.match(/_(\d+min|\d+hour|1day)\.(txt|csv)$/);
  if (match) {
    return match[1];
  }
  
  return null;
}

/**
 * Get all futures from database
 */
async function getAllFutures(priorityOnly = false) {
  let query = 'SELECT ticker, symbol FROM futures WHERE active = true';
  const params = [];
  
  if (priorityOnly) {
    query += ' AND high_priority = true';
  }
  
  query += ' ORDER BY ticker';
  
  const result = await pool.query(query, params);
  return result.rows;
}

/**
 * Check if symbol/timeframe combination has been ingested
 */
async function checkAlreadyIngested(symbol, timeframe, filePath) {
  // Check if there's a successful ingestion run
  const result = await pool.query(
    `SELECT id FROM ingestion_runs 
     WHERE symbol = $1 AND timeframe = $2 AND file_path = $3 
     AND status = 'completed'`,
    [symbol, timeframe, filePath]
  );
  
  return result.rows.length > 0;
}

/**
 * Create ingestion job
 */
async function createIngestionJob(symbol, timeframe, filePath, options = {}) {
  const jobId = `first-rate-data-${symbol}-${timeframe}-${Date.now()}`;
  
  const jobData = {
    type: 'first-rate-data-ingestion',
    symbol,
    timeframe,
    filePath,
    jobId,
    dryRun: options.dryRun || false,
    force: options.force || false
  };

  const jobOptions = {
    jobId, // Use custom jobId for deduplication
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000
    },
    priority: options.priority ? 1 : 5,
    removeOnComplete: {
      count: 1000,
      age: 86400 // 24 hours
    },
    removeOnFail: {
      count: 500,
      age: 86400 * 7 // 7 days
    }
  };

  return await dataIngestionQueue.add('first-rate-data-ingestion', jobData, jobOptions);
}

/**
 * Main function
 */
async function main() {
  try {
    const options = parseArgs();
    
    if (options.dryRun) {
      console.log('🔍 DRY RUN MODE - No data will be ingested\n');
    }

    const dataPath = getFirstRateDataPath();
    console.log(`📂 First Rate Data Path: ${dataPath}\n`);

    if (options.all) {
      // Bulk ingestion mode
      console.log('📊 Bulk ingestion mode...');
      const futures = await getAllFutures(options.priority);
      console.log(`   Found ${futures.length} futures to process\n`);

      let jobsCreated = 0;
      let skipped = 0;
      
      // Normalize timeframe if specified
      const normalizedTimeframe = options.timeframe ? normalizeTimeframe(options.timeframe) : null;

      for (const future of futures) {
        const csvFiles = await discoverCSVFiles(future.ticker || future.symbol, normalizedTimeframe);
        
        for (const csvFile of csvFiles) {
          // Filter by timeframe if specified
          if (normalizedTimeframe && csvFile.timeframe !== normalizedTimeframe) {
            continue;
          }

          const alreadyIngested = await checkAlreadyIngested(
            future.symbol,
            csvFile.timeframe,
            csvFile.path
          );

          if (alreadyIngested && !options.force) {
            skipped++;
            continue;
          }

          if (options.dryRun) {
            console.log(`   Would ingest: ${future.symbol} ${csvFile.timeframe} from ${csvFile.file}`);
            jobsCreated++;
          } else {
            const job = await createIngestionJob(
              future.symbol,
              csvFile.timeframe,
              csvFile.path,
              options
            );
            console.log(`   ✅ Created job: ${future.symbol} ${csvFile.timeframe} (Job ID: ${job.id})`);
            jobsCreated++;
          }
        }
      }

      console.log(`\n📊 Summary:`);
      console.log(`   ✅ Jobs created: ${jobsCreated}`);
      console.log(`   ⏭️  Skipped: ${skipped}`);

    } else if (options.symbol) {
      // Single symbol mode
      if (!options.timeframe) {
        console.error('❌ Error: --timeframe is required when using --symbol');
        process.exit(1);
      }

      // Normalize timeframe (e.g., 5m -> 5min)
      const normalizedTimeframe = normalizeTimeframe(options.timeframe);
      const csvFiles = await discoverCSVFiles(options.symbol, normalizedTimeframe);
      const matchingFile = csvFiles.find(f => f.timeframe === normalizedTimeframe);

      if (!matchingFile) {
        console.error(`❌ Error: No file found for ${options.symbol} ${options.timeframe} (normalized: ${normalizedTimeframe})`);
        console.error(`   Searched in: ${path.join(getFirstRateDataPath(), 'data-files', getTimeframeDirectory(normalizedTimeframe) || 'unknown')}`);
        process.exit(1);
      }

      const alreadyIngested = await checkAlreadyIngested(
        options.symbol,
        normalizedTimeframe,
        matchingFile.path
      );

      if (alreadyIngested && !options.force) {
        console.log(`ℹ️  ${options.symbol} ${normalizedTimeframe} has already been ingested. Use --force to re-ingest.`);
        process.exit(0);
      }

      if (options.dryRun) {
        console.log(`   Would ingest: ${options.symbol} ${normalizedTimeframe} from ${matchingFile.file}`);
        console.log(`   File path: ${matchingFile.path}`);
      } else {
        const job = await createIngestionJob(
          options.symbol,
          normalizedTimeframe,
          matchingFile.path,
          options
        );
        console.log(`✅ Created ingestion job: ${job.id}`);
        console.log(`   Symbol: ${options.symbol}`);
        console.log(`   Timeframe: ${normalizedTimeframe}`);
        console.log(`   File: ${matchingFile.file}`);
      }

    } else {
      console.error('❌ Error: Must specify --symbol or --all');
      printHelp();
      process.exit(1);
    }

  } catch (error) {
    logger.error('Error in seed-first-rate-data.js', { error: error.message, stack: error.stack });
    console.error('❌ Error:', error.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

// Run if called directly
if (require.main === module) {
  main().catch((error) => {
    console.error('❌ Fatal error:', error);
    process.exit(1);
  });
}

module.exports = { main, parseArgs, discoverCSVFiles };

