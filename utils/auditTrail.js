/**
 * Audit Trail Utility
 * 
 * Provides audit trail functionality for data ingestion operations.
 * Saves detailed logs, raw API responses, and processing metadata to files.
 * 
 * Used by Phase 2 ingestion script for comprehensive audit trail.
 */

const fs = require('fs');
const path = require('path');
const moment = require('moment-timezone');

const LOGS_DIR = path.join(__dirname, '..', 'logs');
const AUDIT_DIR = path.join(LOGS_DIR, 'alpha-miner-ingestion');

/**
 * Ensure audit directory exists
 */
function ensureAuditDirectory() {
  if (!fs.existsSync(AUDIT_DIR)) {
    fs.mkdirSync(AUDIT_DIR, { recursive: true });
  }
}

/**
 * Get audit log file path for today
 * 
 * @returns {string} File path
 */
function getAuditLogPath() {
  ensureAuditDirectory();
  const dateStr = moment.tz('America/New_York').format('YYYY-MM-DD');
  return path.join(AUDIT_DIR, `ingestion-audit-${dateStr}.log`);
}

/**
 * Get raw data directory for a symbol/timeframe
 * 
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @returns {string} Directory path
 */
function getRawDataDirectory(symbol, timeframe) {
  ensureAuditDirectory();
  const rawDataDir = path.join(AUDIT_DIR, 'raw-data', symbol, timeframe);
  if (!fs.existsSync(rawDataDir)) {
    fs.mkdirSync(rawDataDir, { recursive: true });
  }
  return rawDataDir;
}

/**
 * Write audit log entry
 * 
 * @param {string} level - Log level (INFO, WARN, ERROR)
 * @param {string} message - Log message
 * @param {Object} metadata - Additional metadata
 */
function writeAuditLog(level, message, metadata = {}) {
  const logPath = getAuditLogPath();
  const timestamp = moment.tz('America/New_York').format('YYYY-MM-DD HH:mm:ss');
  const logEntry = {
    timestamp,
    level,
    message,
    ...metadata
  };
  
  const logLine = JSON.stringify(logEntry) + '\n';
  fs.appendFileSync(logPath, logLine, 'utf8');
}

/**
 * Save raw Polygon API response
 * 
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {string} startDate - Start date (YYYY-MM-DD)
 * @param {string} endDate - End date (YYYY-MM-DD)
 * @param {Object} response - Polygon API response
 */
function saveRawApiResponse(symbol, timeframe, startDate, endDate, response) {
  try {
    const rawDataDir = getRawDataDirectory(symbol, timeframe);
    const filename = `polygon-response-${startDate}-to-${endDate}.json`;
    const filePath = path.join(rawDataDir, filename);
    
    const data = {
      symbol,
      timeframe,
      startDate,
      endDate,
      timestamp: moment.tz('America/New_York').toISOString(),
      response
    };
    
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
    writeAuditLog('INFO', `Saved raw API response: ${filename}`, { symbol, timeframe, startDate, endDate });
  } catch (error) {
    writeAuditLog('ERROR', `Failed to save raw API response: ${error.message}`, {
      symbol,
      timeframe,
      error: error.message
    });
  }
}

/**
 * Save processed bars metadata
 * 
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {string} startDate - Start date
 * @param {string} endDate - End date
 * @param {Object} stats - Processing statistics
 */
function saveProcessedBarsMetadata(symbol, timeframe, startDate, endDate, stats) {
  try {
    const rawDataDir = getRawDataDirectory(symbol, timeframe);
    const filename = `processed-bars-${startDate}-to-${endDate}.json`;
    const filePath = path.join(rawDataDir, filename);
    
    const metadata = {
      symbol,
      timeframe,
      startDate,
      endDate,
      timestamp: moment.tz('America/New_York').toISOString(),
      stats: {
        inserted: stats.inserted || 0,
        skipped: stats.skipped || 0,
        errors: stats.errors || 0,
        totalBars: (stats.inserted || 0) + (stats.skipped || 0)
      }
    };
    
    fs.writeFileSync(filePath, JSON.stringify(metadata, null, 2), 'utf8');
  } catch (error) {
    writeAuditLog('ERROR', `Failed to save processed bars metadata: ${error.message}`, {
      symbol,
      timeframe,
      error: error.message
    });
  }
}

