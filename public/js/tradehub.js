/**
 * Trade Hub Frontend JavaScript
 * Phase 5: Trade Hub UI Development
 * 
 * Handles:
 * - Real-time data updates
 * - Account summary updates
 * - Position updates
 * - Order status updates
 * - Risk metric updates
 * - Strategy management
 * - Emergency controls
 */

// API Base URL
const API_BASE = '/api/v1/trade-hub';

// Update interval (10 seconds)
const UPDATE_INTERVAL = 10000;

// Global state
let updateInterval = null;

/**
 * Initialize Trade Hub
 */
async function initTradeHub() {
  try {
    // Initial load
    await updateAll();
    
    // Start auto-refresh
    startAutoRefresh();
    
    // Set up event listeners
    setupEventListeners();
    
  } catch (error) {
    console.error('Error initializing Trade Hub:', error);
    showAlert('danger', 'Error initializing Trade Hub. Please refresh the page.');
  }
}

/**
 * Update all data
 */
async function updateAll() {
  await Promise.all([
    updateConnectionStatus(),
    updateAccountSummary(),
    updatePositions(),
    updateOrders(),
    updateRiskMetrics(),
    updateStrategies(),
    updateTradingDisabledStatus()
  ]);
}

/**
 * Update connection status
 */
async function updateConnectionStatus() {
  try {
    const response = await fetch(`${API_BASE}/status`);
    const data = await response.json();
    
    if (!data.success) {
      throw new Error(data.error || 'Failed to get status');
    }
    
    const status = data.data;
    const badge = document.getElementById('connection-status-badge');
    const text = document.getElementById('connection-status-text');
    
    if (badge && text) {
      if (status.connected) {
        badge.className = 'badge bg-success';
        badge.innerHTML = '<i class="fas fa-circle"></i> Connected';
        text.textContent = 'IBKR connection active';
      } else {
        badge.className = 'badge bg-danger';
        badge.innerHTML = '<i class="fas fa-circle"></i> Disconnected';
        text.textContent = 'IBKR connection lost';
      }
    }
    
  } catch (error) {
    console.error('Error updating connection status:', error);
    const badge = document.getElementById('connection-status-badge');
    if (badge) {
      badge.className = 'badge bg-danger';
      badge.innerHTML = '<i class="fas fa-circle"></i> Error';
    }
  }
}

/**
 * Update account summary
 */
async function updateAccountSummary() {
  try {
    const response = await fetch(`${API_BASE}/account-summary`);
    const data = await response.json();
    
    if (!data.success) {
      throw new Error(data.error || 'Failed to get account summary');
    }
    
    const summary = data.data;
    
    // Update equity
    const equityEl = document.getElementById('account-equity');
    if (equityEl) {
      equityEl.textContent = formatCurrency(summary.equity || 0);
    }
    
    // Update buying power
    const buyingPowerEl = document.getElementById('buying-power');
    if (buyingPowerEl) {
      buyingPowerEl.textContent = formatCurrency(summary.buyingPower || 0);
    }
    
    // Update daily P&L
    const dailyPnLEl = document.getElementById('daily-pnl');
    if (dailyPnLEl) {
      const pnl = summary.dailyPnL || 0;
      dailyPnLEl.textContent = formatCurrency(pnl);
      dailyPnLEl.className = `h5 mb-0 font-weight-bold ${pnl >= 0 ? 'text-success' : 'text-danger'}`;
    }
    
    // Update net liquidation
    const netLiquidationEl = document.getElementById('net-liquidation');
    if (netLiquidationEl) {
      netLiquidationEl.textContent = formatCurrency(summary.netLiquidation || 0);
    }
    
  } catch (error) {
    console.error('Error updating account summary:', error);
  }
}

/**
 * Update positions
 */
