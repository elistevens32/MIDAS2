/**
 * Signal Gen Backtests JavaScript
 * Phase 4.1: Strategy Selection & Data Loading
 * 
 * Initializes Strategy Selector and Data Loader components.
 * Handles strategy selection and data loading for backtest visualizations.
 */

// Global instances
let strategySelector = null;
let dataLoader = null;

/**
 * Initialize page on load
 */
$(document).ready(function() {
    console.log('Signal Gen Backtests: Initializing Phase 4.1...');
    
    // Initialize Strategy Selector and Data Loader
    initializeBacktester();
});

/**
 * Initialize Backtester components
 */
function initializeBacktester() {
    try {
        // Initialize Data Loader
        dataLoader = new DataLoader();
        
        // Set up data loader event listeners
        dataLoader.on('data-loaded', handleDataLoaded);
        dataLoader.on('data-error', handleDataError);
        
        // Initialize Strategy Selector
        strategySelector = new StrategySelector({
            containerId: 'strategy-selector-container',
            onStrategyChange: handleStrategyChange
        });
        
        console.log('✅ Backtester components initialized');
    } catch (error) {
        console.error('❌ Error initializing backtester:', error);
        showError('Failed to initialize backtester. Please refresh the page.');
    }
}

/**
 * Handle strategy change event
 */
async function handleStrategyChange({ strategyId, backtestRunId, strategy }) {
    console.log('Strategy changed:', { strategyId, backtestRunId, strategy });
    
    if (!strategyId) {
        console.log('No strategy selected');
        return;
    }
    
    try {
        // Show loading state
        showLoadingState();
        
        // Load backtest data for selected strategy
        await dataLoader.loadStrategyData(strategyId, backtestRunId);
        
        // Data will be loaded via handleDataLoaded callback
    } catch (error) {
        console.error('Error loading strategy data:', error);
        showError('Failed to load backtest data for selected strategy.');
        hideLoadingState();
    }
}

/**
 * Handle data loaded event
 */
function handleDataLoaded(data) {
    console.log('Backtest data loaded:', data);
    
    // Hide loading state
    hideLoadingState();
    
    // Update Trust Meter banner if shadow mode data available
    updateTrustMeterBanner(data);
    
    // Notify all tabs that data is available
    // This will be used by chart components in Phase 4.2
    $(document).trigger('backtest-data-loaded', [data]);
    
    // Phase 4.2: Initialize and update charts
    initializeCharts(data);
    
    // Update key metrics panel
    updateKeyMetrics(data);
    
    // Phase 2.5: Update Overview tab with R-Multiple metric
    updateOverviewTab(data);
    
    // Phase 2.5: Update Trade Explorer with R-Multiple column
    updateTradeExplorer(data);
    
    console.log('✅ Backtest data loaded successfully');
}

/**
 * Phase 4.2: Initialize chart instances
 */
let monthlyHeatmapChart = null;
let equityCurveChart = null;
let rollingMetricsChart = null;
let parameterStabilityChart = null;
let regimeBarChart = null;
let tradeScatterChart = null;
let monteCarloChart = null;
let trustMeterChart = null;
let decayRadarChart = null;
let whatIfChart = null;
let rMultipleHistogram = null;

function initializeCharts(data) {
    // Initialize Monthly Heatmap (FIRST - top-left)
    if (!monthlyHeatmapChart) {
        const container = document.getElementById('monthly-heatmap-chart');
        if (container) {
            monthlyHeatmapChart = new MonthlyHeatmap({
                containerId: 'monthly-heatmap-chart',
                width: container.clientWidth || 800,
                height: 400
            });
        }
    }
    if (monthlyHeatmapChart) {
        monthlyHeatmapChart.data = data;
        monthlyHeatmapChart.update();
    }

    // Initialize Equity Curve Chart
    if (!equityCurveChart) {
        const container = document.getElementById('equity-curve-chart');
        if (container) {
            equityCurveChart = new EquityCurveChart({
                containerId: 'equity-curve-chart',
                width: container.clientWidth || 800,
                height: 400
            });
        }
    }
    if (equityCurveChart) {
        equityCurveChart.data = data;
        equityCurveChart.update();
    }

    // Initialize Rolling Metrics Chart
    if (!rollingMetricsChart) {
        const container = document.getElementById('rolling-metrics-chart');
        if (container) {
            rollingMetricsChart = new RollingMetricsChart({
                containerId: 'rolling-metrics-chart',
                width: container.clientWidth || 800,
                height: 400
            });
        }
    }
    if (rollingMetricsChart) {
        rollingMetricsChart.data = data;
        rollingMetricsChart.update();
    }

    // Initialize Parameter Stability Chart (Tab 2: Strategy DNA)
    if (!parameterStabilityChart) {
        const container = document.getElementById('parameter-stability-chart');
        if (container) {
            parameterStabilityChart = new ParameterStabilityChart({
                containerId: 'parameter-stability-chart',
                width: container.clientWidth || 800,
                height: 500
            });
        }
    }
    if (parameterStabilityChart) {
        parameterStabilityChart.data = data;
        parameterStabilityChart.update();
    }

    // Update Walk-Forward Matrix (Tab 2: Strategy DNA)
    updateWalkForwardMatrix(data);

    // Initialize Regime Bar Chart (Tab 3: Regime Report)
    if (!regimeBarChart) {
        const container = document.getElementById('regime-bar-chart');
        if (container) {
            regimeBarChart = new RegimeBarChart({
                containerId: 'regime-bar-chart',
                width: container.clientWidth || 800,
                height: 400
            });
        }
    }
    if (regimeBarChart) {
        regimeBarChart.data = data;
        regimeBarChart.update();
    }

    // Update Regime Summary Table (Tab 3: Regime Report)
    updateRegimeSummaryTable(data);

    // Update Dark Forest metrics (Tab 4: Dark Forest)
    updateDarkForestMetrics(data);

    // Initialize Trade Scatter Chart (Tab 5: Trade Explorer)
    if (!tradeScatterChart) {
        const container = document.getElementById('trade-scatter-chart');
        if (container) {
            tradeScatterChart = new TradeScatterChart({
                containerId: 'trade-scatter-chart',
                width: container.clientWidth || 800,
                height: 400
            });
        }
    }
    if (tradeScatterChart) {
        tradeScatterChart.data = data;
        tradeScatterChart.update();
    }

    // Update Trade List Table (Tab 5: Trade Explorer)
    updateTradeListTable(data);

    // Setup trade search functionality
    setupTradeSearch();

    // Initialize Monte Carlo Chart (Tab 6: Monte Carlo Lab)
    if (!monteCarloChart) {
        const container = document.getElementById('monte-carlo-chart');
        if (container) {
            monteCarloChart = new MonteCarloChart({
                containerId: 'monte-carlo-chart',
                width: container.clientWidth || 800,
                height: 500
            });
        }
    }
    if (monteCarloChart) {
        monteCarloChart.data = data;
        monteCarloChart.update();
    }

    // Update Stress Tests (Tab 6: Monte Carlo Lab)
    updateStressTests(data);

    // Initialize Trust Meter Chart (Tab 7: Trust Meter)
    if (!trustMeterChart) {
        const container = document.getElementById('trust-meter-chart');
        if (container) {
            trustMeterChart = new TrustMeterChart({
                containerId: 'trust-meter-chart',
                width: container.clientWidth || 800,
                height: 400
            });
        }
    }
    if (trustMeterChart) {
        trustMeterChart.data = data;
        trustMeterChart.update();
    }

    // Update Deviation Tracking (Tab 7: Trust Meter)
    updateDeviationTracking(data);

    // Initialize Decay Radar Chart (Tab 8: Decay Radar)
    if (!decayRadarChart) {
        const container = document.getElementById('decay-radar-chart');
        if (container) {
            decayRadarChart = new DecayRadarChart({
                containerId: 'decay-radar-chart',
                width: container.clientWidth || 800,
                height: 400
            });
        }
    }
    if (decayRadarChart) {
        decayRadarChart.data = data;
        decayRadarChart.update();
    }

    // Update Decay Summary (Tab 8: Decay Radar)
    updateDecaySummary(data);

    // Initialize What-If Chart (Tab 9: What-If Lab)
    if (!whatIfChart) {
        const container = document.getElementById('what-if-chart');
        if (container) {
            whatIfChart = new WhatIfChart({
                containerId: 'what-if-chart',
                width: container.clientWidth || 800,
                height: 400
            });
        }
    }
    if (whatIfChart) {
        whatIfChart.data = data;
        whatIfChart.update();
    }

    // Load What-If parameters (Tab 9: What-If Lab)
    loadWhatIfParameters(data);

    // Initialize R-Multiple Histogram (Tab 10: R-Multiple Analysis)
    if (!rMultipleHistogram) {
        const container = document.getElementById('r-multiple-histogram-chart');
        if (container) {
            rMultipleHistogram = new RMultipleHistogram({
                containerId: 'r-multiple-histogram-chart',
                width: container.clientWidth || 800,
                height: 400
            });
        }
    }
    if (rMultipleHistogram) {
        rMultipleHistogram.data = data;
        rMultipleHistogram.update();
    }

    // Update R-Multiple Targets Table (Tab 10: R-Multiple Analysis)
    updateRMultipleTargets(data);

    // Update R-Multiple Trades Table (Tab 10: R-Multiple Analysis)
    updateRMultipleTradesTable(data);
}