/**
 * Save gap detection results
 * 
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {Object} gapAnalysis - Gap analysis results
 */
function saveGapDetectionResults(symbol, timeframe, gapAnalysis) {
  try {
    const rawDataDir = getRawDataDirectory(symbol, timeframe);
    const filename = `gap-detection-${moment.tz('America/New_York').format('YYYY-MM-DD')}.json`;
    const filePath = path.join(rawDataDir, filename);
    
    const data = {
      symbol,
      timeframe,
      timestamp: moment.tz('America/New_York').toISOString(),
      gapAnalysis
    };
    
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
    
    if (gapAnalysis.hasCriticalGaps) {
      writeAuditLog('WARN', `Critical gaps detected: ${gapAnalysis.criticalGaps.length} gaps`, {
        symbol,
        timeframe,
        gapCount: gapAnalysis.gapCount,
        maxGapSize: gapAnalysis.maxGapSize
      });
    }
  } catch (error) {
    writeAuditLog('ERROR', `Failed to save gap detection results: ${error.message}`, {
      symbol,
      timeframe,
      error: error.message
    });
  }
}

/**
 * Save session summary
 * 
 * @param {Object} summary - Session summary
 */
function saveSessionSummary(summary) {
  try {
    ensureAuditDirectory();
    const timestamp = moment.tz('America/New_York').format('YYYY-MM-DD_HH-mm-ss');
    const filename = `session-summary-${timestamp}.json`;
    const filePath = path.join(AUDIT_DIR, filename);
    
    const sessionData = {
      timestamp: moment.tz('America/New_York').toISOString(),
      summary
    };
    
    fs.writeFileSync(filePath, JSON.stringify(sessionData, null, 2), 'utf8');
    writeAuditLog('INFO', `Session summary saved: ${filename}`, { summary });
  } catch (error) {
    writeAuditLog('ERROR', `Failed to save session summary: ${error.message}`, {
      error: error.message
    });
  }
}

/**
 * Log ingestion start
 * 
 * @param {Object} config - Configuration
 */
function logIngestionStart(config) {
  writeAuditLog('INFO', 'Data ingestion started', {
    config: {
      symbols: config.symbolCount,
      timeframes: config.timeframes,
      startDate: config.startDate,
      endDate: config.endDate,
      yearsBack: config.yearsBack
    }
  });
}

/**
 * Log ingestion complete
 * 
 * @param {Object} summary - Summary statistics
 */
function logIngestionComplete(summary) {
  writeAuditLog('INFO', 'Data ingestion completed', {
    summary: {
      successful: summary.successful,
      skipped: summary.skipped,
      failed: summary.failed,
      totalInserted: summary.totalInserted,
      totalSkipped: summary.totalSkipped,
      totalErrors: summary.totalErrors,
      elapsedSeconds: summary.elapsedSeconds
    }
  });
}

/**
 * Log symbol/timeframe processing
 * 
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {string} action - Action (start, complete, skip, error)
 * @param {Object} details - Additional details
 */
function logSymbolTimeframeProcessing(symbol, timeframe, action, details = {}) {
  writeAuditLog('INFO', `Processing ${symbol}/${timeframe}: ${action}`, {
    symbol,
    timeframe,
    action,
    ...details
  });
}

module.exports = {
  writeAuditLog,
  saveRawApiResponse,
  saveProcessedBarsMetadata,
  saveGapDetectionResults,
  saveSessionSummary,
  logIngestionStart,
  logIngestionComplete,
  logSymbolTimeframeProcessing,
  getAuditLogPath
};

