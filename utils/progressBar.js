/**
 * Simple Progress Bar Utility
 * 
 * Provides console-based progress indicators without external dependencies.
 * Used by Phase 2 ingestion script for visual feedback.
 */

/**
 * Create a simple progress bar string
 * 
 * @param {number} current - Current value
 * @param {number} total - Total value
 * @param {number} width - Bar width in characters (default: 40)
 * @returns {string} Progress bar string
 */
function createProgressBar(current, total, width = 40) {
  const percentage = total > 0 ? Math.min(100, (current / total) * 100) : 0;
  const filled = Math.floor((percentage / 100) * width);
  const empty = width - filled;
  
  const bar = '█'.repeat(filled) + '░'.repeat(empty);
  return `[${bar}] ${percentage.toFixed(1)}% (${current}/${total})`;
}

/**
 * Update progress bar in place (overwrites previous line)
 * 
 * @param {string} message - Message to display
 * @param {number} current - Current value
 * @param {number} total - Total value
 * @param {Object} options - Options
 * @param {number} options.width - Bar width (default: 40)
 * @param {boolean} options.newline - Add newline after (default: false)
 */
function updateProgressBar(message, current, total, options = {}) {
  const { width = 40, newline = false } = options;
  const bar = createProgressBar(current, total, width);
  const output = `\r${message} ${bar}`;
  process.stdout.write(output);
  if (newline) {
    process.stdout.write('\n');
  }
}

/**
 * Clear progress bar line
 */
function clearProgressBar() {
  process.stdout.write('\r' + ' '.repeat(80) + '\r');
}

/**
 * Display progress for symbol/timeframe processing
 * 
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {number} currentChunk - Current chunk number
 * @param {number} totalChunks - Total chunks
 * @param {Object} stats - Statistics
 * @param {number} stats.inserted - Bars inserted
 * @param {number} stats.skipped - Bars skipped
 * @param {number} stats.errors - Errors
 */
function displayChunkProgress(symbol, timeframe, currentChunk, totalChunks, stats = {}) {
  const { inserted = 0, skipped = 0, errors = 0 } = stats;
  const message = `${symbol}/${timeframe} [Chunk ${currentChunk}/${totalChunks}]`;
  const bar = createProgressBar(currentChunk, totalChunks, 30);
  const details = `Inserted: ${inserted.toLocaleString()} | Skipped: ${skipped.toLocaleString()} | Errors: ${errors}`;
  
  process.stdout.write(`\r${message} ${bar} | ${details}`);
}

/**
 * Display overall progress for all symbol/timeframe combinations
 * 
 * @param {number} current - Current combination
 * @param {number} total - Total combinations
 * @param {Object} summary - Summary statistics
 */
function displayOverallProgress(current, total, summary = {}) {
  const { successful = 0, skipped = 0, failed = 0, totalInserted = 0 } = summary;
  const bar = createProgressBar(current, total, 50);
  const details = `✅ ${successful} | ⏭️  ${skipped} | ❌ ${failed} | 📥 ${totalInserted.toLocaleString()} bars`;
  
  process.stdout.write(`\rOverall Progress: ${bar} | ${details}`);
}

/**
 * Display elapsed time
 * 
 * @param {number} startTime - Start time (milliseconds)
 * @returns {string} Formatted elapsed time
 */
function formatElapsedTime(startTime) {
  const elapsed = Date.now() - startTime;
  const seconds = Math.floor(elapsed / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  
  if (hours > 0) {
    return `${hours}h ${minutes % 60}m ${seconds % 60}s`;
  } else if (minutes > 0) {
    return `${minutes}m ${seconds % 60}s`;
  } else {
    return `${seconds}s`;
  }
}

/**
 * Estimate time remaining
 * 
 * @param {number} current - Current progress
 * @param {number} total - Total items
 * @param {number} startTime - Start time (milliseconds)
 * @returns {string} Estimated time remaining
 */
function estimateTimeRemaining(current, total, startTime) {
  if (current === 0) {
    return 'Calculating...';
  }
  
  const elapsed = Date.now() - startTime;
  const avgTimePerItem = elapsed / current;
  const remaining = (total - current) * avgTimePerItem;
  
  const seconds = Math.floor(remaining / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  
  if (hours > 0) {
    return `${hours}h ${minutes % 60}m`;
  } else if (minutes > 0) {
    return `${minutes}m`;
  } else {
    return `${seconds}s`;
  }
}

module.exports = {
  createProgressBar,
  updateProgressBar,
  clearProgressBar,
  displayChunkProgress,
  displayOverallProgress,
  formatElapsedTime,
  estimateTimeRemaining
};