async function updatePositions() {
  try {
    const response = await fetch(`${API_BASE}/positions`);
    const data = await response.json();
    
    if (!data.success) {
      throw new Error(data.error || 'Failed to get positions');
    }
    
    const positions = data.data || [];
    const tbody = document.getElementById('positions-tbody');
    
    if (!tbody) return;
    
    if (positions.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" class="text-center text-muted py-4">No open positions</td></tr>';
      return;
    }
    
    tbody.innerHTML = positions.map(pos => {
      const pnlClass = pos.totalPnL >= 0 ? 'text-success' : 'text-danger';
      return `
        <tr>
          <td>${escapeHtml(pos.symbol)}</td>
          <td>${pos.quantity}</td>
          <td>${formatCurrency(pos.averagePrice)}</td>
          <td>${formatCurrency(pos.currentPrice)}</td>
          <td>${formatCurrency(pos.marketValue)}</td>
          <td class="${pnlClass}">${formatCurrency(pos.unrealizedPnL)}</td>
          <td class="${pnlClass}">${formatCurrency(pos.realizedPnL)}</td>
          <td class="${pnlClass}"><strong>${formatCurrency(pos.totalPnL)}</strong></td>
        </tr>
      `;
    }).join('');
    
  } catch (error) {
    console.error('Error updating positions:', error);
    const tbody = document.getElementById('positions-tbody');
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="8" class="text-center text-danger">Error loading positions</td></tr>';
    }
  }
}

/**
 * Update orders
 */
async function updateOrders() {
  try {
    const response = await fetch(`${API_BASE}/orders?limit=50`);
    const data = await response.json();
    
    if (!data.success) {
      throw new Error(data.error || 'Failed to get orders');
    }
    
    const orders = data.data || [];
    const tbody = document.getElementById('orders-tbody');
    
    if (!tbody) return;
    
    if (orders.length === 0) {
      tbody.innerHTML = '<tr><td colspan="9" class="text-center text-muted py-4">No recent orders</td></tr>';
      return;
    }
    
    tbody.innerHTML = orders.map(order => {
      const statusBadge = getOrderStatusBadge(order.status);
      const createdDate = new Date(order.created_at).toLocaleString();
      
      return `
        <tr>
          <td>${escapeHtml(order.order_id || 'N/A')}</td>
          <td>${escapeHtml(order.symbol || 'N/A')}</td>
          <td>${escapeHtml(order.direction || 'N/A')}</td>
          <td>${order.quantity || 0}</td>
          <td>${order.entry_price ? formatCurrency(order.entry_price) : 'N/A'}</td>
          <td>${statusBadge}</td>
          <td>${order.filled_quantity || 0}</td>
          <td>${order.filled_price ? formatCurrency(order.filled_price) : 'N/A'}</td>
          <td>${createdDate}</td>
        </tr>
      `;
    }).join('');
    
  } catch (error) {
    console.error('Error updating orders:', error);
    const tbody = document.getElementById('orders-tbody');
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="9" class="text-center text-danger">Error loading orders</td></tr>';
    }
  }
}

/**
 * Update risk metrics
 */
async function updateRiskMetrics() {
  try {
    const response = await fetch(`${API_BASE}/risk-metrics`);
    const data = await response.json();
    
    if (!data.success) {
      throw new Error(data.error || 'Failed to get risk metrics');
    }
    
    const metrics = data.data;
    
    // Portfolio heat
    const portfolioHeatEl = document.getElementById('portfolio-heat');
    if (portfolioHeatEl) {
      const heat = (metrics.portfolioHeat || 0) * 100;
      portfolioHeatEl.textContent = `${heat.toFixed(2)}%`;
      portfolioHeatEl.className = `h5 ${heat > 6 ? 'text-danger' : heat > 4 ? 'text-warning' : 'text-success'}`;
    }
    
    // Portfolio VaR
    const portfolioVaREl = document.getElementById('portfolio-var');
    if (portfolioVaREl) {
      portfolioVaREl.textContent = formatCurrency(metrics.portfolioVaR || 0);
    }
    
    // Daily loss limit
    const dailyLossLimitEl = document.getElementById('daily-loss-limit');
    if (dailyLossLimitEl) {
      dailyLossLimitEl.textContent = formatCurrency(metrics.dailyLossLimit || 0);
    }
    
    // Daily loss remaining
    const dailyLossRemainingEl = document.getElementById('daily-loss-remaining');
    if (dailyLossRemainingEl) {
      const remaining = metrics.dailyLossLimitRemaining || 0;
      dailyLossRemainingEl.textContent = formatCurrency(remaining);
      dailyLossRemainingEl.className = `h5 ${remaining > 0 ? 'text-success' : 'text-danger'}`;
    }
    
  } catch (error) {
    console.error('Error updating risk metrics:', error);
  }
}

/**
 * Update strategies
 */