/**
 * Setup trade search functionality
 */
function setupTradeSearch() {
    const searchInput = document.getElementById('trade-search');
    if (searchInput) {
        searchInput.addEventListener('input', (e) => {
            const searchTerm = e.target.value.toLowerCase();
            filterTrades(searchTerm);
        });
    }
}

/**
 * Filter trades by search term
 */
function filterTrades(searchTerm) {
    if (!searchTerm) {
        // Show all trades
        renderTradeListPage();
        renderTradePagination();
        return;
    }

    const filteredTrades = allTrades.filter(trade => {
        const searchableText = [
            trade.tradeId || trade.id || '',
            trade.symbol || '',
            trade.direction || '',
            trade.regime || '',
            trade.rCategory || '',
            (trade.pnl || 0).toString(),
            (trade.pnlPercent || 0).toString(),
            (trade.rMultiple || 0).toString()
        ].join(' ').toLowerCase();

        return searchableText.includes(searchTerm);
    });

    // Temporarily replace allTrades with filtered results
    const originalTrades = allTrades;
    allTrades = filteredTrades;
    currentTradePage = 1;
    renderTradeListPage();
    renderTradePagination();
    allTrades = originalTrades; // Restore original
}

/**
 * Phase 4.2: Update key metrics panel
 */
function updateKeyMetrics(data) {
    if (!data || !data.backtest) return;

    const backtest = data.backtest;
    
    // Calculate CAGR if we have equity curve
    let cagr = '--';
    if (data.equityCurve && data.equityCurve.length > 1) {
        const startEquity = data.equityCurve[0].equity;
        const endEquity = data.equityCurve[data.equityCurve.length - 1].equity;
        const startDate = new Date(data.equityCurve[0].date);
        const endDate = new Date(data.equityCurve[data.equityCurve.length - 1].date);
        const years = (endDate - startDate) / (1000 * 60 * 60 * 24 * 365.25);
        if (years > 0 && startEquity > 0) {
            cagr = ((Math.pow(endEquity / startEquity, 1 / years) - 1) * 100).toFixed(2) + '%';
        }
    }

    // Update metric displays
    const cagrEl = document.getElementById('metric-cagr');
    const sharpeEl = document.getElementById('metric-sharpe');
    const maxddEl = document.getElementById('metric-maxdd');
    const winrateEl = document.getElementById('metric-winrate');
    const profitfactorEl = document.getElementById('metric-profitfactor');
    const sqnEl = document.getElementById('metric-sqn');
    const rmultipleEl = document.getElementById('metric-rmultiple');
    const totaltradesEl = document.getElementById('metric-totaltrades');

    if (cagrEl) cagrEl.textContent = cagr;
    if (sharpeEl) sharpeEl.textContent = backtest.sharpeRatio ? backtest.sharpeRatio.toFixed(2) : '--';
    if (maxddEl) maxddEl.textContent = backtest.maxDrawdown ? (backtest.maxDrawdown * 100).toFixed(2) + '%' : '--';
    if (winrateEl) winrateEl.textContent = backtest.winRate ? (backtest.winRate * 100).toFixed(1) + '%' : '--';
    if (profitfactorEl) profitfactorEl.textContent = backtest.profitFactor ? backtest.profitFactor.toFixed(2) : '--';
    
    // Calculate SQN (System Quality Number) if we have trades
    let sqn = '--';
    if (data.trades && data.trades.length > 0 && typeof d3 !== 'undefined') {
        const returns = data.trades.map(t => t.pnlPercent || 0).filter(r => r !== null);
        if (returns.length > 0) {
            const mean = d3.mean(returns);
            const stdDev = d3.deviation(returns);
            if (stdDev > 0) {
                sqn = (Math.sqrt(returns.length) * mean / stdDev).toFixed(2);
            }
        }
    }
    if (sqnEl) sqnEl.textContent = sqn;
    
    if (rmultipleEl) rmultipleEl.textContent = backtest.avgRMultiple ? backtest.avgRMultiple.toFixed(2) : '--';
    if (totaltradesEl) totaltradesEl.textContent = backtest.totalTrades || data.trades?.length || '--';
}

/**
 * Phase 4.2: Update Walk-Forward Matrix
 */
