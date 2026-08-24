/**
 * Strategy Selector Component
 * Phase 4.1: Strategy Selection & Data Loading
 * 
 * Allows users to select which strategy's backtest data to analyze.
 * All visualizations update based on selected strategy.
 */

class StrategySelector {
  constructor(options = {}) {
    this.containerId = options.containerId || 'strategy-selector-container';
    this.onStrategyChange = options.onStrategyChange || null;
    this.strategies = [];
    this.selectedStrategyId = null;
    this.selectedBacktestRunId = null;
    
    // Initialize
    this.init();
  }

  /**
   * Initialize the component
   */
  async init() {
    await this.loadStrategies();
    this.render();
    this.attachEventListeners();
  }

  /**
   * Load strategies from API
   */
  async loadStrategies() {
    try {
      const response = await fetch('/api/backtest/strategies');
      const data = await response.json();
      
      if (data.success) {
        this.strategies = data.strategies;
        
        // Auto-select first strategy with active backtest if none selected
        if (!this.selectedStrategyId && this.strategies.length > 0) {
          const activeStrategy = this.strategies.find(s => s.status === 'ACTIVE') || this.strategies[0];
          this.selectedStrategyId = activeStrategy.id;
          this.selectedBacktestRunId = activeStrategy.latestBacktestRunId;
        }
      } else {
        console.error('Failed to load strategies:', data.error);
        this.strategies = [];
      }
    } catch (error) {
      console.error('Error loading strategies:', error);
      this.strategies = [];
    }
  }

  /**
   * Render the selector component
   */
  render() {
    const container = document.getElementById(this.containerId);
    if (!container) {
      console.error(`Container #${this.containerId} not found`);
      return;
    }

    container.innerHTML = `
      <div class="card shadow mb-4">
        <div class="card-header py-3">
          <h6 class="m-0 font-weight-bold text-primary">
            <i class="fas fa-filter"></i> Select Strategy
          </h6>
        </div>
        <div class="card-body">
          <div class="form-group">
            <label for="strategy-select">Strategy</label>
            <select class="form-control" id="strategy-select">
              <option value="">Loading strategies...</option>
            </select>
          </div>
          <div id="strategy-info" class="mt-3" style="display: none;">
            <div class="row">
              <div class="col-md-6">
                <small class="text-muted">Last Backtest:</small>
                <div id="last-backtest-date" class="font-weight-bold"></div>
              </div>
              <div class="col-md-6">
                <small class="text-muted">Status:</small>
                <div id="backtest-status" class="font-weight-bold"></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    // Populate dropdown
    this.populateDropdown();
    
    // Show selected strategy info
    if (this.selectedStrategyId) {
      this.updateStrategyInfo();
    }
  }

  /**
   * Populate the dropdown with strategies
   */
  populateDropdown() {
    const select = document.getElementById('strategy-select');
    if (!select) return;

    select.innerHTML = '';

    if (this.strategies.length === 0) {
      select.innerHTML = '<option value="">No strategies available</option>';
      return;
    }

    this.strategies.forEach(strategy => {
      const option = document.createElement('option');
      option.value = strategy.id;
      option.textContent = `${strategy.name}${strategy.active ? ' (Active)' : ''}`;
      
      // Add status badge in text
      if (strategy.status === 'EXPIRED') {
        option.textContent += ' [EXPIRED]';
      } else if (strategy.status === 'NO_BACKTEST') {
        option.textContent += ' [No Backtest]';
      }
      
      option.dataset.backtestRunId = strategy.latestBacktestRunId || '';
      option.dataset.status = strategy.status || '';
      
      if (strategy.id === this.selectedStrategyId) {
        option.selected = true;
      }
      
      select.appendChild(option);
    });
  }

  /**
   * Update strategy info display
   */
  updateStrategyInfo() {
    const strategy = this.strategies.find(s => s.id === this.selectedStrategyId);
    if (!strategy) return;

    const infoDiv = document.getElementById('strategy-info');
    const lastDateDiv = document.getElementById('last-backtest-date');
    const statusDiv = document.getElementById('backtest-status');

    if (!infoDiv || !lastDateDiv || !statusDiv) return;

    // Format last backtest date
    if (strategy.lastBacktestDate) {
      const date = new Date(strategy.lastBacktestDate);
      lastDateDiv.textContent = date.toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric'
      });
    } else {
      lastDateDiv.textContent = 'Never';
    }

    // Format status with badge
    const status = strategy.status || 'UNKNOWN';
    let statusClass = 'badge-secondary';
    let statusText = status;

    if (status === 'ACTIVE') {
      statusClass = 'badge-success';
      statusText = 'Active';
    } else if (status === 'EXPIRED') {
      statusClass = 'badge-warning';
      statusText = 'Expired';
    } else if (status === 'NO_BACKTEST') {
      statusClass = 'badge-secondary';
      statusText = 'No Backtest';
    }

    statusDiv.innerHTML = `<span class="badge ${statusClass}">${statusText}</span>`;

    // Show info div
    infoDiv.style.display = 'block';
  }

  /**
   * Attach event listeners
   */
  attachEventListeners() {
    const select = document.getElementById('strategy-select');
    if (!select) return;

    select.addEventListener('change', (e) => {
      const strategyId = parseInt(e.target.value);
      const option = e.target.options[e.target.selectedIndex];
      
      if (strategyId) {
        this.selectedStrategyId = strategyId;
        this.selectedBacktestRunId = option.dataset.backtestRunId || null;
        this.updateStrategyInfo();
        
        // Trigger strategy change callback
        if (this.onStrategyChange) {
          this.onStrategyChange({
            strategyId: this.selectedStrategyId,
            backtestRunId: this.selectedBacktestRunId,
            strategy: this.strategies.find(s => s.id === strategyId)
          });
        }
      } else {
        this.selectedStrategyId = null;
        this.selectedBacktestRunId = null;
        const infoDiv = document.getElementById('strategy-info');
        if (infoDiv) {
          infoDiv.style.display = 'none';
        }
      }
    });
  }

  /**
   * Get currently selected strategy
   */
  getSelectedStrategy() {
    return this.strategies.find(s => s.id === this.selectedStrategyId);
  }

  /**
   * Get currently selected strategy ID
   */
  getSelectedStrategyId() {
    return this.selectedStrategyId;
  }

  /**
   * Get currently selected backtest run ID
   */
  getSelectedBacktestRunId() {
    return this.selectedBacktestRunId;
  }

  /**
   * Refresh strategies list
   */
  async refresh() {
    await this.loadStrategies();
    this.populateDropdown();
    if (this.selectedStrategyId) {
      this.updateStrategyInfo();
    }
  }
}

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
  module.exports = StrategySelector;
}

