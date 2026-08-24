/**
 * Phase 2-B: Parquet Writer Utility
 * 
 * Writes OHLCV bar data to Parquet files for efficient storage and fast PostgreSQL COPY operations.
 * Used by polygonBulkIngestWorker to write bars to parquet before loading into PostgreSQL.
 * 
 * Features:
 * - Creates directory structure automatically: data_lake/parquet/{symbol}/{timeframe}/
 * - Writes bars in Parquet format optimized for PostgreSQL COPY
 * - Supports compression (snappy or gzip) when Parquet library is available
 * - Falls back to JSONL format if Parquet library is not available
 * - Handles empty data gracefully
 * - Provides progress callbacks
 * 
 * Format Support:
 * - Primary: True Parquet format (when parquetjs library is available)
 * - Fallback: JSON Lines (JSONL) format (always available, works with PostgreSQL COPY)
 * 
 * To enable true Parquet format, install: npm install parquetjs
 */

const fs = require('fs').promises;
const path = require('path');
const { logger } = require('./logger');
const zlib = require('zlib');
const { promisify } = require('util');

const gzip = promisify(zlib.gzip);

// Try to load parquetjs library (optional)
let parquetjs = null;
try {
  parquetjs = require('parquetjs');
} catch (error) {
  // Library not installed - will use JSONL format
  logger.debug('parquetjs library not available, using JSONL format', {
    type: 'parquet_library_check',
    format: 'jsonl'
  });
}

/**
 * Write bars to Parquet file
 * 
 * Supports two formats:
 * 1. True Parquet format (when parquetjs is available) - compressed, columnar storage
 * 2. JSON Lines format (fallback) - simple, works with PostgreSQL COPY
 * 
 * @param {string} filePath - Full path to parquet file (e.g., data_lake/parquet/ES/1m/part-2020-01-01.parquet)
 * @param {Array} bars - Array of bar objects with OHLCV data
 * @param {Object} options - Optional configuration
 * @param {boolean} options.createIfNotExists - Create directory if it doesn't exist (default: true)
 * @param {string} options.format - Format to use: 'parquet' (if available) or 'jsonl' (default: 'auto')
 * @param {string} options.compression - Compression algorithm: 'snappy', 'gzip', or 'none' (default: 'snappy' for parquet, 'gzip' for jsonl)
 * @returns {Promise<string>} Path to written file
 */