function updateWalkForwardMatrix(data) {
    if (!data || !data.walkForward) {
        const tbody = document.getElementById('walk-forward-tbody');
        if (tbody) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="8" class="text-center text-muted">
                        No walk-forward data available. Run walk-forward analysis to generate matrix.
                    </td>
                </tr>
            `;
        }
        return;
    }

    const walkForward = data.walkForward;
    const windows = walkForward.windows || [];
    const tbody = document.getElementById('walk-forward-tbody');

    if (!tbody) return;

    if (windows.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="8" class="text-center text-muted">
                    No walk-forward windows available
                </td>
            </tr>
        `;
        return;
    }

    tbody.innerHTML = '';

    windows.forEach((window, index) => {
        const status = window.sharpe >= 1.0 ? 'success' : window.sharpe >= 0.5 ? 'warning' : 'danger';
        const statusBadge = window.sharpe >= 1.0 ? 
            '<span class="badge badge-success">Pass</span>' : 
            window.sharpe >= 0.5 ? 
            '<span class="badge badge-warning">Warning</span>' : 
            '<span class="badge badge-danger">Fail</span>';

        const row = document.createElement('tr');
        row.innerHTML = `
            <td>${index + 1}</td>
            <td>${new Date(window.startDate).toLocaleDateString()}</td>
            <td>${new Date(window.endDate).toLocaleDateString()}</td>
            <td>${window.sharpe ? window.sharpe.toFixed(2) : '--'}</td>
            <td>${window.maxDrawdown ? (window.maxDrawdown * 100).toFixed(2) + '%' : '--'}</td>
            <td>$${window.totalPnl ? window.totalPnl.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '0.00'}</td>
            <td>${window.totalTrades || 0}</td>
            <td>${statusBadge}</td>
        `;
        tbody.appendChild(row);
    });

    // Add summary row
    if (walkForward.statistics) {
        const stats = walkForward.statistics;
        const summaryRow = document.createElement('tr');
        summaryRow.className = 'table-info font-weight-bold';
        summaryRow.innerHTML = `
            <td colspan="3"><strong>Summary</strong></td>
            <td>${stats.avgSharpe ? stats.avgSharpe.toFixed(2) : '--'}</td>
            <td>${stats.avgMaxDrawdown ? (stats.avgMaxDrawdown * 100).toFixed(2) + '%' : '--'}</td>
            <td>$${stats.totalPnl ? stats.totalPnl.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '0.00'}</td>
            <td>${stats.totalTrades || 0}</td>
            <td>${stats.passed ? '<span class="badge badge-success">Passed</span>' : '<span class="badge badge-danger">Failed</span>'}</td>
        `;
        tbody.appendChild(summaryRow);
    }
}

/**
 * Handle data error event
 */
function handleDataError({ error }) {
    console.error('Data loading error:', error);
    showError(`Failed to load backtest data: ${error}`);
    hideLoadingState();
}

/**
 * Show loading state
 */
function showLoadingState() {
    // Add loading indicator to overview tab
    const overviewContent = document.getElementById('overview-content');
    if (overviewContent) {
        overviewContent.innerHTML = `
            <div class="text-center py-5">
                <div class="spinner-border text-primary" role="status">
                    <span class="sr-only">Loading...</span>
                </div>
                <p class="text-muted mt-3">Loading backtest data...</p>
            </div>
        `;
    }
}

/**
 * Hide loading state
 */
function hideLoadingState() {
    // Loading state will be replaced by actual content
    // This is handled by individual chart components
}

/**
 * Update Trust Meter banner
 */
function updateTrustMeterBanner(data) {
    // TODO: Implement Trust Meter banner update when shadow mode data is available
    // For now, hide the banner if no shadow mode data
    const bannerContainer = document.getElementById('trust-meter-banner-container');
    if (bannerContainer) {
        // Hide banner for now (will be implemented when shadow mode data is available)
        bannerContainer.style.display = 'none';
    }
}

/**
 * Refresh backtests page
 */
function refreshBacktests() {
    console.log('Refreshing backtests...');
    
    if (strategySelector) {
        strategySelector.refresh();
    }
    
    if (dataLoader && strategySelector) {
        const strategyId = strategySelector.getSelectedStrategyId();
        if (strategyId) {
            const backtestRunId = strategySelector.getSelectedBacktestRunId();
            dataLoader.loadStrategyData(strategyId, backtestRunId);
        }
    }
}

/**
 * Phase 2.5: Update Overview tab with R-Multiple metric
 */
function updateOverviewTab(data) {
    const overviewContent = document.getElementById('overview-content');
    if (!overviewContent || !data || !data.backtest) return;

    const avgRMultiple = data.avgRMultiple || data.backtest.avgRMultiple;
    
    // Check if metrics panel already exists
    let metricsHtml = '';
    if (avgRMultiple !== null && avgRMultiple !== undefined) {
      const rColor = avgRMultiple >= 2.0 ? '#28a745' : (avgRMultiple >= 1.5 ? '#ffc107' : '#dc3545');
      metricsHtml = `
        <div class="row mb-3">
          <div class="col-md-3">
            <div class="card border-left-primary shadow-sm">
              <div class="card-body">
                <div class="text-xs font-weight-bold text-primary text-uppercase mb-1">Average R-Multiple</div>
                <div class="h5 mb-0 font-weight-bold" style="color: ${rColor};">${avgRMultiple.toFixed(2)}</div>
                <small class="text-muted">Reward-to-Risk Ratio</small>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    // Add to overview if not already present
    // Note: This is a simplified version - full Overview tab will be implemented in Phase 4
    if (!overviewContent.querySelector('.r-multiple-metric')) {
      overviewContent.insertAdjacentHTML('afterbegin', metricsHtml);
    }
}

/**
 * Phase 2.5: Update Trade Explorer with R-Multiple column
 */
function updateTradeExplorer(data) {
    const tradeExplorerContent = document.getElementById('trade-explorer-content');
    if (!tradeExplorerContent || !data || !data.trades || data.trades.length === 0) return;

    const trades = data.trades;
    const tradesWithR = trades.filter(t => t.rMultiple !== null && t.rMultiple !== undefined);

    if (tradesWithR.length === 0) {
      return; // No R-Multiple data to display
    }

    // Check if table already exists
    if (tradeExplorerContent.querySelector('#trade-explorer-table')) {
      // Table exists - just update it (will be handled by Trade Explorer component in Phase 4)
      return;
    }

    // Create basic table for now (full implementation in Phase 4)
    let tableHtml = `
      <div class="table-responsive">
        <table class="table table-hover table-sm" id="trade-explorer-table">
          <thead class="thead-light">
            <tr>
              <th>#</th>
              <th>Symbol</th>
              <th>Direction</th>
              <th>Entry Price</th>
              <th>Exit Price</th>
              <th>P&L</th>
              <th>R-Multiple</th>
              <th>R-Category</th>
              <th>Entry Date</th>
            </tr>
          </thead>
          <tbody>
    `;

    tradesWithR.slice(0, 50).forEach((trade, index) => { // Show first 50 trades
      const rColor = trade.rMultiple >= 2.0 ? '#28a745' : (trade.rMultiple >= 1.5 ? '#ffc107' : '#dc3545');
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
          <td style="color: ${rColor}; font-weight: bold;">
            ${trade.rMultiple !== null ? trade.rMultiple.toFixed(2) : 'N/A'}
          </td>
          <td>
            <span class="badge badge-${trade.rCategory === 'R3+' ? 'primary' : (trade.rCategory === 'R2+' ? 'success' : (trade.rCategory === 'R1+' ? 'warning' : 'danger'))}">
              ${trade.rCategory || 'N/A'}
            </span>
          </td>
          <td>${trade.entryDate ? new Date(trade.entryDate).toLocaleDateString() : 'N/A'}</td>
        </tr>
      `;
    });

    tableHtml += `
          </tbody>
        </table>
        ${tradesWithR.length > 50 ? `<p class="text-muted text-center mt-2">Showing first 50 of ${tradesWithR.length} trades</p>` : ''}
      </div>
    `;

    tradeExplorerContent.innerHTML = tableHtml;
}

