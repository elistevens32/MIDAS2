/**
 * R-Multiple Analysis Tab
 * Phase 2.5: R-Multiple Calculation & Reporting
 * 
 * Displays comprehensive R-Multiple analysis including:
 * - Average R-Multiple metric (big bold number with color coding)
 * - R-Multiple Distribution Histogram
 * - R-Multiple Targets Table with achievement indicators
 * - Trade-level R-Multiple breakdown table
 */

class RMultipleAnalysis {
  constructor(containerId) {
    this.containerId = containerId;
    this.container = document.getElementById(containerId);
    this.histogram = null;
    this.data = null;
  }

  /**
   * Initialize the tab
   */
  init() {
    if (!this.container) {
      console.error('RMultipleAnalysis: Container not found:', this.containerId);
      return;
    }

    // Listen for data-loaded events
    $(document).on('backtest-data-loaded', (event, data) => {
      this.update(data);
    });

    // Initial render
    this.render();
  }

  /**
   * Update tab with new data
   * @param {Object} data - Backtest data from DataLoader
   */
  update(data) {
    this.data = data;
    this.render();
  }

  /**
   * Render the R-Multiple Analysis tab
   */
  render() {
    if (!this.container) return;

    if (!this.data || !this.data.backtest) {
      this.showEmptyState();
      return;
    }

    const avgRMultiple = this.data.avgRMultiple || this.data.backtest.avgRMultiple;
    const distribution = this.data.rMultipleDistributionFull || this.data.rMultipleDistribution || {};
    const trades = this.data.trades || [];

    // Build HTML
    let html = `
      <div class="r-multiple-analysis">
        <!-- Average R-Multiple Metric (Big Bold Number) -->
        <div class="row mb-4">
          <div class="col-12">
            <div class="card shadow-sm border-0">
              <div class="card-body text-center">
                <h6 class="text-muted mb-2">Average R-Multiple</h6>
                <div class="display-4 font-weight-bold mb-2" id="avg-r-multiple-display" style="color: ${this.getRMultipleColor(avgRMultiple)};">
                  ${avgRMultiple !== null && avgRMultiple !== undefined ? avgRMultiple.toFixed(2) : 'N/A'}
                </div>
                <small class="text-muted">Reward-to-Risk Ratio</small>
              </div>
            </div>
          </div>
        </div>

        <!-- R-Multiple Distribution Histogram -->
        <div class="row mb-4">
          <div class="col-12">
            <div class="card shadow-sm border-0">
              <div class="card-header bg-white">
                <h5 class="mb-0"><i class="fas fa-chart-bar"></i> R-Multiple Distribution</h5>
              </div>
              <div class="card-body">
                <div id="r-multiple-histogram-container"></div>
              </div>
            </div>
          </div>
        </div>

        <!-- R-Multiple Targets Table -->
        <div class="row mb-4">
          <div class="col-12">
            <div class="card shadow-sm border-0">
              <div class="card-header bg-white">
                <h5 class="mb-0"><i class="fas fa-bullseye"></i> R-Multiple Targets (Elite Tier)</h5>
              </div>
              <div class="card-body">
                ${this.renderTargetsTable(avgRMultiple, distribution, trades.length)}
              </div>
            </div>
          </div>
        </div>

        <!-- Trade-Level R-Multiple Breakdown -->
        <div class="row">
          <div class="col-12">
            <div class="card shadow-sm border-0">
              <div class="card-header bg-white d-flex justify-content-between align-items-center">
                <h5 class="mb-0"><i class="fas fa-list"></i> Trade-Level R-Multiple Breakdown</h5>
                <div>
                  <input type="text" id="r-multiple-search" class="form-control form-control-sm" placeholder="Search trades..." style="display: inline-block; width: 200px;">
                </div>
              </div>
              <div class="card-body p-0">
                ${this.renderTradesTable(trades)}
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.container.innerHTML = html;

    // Initialize histogram chart
    if (typeof RMultipleHistogram !== 'undefined') {
      this.histogram = new RMultipleHistogram('r-multiple-histogram-container', {
        width: 800,
        height: 400
      });
      this.histogram.update({
        distribution: this.normalizeDistribution(distribution),
        avgRMultiple: avgRMultiple
      });
    } else {
      console.warn('RMultipleHistogram class not found. Make sure RMultipleHistogram.js is loaded.');
    }

    // Initialize search/filter functionality
    this.initTradesTableSearch();
  }

  /**
   * Normalize distribution to expected format
   */
  normalizeDistribution(distribution) {
    // Handle different possible formats
    if (!distribution) {
      return { R0_1: 0, R1_2: 0, R2_3: 0, R3plus: 0 };
    }

    // If it's already in the correct format
    if (distribution.R0_1 !== undefined) {
      return distribution;
    }

    // If it's in category format (R<1, R1+, R2+, R3+)
    const normalized = {
      R0_1: 0,
      R1_2: 0,
      R2_3: 0,
      R3plus: 0
    };

    // Map categories
    if (distribution['R<1']) normalized.R0_1 = distribution['R<1'];
    if (distribution['R1+']) {
      // R1+ includes R1_2, R2_3, R3plus - need to split if possible
      // For now, just add to R1_2
      normalized.R1_2 = distribution['R1+'];
    }
    if (distribution['R2+']) {
      // R2+ includes R2_3, R3plus - need to split if possible
      normalized.R2_3 = distribution['R2+'];
    }
    if (distribution['R3+']) normalized.R3plus = distribution['R3+'];

    return normalized;
  }

  /**
   * Get color for R-Multiple value
   * Uses centralized color coding from R-Multiple targets
   */
  getRMultipleColor(value) {
    // Use centralized color coding if available
    if (typeof window !== 'undefined' && window.R_MULTIPLE_TARGETS) {
      return window.R_MULTIPLE_TARGETS.getRMultipleColor(value);
    }
    
    // Fallback to hardcoded values
    if (value === null || value === undefined) return '#6c757d';
    if (value >= 2.0) return '#28a745'; // Green (elite-tier)
    if (value >= 1.5) return '#ffc107'; // Yellow (good)
    return '#dc3545'; // Red (poor)
  }

  /**
   * Render R-Multiple Targets Table
   */
  renderTargetsTable(avgRMultiple, distribution, totalTrades) {
    const normalized = this.normalizeDistribution(distribution);
    const r2_3 = normalized.R2_3 || 0;
    const r3plus = normalized.R3plus || 0;
    const r2plus_count = r2_3 + r3plus;
    const r2plus_percentage = totalTrades > 0 ? (r2plus_count / totalTrades) * 100 : 0;
    const r3plus_percentage = totalTrades > 0 ? (r3plus / totalTrades) * 100 : 0;

    // Calculate max consecutive R < 1 (simplified - would need trade sequence)
    const maxConsecutiveR1 = 0; // TODO: Calculate from trade sequence

    // Use centralized targets if available, otherwise use hardcoded values
    const TARGETS = (typeof window !== 'undefined' && window.R_MULTIPLE_TARGETS) 
      ? window.R_MULTIPLE_TARGETS.ELITE_TIER_TARGETS
      : {
          AVG_R_MULTIPLE: 2.0,
          R2_PLUS_PERCENTAGE: 35,
          R3_PLUS_PERCENTAGE: 12,
          MAX_CONSECUTIVE_R_LESS_THAN_1: 6
        };

    const targets = [
      {
        metric: 'Average R-Multiple',
        target: `≥ ${TARGETS.AVG_R_MULTIPLE}`,
        actual: avgRMultiple !== null ? avgRMultiple.toFixed(2) : 'N/A',
        achieved: avgRMultiple !== null && avgRMultiple >= TARGETS.AVG_R_MULTIPLE,
        description: `Elite-tier average R-Multiple threshold (see utils/rMultipleTargets.js)`
      },
      {
        metric: '% of trades R ≥ 2.0',
        target: `≥ ${TARGETS.R2_PLUS_PERCENTAGE}%`,
        actual: `${r2plus_percentage.toFixed(1)}%`,
        achieved: r2plus_percentage >= TARGETS.R2_PLUS_PERCENTAGE,
        description: `Minimum percentage of trades with R >= 2.0 for sustainable compounding (see utils/rMultipleTargets.js)`
      },
      {
        metric: '% of trades R ≥ 3.0',
        target: `≥ ${TARGETS.R3_PLUS_PERCENTAGE}%`,
        actual: `${r3plus_percentage.toFixed(1)}%`,
        achieved: r3plus_percentage >= TARGETS.R3_PLUS_PERCENTAGE,
        description: `Elite-tier percentage of trades with R >= 3.0 (home runs) (see utils/rMultipleTargets.js)`
      },
      {
        metric: 'Max consecutive R < 1',
        target: `≤ ${TARGETS.MAX_CONSECUTIVE_R_LESS_THAN_1}`,
        actual: maxConsecutiveR1.toString(),
        achieved: maxConsecutiveR1 <= TARGETS.MAX_CONSECUTIVE_R_LESS_THAN_1,
        description: `Maximum consecutive losing trades (R < 1) before strategy considered broken (see utils/rMultipleTargets.js)`
      }
    ];

    let tableHtml = `
      <div class="table-responsive">
        <table class="table table-hover">
          <thead>
            <tr>
              <th>Metric</th>
              <th>Target (Elite Tier)</th>
              <th>Actual</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
    `;

    targets.forEach(target => {
      const statusIcon = target.achieved 
        ? '<i class="fas fa-check-circle text-success"></i>'
        : '<i class="fas fa-times-circle text-danger"></i>';
      const statusText = target.achieved ? 'Achieved' : 'Not Met';
      const statusClass = target.achieved ? 'text-success' : 'text-danger';

      tableHtml += `
        <tr>
          <td>
            <strong>${target.metric}</strong>
            <br><small class="text-muted">${target.description}</small>
          </td>
          <td><code>${target.target}</code></td>
          <td>${target.actual}</td>
          <td class="${statusClass}">
            ${statusIcon} ${statusText}
          </td>
        </tr>
      `;
    });

    tableHtml += `
          </tbody>
        </table>
      </div>
    `;

    return tableHtml;
  }

  /**
   * Render trades table with R-Multiple
   */
  renderTradesTable(trades) {
    if (!trades || trades.length === 0) {
      return `
        <div class="text-center py-5">
          <i class="fas fa-inbox fa-3x text-gray-300 mb-3"></i>
          <p class="text-muted">No trades available</p>
        </div>
      `;
    }

    // Filter trades with R-Multiple data
    const tradesWithR = trades.filter(t => t.rMultiple !== null && t.rMultiple !== undefined);

    if (tradesWithR.length === 0) {
      return `
        <div class="text-center py-5">
          <i class="fas fa-info-circle fa-3x text-gray-300 mb-3"></i>
          <p class="text-muted">No R-Multiple data available for trades</p>
          <small class="text-muted">R-Multiple is calculated when trades have stop prices or ATR data</small>
        </div>
      `;
    }

    let tableHtml = `
      <div class="table-responsive">
        <table class="table table-hover table-sm mb-0" id="r-multiple-trades-table">
          <thead class="thead-light">
            <tr>
              <th>#</th>
              <th>Symbol</th>
              <th>Direction</th>
              <th>Entry Price</th>
              <th>Exit Price</th>
              <th>P&L</th>
              <th>Initial Risk</th>
              <th>R-Multiple</th>
              <th>R-Category</th>
              <th>Entry Date</th>
              <th>Exit Date</th>
            </tr>
          </thead>
          <tbody>
    `;

    tradesWithR.forEach((trade, index) => {
      const rColor = this.getRMultipleColor(trade.rMultiple);
      const pnlColor = trade.pnl >= 0 ? 'text-success' : 'text-danger';
      const pnlSign = trade.pnl >= 0 ? '+' : '';

      tableHtml += `
        <tr>
          <td>${index + 1}</td>
          <td><strong>${trade.symbol || 'N/A'}</strong></td>
          <td>
            <span class="badge badge-${trade.direction === 'long' ? 'success' : 'danger'}">
              ${trade.direction || 'N/A'}
            </span>
          </td>
          <td>$${trade.entryPrice ? trade.entryPrice.toFixed(2) : 'N/A'}</td>
          <td>$${trade.exitPrice ? trade.exitPrice.toFixed(2) : 'N/A'}</td>
          <td class="${pnlColor}">
            <strong>${pnlSign}$${trade.pnl ? Math.abs(trade.pnl).toFixed(2) : '0.00'}</strong>
          </td>
          <td>$${trade.initialRisk ? trade.initialRisk.toFixed(2) : 'N/A'}</td>
          <td style="color: ${rColor}; font-weight: bold;">
            ${trade.rMultiple !== null ? trade.rMultiple.toFixed(2) : 'N/A'}
          </td>
          <td>
            <span class="badge badge-${this.getCategoryBadgeColor(trade.rCategory)}">
              ${trade.rCategory || 'N/A'}
            </span>
          </td>
          <td>${trade.entryDate ? new Date(trade.entryDate).toLocaleDateString() : 'N/A'}</td>
          <td>${trade.exitDate ? new Date(trade.exitDate).toLocaleDateString() : 'N/A'}</td>
        </tr>
      `;
    });

    tableHtml += `
          </tbody>
        </table>
      </div>
    `;

    return tableHtml;
  }

  /**
   * Get badge color for R-Category
   */
  getCategoryBadgeColor(category) {
    if (!category) return 'secondary';
    if (category === 'R3+') return 'primary';
    if (category === 'R2+') return 'success';
    if (category === 'R1+') return 'warning';
    return 'danger';
  }

  /**
   * Initialize trades table search
   */
  initTradesTableSearch() {
    const searchInput = document.getElementById('r-multiple-search');
    if (!searchInput) return;

    searchInput.addEventListener('keyup', (e) => {
      const filter = e.target.value.toLowerCase();
      const table = document.getElementById('r-multiple-trades-table');
      if (!table) return;

      const rows = table.getElementsByTagName('tr');
      
      for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        const text = row.textContent || row.innerText;
        if (text.toLowerCase().indexOf(filter) > -1) {
          row.style.display = '';
        } else {
          row.style.display = 'none';
        }
      }
    });
  }

  /**
   * Show empty state
   */
  showEmptyState() {
    if (!this.container) return;
    
    this.container.innerHTML = `
      <div class="text-center py-5">
        <i class="fas fa-chart-pie fa-3x text-gray-300 mb-3"></i>
        <p class="text-muted">Select a strategy to view R-Multiple analysis</p>
        <small class="text-muted">R-Multiple metrics will be displayed here once a strategy is selected</small>
      </div>
    `;
  }

  /**
   * Clear tab
   */
  clear() {
    if (this.container) {
      this.container.innerHTML = '';
    }
    if (this.histogram) {
      this.histogram.clear();
    }
    this.data = null;
  }
}

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
  module.exports = RMultipleAnalysis;
}