async function updateStrategies() {
  try {
    const response = await fetch(`${API_BASE}/strategies`);
    const data = await response.json();
    
    if (!data.success) {
      throw new Error(data.error || 'Failed to get strategies');
    }
    
    const strategies = data.data || [];
    const tbody = document.getElementById('strategies-tbody');
    
    if (!tbody) return;
    
    if (strategies.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted py-4">No active strategies</td></tr>';
      return;
    }
    
    tbody.innerHTML = strategies.map(strategy => {
      const statusBadge = getStrategyStatusBadge(strategy.status);
      const deployedDate = new Date(strategy.deployed_at).toLocaleString();
      
      return `
        <tr>
          <td>${escapeHtml(strategy.strategy_name || 'Unknown')}</td>
          <td>${escapeHtml(strategy.symbol || 'N/A')}</td>
          <td>${strategy.sharpe_ratio ? strategy.sharpe_ratio.toFixed(2) : 'N/A'}</td>
          <td>${statusBadge}</td>
          <td>${deployedDate}</td>
          <td>
            ${strategy.status === 'active' ? `
              <button class="btn btn-sm btn-warning" onclick="pauseStrategy(${strategy.id})">
                Pause
              </button>
            ` : strategy.status === 'paused' ? `
              <button class="btn btn-sm btn-success" onclick="resumeStrategy(${strategy.id})">
                Resume
              </button>
            ` : ''}
            <button class="btn btn-sm btn-danger" onclick="stopStrategy(${strategy.id})">
              Stop
            </button>
          </td>
        </tr>
      `;
    }).join('');
    
  } catch (error) {
    console.error('Error updating strategies:', error);
    const tbody = document.getElementById('strategies-tbody');
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="6" class="text-center text-danger">Error loading strategies</td></tr>';
    }
  }
}

/**
 * Update trading disabled status
 */
async function updateTradingDisabledStatus() {
  try {
    const response = await fetch(`${API_BASE}/status`);
    const data = await response.json();
    
    if (!data.success) {
      return;
    }
    
    const status = data.data;
    const alertDiv = document.getElementById('trading-disabled-alert');
    const reasonDiv = document.getElementById('trading-disabled-reason');
    
    if (status.tradingDisabled && alertDiv && reasonDiv) {
      alertDiv.style.display = 'block';
      reasonDiv.textContent = `Reason: ${status.tradingDisabledReason || 'Unknown'}`;
    } else if (alertDiv) {
      alertDiv.style.display = 'none';
    }
    
  } catch (error) {
    console.error('Error updating trading disabled status:', error);
  }
}

/**
 * Strategy management functions
 */
async function pauseStrategy(strategyId) {
  try {
    const response = await fetch(`${API_BASE}/strategies/${strategyId}/pause`, {
      method: 'POST'
    });
    const data = await response.json();
    
    if (data.success) {
      showAlert('success', 'Strategy paused');
      await updateStrategies();
    } else {
      showAlert('danger', `Failed to pause strategy: ${data.error}`);
    }
  } catch (error) {
    console.error('Error pausing strategy:', error);
    showAlert('danger', `Error pausing strategy: ${error.message}`);
  }
}

async function resumeStrategy(strategyId) {
  try {
    const response = await fetch(`${API_BASE}/strategies/${strategyId}/resume`, {
      method: 'POST'
    });
    const data = await response.json();
    
    if (data.success) {
      showAlert('success', 'Strategy resumed');
      await updateStrategies();
    } else {
      showAlert('danger', `Failed to resume strategy: ${data.error}`);
    }
  } catch (error) {
    console.error('Error resuming strategy:', error);
    showAlert('danger', `Error resuming strategy: ${error.message}`);
  }
}

async function stopStrategy(strategyId) {
  if (!confirm('Are you sure you want to stop this strategy?')) {
    return;
  }
  
  try {
    const response = await fetch(`${API_BASE}/strategies/${strategyId}/stop`, {
      method: 'POST'
    });
    const data = await response.json();
    
    if (data.success) {
      showAlert('success', 'Strategy stopped');
      await updateStrategies();
    } else {
      showAlert('danger', `Failed to stop strategy: ${data.error}`);
    }
  } catch (error) {
    console.error('Error stopping strategy:', error);
    showAlert('danger', `Error stopping strategy: ${error.message}`);
  }
}