/**
 * Show stub/placeholder message
 * Phase 1: Stub Implementation
 */
function showStubMessage() {
    // The HTML already has the stub message, but we can enhance it
    // or add any dynamic behavior here if needed
    
    // Add a subtle animation or update timestamp
    const stubCard = $('.card-body.text-center');
    if (stubCard.length > 0) {
        // Add a "Last checked" timestamp (even though we're not loading data yet)
        const lastChecked = document.createElement('div');
        lastChecked.className = 'text-muted small mt-3';
        lastChecked.innerHTML = `<i class="fas fa-clock"></i> Page loaded at ${new Date().toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        })}`;
        stubCard.append(lastChecked);
    }
}

/**
 * Refresh backtests page
 * Phase 1: Just reloads the page
 * Phase 2: Will load backtest data from API
 */
function refreshBacktests() {
    console.log('Refreshing backtests page...');
    
    // Phase 1: Simple page reload
    location.reload();
    
    // Phase 2: Will call loadBacktestsData() instead
    // if (window.signalGenRealTime) {
    //     window.signalGenRealTime.refresh();
    // } else {
    //     loadBacktestsData();
    // }
}

/**
 * Phase 2: Load backtest results from API
 * This function will be implemented in Phase 2
 */
async function loadBacktestsData() {
    // Phase 2 Implementation:
    // try {
    //     const response = await fetch('/api/signal-gen/backtests');
    //     if (!response.ok) {
    //         throw new Error(`HTTP error! status: ${response.status}`);
    //     }
    //     const backtests = await response.json();
    //     renderBacktestsTable(backtests);
    // } catch (error) {
    //     console.error('Error loading backtest data:', error);
    //     showError('Failed to load backtest data. Please refresh the page.');
    // }
    
    console.log('loadBacktestsData() - Phase 2: Not yet implemented');
}

/**
 * Phase 2: Render backtests table
 * This function will be implemented in Phase 2
 */
function renderBacktestsTable(backtests) {
    // Phase 2 Implementation:
    // const tbody = $('#backtests-tbody');
    // tbody.empty();
    // 
    // if (backtests.length === 0) {
    //     tbody.append(`
    //         <tr>
    //             <td colspan="9" class="text-center text-muted">
    //                 <i class="fas fa-inbox fa-2x mb-2"></i>
    //                 <p>No backtest results found</p>
    //             </td>
    //         </tr>
    //     `);
    //     return;
    // }
    // 
    // backtests.forEach(backtest => {
    //     const row = `
    //         <tr>
    //             <td>${backtest.strategy || 'N/A'}</td>
    //             <td>${backtest.symbol || 'N/A'}</td>
    //             <td>${backtest.timeframe || 'N/A'}</td>
    //             <td>${backtest.sharpe ? backtest.sharpe.toFixed(2) : 'N/A'}</td>
    //             <td>${backtest.maxDD ? (backtest.maxDD * 100).toFixed(2) + '%' : 'N/A'}</td>
    //             <td>${backtest.pnl ? '$' + backtest.pnl.toFixed(2) : 'N/A'}</td>
    //             <td>${backtest.trades || 0}</td>
    //             <td>${formatTimestamp(backtest.date)}</td>
    //             <td>
    //                 <button class="btn btn-sm btn-outline-primary" onclick="viewBacktestDetails(${backtest.id})" title="View Details">
    //                     <i class="fas fa-eye"></i>
    //                 </button>
    //             </td>
    //         </tr>
    //     `;
    //     tbody.append(row);
    // });
    
    console.log('renderBacktestsTable() - Phase 2: Not yet implemented');
}

/**
 * Phase 2: Export backtests to CSV
 * This function will be implemented in Phase 2
 */
function exportBacktestsToCSV() {
    // Phase 2 Implementation:
    // try {
    //     const backtests = getFilteredBacktests(); // Get filtered/sorted data
    //     if (backtests.length === 0) {
    //         alert('No backtest data to export');
    //         return;
    //     }
    //     
    //     const headers = ['Strategy', 'Symbol', 'Timeframe', 'Sharpe', 'Max DD', 'PnL', 'Trades', 'Date'];
    //     const csvRows = [headers.join(',')];
    //     
    //     backtests.forEach(backtest => {
    //         const row = [
    //             backtest.strategy || '',
    //             backtest.symbol || '',
    //             backtest.timeframe || '',
    //             backtest.sharpe ? backtest.sharpe.toFixed(2) : '',
    //             backtest.maxDD ? (backtest.maxDD * 100).toFixed(2) + '%' : '',
    //             backtest.pnl ? '$' + backtest.pnl.toFixed(2) : '',
    //             backtest.trades || 0,
    //             formatTimestamp(backtest.date)
    //         ];
    //         csvRows.push(row.map(val => `"${val}"`).join(','));
    //     });
    //     
    //     const csvContent = csvRows.join('\n');
    //     const blob = new Blob([csvContent], { type: 'text/csv' });
    //     const url = window.URL.createObjectURL(blob);
    //     const a = document.createElement('a');
    //     a.href = url;
    //     a.download = `backtests_export_${new Date().toISOString().split('T')[0]}.csv`;
    //     document.body.appendChild(a);
    //     a.click();
    //     document.body.removeChild(a);
    //     window.URL.revokeObjectURL(url);
    // } catch (error) {
    //     console.error('Error exporting backtests to CSV:', error);
    //     alert('Error exporting backtests to CSV');
    // }
    
    console.log('exportBacktestsToCSV() - Phase 2: Not yet implemented');
    alert('Backtest export functionality will be available in Phase 2.');
}

/**
 * Phase 2: Helper function to format timestamp
 */
function formatTimestamp(timestamp) {
    if (!timestamp) {
        return 'N/A';
    }
    const date = new Date(timestamp);
    return date.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    });
}

/**
 * Phase 2: Helper function to show error
 */
function showError(message) {
    // TODO: Implement proper error notification
    console.error(message);
    alert(message);
}

/**
 * Phase 4.2: Set Decay Metric Type
 */
function setDecayMetric(metricType) {
    // Update button states
    document.querySelectorAll('[onclick^="setDecayMetric"]').forEach(btn => {
        btn.classList.remove('active');
    });
    event.target.classList.add('active');

    // Update chart
    if (decayRadarChart) {
        decayRadarChart.setMetricType(metricType);
    }
}

/**
 * Phase 4.2: Update Stress Tests
 */
