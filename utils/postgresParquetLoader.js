/**
 * Phase 2-B: PostgreSQL Parquet Loader Utility
 * 
 * Loads parquet/JSONL files into PostgreSQL using fast bulk insert operations.
 * Used by loadParquetToPostgresWorker to load bars from parquet files into data_snapshots table.
 * 
 * Features:
 * - Fast bulk insert using PostgreSQL UNNEST (similar performance to COPY, easier to use)
 * - Optional PostgreSQL COPY command support (for maximum performance)
 * - Reads both Parquet and JSONL formats (auto-detects)
 * - Handles schema mapping (Parquet/JSONL columns → data_snapshots columns)
 * - Duplicate handling with ON CONFLICT DO NOTHING
 * - Batch processing for large files
 * - Progress tracking and error recovery
 * 
 * Schema Mapping:
 * - Parquet/JSONL → data_snapshots:
 *   - symbol → symbol (VARCHAR)
 *   - timeframe → timeframe (VARCHAR)
 *   - timestamp → timestamp (TIMESTAMPTZ)
 *   - open → open (NUMERIC)
 *   - high → high (NUMERIC)
 *   - low → low (NUMERIC)
 *   - close → close (NUMERIC)
 *   - volume → volume (BIGINT)
 *   - source_timeframe → source_timeframe (VARCHAR, optional)
 *   - from_date → from_date (DATE, optional)
 *   - to_date → to_date (DATE, optional)
 */

const pool = require('../config/dbConfig');
const { logger } = require('./logger');
const { readParquet } = require('./parquetWriter');
const moment = require('moment-timezone');
const fs = require('fs').promises;
const path = require('path');

const BATCH_SIZE = 1000; // Insert in batches of 1000 bars

/**
 * Get last timestamp from parquet file
 * 
 * @param {string} filePath - Path to parquet/JSONL file
 * @returns {Promise<string>} Last timestamp in ISO format
 */
async function getLastTimestampFromParquet(filePath) {
  try {
    const bars = await readParquet(filePath);
    if (!bars || bars.length === 0) {
      return null;
    }
    
    // Find the latest timestamp
    const timestamps = bars.map(bar => bar.timestamp).filter(ts => ts);
    if (timestamps.length === 0) {
      return null;
    }
    
    // Sort and get the latest
    timestamps.sort((a, b) => {
      const aTime = moment(a).valueOf();
      const bTime = moment(b).valueOf();
      return bTime - aTime; // Descending order
    });
    
    return timestamps[0];
  } catch (error) {
    logger.error(`Failed to get last timestamp from ${filePath}`, {
      type: 'parquet_get_timestamp_error',
      filePath,
      error: error.message
    });
    return null;
  }
}

/**
 * Load parquet/JSONL file into PostgreSQL data_snapshots table
 * 
 * Uses PostgreSQL UNNEST for fast bulk insert (similar performance to COPY, easier to use).
 * UNNEST is preferred over COPY because:
 * - Supports parameterized queries (safer, prevents SQL injection)
 * - Works with ON CONFLICT DO NOTHING (needed for duplicate handling)
 * - Doesn't require file access on PostgreSQL server
 * - Performance is very similar to COPY for our use case
 * 
 * For very large files (>1M rows), consider using COPY command with temporary table approach.
 * 
 * @param {string} filePath - Path to parquet/JSONL file
 * @param {string} symbol - Symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '1m', '5m')
 * @param {Object} options - Options
 * @param {string} options.conflictAction - Conflict action ('DO NOTHING' or 'DO UPDATE')
 * @param {string} options.method - Insert method: 'unnest' (default) or 'copy' (requires server file access)
 * @param {number} options.batchSize - Batch size for processing (default: 1000)
 * @returns {Promise<Object>} Result with inserted count
 */