/**
 * Emergency flatten
 */
function confirmEmergencyFlatten() {
  if (!confirm('⚠️ WARNING: This will flatten ALL positions immediately. This action cannot be undone. Are you absolutely sure?')) {
    return;
  }
  
  if (!confirm('⚠️ FINAL CONFIRMATION: Emergency flatten will close all positions. Continue?')) {
    return;
  }
  
  executeEmergencyFlatten();
}

async function executeEmergencyFlatten() {
  try {
    // Phase 7.1: Use new flatten-all endpoint
    const response = await fetch('/api/v1/flatten-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include', // Include cookies for authentication
      body: JSON.stringify({ reason: 'MANUAL' })
    });
    const data = await response.json();
    
    if (data.success) {
      showAlert('danger', data.message || `Emergency flatten executed. ${data.count || data.positionsFlattened || 0} positions flattened. Trading halted.`);
      await updateAll();
    } else {
      showAlert('danger', data.error || `Emergency flatten failed: ${data.message || 'Unknown error'}`);
    }
  } catch (error) {
    console.error('Error executing emergency flatten:', error);
    showAlert('danger', `Error executing emergency flatten: ${error.message}`);
  }
}

/**
 * Resume trading
 */
async function resumeTrading() {
  if (!confirm('Resume trading? This will re-enable all trading operations.')) {
    return;
  }
  
  try {
    const response = await fetch(`${API_BASE}/trading/resume`, {
      method: 'POST'
    });
    const data = await response.json();
    
    if (data.success) {
      showAlert('success', 'Trading resumed');
      await updateTradingDisabledStatus();
    } else {
      showAlert('danger', `Failed to resume trading: ${data.error}`);
    }
  } catch (error) {
    console.error('Error resuming trading:', error);
    showAlert('danger', `Error resuming trading: ${error.message}`);
  }
}

/**
 * Helper functions
 */
function formatCurrency(value) {
  if (value === null || value === undefined) return 'N/A';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(value);
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function getOrderStatusBadge(status) {
  const badges = {
    'PENDING': '<span class="badge bg-warning">Pending</span>',
    'FILLED': '<span class="badge bg-success">Filled</span>',
    'CANCELLED': '<span class="badge bg-secondary">Cancelled</span>',
    'REJECTED': '<span class="badge bg-danger">Rejected</span>'
  };
  return badges[status] || `<span class="badge bg-secondary">${status || 'Unknown'}</span>`;
}

function getStrategyStatusBadge(status) {
  const badges = {
    'active': '<span class="badge bg-success">Active</span>',
    'paused': '<span class="badge bg-warning">Paused</span>',
    'stopped': '<span class="badge bg-secondary">Stopped</span>'
  };
  return badges[status] || `<span class="badge bg-secondary">${status || 'Unknown'}</span>`;
}

function showAlert(type, message) {
  const alertContainer = document.getElementById('alert-container');
  if (!alertContainer) return;
  
  const alertId = `alert-${Date.now()}`;
  const alertHtml = `
    <div class="col-12">
      <div class="alert alert-${type} alert-dismissible fade show" role="alert" id="${alertId}">
        ${escapeHtml(message)}
        <button type="button" class="btn-close" data-bs-dismiss="alert"></button>
      </div>
    </div>
  `;
  
  alertContainer.insertAdjacentHTML('beforeend', alertHtml);
  
  // Auto-dismiss after 5 seconds
  setTimeout(() => {
    const alert = document.getElementById(alertId);
    if (alert) {
      const bsAlert = new bootstrap.Alert(alert);
      bsAlert.close();
    }
  }, 5000);
}

/**
 * Auto-refresh
 */
function startAutoRefresh() {
  if (updateInterval) return;
  
  updateInterval = setInterval(async () => {
    await updateAll();
  }, UPDATE_INTERVAL);
}

function stopAutoRefresh() {
  if (updateInterval) {
    clearInterval(updateInterval);
    updateInterval = null;
  }
}

/**
 * Setup event listeners
 */
function setupEventListeners() {
  // Stop auto-refresh when page is hidden
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopAutoRefresh();
    } else {
      startAutoRefresh();
    }
  });
}

// Initialize when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initTradeHub);
} else {
  initTradeHub();
}

// Clean up on page unload
window.addEventListener('beforeunload', () => {
  stopAutoRefresh();
});