function updateStressTests(data) {
    if (!data || !data.monteCarlo) {
        const tbody = document.getElementById('stress-tests-tbody');
        if (tbody) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="5" class="text-center text-muted">
                        No stress test data available. Run Monte Carlo analysis to generate stress tests.
                    </td>
                </tr>
            `;
        }
        return;
    }

    const monteCarlo = data.monteCarlo;
    const simulations = monteCarlo.simulations || [];
    const startingEquity = monteCarlo.startingEquity || data.backtest?.startingEquity || 100000;
    const tbody = document.getElementById('stress-tests-tbody');

    if (!tbody) return;

    if (simulations.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="5" class="text-center text-muted">
                    No simulation data available
                </td>
            </tr>
        `;
        return;
    }

    const finalValues = simulations.map(s => s.finalEquity || s.finalValue || 0);
    const sorted = finalValues.slice().sort((a, b) => a - b);

    // Calculate stress scenarios
    const stressTests = [
        {
            name: 'Worst Case (1%)',
            scenario: '1st percentile outcome',
            value: d3.quantile(sorted, 0.01),
            probability: 1.0,
            status: 'critical'
        },
        {
            name: 'Bad Case (5%)',
            scenario: '5th percentile outcome',
            value: d3.quantile(sorted, 0.05),
            probability: 5.0,
            status: 'warning'
        },
        {
            name: 'Base Case (50%)',
            scenario: 'Median outcome',
            value: d3.quantile(sorted, 0.50),
            probability: 50.0,
            status: 'info'
        },
        {
            name: 'Good Case (95%)',
            scenario: '95th percentile outcome',
            value: d3.quantile(sorted, 0.95),
            probability: 95.0,
            status: 'success'
        },
        {
            name: 'Best Case (99%)',
            scenario: '99th percentile outcome',
            value: d3.quantile(sorted, 0.99),
            probability: 99.0,
            status: 'success'
        }
    ];

    tbody.innerHTML = '';

    stressTests.forEach(test => {
        const statusBadge = test.status === 'critical' ? 'badge-danger' : 
                           test.status === 'warning' ? 'badge-warning' : 
                           test.status === 'success' ? 'badge-success' : 'badge-info';
        const statusText = test.status === 'critical' ? 'Critical' : 
                          test.status === 'warning' ? 'Warning' : 
                          test.status === 'success' ? 'Good' : 'Normal';

        const row = document.createElement('tr');
        row.innerHTML = `
            <td><strong>${test.name}</strong></td>
            <td>${test.scenario}</td>
            <td>$${test.value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</td>
            <td>${test.probability.toFixed(1)}%</td>
            <td><span class="badge ${statusBadge}">${statusText}</span></td>
        `;
        tbody.appendChild(row);
    });
}

/**
 * Phase 4.2: Update Deviation Tracking
 */
function updateDeviationTracking(data) {
    if (!trustMeterChart || !trustMeterChart.deviation) {
        document.getElementById('deviation-current').textContent = '--';
        document.getElementById('deviation-mean').textContent = '--';
        document.getElementById('deviation-max').textContent = '--';
        document.getElementById('deviation-min').textContent = '--';
        return;
    }

    const deviation = trustMeterChart.deviation;
    const currentEl = document.getElementById('deviation-current');
    const meanEl = document.getElementById('deviation-mean');
    const maxEl = document.getElementById('deviation-max');
    const minEl = document.getElementById('deviation-min');

    if (currentEl) {
        currentEl.textContent = `${deviation.current >= 0 ? '+' : ''}${deviation.current.toFixed(2)}%`;
        currentEl.className = `metric-value h4 ${Math.abs(deviation.current) > 15 ? 'text-danger' : Math.abs(deviation.current) > 10 ? 'text-warning' : 'text-success'}`;
    }
    if (meanEl) {
        meanEl.textContent = `${deviation.mean >= 0 ? '+' : ''}${deviation.mean.toFixed(2)}%`;
        meanEl.className = `metric-value h4 ${Math.abs(deviation.mean) > 15 ? 'text-danger' : Math.abs(deviation.mean) > 10 ? 'text-warning' : 'text-success'}`;
    }
    if (maxEl) {
        maxEl.textContent = `${deviation.max >= 0 ? '+' : ''}${deviation.max.toFixed(2)}%`;
    }
    if (minEl) {
        minEl.textContent = `${deviation.min >= 0 ? '+' : ''}${deviation.min.toFixed(2)}%`;
    }
}

/**
 * Phase 4.2: Update Decay Summary
 */
function updateDecaySummary(data) {
    if (!data || !decayRadarChart) {
        const tbody = document.getElementById('decay-summary-tbody');
        if (tbody) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="5" class="text-center text-muted">
                        No decay data available
                    </td>
                </tr>
            `;
        }
        return;
    }

    const rollingSharpe = data.rollingSharpe || [];
    const rollingCAGR = data.rollingCAGR || [];
    const tbody = document.getElementById('decay-summary-tbody');

    if (!tbody) return;

    const metrics = [];

    // Sharpe Ratio
    if (rollingSharpe.length > 0) {
        const original = rollingSharpe[0].sharpe || rollingSharpe[0].value || 0;
        const current = rollingSharpe[rollingSharpe.length - 1].sharpe || rollingSharpe[rollingSharpe.length - 1].value || 0;
        const decay = original !== 0 ? ((original - current) / original) * 100 : 0;
        metrics.push({
            name: 'Sharpe Ratio',
            original: original.toFixed(2),
            current: current.toFixed(2),
            decay: decay.toFixed(1),
            status: decay > 25 ? 'danger' : decay > 15 ? 'warning' : 'success'
        });
    }

    // CAGR
    if (rollingCAGR.length > 0) {
        const original = rollingCAGR[0].cagr || rollingCAGR[0].value || 0;
        const current = rollingCAGR[rollingCAGR.length - 1].cagr || rollingCAGR[rollingCAGR.length - 1].value || 0;
        const decay = original !== 0 ? ((original - current) / original) * 100 : 0;
        metrics.push({
            name: 'CAGR',
            original: (original * 100).toFixed(2) + '%',
            current: (current * 100).toFixed(2) + '%',
            decay: decay.toFixed(1),
            status: decay > 25 ? 'danger' : decay > 15 ? 'warning' : 'success'
        });
    }

    if (metrics.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="5" class="text-center text-muted">
                    No rolling metrics available
                </td>
            </tr>
        `;
        return;
    }

    tbody.innerHTML = '';

    metrics.forEach(metric => {
        const statusBadge = metric.status === 'danger' ? 'badge-danger' : 
                           metric.status === 'warning' ? 'badge-warning' : 'badge-success';
        const statusText = metric.status === 'danger' ? 'Alert' : 
                          metric.status === 'warning' ? 'Warning' : 'Normal';

        const row = document.createElement('tr');
        row.innerHTML = `
            <td><strong>${metric.name}</strong></td>
            <td>${metric.original}</td>
            <td>${metric.current}</td>
            <td class="${metric.status === 'danger' ? 'text-danger' : metric.status === 'warning' ? 'text-warning' : 'text-success'}">
                ${metric.decay}%
            </td>
            <td><span class="badge ${statusBadge}">${statusText}</span></td>
        `;
        tbody.appendChild(row);
    });
}


/**
 * Phase 4.2: Update Regime Summary Table
 */