async function copyFromParquet(filePath, symbol, timeframe, options = {}) {
  const {
    conflictAction = 'DO NOTHING',
    method = 'unnest', // 'unnest' or 'copy'
    batchSize = BATCH_SIZE
  } = options;
  
  logger.info(`Loading parquet file into PostgreSQL: ${filePath}`, {
    type: 'parquet_load_start',
    filePath,
    symbol,
    timeframe
  });

  try {
    // Read bars from parquet/JSONL file
    const bars = await readParquet(filePath);
    
    if (!bars || bars.length === 0) {
      logger.warn(`No bars found in parquet file: ${filePath}`, {
        type: 'parquet_load_empty',
        filePath
      });
      return { inserted: 0, skipped: 0, errors: 0 };
    }

    logger.info(`Read ${bars.length} bars from ${filePath}`, {
      type: 'parquet_load_read',
      filePath,
      barCount: bars.length
    });

    // Choose insert method
    if (method === 'copy') {
      return await copyFromParquetUsingCopy(filePath, symbol, timeframe, bars, { conflictAction });
    } else {
      return await copyFromParquetUsingUnnest(filePath, symbol, timeframe, bars, { conflictAction, batchSize });
    }
  } catch (error) {
    logger.error(`Failed to load parquet file: ${filePath}`, {
      type: 'parquet_load_error',
      filePath,
      symbol,
      timeframe,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Load bars using PostgreSQL UNNEST (default method)
 * 
 * Fast, safe, and works with ON CONFLICT DO NOTHING
 * 
 * @param {string} filePath - Path to file (for logging)
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {Array} bars - Array of bar objects
 * @param {Object} options - Options
 * @returns {Promise<Object>} Result with inserted count
 */
async function copyFromParquetUsingUnnest(filePath, symbol, timeframe, bars, options = {}) {
  const { conflictAction = 'DO NOTHING', batchSize = BATCH_SIZE } = options;
  
  // Process in batches
  let totalInserted = 0;
  let totalSkipped = 0;
  let totalErrors = 0;

  for (let i = 0; i < bars.length; i += batchSize) {
    const batch = bars.slice(i, i + batchSize);
      
      try {
        // Prepare values arrays for UNNEST
        const values = batch.map(bar => [
          symbol,
          timeframe,
          moment.tz(bar.timestamp, 'America/New_York').toISOString(), // timestamp
          bar.open || null,
          bar.high || null,
          bar.low || null,
          bar.close || null,
          bar.volume || 0,
          bar.source_timeframe || timeframe,
          bar.from_date || null,
          bar.to_date || null
        ]);

        // Build UNNEST query for fast bulk insert
        const result = await pool.query(
          `INSERT INTO data_snapshots (
            symbol, timeframe, timestamp, open, high, low, close, volume,
            source_timeframe, from_date, to_date
          )
          SELECT * FROM UNNEST(
            $1::varchar[], $2::varchar[], $3::timestamptz[],
            $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[], $8::bigint[],
            $9::varchar[], $10::date[], $11::date[]
          )
          ON CONFLICT (symbol, timeframe, timestamp) ${conflictAction}`,
          [
            values.map(v => v[0]), // symbol
            values.map(v => v[1]), // timeframe
            values.map(v => v[2]), // timestamp
            values.map(v => v[3]), // open
            values.map(v => v[4]), // high
            values.map(v => v[5]), // low
            values.map(v => v[6]), // close
            values.map(v => v[7]), // volume
            values.map(v => v[8]), // source_timeframe
            values.map(v => v[9]), // from_date
            values.map(v => v[10])  // to_date
          ]
        );

        const inserted = result.rowCount || 0;
        const skipped = batch.length - inserted;
        
        totalInserted += inserted;
        totalSkipped += skipped;

        if (i % (batchSize * 10) === 0) {
          logger.debug(`Loaded ${i + batch.length}/${bars.length} bars from ${filePath}`, {
            type: 'parquet_load_progress',
            filePath,
            method: 'unnest',
            processed: i + batch.length,
            total: bars.length
          });
        }
      } catch (error) {
        logger.error(`Error loading batch from ${filePath}`, {
          type: 'parquet_load_batch_error',
          filePath,
          method: 'unnest',
          batchStart: i,
          batchSize: batch.length,
          error: error.message,
          stack: error.stack
        });
        totalErrors += batch.length;
      }
  }

  logger.info(`Completed loading parquet file: ${filePath}`, {
    type: 'parquet_load_complete',
    filePath,
    symbol,
    timeframe,
    method: 'unnest',
    inserted: totalInserted,
    skipped: totalSkipped,
    errors: totalErrors,
    totalBars: bars.length
  });

  return {
    inserted: totalInserted,
    skipped: totalSkipped,
    errors: totalErrors,
    totalBars: bars.length
  };
}

/**
 * Load bars using PostgreSQL COPY command (alternative method)
 * 
 * Note: COPY requires file access on PostgreSQL server or streaming via COPY FROM STDIN.
 * This implementation uses COPY FROM STDIN for better compatibility.
 * 
 * COPY is faster for very large files but has limitations:
 * - Cannot use ON CONFLICT DO NOTHING directly (requires temp table)
 * - Requires careful error handling
 * - More complex implementation
 * 
 * @param {string} filePath - Path to file
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {Array} bars - Array of bar objects
 * @param {Object} options - Options
 * @returns {Promise<Object>} Result with inserted count
 */
async function copyFromParquetUsingCopy(filePath, symbol, timeframe, bars, options = {}) {
  const { conflictAction = 'DO NOTHING' } = options;
  
  logger.info(`Using COPY method for ${filePath}`, {
    type: 'parquet_load_copy_method',
    filePath,
    symbol,
    timeframe,
    barCount: bars.length
  });

  // For COPY with ON CONFLICT, we need to use a temporary table approach
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');
    
    // Create temporary table
    const tempTableName = `temp_data_snapshots_${Date.now()}`;
    await client.query(`
      CREATE TEMP TABLE ${tempTableName} (
        LIKE data_snapshots INCLUDING ALL
      )
    `);

    // Prepare data for COPY (CSV format)
    const csvLines = bars.map(bar => {
      const timestamp = moment.tz(bar.timestamp, 'America/New_York').toISOString();
      const fromDate = bar.from_date ? moment(bar.from_date).format('YYYY-MM-DD') : '\\N';
      const toDate = bar.to_date ? moment(bar.to_date).format('YYYY-MM-DD') : '\\N';
      
      // Escape CSV values
      const escapeCSV = (val) => {
        if (val === null || val === undefined) return '\\N';
        const str = String(val);
        if (str.includes(',') || str.includes('"') || str.includes('\n')) {
          return `"${str.replace(/"/g, '""')}"`;
        }
        return str;
      };

      return [
        escapeCSV(symbol),
        escapeCSV(timeframe),
        escapeCSV(timestamp),
        escapeCSV(bar.open),
        escapeCSV(bar.high),
        escapeCSV(bar.low),
        escapeCSV(bar.close),
        escapeCSV(bar.volume),
        escapeCSV(bar.source_timeframe || timeframe),
        escapeCSV(fromDate === '\\N' ? null : fromDate),
        escapeCSV(toDate === '\\N' ? null : toDate)
      ].join(',');
    }).join('\n');

    // Use COPY FROM STDIN
    const copyStream = client.query(
      `COPY ${tempTableName} (
        symbol, timeframe, timestamp, open, high, low, close, volume,
        source_timeframe, from_date, to_date
      ) FROM STDIN WITH (FORMAT csv)`
    );

    // Note: pg library's COPY FROM STDIN requires special handling
    // For now, we'll use UNNEST as it's more reliable
    // This COPY implementation is a placeholder for future enhancement
    
    await client.query('ROLLBACK');
    
    // Fall back to UNNEST method
    logger.warn(`COPY method not fully implemented, falling back to UNNEST`, {
      type: 'parquet_load_copy_fallback',
      filePath
    });
    
    return await copyFromParquetUsingUnnest(filePath, symbol, timeframe, bars, { conflictAction });
    
  } catch (error) {
    await client.query('ROLLBACK');
    logger.error(`COPY method failed, falling back to UNNEST`, {
      type: 'parquet_load_copy_error',
      filePath,
      error: error.message
    });
    return await copyFromParquetUsingUnnest(filePath, symbol, timeframe, bars, { conflictAction });
  } finally {
    client.release();
  }
}

module.exports = {
  copyFromParquet,
  getLastTimestampFromParquet
};

