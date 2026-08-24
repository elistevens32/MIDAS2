/**
 * Data Cache Metrics
 * Phase 3: Monitoring & Metrics
 * 
 * Tracks cache hit/miss rates, load times, and performance metrics
 * Exports metrics to Prometheus for monitoring dashboards
 */

// Prometheus client (optional - graceful fallback if not available)
let promClient = null;
try {
  promClient = require('prom-client');
} catch (e) {
  // Prometheus not available - metrics still work, just no Prometheus export
  console.log('ℹ️  prom-client not installed - Prometheus metrics disabled');
}

class CacheMetrics {
  constructor() {
    this.metrics = {
      hits: 0,
      misses: 0,
      totalLoads: 0,
      totalLoadTime: 0,
      cacheLoadTime: 0,
      dbLoadTime: 0,
      bySymbol: {},
      byTimeframe: {}
    };
    
    // Initialize Prometheus metrics if client is available
    this.promCounter = null;
    this.promHistogram = null;
    
    if (promClient) {
      this.promCounter = new promClient.Counter({
        name: 'data_bars_load_total',
        help: 'Total number of data bar loads',
        labelNames: ['source'], // 'redis' or 'db'
        registers: [promClient.register]
      });
      
      this.promHistogram = new promClient.Histogram({
        name: 'data_bars_load_duration_seconds',
        help: 'Data bar load duration in seconds',
        labelNames: ['source'],
        buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 10, 30, 60],
        registers: [promClient.register]
      });
    }
  }
  
  /**
   * Record a cache hit
   * @param {string} symbol - Trading symbol
   * @param {string} timeframe - Timeframe
   * @param {number} loadTime - Load time in milliseconds
   */
  recordHit(symbol, timeframe, loadTime) {
    this.metrics.hits++;
    this.metrics.totalLoads++;
    this.metrics.cacheLoadTime += loadTime;
    this.metrics.totalLoadTime += loadTime;
    
    this._recordBySymbol(symbol, 'hit', loadTime);
    this._recordByTimeframe(timeframe, 'hit', loadTime);
    
    // Export to Prometheus if available
    if (this.promCounter && this.promHistogram) {
      this.promCounter.inc({ source: 'redis' });
      this.promHistogram.observe({ source: 'redis' }, loadTime / 1000);
    }
  }
  
  /**
   * Record a cache miss (DB load)
   * @param {string} symbol - Trading symbol
   * @param {string} timeframe - Timeframe
   * @param {number} loadTime - Load time in milliseconds
   */
  recordMiss(symbol, timeframe, loadTime) {
    this.metrics.misses++;
    this.metrics.totalLoads++;
    this.metrics.dbLoadTime += loadTime;
    this.metrics.totalLoadTime += loadTime;
    
    this._recordBySymbol(symbol, 'miss', loadTime);
    this._recordByTimeframe(timeframe, 'miss', loadTime);
    
    // Export to Prometheus if available
    if (this.promCounter && this.promHistogram) {
      this.promCounter.inc({ source: 'db' });
      this.promHistogram.observe({ source: 'db' }, loadTime / 1000);
    }
  }
  
  /**
   * Record metrics by symbol
   * @private
   */
  _recordBySymbol(symbol, type, loadTime) {
    if (!this.metrics.bySymbol[symbol]) {
      this.metrics.bySymbol[symbol] = { hits: 0, misses: 0, totalTime: 0 };
    }
    this.metrics.bySymbol[symbol][type === 'hit' ? 'hits' : 'misses']++;
    this.metrics.bySymbol[symbol].totalTime += loadTime;
  }
  
  /**
   * Record metrics by timeframe
   * @private
   */
  _recordByTimeframe(timeframe, type, loadTime) {
    if (!this.metrics.byTimeframe[timeframe]) {
      this.metrics.byTimeframe[timeframe] = { hits: 0, misses: 0, totalTime: 0 };
    }
    this.metrics.byTimeframe[timeframe][type === 'hit' ? 'hits' : 'misses']++;
    this.metrics.byTimeframe[timeframe].totalTime += loadTime;
  }
  
  /**
   * Get current metrics summary
   * @returns {Object} Summary metrics
   */
  getSummary() {
    const hitRate = this.metrics.totalLoads > 0 
      ? (this.metrics.hits / this.metrics.totalLoads * 100).toFixed(2)
      : '0.00';
    
    const avgCacheTime = this.metrics.hits > 0
      ? (this.metrics.cacheLoadTime / this.metrics.hits).toFixed(2)
      : '0.00';
    
    const avgDbTime = this.metrics.misses > 0
      ? (this.metrics.dbLoadTime / this.metrics.misses).toFixed(2)
      : '0.00';
    
    const timeSaved = this.metrics.misses > 0 && this.metrics.hits > 0
      ? ((this.metrics.dbLoadTime - this.metrics.cacheLoadTime) / 1000).toFixed(2)
      : '0.00';
    
    return {
      hitRate: `${hitRate}%`,
      totalLoads: this.metrics.totalLoads,
      hits: this.metrics.hits,
      misses: this.metrics.misses,
      avgCacheTime: `${avgCacheTime}ms`,
      avgDbTime: `${avgDbTime}ms`,
      timeSaved: `${timeSaved}s`
    };
  }
  
  /**
   * Get detailed metrics including breakdowns
   * @returns {Object} Detailed metrics
   */
  getDetailed() {
    return {
      ...this.getSummary(),
      bySymbol: this.metrics.bySymbol,
      byTimeframe: this.metrics.byTimeframe
    };
  }
  
  /**
   * Reset metrics (useful for testing or periodic resets)
   */
  reset() {
    this.metrics = {
      hits: 0,
      misses: 0,
      totalLoads: 0,
      totalLoadTime: 0,
      cacheLoadTime: 0,
      dbLoadTime: 0,
      bySymbol: {},
      byTimeframe: {}
    };
  }
  
  /**
   * Get raw metrics object (for advanced use cases)
   * @returns {Object} Raw metrics
   */
  getRawMetrics() {
    return { ...this.metrics };
  }
  
  /**
   * Check if metrics should be logged (for periodic logging)
   * @param {number} interval - Logging interval (default: 100)
   * @returns {boolean} True if metrics should be logged
   */
  shouldLogMetrics(interval = 100) {
    return this.metrics.totalLoads > 0 && this.metrics.totalLoads % interval === 0;
  }
}

// Singleton instance
const cacheMetrics = new CacheMetrics();

module.exports = cacheMetrics;