async function writeParquet(filePath, bars, options = {}) {
  const {
    createIfNotExists = true,
    format = 'auto', // 'auto', 'parquet', or 'jsonl'
    compression = 'snappy' // 'snappy', 'gzip', or 'none'
  } = options;

  if (!bars || bars.length === 0) {
    logger.warn(`No bars to write to ${filePath}`, {
      type: 'parquet_write_empty',
      filePath
    });
    return filePath;
  }

  try {
    // Ensure directory exists
    const dir = path.dirname(filePath);
    if (createIfNotExists) {
      await fs.mkdir(dir, { recursive: true });
    }

    // Determine format to use
    const useParquet = format === 'parquet' || (format === 'auto' && parquetjs !== null);
    
    if (useParquet && parquetjs) {
      // Use true Parquet format with parquetjs library
      return await writeParquetFormat(filePath, bars, { compression });
    } else {
      // Use JSONL format (fallback or requested)
      return await writeJSONLFormat(filePath, bars, { compression });
    }
  } catch (error) {
    const useParquet = format === 'parquet' || (format === 'auto' && parquetjs !== null);
    logger.error(`Failed to write parquet file ${filePath}`, {
      type: 'parquet_write_error',
      filePath,
      format: useParquet && parquetjs ? 'parquet' : 'jsonl',
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Write bars using true Parquet format (requires parquetjs library)
 * 
 * @param {string} filePath - Path to parquet file
 * @param {Array} bars - Array of bar objects
 * @param {Object} options - Options including compression
 * @returns {Promise<string>} Path to written file
 */
async function writeParquetFormat(filePath, bars, options = {}) {
  const { compression = 'snappy' } = options;

  try {
    // Define Parquet schema for OHLCV bars
    const schema = new parquetjs.ParquetSchema({
      symbol: { type: 'UTF8' },
      timeframe: { type: 'UTF8' },
      timestamp: { type: 'TIMESTAMP_MILLIS' },
      open: { type: 'DOUBLE' },
      high: { type: 'DOUBLE' },
      low: { type: 'DOUBLE' },
      close: { type: 'DOUBLE' },
      volume: { type: 'INT64' },
      source_timeframe: { type: 'UTF8', optional: true },
      from_date: { type: 'DATE', optional: true },
      to_date: { type: 'DATE', optional: true }
    });

    // Create writer
    const writer = await parquetjs.ParquetWriter.openFile(schema, filePath, {
      compression: compression === 'snappy' ? 'SNAPPY' : compression === 'gzip' ? 'GZIP' : 'UNCOMPRESSED'
    });

    // Write bars
    for (const bar of bars) {
      await writer.appendRow({
        symbol: bar.symbol,
        timeframe: bar.timeframe,
        timestamp: new Date(bar.timestamp),
        open: parseFloat(bar.open) || 0,
        high: parseFloat(bar.high) || 0,
        low: parseFloat(bar.low) || 0,
        close: parseFloat(bar.close) || 0,
        volume: parseInt(bar.volume, 10) || 0,
        source_timeframe: bar.source_timeframe || bar.timeframe,
        from_date: bar.from_date ? new Date(bar.from_date) : null,
        to_date: bar.to_date ? new Date(bar.to_date) : null
      });
    }

    await writer.close();

    const stats = await fs.stat(filePath);
    logger.info(`Wrote ${bars.length} bars to Parquet file: ${filePath}`, {
      type: 'parquet_write_success',
      filePath,
      format: 'parquet',
      compression,
      barCount: bars.length,
      fileSize: stats.size
    });

    return filePath;
  } catch (error) {
    logger.error(`Failed to write Parquet format file ${filePath}`, {
      type: 'parquet_write_error',
      filePath,
      format: 'parquet',
      error: error.message
    });
    throw error;
  }
}

/**
 * Write bars using JSONL format (fallback, always available)
 * 
 * @param {string} filePath - Path to JSONL file
 * @param {Array} bars - Array of bar objects
 * @param {Object} options - Options including compression
 * @returns {Promise<string>} Path to written file
 */
async function writeJSONLFormat(filePath, bars, options = {}) {
  const { compression = 'gzip' } = options;

  try {
    // Format: One JSON object per line (JSONL)
    // This is compatible with PostgreSQL COPY FROM with format 'json'
    const lines = bars.map(bar => JSON.stringify(bar)).join('\n');
    
    let content = lines;
    let finalPath = filePath;
    
    // Apply compression if requested
    if (compression === 'gzip') {
      const compressed = await gzip(lines);
      content = compressed;
      finalPath = filePath + '.gz'; // Add .gz extension for compressed files
    }

    await fs.writeFile(finalPath, content);

    const stats = await fs.stat(finalPath);
    logger.info(`Wrote ${bars.length} bars to JSONL file: ${finalPath}`, {
      type: 'parquet_write_success',
      filePath: finalPath,
      format: 'jsonl',
      compression: compression === 'gzip' ? 'gzip' : 'none',
      barCount: bars.length,
      fileSize: stats.size,
      originalSize: compression === 'gzip' ? lines.length : null
    });

    return finalPath;
  } catch (error) {
    logger.error(`Failed to write JSONL file ${filePath}`, {
      type: 'parquet_write_error',
      filePath,
      format: 'jsonl',
      error: error.message
    });
    throw error;
  }
}

/**
 * Read bars from Parquet/JSONL file
 * 
 * Automatically detects format based on file extension and content.
 * Supports:
 * - .parquet files (true Parquet format, requires parquetjs)
 * - .jsonl or .jsonl.gz files (JSON Lines format)
 * 
 * @param {string} filePath - Path to parquet/JSONL file (with or without .gz extension)
 * @returns {Promise<Array>} Array of bar objects
 */
async function readParquet(filePath) {
  try {
    // Check if file exists (handle .gz extension)
    let actualPath = filePath;
    let isCompressed = false;
    
    if (filePath.endsWith('.gz')) {
      actualPath = filePath;
      isCompressed = true;
    } else {
      // Check if .gz version exists
      try {
        await fs.access(filePath + '.gz');
        actualPath = filePath + '.gz';
        isCompressed = true;
      } catch {
        actualPath = filePath;
      }
    }

    // Check if it's a Parquet file
    if (actualPath.endsWith('.parquet') && parquetjs) {
      return await readParquetFormat(actualPath);
    } else {
      return await readJSONLFormat(actualPath, isCompressed);
    }
  } catch (error) {
    logger.error(`Failed to read parquet file ${filePath}`, {
      type: 'parquet_read_error',
      filePath,
      error: error.message
    });
    throw error;
  }
}

/**
 * Read bars from true Parquet format file
 * 
 * @param {string} filePath - Path to parquet file
 * @returns {Promise<Array>} Array of bar objects
 */
async function readParquetFormat(filePath) {
  try {
    const reader = await parquetjs.ParquetReader.openFile(filePath);
    const cursor = reader.getCursor();
    const bars = [];

    let row = null;
    while (row = await cursor.next()) {
      bars.push({
        symbol: row.symbol,
        timeframe: row.timeframe,
        timestamp: row.timestamp.toISOString(),
        open: row.open,
        high: row.high,
        low: row.low,
        close: row.close,
        volume: row.volume,
        source_timeframe: row.source_timeframe,
        from_date: row.from_date ? row.from_date.toISOString().split('T')[0] : null,
        to_date: row.to_date ? row.to_date.toISOString().split('T')[0] : null
      });
    }

    await reader.close();
    return bars;
  } catch (error) {
    logger.error(`Failed to read Parquet format file ${filePath}`, {
      type: 'parquet_read_error',
      filePath,
      format: 'parquet',
      error: error.message
    });
    throw error;
  }
}

/**
 * Read bars from JSONL format file
 * 
 * @param {string} filePath - Path to JSONL file (may be .gz compressed)
 * @param {boolean} isCompressed - Whether file is gzip compressed
 * @returns {Promise<Array>} Array of bar objects
 */
async function readJSONLFormat(filePath, isCompressed = false) {
  try {
    let content;
    
    if (isCompressed) {
      const compressed = await fs.readFile(filePath);
      content = zlib.gunzipSync(compressed).toString('utf8');
    } else {
      content = await fs.readFile(filePath, 'utf8');
    }

    const lines = content.trim().split('\n').filter(line => line.trim());
    return lines.map(line => JSON.parse(line));
  } catch (error) {
    logger.error(`Failed to read JSONL file ${filePath}`, {
      type: 'parquet_read_error',
      filePath,
      format: 'jsonl',
      isCompressed,
      error: error.message
    });
    throw error;
  }
}

/**
 * Check if parquet file exists
 * 
 * @param {string} filePath - Path to parquet file
 * @returns {Promise<boolean>} True if file exists
 */
async function parquetFileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Get file size in bytes
 * 
 * @param {string} filePath - Path to parquet file
 * @returns {Promise<number>} File size in bytes
 */
async function getParquetFileSize(filePath) {
  try {
    const stats = await fs.stat(filePath);
    return stats.size;
  } catch (error) {
    logger.error(`Failed to get file size for ${filePath}`, {
      type: 'parquet_file_size_error',
      filePath,
      error: error.message
    });
    return 0;
  }
}

module.exports = {
  writeParquet,
  readParquet,
  parquetFileExists,
  getParquetFileSize
};