function updateRegimeSummaryTable(data) {
    if (!data || !data.regimeBreakdown) {
        const tbody = document.getElementById('regime-summary-tbody');
        if (tbody) {
            tbody.innerHTML = '<tr><td colspan="7" class="text-center text-muted">No regime breakdown data available</td></tr>';
        }
        return;
    }

    const regimeData = data.regimeBreakdown;
    const trades = data.trades || [];
    const tbody = document.getElementById('regime-summary-tbody');
    if (!tbody) return;

    tbody.innerHTML = '';
    regimeData.forEach(regime => {
        const regimeTrades = trades.filter(t => t.regime === regime.regime && t.pnl !== null);
        const bestTrade = regimeTrades.length > 0 ? regimeTrades.reduce((max, t) => (t.pnl > max.pnl) ? t : max, regimeTrades[0]) : null;
        const worstTrade = regimeTrades.length > 0 ? regimeTrades.reduce((min, t) => (t.pnl < min.pnl) ? t : min, regimeTrades[0]) : null;
        const row = document.createElement('tr');
        row.innerHTML = `<td><strong>${regime.regime}</strong></td><td class="${regime.totalPnl >= 0 ? 'text-success' : 'text-danger'}">$${regime.totalPnl.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td><td class="${regime.avgPnl >= 0 ? 'text-success' : 'text-danger'}">$${regime.avgPnl.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td><td>${regime.tradeCount}</td><td>${(regime.winRate * 100).toFixed(1)}%</td><td class="text-success">${bestTrade ? '$' + bestTrade.pnl.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : 'N/A'}</td><td class="text-danger">${worstTrade ? '$' + worstTrade.pnl.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : 'N/A'}</td>`;
        tbody.appendChild(row);
    });
}

/**
 * Phase 4.2: Update Dark Forest Metrics
 */
function updateDarkForestMetrics(data) {
    if (!data || !data.backtest) return;
    const backtest = data.backtest;
    const toxicityBacktest = backtest.toxicityScore || null;
    const halfLifeBacktest = backtest.halfLifeMonths || null;
    const predatorBacktest = backtest.predatorScore || null;
    const darkforestBacktest = backtest.darkforestScore || null;
    const toxicityBacktestEl = document.getElementById('toxicity-backtest');
    const halfLifeBacktestEl = document.getElementById('half-life-backtest');
    const predatorBacktestEl = document.getElementById('predator-backtest');
    const darkforestBacktestEl = document.getElementById('darkforest-backtest');
    if (toxicityBacktestEl) {
        toxicityBacktestEl.textContent = toxicityBacktest !== null ? toxicityBacktest.toFixed(4) : '--';
        if (toxicityBacktest !== null) {
            const progress = (toxicityBacktest * 100).toFixed(0);
            const progressBar = document.getElementById('toxicity-progress');
            if (progressBar) { progressBar.style.width = progress + '%'; progressBar.textContent = progress + '%'; }
        }
    }
    if (halfLifeBacktestEl) halfLifeBacktestEl.textContent = halfLifeBacktest !== null ? halfLifeBacktest.toFixed(1) : '--';
    if (predatorBacktestEl) predatorBacktestEl.textContent = predatorBacktest !== null ? predatorBacktest.toFixed(4) : '--';
    if (darkforestBacktestEl) darkforestBacktestEl.textContent = darkforestBacktest !== null ? darkforestBacktest.toFixed(1) : '--';
    const toxicityLiveEl = document.getElementById('toxicity-live');
    const halfLifeLiveEl = document.getElementById('half-life-live');
    const predatorLiveEl = document.getElementById('predator-live');
    const darkforestLiveEl = document.getElementById('darkforest-live');
    if (toxicityLiveEl) toxicityLiveEl.textContent = '--';
    if (halfLifeLiveEl) halfLifeLiveEl.textContent = '--';
    if (predatorLiveEl) predatorLiveEl.textContent = '--';
    if (darkforestLiveEl) darkforestLiveEl.textContent = '--';
    const healthStatusEl = document.getElementById('edge-health-status');
    if (healthStatusEl) {
        if (darkforestBacktest !== null) {
            if (darkforestBacktest >= 70) {
                healthStatusEl.innerHTML = '<span class="badge badge-success">Healthy Edge</span>';
            } else if (darkforestBacktest >= 50) {
                healthStatusEl.innerHTML = '<span class="badge badge-warning">Moderate Edge</span>';
            } else {
                healthStatusEl.innerHTML = '<span class="badge badge-danger">Weak Edge</span>';
            }
        } else {
            healthStatusEl.textContent = 'No Dark Forest data available';
        }
    }
}

/**
 * Phase 4.2: Update Trade List Table
 */
let allTrades = [];
let currentTradePage = 1;
const tradesPerPage = 50;

function updateTradeListTable(data) {
    if (!data || !data.trades) {
        const tbody = document.getElementById('trade-list-tbody');
        if (tbody) {
            tbody.innerHTML = '<tr><td colspan="13" class="text-center text-muted">No trades available</td></tr>';
        }
        return;
    }
    allTrades = data.trades || [];
    currentTradePage = 1;
    renderTradeListPage();
    renderTradePagination();
}

function renderTradeListPage() {
    const tbody = document.getElementById('trade-list-tbody');
    if (!tbody) return;
    const startIndex = (currentTradePage - 1) * tradesPerPage;
    const endIndex = startIndex + tradesPerPage;
    const pageTrades = allTrades.slice(startIndex, endIndex);
    if (pageTrades.length === 0) {
        tbody.innerHTML = '<tr><td colspan="13" class="text-center text-muted">No trades on this page</td></tr>';
        return;
    }
    tbody.innerHTML = '';
    pageTrades.forEach(trade => {
        const entryDate = new Date(trade.entryDate).toLocaleDateString();
        const exitDate = trade.exitDate ? new Date(trade.exitDate).toLocaleDateString() : 'Open';
        const pnlClass = (trade.pnl || 0) >= 0 ? 'text-success' : 'text-danger';
        const rMultiple = trade.rMultiple ? trade.rMultiple.toFixed(2) : '--';
        const rCategory = trade.rCategory || '--';
        const row = document.createElement('tr');
        row.style.cursor = 'pointer';
        row.onclick = () => { if (tradeScatterChart) { $(document).trigger('trade-selected', [trade]); } };
        row.innerHTML = `<td>${trade.tradeId || trade.id}</td><td>${trade.symbol}</td><td><span class="badge ${trade.direction === 'LONG' ? 'badge-success' : 'badge-danger'}">${trade.direction}</span></td><td>${entryDate}</td><td>$${trade.entryPrice.toFixed(2)}</td><td>${exitDate}</td><td>${trade.exitPrice ? '$' + trade.exitPrice.toFixed(2) : '--'}</td><td>${trade.quantity}</td><td class="${pnlClass}">$${(trade.pnl || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td><td class="${pnlClass}">${trade.pnlPercent ? (trade.pnlPercent * 100).toFixed(2) + '%' : '--'}</td><td>${rMultiple}${rCategory !== '--' ? '<br><small class="badge badge-secondary">' + rCategory + '</small>' : ''}</td><td>${trade.regime || 'Unknown'}</td><td>${trade.holdingPeriodBars ? trade.holdingPeriodBars + ' bars' : '--'}</td>`;
        tbody.appendChild(row);
    });
}

