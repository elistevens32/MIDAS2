/**
 * Data Loader for Backtester
 * Phase 4.1: Strategy Selection & Data Loading
 * 
 * Loads backtest data for selected strategy and makes it available to all visualizations.
 * Caches data in memory for fast chart updates.
 */

class DataLoader {
  constructor(options = {}) {
    this.cache = new Map(); // Cache for backtest data
    this.listeners = []; // Event listeners for data-loaded events
    this.currentStrategyId = null;
    this.currentBacktestRunId = null;
    this.currentData = null;
  }

  /**
   * Load backtest data for a strategy
   * @param {number} strategyId - Strategy ID
   * @param {string} runId - Backtest run ID (optional, uses latest if not provided)
   */
  async loadStrategyData(strategyId, runId = null) {
    try {
      // Check cache first
      const cacheKey = `${strategyId}-${runId || 'latest'}`;
      if (this.cache.has(cacheKey)) {
        const cachedData = this.cache.get(cacheKey);
        this.currentStrategyId = strategyId;
        this.currentBacktestRunId = cachedData.backtest.runId;
        this.currentData = cachedData;
        this.notifyListeners('data-loaded', cachedData);
        return cachedData;
      }

      // Determine which endpoint to use
      let url;
      if (runId) {
        url = `/api/backtest/${strategyId}/${runId}/data`;
      } else {
        // First get latest backtest run ID
        const latestResponse = await fetch(`/api/backtest/${strategyId}/latest`);
        const latestData = await latestResponse.json();
        
        if (!latestData.success || !latestData.backtest) {
          throw new Error('No backtest found for strategy');
        }
        
        runId = latestData.backtest.runId;
        url = `/api/backtest/${strategyId}/${runId}/data`;
      }

      // Fetch complete backtest data
      const response = await fetch(url);
      const result = await response.json();

      if (!result.success) {
        throw new Error(result.error || 'Failed to load backtest data');
      }

      // Cache the data
      this.cache.set(cacheKey, result.data);
      
      // Update current state
      this.currentStrategyId = strategyId;
      this.currentBacktestRunId = runId;
      this.currentData = result.data;

      // Notify listeners
      this.notifyListeners('data-loaded', result.data);

      return result.data;
    } catch (error) {
      console.error('Error loading strategy data:', error);
      this.notifyListeners('data-error', { error: error.message });
      throw error;
    }
  }

  /**
   * Get current data (from cache)
   */
  getCurrentData() {
    return this.currentData;
  }

  /**
   * Get current strategy ID
   */
  getCurrentStrategyId() {
    return this.currentStrategyId;
  }

  /**
   * Get current backtest run ID
   */
  getCurrentBacktestRunId() {
    return this.currentBacktestRunId;
  }

  /**
   * Clear cache
   */
  clearCache() {
    this.cache.clear();
    this.currentStrategyId = null;
    this.currentBacktestRunId = null;
    this.currentData = null;
  }

  /**
   * Clear cache for specific strategy
   */
  clearCacheForStrategy(strategyId) {
    const keysToDelete = [];
    for (const key of this.cache.keys()) {
      if (key.startsWith(`${strategyId}-`)) {
        keysToDelete.push(key);
      }
    }
    keysToDelete.forEach(key => this.cache.delete(key));
  }

  /**
   * Add event listener
   * @param {string} event - Event name ('data-loaded', 'data-error')
   * @param {Function} callback - Callback function
   */
  on(event, callback) {
    this.listeners.push({ event, callback });
  }

  /**
   * Remove event listener
   */
  off(event, callback) {
    this.listeners = this.listeners.filter(
      listener => !(listener.event === event && listener.callback === callback)
    );
  }

  /**
   * Notify all listeners of an event
   */
  notifyListeners(event, data) {
    this.listeners
      .filter(listener => listener.event === event)
      .forEach(listener => {
        try {
          listener.callback(data);
        } catch (error) {
          console.error('Error in event listener:', error);
        }
      });
  }

  /**
   * Get equity curve data
   */
  getEquityCurve() {
    return this.currentData?.equityCurve || [];
  }

  /**
   * Get drawdown data
   */
  getDrawdown() {
    return this.currentData?.drawdown || [];
  }

  /**
   * Get rolling Sharpe data
   */
  getRollingSharpe() {
    return this.currentData?.rollingSharpe || [];
  }

  /**
   * Get rolling CAGR data
   */
  getRollingCAGR() {
    return this.currentData?.rollingCAGR || [];
  }

  /**
   * Get trades
   */
  getTrades() {
    return this.currentData?.trades || [];
  }

  /**
   * Get regime breakdown
   */
  getRegimeBreakdown() {
    return this.currentData?.regimeBreakdown || [];
  }

  /**
   * Get monthly returns
   */
  getMonthlyReturns() {
    return this.currentData?.monthlyReturns || [];
  }

  /**
   * Get R-Multiple distribution
   */
  getRMultipleDistribution() {
    return this.currentData?.rMultipleDistribution || {};
  }

  /**
   * Get backtest metadata
   */
  getBacktestMetadata() {
    return this.currentData?.backtest || null;
  }
}

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
  module.exports = DataLoader;
}