function renderTradePagination() {
    const pagination = document.getElementById('trade-pagination');
    if (!pagination) return;
    const totalPages = Math.ceil(allTrades.length / tradesPerPage);
    pagination.innerHTML = '';
    if (totalPages <= 1) return;
    const prevLi = document.createElement('li');
    prevLi.className = `page-item ${currentTradePage === 1 ? 'disabled' : ''}`;
    prevLi.innerHTML = `<a class="page-link" href="#" onclick="changeTradePage(${currentTradePage - 1}); return false;">Previous</a>`;
    pagination.appendChild(prevLi);
    for (let i = 1; i <= totalPages; i++) {
        if (i === 1 || i === totalPages || (i >= currentTradePage - 2 && i <= currentTradePage + 2)) {
            const li = document.createElement('li');
            li.className = `page-item ${i === currentTradePage ? 'active' : ''}`;
            li.innerHTML = `<a class="page-link" href="#" onclick="changeTradePage(${i}); return false;">${i}</a>`;
            pagination.appendChild(li);
        } else if (i === currentTradePage - 3 || i === currentTradePage + 3) {
            const li = document.createElement('li');
            li.className = 'page-item disabled';
            li.innerHTML = '<a class="page-link" href="#">...</a>';
            pagination.appendChild(li);
        }
    }
    const nextLi = document.createElement('li');
    nextLi.className = `page-item ${currentTradePage === totalPages ? 'disabled' : ''}`;
    nextLi.innerHTML = `<a class="page-link" href="#" onclick="changeTradePage(${currentTradePage + 1}); return false;">Next</a>`;
    pagination.appendChild(nextLi);
}

function changeTradePage(page) {
    const totalPages = Math.ceil(allTrades.length / tradesPerPage);
    if (page < 1 || page > totalPages) return;
    currentTradePage = page;
    renderTradeListPage();
    renderTradePagination();
    document.getElementById('trade-list-table').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/**
 * Phase 4.2: Load What-If Parameters
 */
function loadWhatIfParameters(data) {
    if (!data || !data.backtest) return;
    const backtest = data.backtest;
    const parameters = backtest.parameters || {};
    const container = document.getElementById('what-if-parameters-container');
    if (!container) return;
    container.innerHTML = '';
    Object.keys(parameters).forEach(key => {
        const value = parameters[key];
        const row = document.createElement('div');
        row.className = 'col-md-4 mb-3';
        row.innerHTML = `<label for="param-${key}" class="form-label">${key}</label><input type="number" class="form-control" id="param-${key}" value="${value}" step="0.01">`;
        container.appendChild(row);
    });
}

/**
 * Phase 4.2: Run What-If Scenario
 */
async function runWhatIfScenario() {
    if (!whatIfChart || !whatIfChart.data) {
        alert('No base backtest data available');
        return;
    }
    const container = document.getElementById('what-if-parameters-container');
    if (!container) return;
    const modifiedParams = {};
    container.querySelectorAll('input[type="number"]').forEach(input => {
        const paramName = input.id.replace('param-', '');
        modifiedParams[paramName] = parseFloat(input.value);
    });
    const strategyId = whatIfChart.data.backtest?.strategyId;
    const runId = whatIfChart.data.backtest?.id;
    if (!strategyId || !runId) {
        alert('Strategy or run ID not available');
        return;
    }
    const runButton = event.target;
    const originalText = runButton.innerHTML;
    runButton.disabled = true;
    runButton.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Running...';
    const startTime = Date.now();
    try {
        const response = await fetch(`/api/backtest/${strategyId}/${runId}/what-if`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ parameters: modifiedParams })
        });
        const result = await response.json();
        const duration = Date.now() - startTime;
        if (result.success && result.data) {
            const scenarioName = `What-If: ${Object.keys(modifiedParams).map(k => `${k}=${modifiedParams[k]}`).join(', ')}`;
            whatIfChart.addEquityCurve(scenarioName, result.data.equityCurve);
            addScenarioToComparison(scenarioName, result.data, duration);
            console.log(`What-If scenario completed in ${duration}ms`);
        } else {
            alert(`Error running What-If scenario: ${result.error || 'Unknown error'}`);
        }
    } catch (error) {
        console.error('Error running What-If scenario:', error);
        alert('Error running What-If scenario: ' + error.message);
    } finally {
        runButton.disabled = false;
        runButton.innerHTML = originalText;
    }
}

function addScenarioToComparison(name, data, duration) {
    const tbody = document.getElementById('scenario-comparison-tbody');
    if (!tbody) return;
    if (tbody.children.length === 1 && tbody.children[0].textContent.includes('No scenarios')) {
        tbody.innerHTML = '';
    }
    const backtest = data.backtest || data;
    const row = document.createElement('tr');
    row.innerHTML = `<td><strong>${name}</strong><br><small class="text-muted">${duration}ms</small></td><td>$${(backtest.finalEquity || 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</td><td>${backtest.sharpeRatio ? backtest.sharpeRatio.toFixed(2) : '--'}</td><td>${backtest.maxDrawdown ? (backtest.maxDrawdown * 100).toFixed(2) + '%' : '--'}</td><td>$${(backtest.totalPnl || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td><td>${backtest.totalTrades || 0}</td><td>${backtest.winRate ? (backtest.winRate * 100).toFixed(1) + '%' : '--'}</td><td><button class="btn btn-sm btn-outline-danger" onclick="removeScenario('${name}')"><i class="fas fa-times"></i> Remove</button></td>`;
    tbody.appendChild(row);
}

function removeScenario(name) {
    if (whatIfChart) { whatIfChart.removeEquityCurve(name); }
    const tbody = document.getElementById('scenario-comparison-tbody');
    if (tbody) {
        Array.from(tbody.children).forEach(row => {
            if (row.children[0] && row.children[0].textContent.includes(name)) { row.remove(); }
        });
        if (tbody.children.length === 0) {
            tbody.innerHTML = '<tr><td colspan="8" class="text-center text-muted">No scenarios run yet. Modify parameters and click "Run What-If Scenario"</td></tr>';
        }
    }
}

function clearWhatIfScenarios() {
    if (whatIfChart) { whatIfChart.clearScenarios(); }
    const tbody = document.getElementById('scenario-comparison-tbody');
    if (tbody) {
        tbody.innerHTML = '<tr><td colspan="8" class="text-center text-muted">No scenarios run yet. Modify parameters and click "Run What-If Scenario"</td></tr>';
    }
}

/**
 * Phase 4.2: Update R-Multiple Targets Table
 */
function updateRMultipleTargets(data) {
    if (!data || !data.trades) {
        const tbody = document.getElementById('r-multiple-targets-tbody');
        if (tbody) {
            tbody.innerHTML = '<tr><td colspan="5" class="text-center text-muted">No R-Multiple data available</td></tr>';
        }
        return;
    }
    const trades = data.trades.filter(t => t.rMultiple !== null && t.rMultiple !== undefined);
    if (trades.length === 0) {
        const tbody = document.getElementById('r-multiple-targets-tbody');
        if (tbody) {
            tbody.innerHTML = '<tr><td colspan="5" class="text-center text-muted">No R-Multiple data available</td></tr>';
        }
        return;
    }
    const targets = [
        { name: 'R < 0', min: -Infinity, max: 0 },
        { name: 'R = 0', min: 0, max: 0.1 },
        { name: '0 < R < 1', min: 0.1, max: 1 },
        { name: '1 ≤ R < 2', min: 1, max: 2 },
        { name: '2 ≤ R < 3', min: 2, max: 3 },
        { name: 'R ≥ 3', min: 3, max: Infinity }
    ];
    const tbody = document.getElementById('r-multiple-targets-tbody');
    if (!tbody) return;
    tbody.innerHTML = '';
    targets.forEach(target => {
        const targetTrades = trades.filter(t => t.rMultiple >= target.min && t.rMultiple < target.max);
        const count = targetTrades.length;
        const percentage = (count / trades.length) * 100;
        const totalR = targetTrades.reduce((sum, t) => sum + (t.rMultiple || 0), 0);
        const avgR = count > 0 ? totalR / count : 0;
        const row = document.createElement('tr');
        row.innerHTML = `<td><strong>${target.name}</strong></td><td>${count}</td><td>${percentage.toFixed(1)}%</td><td>${totalR.toFixed(2)}R</td><td>${avgR.toFixed(2)}R</td>`;
        tbody.appendChild(row);
    });
}

/**
 * Phase 4.2: Update R-Multiple Trades Table
 */
let rMultipleTrades = [];
let currentRMultiplePage = 1;
const rMultipleTradesPerPage = 50;

function updateRMultipleTradesTable(data) {
    if (!data || !data.trades) {
        const tbody = document.getElementById('r-multiple-trades-tbody');
        if (tbody) {
            tbody.innerHTML = '<tr><td colspan="9" class="text-center text-muted">No trades available</td></tr>';
        }
        return;
    }
    rMultipleTrades = data.trades.filter(t => t.rMultiple !== null && t.rMultiple !== undefined);
    currentRMultiplePage = 1;
    renderRMultipleTradesPage();
    renderRMultiplePagination();
    setupRMultipleSearch();
}

function renderRMultipleTradesPage() {
    const tbody = document.getElementById('r-multiple-trades-tbody');
    if (!tbody) return;
    const startIndex = (currentRMultiplePage - 1) * rMultipleTradesPerPage;
    const endIndex = startIndex + rMultipleTradesPerPage;
    const pageTrades = rMultipleTrades.slice(startIndex, endIndex);
    if (pageTrades.length === 0) {
        tbody.innerHTML = '<tr><td colspan="9" class="text-center text-muted">No trades on this page</td></tr>';
        return;
    }
    tbody.innerHTML = '';
    pageTrades.forEach(trade => {
        const entryDate = new Date(trade.entryDate).toLocaleDateString();
        const exitDate = trade.exitDate ? new Date(trade.exitDate).toLocaleDateString() : 'Open';
        const pnlClass = (trade.pnl || 0) >= 0 ? 'text-success' : 'text-danger';
        const rMultiple = trade.rMultiple ? trade.rMultiple.toFixed(2) : '--';
        const rCategory = trade.rCategory || '--';
        const riskAmount = trade.riskAmount || '--';
        const row = document.createElement('tr');
        row.innerHTML = `<td>${trade.tradeId || trade.id}</td><td>${trade.symbol}</td><td><span class="badge ${trade.direction === 'LONG' ? 'badge-success' : 'badge-danger'}">${trade.direction}</span></td><td>${entryDate}</td><td>${exitDate}</td><td class="${pnlClass}">$${(trade.pnl || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td><td><strong>${rMultiple}R</strong></td><td><span class="badge badge-secondary">${rCategory}</span></td><td>${riskAmount !== '--' ? '$' + riskAmount.toFixed(2) : '--'}</td>`;
        tbody.appendChild(row);
    });
}

function renderRMultiplePagination() {
    const pagination = document.getElementById('r-multiple-pagination');
    if (!pagination) return;
    const totalPages = Math.ceil(rMultipleTrades.length / rMultipleTradesPerPage);
    pagination.innerHTML = '';
    if (totalPages <= 1) return;
    const prevLi = document.createElement('li');
    prevLi.className = `page-item ${currentRMultiplePage === 1 ? 'disabled' : ''}`;
    prevLi.innerHTML = `<a class="page-link" href="#" onclick="changeRMultiplePage(${currentRMultiplePage - 1}); return false;">Previous</a>`;
    pagination.appendChild(prevLi);
    for (let i = 1; i <= totalPages; i++) {
        if (i === 1 || i === totalPages || (i >= currentRMultiplePage - 2 && i <= currentRMultiplePage + 2)) {
            const li = document.createElement('li');
            li.className = `page-item ${i === currentRMultiplePage ? 'active' : ''}`;
            li.innerHTML = `<a class="page-link" href="#" onclick="changeRMultiplePage(${i}); return false;">${i}</a>`;
            pagination.appendChild(li);
        } else if (i === currentRMultiplePage - 3 || i === currentRMultiplePage + 3) {
            const li = document.createElement('li');
            li.className = 'page-item disabled';
            li.innerHTML = '<a class="page-link" href="#">...</a>';
            pagination.appendChild(li);
        }
    }
    const nextLi = document.createElement('li');
    nextLi.className = `page-item ${currentRMultiplePage === totalPages ? 'disabled' : ''}`;
    nextLi.innerHTML = `<a class="page-link" href="#" onclick="changeRMultiplePage(${currentRMultiplePage + 1}); return false;">Next</a>`;
    pagination.appendChild(nextLi);
}

function changeRMultiplePage(page) {
    const totalPages = Math.ceil(rMultipleTrades.length / rMultipleTradesPerPage);
    if (page < 1 || page > totalPages) return;
    currentRMultiplePage = page;
    renderRMultipleTradesPage();
    renderRMultiplePagination();
    document.getElementById('r-multiple-trades-table').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function setupRMultipleSearch() {
    const searchInput = document.getElementById('r-multiple-search');
    if (searchInput) {
        searchInput.addEventListener('input', (e) => {
            const searchTerm = e.target.value.toLowerCase();
            filterRMultipleTrades(searchTerm);
        });
    }
}

function filterRMultipleTrades(searchTerm) {
    if (!searchTerm) {
        renderRMultipleTradesPage();
        renderRMultiplePagination();
        return;
    }
    const filtered = rMultipleTrades.filter(trade => {
        const searchableText = [
            trade.tradeId || trade.id || '',
            trade.symbol || '',
            trade.direction || '',
            trade.rCategory || '',
            (trade.rMultiple || 0).toString(),
            (trade.pnl || 0).toString()
        ].join(' ').toLowerCase();
        return searchableText.includes(searchTerm);
    });
    const originalTrades = rMultipleTrades;
    rMultipleTrades = filtered;
    currentRMultiplePage = 1;
    renderRMultipleTradesPage();
    renderRMultiplePagination();
    rMultipleTrades = originalTrades;
}
