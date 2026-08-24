/**
 * Signal Gen Dashboard JavaScript
 * 
 * Handles dashboard functionality for Signal Gen:
 * - Loading and displaying deployments
 * - Loading and displaying recent signals
 * - Filtering deployments by status
 * - Exporting signals to CSV
 * - Refreshing dashboard data
 */

let currentFilter = 'all';
let currentSortColumn = null;
let currentSortDirection = 'asc';
let deploymentsData = []; // Store deployments data for sorting/filtering

// Phase 8.6: Signals table state
let signalsData = []; // Store all signals data
let signalsFilter = { deployment: 'all', type: 'all', status: 'all', dateFrom: null, dateTo: null };
let signalsSortColumn = null;
let signalsSortDirection = 'asc';
let signalsCurrentPage = 1;
let signalsPerPage = 50;

// Phase 8.7: TSN Filter Activity Chart
let tsnFilterActivityChart = null;

// Phase 8.8: Signal Quality Metrics Chart
let signalQualityChart = null;

// Phase 8.9: Deployment Performance Widget
let deploymentPerformanceChart = null;
let selectedDeploymentId = null;

/**
 * Initialize dashboard on page load
 */
$(document).ready(function() {
    console.log('Signal Gen Dashboard: Initializing...');
    
    // Phase 8.10: Register with real-time updates system
    if (window.signalGenRealTime) {
        // Register all update functions
        window.signalGenRealTime.registerUpdateCallback(loadDashboardData);
        
        // Initial load
        loadDashboardData();
    } else {
        // Fallback to interval-based updates if real-time system not available
        console.warn('⚠️ Signal Gen Real-Time system not available, using fallback intervals');
        loadDashboardData();
        setInterval(loadDashboardData, 30000);
        setInterval(loadDeployments, 30000);
    }
});

/**
 * Load all dashboard data
 */
async function loadDashboardData() {
    try {
        await Promise.all([
            loadOverviewCards(),
            loadDeployments(),
            loadRecentSignals(),
            loadTSNFilterActivityChart(), // Phase 8.7
            loadSignalQualityChart() // Phase 8.8
        ]);
        
        // Load deployment performance dropdown only once (not on every refresh)
        if (!$('#deployment-performance-select option').length || $('#deployment-performance-select option').length === 1) {
            await loadDeploymentPerformanceDropdown();
        }
    } catch (error) {
        console.error('Error loading dashboard data:', error);
        showError('Failed to load dashboard data. Please refresh the page.');
    }
}

/**
 * Load overview cards data (Phase 8.3: Top-Level Overview Cards)
 */
async function loadOverviewCards() {
    try {
        const response = await fetch('/api/signal-gen/overview');
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const data = await response.json();
        
        // Card 1: Active Deployments
        const activeDeployments = data.activeDeployments || 0;
        $('#active-deployments-count').text(activeDeployments);
        
        // Card 2: Signals Generated Today
        const signalsToday = data.signalsToday || 0;
        const signalsYesterday = data.signalsYesterday || 0;
        $('#signals-today-count').text(signalsToday);
        
        // Trend indicator for signals
        const signalsTrend = $('#signals-trend');
        if (signalsYesterday > 0) {
            const trendPercent = ((signalsToday - signalsYesterday) / signalsYesterday * 100).toFixed(1);
            if (signalsToday > signalsYesterday) {
                signalsTrend.html(`<i class="fas fa-arrow-up text-success"></i> <span class="text-success">+${Math.abs(trendPercent)}%</span>`);
            } else if (signalsToday < signalsYesterday) {
                signalsTrend.html(`<i class="fas fa-arrow-down text-danger"></i> <span class="text-danger">${trendPercent}%</span>`);
            } else {
                signalsTrend.html(`<i class="fas fa-minus text-muted"></i> <span class="text-muted">0%</span>`);
            }
        } else {
            signalsTrend.html('');
        }
        
        // Card 3: TSN Filter Blocks
        const tsnBlocksToday = data.tsnBlocksToday || 0;
        $('#tsn-blocks-today-count').text(tsnBlocksToday);
        
        // TSN breakdown tooltip (shows which filters blocked most)
        const tsnBreakdown = $('#tsn-breakdown');
        if (data.tsnBreakdown && Object.keys(data.tsnBreakdown).length > 0) {
            const breakdownText = Object.entries(data.tsnBreakdown)
                .map(([filter, count]) => `${filter}: ${count}`)
                .join(', ');
            tsnBreakdown.attr('title', breakdownText);
            tsnBreakdown.html('<i class="fas fa-info-circle text-info"></i>');
        } else {
            tsnBreakdown.html('');
        }
        
        // Card 4: Signal Quality Score
        const avgConfidence = data.avgConfidence || 0;
        $('#avg-confidence').text(avgConfidence.toFixed(1));
        
        // Update confidence progress bar
        const confidenceProgressBar = $('#confidence-progress-bar');
        confidenceProgressBar.css('width', avgConfidence + '%');
        
        // Color code progress bar based on confidence level
        confidenceProgressBar.removeClass('bg-danger bg-warning bg-info bg-success');
        if (avgConfidence >= 80) {
            confidenceProgressBar.addClass('bg-success');
        } else if (avgConfidence >= 60) {
            confidenceProgressBar.addClass('bg-info');
        } else if (avgConfidence >= 40) {
            confidenceProgressBar.addClass('bg-warning');
        } else {
            confidenceProgressBar.addClass('bg-danger');
        }
        
        // Phase 8.4: Load secondary metrics cards
        await loadSecondaryMetricsCards(data);
        
    } catch (error) {
        console.error('Error loading overview cards:', error);
        $('#active-deployments-count').html('<span class="text-danger">Error</span>');
        $('#signals-today-count').html('<span class="text-danger">Error</span>');
        $('#tsn-blocks-today-count').html('<span class="text-danger">Error</span>');
        $('#avg-confidence').html('<span class="text-danger">Error</span>');
    }
}

/**
 * Load secondary metrics cards (Phase 8.4)
 */
async function loadSecondaryMetricsCards(overviewData) {
    try {
        // Card 5: Signals Filled Rate
        const filledRate = overviewData.signalsFilledRate || 0;
        const filledRatePercent = (filledRate * 100).toFixed(1);
        $('#signals-filled-rate').text(filledRatePercent + '%');
        
        // Target indicator (50% threshold)
        const fillRateIndicator = $('#fill-rate-target-indicator');
        if (filledRate >= 0.5) {
            fillRateIndicator.html('<i class="fas fa-check-circle text-success"></i> <span class="text-success">Above target</span>');
        } else {
            fillRateIndicator.html('<i class="fas fa-times-circle text-danger"></i> <span class="text-danger">Below target</span>');
        }
        
        // Card 6: Average Bars Per Signal
        const avgBarsPerSignal = overviewData.avgBarsPerSignal || 0;
        $('#avg-bars-per-signal').text(avgBarsPerSignal.toFixed(1));
        
        // Card 7: Consecutive Loss Alerts
        const consecutiveLossAlerts = overviewData.consecutiveLossAlerts || 0;
        $('#consecutive-loss-alerts').text(consecutiveLossAlerts);
        
        // Show alert badge if > 0
        const consecutiveLossBadge = $('#consecutive-loss-badge');
        if (consecutiveLossAlerts > 0) {
            consecutiveLossBadge.show();
        } else {
            consecutiveLossBadge.hide();
        }
        
        // Card 8: System Health
        const systemHealth = overviewData.systemHealth || 'Healthy';
        const systemHealthStatus = $('#system-health-status');
        const systemHealthCard = $('#system-health-card');
        const systemHealthLabel = $('#system-health-label');
        const systemHealthIcon = $('#system-health-icon');
        
        // Update status text
        let statusBadge;
        let borderColor;
        let iconColor;
        
        if (systemHealth === 'Healthy') {
            statusBadge = '<span class="badge badge-success">Healthy</span>';
            borderColor = 'border-left-success';
            iconColor = 'text-success';
        } else if (systemHealth === 'Warning') {
            statusBadge = '<span class="badge badge-warning">Warning</span>';
            borderColor = 'border-left-warning';
            iconColor = 'text-warning';
        } else if (systemHealth === 'Critical') {
            statusBadge = '<span class="badge badge-danger">Critical</span>';
            borderColor = 'border-left-danger';
            iconColor = 'text-danger';
        } else {
            statusBadge = '<span class="badge badge-secondary">Unknown</span>';
            borderColor = 'border-left-secondary';
            iconColor = 'text-gray-300';
        }
        
        systemHealthStatus.html(statusBadge);
        systemHealthCard.removeClass('border-left-success border-left-warning border-left-danger border-left-secondary');
        systemHealthCard.addClass(borderColor);
        systemHealthLabel.removeClass('text-success text-warning text-danger text-secondary');
        systemHealthLabel.addClass(systemHealth === 'Healthy' ? 'text-success' : 
                                   systemHealth === 'Warning' ? 'text-warning' : 
                                   systemHealth === 'Critical' ? 'text-danger' : 'text-secondary');
        systemHealthIcon.removeClass('text-success text-warning text-danger text-gray-300');
        systemHealthIcon.addClass(iconColor);
        
    } catch (error) {
        console.error('Error loading secondary metrics cards:', error);
        $('#signals-filled-rate').html('<span class="text-danger">Error</span>');
        $('#avg-bars-per-signal').html('<span class="text-danger">Error</span>');
        $('#consecutive-loss-alerts').html('<span class="text-danger">Error</span>');
        $('#system-health-status').html('<span class="text-danger">Error</span>');
    }
}

/**
 * Load deployments table (Phase 8.5: Enhanced with sorting and filtering)
 */
async function loadDeployments() {
    try {
        // Build filter query parameter
        let filterParam = currentFilter;
        if (currentFilter.startsWith('symbol:') || currentFilter.startsWith('strategy:')) {
            // For symbol/strategy filters, pass as-is and filter client-side
            filterParam = 'all'; // Get all deployments, filter client-side
        }
        
        const response = await fetch(`/api/signal-gen/deployments?filter=${filterParam}`);
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        let deployments = await response.json();
        
        // Apply client-side filtering for symbol/strategy
        if (currentFilter.startsWith('symbol:')) {
            const symbol = currentFilter.split(':')[1];
            deployments = deployments.filter(d => d.symbol === symbol);
        } else if (currentFilter.startsWith('strategy:')) {
            const strategy = currentFilter.split(':')[1];
            deployments = deployments.filter(d => d.strategy_name === strategy);
        }
        
        // Store deployments data for sorting/filtering
        deploymentsData = deployments;
        
        // Populate filter dropdowns
        populateFilterDropdowns(deploymentsData);
        
        // Apply sorting if active
        if (currentSortColumn) {
            sortDeploymentsData(currentSortColumn, currentSortDirection);
        }
        
        renderDeploymentsTable(deploymentsData);
    } catch (error) {
        console.error('Error loading deployments:', error);
        $('#deployments-tbody').html(`
            <tr>
                <td colspan="9" class="text-center text-danger">
                    <i class="fas fa-exclamation-triangle"></i> Error loading deployments
                </td>
            </tr>
        `);
    }
}

/**
 * Render deployments table
 */
function renderDeploymentsTable(deployments) {
    const tbody = $('#deployments-tbody');
    tbody.empty();
    
    if (deployments.length === 0) {
        tbody.append(`
            <tr>
                <td colspan="9" class="text-center text-muted">
                    <i class="fas fa-inbox fa-2x mb-2"></i>
                    <p>No deployments found</p>
                </td>
            </tr>
        `);
        return;
    }
    
    deployments.forEach(deployment => {
        const statusBadge = getStatusBadge(deployment.active, deployment.paused_until);
        const positionBadge = getPositionBadge(deployment.current_position);
        const deploymentName = deployment.name || `Deployment ${deployment.id}`;
        const symbolTimeframe = `${deployment.symbol || 'N/A'} / ${deployment.timeframe || 'N/A'}`;
        const avgConfidence = deployment.avg_confidence ? deployment.avg_confidence.toFixed(1) + '%' : 'N/A';
        
        // Row highlighting for paused deployments
        const rowClass = deployment.paused_until ? 'table-warning' : '';
        
        const row = `
            <tr class="${rowClass}">
                <td><strong>${deploymentName}</strong></td>
                <td>${deployment.strategy_name || 'N/A'}</td>
                <td>${symbolTimeframe}</td>
                <td>${statusBadge}</td>
                <td>${positionBadge}</td>
                <td>${deployment.signals_today || 0}</td>
                <td>${formatTimestamp(deployment.last_signal_time)}</td>
                <td>${avgConfidence}</td>
                <td>
                    <button class="btn btn-sm btn-outline-primary" onclick="viewDeployment(${deployment.id})" title="View Details">
                        <i class="fas fa-eye"></i>
                    </button>
                    ${deployment.active && !deployment.paused_until ? 
                        `<button class="btn btn-sm btn-outline-warning" onclick="pauseDeployment(${deployment.id})" title="Pause">
                            <i class="fas fa-pause"></i>
                        </button>` :
                        `<button class="btn btn-sm btn-outline-success" onclick="resumeDeployment(${deployment.id})" title="Resume">
                            <i class="fas fa-play"></i>
                        </button>`
                    }
                </td>
            </tr>
        `;
        tbody.append(row);
    });
}

/**
 * Populate filter dropdowns with unique symbols and strategies
 */
function populateFilterDropdowns(deployments) {
    const symbols = [...new Set(deployments.map(d => d.symbol).filter(Boolean))];
    const strategies = [...new Set(deployments.map(d => d.strategy_name).filter(Boolean))];
    
    const symbolFilterItems = $('#symbol-filter-items');
    symbolFilterItems.empty();
    symbols.forEach(symbol => {
        symbolFilterItems.append(`
            <a class="dropdown-item" href="#" onclick="setDeploymentFilter('symbol:${symbol}'); return false;">
                ${symbol}
            </a>
        `);
    });
    
    const strategyFilterItems = $('#strategy-filter-items');
    strategyFilterItems.empty();
    strategies.forEach(strategy => {
        strategyFilterItems.append(`
            <a class="dropdown-item" href="#" onclick="setDeploymentFilter('strategy:${strategy}'); return false;">
                ${strategy}
            </a>
        `);
    });
}

/**
 * Sort deployments table
 */
function sortTable(column) {
    // Toggle sort direction if clicking same column
    if (currentSortColumn === column) {
        currentSortDirection = currentSortDirection === 'asc' ? 'desc' : 'asc';
    } else {
        currentSortColumn = column;
        currentSortDirection = 'asc';
    }
    
    // Update sort icons
    $('.fa-sort').removeClass('fa-sort-up fa-sort-down').addClass('fa-sort');
    const sortIcon = $(`#sort-${column}`);
    if (currentSortDirection === 'asc') {
        sortIcon.removeClass('fa-sort fa-sort-down').addClass('fa-sort-up');
    } else {
        sortIcon.removeClass('fa-sort fa-sort-up').addClass('fa-sort-down');
    }
    
    // Sort and render
    sortDeploymentsData(column, currentSortDirection);
    renderDeploymentsTable(deploymentsData);
}

/**
 * Sort deployments data
 */
function sortDeploymentsData(column, direction) {
    deploymentsData.sort((a, b) => {
        let aVal, bVal;
        
        switch (column) {
            case 'deploymentName':
                aVal = (a.name || `Deployment ${a.id}`).toLowerCase();
                bVal = (b.name || `Deployment ${b.id}`).toLowerCase();
                break;
            case 'strategy':
                aVal = (a.strategy_name || '').toLowerCase();
                bVal = (b.strategy_name || '').toLowerCase();
                break;
            case 'symbol':
                aVal = (a.symbol || '').toLowerCase();
                bVal = (b.symbol || '').toLowerCase();
                break;
            case 'status':
                aVal = a.paused_until ? 'paused' : (a.active ? 'active' : 'stopped');
                bVal = b.paused_until ? 'paused' : (b.active ? 'active' : 'stopped');
                break;
            case 'position':
                aVal = (a.current_position || 'flat').toLowerCase();
                bVal = (b.current_position || 'flat').toLowerCase();
                break;
            case 'signalsToday':
                aVal = a.signals_today || 0;
                bVal = b.signals_today || 0;
                break;
            case 'lastSignal':
                aVal = a.last_signal_time ? new Date(a.last_signal_time).getTime() : 0;
                bVal = b.last_signal_time ? new Date(b.last_signal_time).getTime() : 0;
                break;
            case 'avgConfidence':
                aVal = a.avg_confidence || 0;
                bVal = b.avg_confidence || 0;
                break;
            default:
                return 0;
        }
        
        if (aVal < bVal) return direction === 'asc' ? -1 : 1;
        if (aVal > bVal) return direction === 'asc' ? 1 : -1;
        return 0;
    });
}

/**
 * Set deployment filter (enhanced for Phase 8.5)
 */
function setDeploymentFilter(filter) {
    currentFilter = filter;
    
    // Update filter badge
    let badgeText = 'All';
    if (filter === 'active') {
        badgeText = 'Active';
    } else if (filter === 'paused') {
        badgeText = 'Paused';
    } else if (filter === 'stopped') {
        badgeText = 'Stopped';
    } else if (filter.startsWith('symbol:')) {
        badgeText = `Symbol: ${filter.split(':')[1]}`;
    } else if (filter.startsWith('strategy:')) {
        badgeText = `Strategy: ${filter.split(':')[1]}`;
    }
    
    $('#deployments-filter-badge').text(badgeText);
    
    // Reload deployments with filter
    loadDeployments();
}

/**
 * Load recent signals table (Phase 8.6: Enhanced with filtering, sorting, pagination)
 */
async function loadRecentSignals() {
    try {
        // Fetch all signals (or a larger limit for filtering)
        const response = await fetch('/api/signal-gen/signals/recent?limit=1000');
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        let signals = await response.json();
        
        // Store all signals data
        signalsData = signals;
        
        // Populate deployment filter dropdown
        populateSignalFilterDropdowns(signals);
        
        // Apply filters
        signals = applySignalFilters(signals);
        
        // Apply sorting
        if (signalsSortColumn) {
            signals = sortSignalsData(signals, signalsSortColumn, signalsSortDirection);
        }
        
        // Render pagination
        renderSignalsPagination(signals.length);
        
        // Get current page data
        const startIndex = (signalsCurrentPage - 1) * signalsPerPage;
        const endIndex = startIndex + signalsPerPage;
        const pageSignals = signals.slice(startIndex, endIndex);
        
        // Update pagination info
        $('#signals-page-start').text(signals.length > 0 ? startIndex + 1 : 0);
        $('#signals-page-end').text(Math.min(endIndex, signals.length));
        $('#signals-total').text(signals.length);
        
        // Render table
        renderSignalsTable(pageSignals);
    } catch (error) {
        console.error('Error loading recent signals:', error);
        $('#signals-tbody').html(`
            <tr>
                <td colspan="9" class="text-center text-danger">
                    <i class="fas fa-exclamation-triangle"></i> Error loading signals
                </td>
            </tr>
        `);
    }
}

/**
 * Render signals table with color coding (Phase 8.6)
 */
function renderSignalsTable(signals) {
    const tbody = $('#signals-tbody');
    tbody.empty();
    
    if (signals.length === 0) {
        tbody.append(`
            <tr>
                <td colspan="9" class="text-center text-muted">
                    <i class="fas fa-inbox fa-2x mb-2"></i>
                    <p>No signals found</p>
                </td>
            </tr>
        `);
        return;
    }
    
    signals.forEach(signal => {
        // Determine row color based on status
        let rowClass = '';
        if (signal.status === 'FILLED') {
            rowClass = 'table-success'; // Green
        } else if (signal.status === 'BLOCKED_BY_TSN') {
            rowClass = 'table-warning'; // Yellow
        } else if (signal.status === 'PENDING') {
            rowClass = 'table-secondary'; // Gray
        } else if (signal.status === 'REJECTED') {
            rowClass = 'table-danger'; // Red
        }
        
        const directionBadge = signal.direction === 'long' 
            ? '<span class="badge badge-success">Long</span>'
            : signal.direction === 'short'
            ? '<span class="badge badge-danger">Short</span>'
            : '<span class="badge badge-secondary">Flat</span>';
        
        const confidenceBadge = getConfidenceBadge(signal.confidence);
        const signalType = getSignalType(signal);
        const statusBadge = getSignalStatusBadge(signal.status);
        const tsnFilterBadge = signal.tsn_filter ? `<span class="badge badge-warning">${signal.tsn_filter}</span>` : '-';
        
        // Format prices
        const entryPrice = signal.entry_price ? signal.entry_price.toFixed(2) : 'N/A';
        const stopPrice = signal.stop_price ? signal.stop_price.toFixed(2) : 'N/A';
        const targetPrice = signal.target_price ? signal.target_price.toFixed(2) : 'N/A';
        const prices = `${entryPrice} / ${stopPrice} / ${targetPrice}`;
        
        const row = `
            <tr class="${rowClass}">
                <td>${formatTimestamp(signal.timestamp)}</td>
                <td>${signal.deployment_name || signal.deployment_id || 'N/A'}</td>
                <td>${signal.symbol || 'N/A'}</td>
                <td>${signalType}</td>
                <td>${directionBadge}</td>
                <td><small>${prices}</small></td>
                <td>${confidenceBadge}</td>
                <td>${statusBadge}</td>
                <td>${tsnFilterBadge}</td>
            </tr>
        `;
        tbody.append(row);
    });
}

/**
 * Get signal type from signal object
 */
function getSignalType(signal) {
    if (signal.signal_type) {
        return signal.signal_type;
    }
    // Infer from direction and other fields
    if (signal.direction === 'flat' || signal.signalType === 'EXIT_TIME' || signal.signalType === 'EXIT_REVERSION') {
        return 'EXIT_TIME';
    }
    if (signal.direction === 'long') {
        return 'ENTRY_LONG';
    }
    if (signal.direction === 'short') {
        return 'ENTRY_SHORT';
    }
    return 'ENTRY';
}

/**
 * Populate signal filter dropdowns
 */
function populateSignalFilterDropdowns(signals) {
    const deployments = [...new Set(signals.map(s => s.deployment_name || s.deployment_id).filter(Boolean))];
    
    const deploymentFilterItems = $('#signal-deployment-filter-items');
    deploymentFilterItems.empty();
    deployments.forEach(deployment => {
        deploymentFilterItems.append(`
            <a class="dropdown-item" href="#" onclick="setSignalFilter('deployment', '${deployment}'); return false;">
                ${deployment}
            </a>
        `);
    });
}

/**
 * Apply signal filters
 */
function applySignalFilters(signals) {
    let filtered = [...signals];
    
    // Filter by deployment
    if (signalsFilter.deployment !== 'all') {
        filtered = filtered.filter(s => 
            (s.deployment_name || s.deployment_id) === signalsFilter.deployment
        );
    }
    
    // Filter by signal type
    if (signalsFilter.type !== 'all') {
        filtered = filtered.filter(s => {
            const signalType = getSignalType(s);
            return signalType === signalsFilter.type;
        });
    }
    
    // Filter by status
    if (signalsFilter.status !== 'all') {
        filtered = filtered.filter(s => s.status === signalsFilter.status);
    }
    
    // Filter by date range
    if (signalsFilter.dateFrom) {
        const fromDate = new Date(signalsFilter.dateFrom);
        fromDate.setHours(0, 0, 0, 0);
        filtered = filtered.filter(s => {
            const signalDate = new Date(s.timestamp);
            return signalDate >= fromDate;
        });
    }
    
    if (signalsFilter.dateTo) {
        const toDate = new Date(signalsFilter.dateTo);
        toDate.setHours(23, 59, 59, 999);
        filtered = filtered.filter(s => {
            const signalDate = new Date(s.timestamp);
            return signalDate <= toDate;
        });
    }
    
    return filtered;
}

/**
 * Sort signals data
 */
function sortSignalsData(signals, column, direction) {
    const sorted = [...signals];
    
    sorted.sort((a, b) => {
        let aVal, bVal;
        
        switch (column) {
            case 'timestamp':
                aVal = a.timestamp ? new Date(a.timestamp).getTime() : 0;
                bVal = b.timestamp ? new Date(b.timestamp).getTime() : 0;
                break;
            case 'deployment':
                aVal = (a.deployment_name || a.deployment_id || '').toLowerCase();
                bVal = (b.deployment_name || b.deployment_id || '').toLowerCase();
                break;
            case 'symbol':
                aVal = (a.symbol || '').toLowerCase();
                bVal = (b.symbol || '').toLowerCase();
                break;
            case 'signalType':
                aVal = getSignalType(a).toLowerCase();
                bVal = getSignalType(b).toLowerCase();
                break;
            case 'direction':
                aVal = (a.direction || '').toLowerCase();
                bVal = (b.direction || '').toLowerCase();
                break;
            case 'confidence':
                aVal = a.confidence || 0;
                bVal = b.confidence || 0;
                break;
            case 'status':
                aVal = (a.status || '').toLowerCase();
                bVal = (b.status || '').toLowerCase();
                break;
            default:
                return 0;
        }
        
        if (aVal < bVal) return direction === 'asc' ? -1 : 1;
        if (aVal > bVal) return direction === 'asc' ? 1 : -1;
        return 0;
    });
    
    return sorted;
}

/**
 * Sort signals table
 */
function sortSignalsTable(column) {
    // Toggle sort direction if clicking same column
    if (signalsSortColumn === column) {
        signalsSortDirection = signalsSortDirection === 'asc' ? 'desc' : 'asc';
    } else {
        signalsSortColumn = column;
        signalsSortDirection = 'asc';
    }
    
    // Update sort icons
    $('.fa-sort').removeClass('fa-sort-up fa-sort-down').addClass('fa-sort');
    const sortIcon = $(`#sort-signal-${column}`);
    if (signalsSortDirection === 'asc') {
        sortIcon.removeClass('fa-sort fa-sort-down').addClass('fa-sort-up');
    } else {
        sortIcon.removeClass('fa-sort fa-sort-up').addClass('fa-sort-down');
    }
    
    // Reload signals to apply sorting
    loadRecentSignals();
}

/**
 * Set signal filter
 */
function setSignalFilter(filterType, value) {
    signalsFilter[filterType] = value;
    
    // Update filter badge
    updateSignalsFilterBadge();
    
    // Reset to first page
    signalsCurrentPage = 1;
    
    // Reload signals
    loadRecentSignals();
}

/**
 * Apply date range filter
 */
function applyDateRangeFilter() {
    signalsFilter.dateFrom = $('#signal-date-from').val() || null;
    signalsFilter.dateTo = $('#signal-date-to').val() || null;
    
    // Reset to first page
    signalsCurrentPage = 1;
    
    // Reload signals
    loadRecentSignals();
}

/**
 * Update signals filter badge
 */
function updateSignalsFilterBadge() {
    const filters = [];
    if (signalsFilter.deployment !== 'all') filters.push(`Deployment: ${signalsFilter.deployment}`);
    if (signalsFilter.type !== 'all') filters.push(`Type: ${signalsFilter.type}`);
    if (signalsFilter.status !== 'all') filters.push(`Status: ${signalsFilter.status}`);
    if (signalsFilter.dateFrom || signalsFilter.dateTo) {
        const dateRange = `${signalsFilter.dateFrom || '...'} to ${signalsFilter.dateTo || '...'}`;
        filters.push(`Date: ${dateRange}`);
    }
    
    const badgeText = filters.length > 0 ? filters.join(', ') : 'All';
    $('#signals-filter-badge').text(badgeText);
}

/**
 * Render signals pagination
 */
function renderSignalsPagination(totalSignals) {
    const totalPages = Math.ceil(totalSignals / signalsPerPage);
    const pagination = $('#signals-pagination');
    pagination.empty();
    
    if (totalPages <= 1) {
        return; // No pagination needed
    }
    
    // Previous button
    pagination.append(`
        <li class="page-item ${signalsCurrentPage === 1 ? 'disabled' : ''}">
            <a class="page-link" href="#" onclick="changeSignalsPage(${signalsCurrentPage - 1}); return false;">Previous</a>
        </li>
    `);
    
    // Page numbers
    for (let i = 1; i <= totalPages; i++) {
        if (i === 1 || i === totalPages || (i >= signalsCurrentPage - 2 && i <= signalsCurrentPage + 2)) {
            pagination.append(`
                <li class="page-item ${i === signalsCurrentPage ? 'active' : ''}">
                    <a class="page-link" href="#" onclick="changeSignalsPage(${i}); return false;">${i}</a>
                </li>
            `);
        } else if (i === signalsCurrentPage - 3 || i === signalsCurrentPage + 3) {
            pagination.append(`<li class="page-item disabled"><span class="page-link">...</span></li>`);
        }
    }
    
    // Next button
    pagination.append(`
        <li class="page-item ${signalsCurrentPage === totalPages ? 'disabled' : ''}">
            <a class="page-link" href="#" onclick="changeSignalsPage(${signalsCurrentPage + 1}); return false;">Next</a>
        </li>
    `);
}

/**
 * Change signals page
 */
function changeSignalsPage(page) {
    signalsCurrentPage = page;
    loadRecentSignals();
}

/**
 * Export signals to CSV (Phase 8.6)
 */
function exportSignalsToCSV() {
    try {
        // Get filtered signals
        let signals = applySignalFilters(signalsData);
        
        if (signals.length === 0) {
            alert('No signals to export');
            return;
        }
        
        // Create CSV header
        const headers = ['Timestamp', 'Deployment', 'Symbol', 'Signal Type', 'Direction', 'Entry Price', 'Stop Price', 'Target Price', 'Confidence', 'Status', 'TSN Filter'];
        const csvRows = [headers.join(',')];
        
        // Add data rows
        signals.forEach(signal => {
            const row = [
                formatTimestamp(signal.timestamp),
                signal.deployment_name || signal.deployment_id || '',
                signal.symbol || '',
                getSignalType(signal),
                signal.direction || '',
                signal.entry_price || '',
                signal.stop_price || '',
                signal.target_price || '',
                signal.confidence || '',
                signal.status || '',
                signal.tsn_filter || ''
            ];
            csvRows.push(row.map(val => `"${val}"`).join(','));
        });
        
        // Create CSV content
        const csvContent = csvRows.join('\n');
        
        // Create download link
        const blob = new Blob([csvContent], { type: 'text/csv' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `signals_export_${new Date().toISOString().split('T')[0]}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
    } catch (error) {
        console.error('Error exporting signals to CSV:', error);
        alert('Error exporting signals to CSV');
    }
}

/**
 * Set filter and reload deployments
 */
function setFilter(filter) {
    currentFilter = filter;
    $('#deployments-filter-badge').text(filter.charAt(0).toUpperCase() + filter.slice(1));
    loadDeployments();
}

/**
 * Refresh dashboard
 */
function refreshDashboard() {
    console.log('Refreshing dashboard...');
    
    // Use real-time system if available
    if (window.signalGenRealTime) {
        window.signalGenRealTime.refresh();
    } else {
        // Fallback to direct calls
        loadDashboardData();
    }
    
    // Show visual feedback
    const refreshBtn = $('button[onclick="refreshDashboard()"]');
    refreshBtn.find('i').addClass('fa-spin');
    setTimeout(() => {
        refreshBtn.find('i').removeClass('fa-spin');
    }, 1000);
}

/**
 * Export signals to CSV
 */
async function exportSignals() {
    try {
        const response = await fetch('/api/signal-gen/signals/export');
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `signals-${new Date().toISOString().split('T')[0]}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
    } catch (error) {
        console.error('Error exporting signals:', error);
        alert('Failed to export signals. Please try again.');
    }
}

/**
 * View deployment details (Phase 8.5)
 */
/**
 * View deployment details
 * Phase 8.12: Opens deployment details modal
 */
function viewDeployment(deploymentId) {
    // Use the modal function from UI extensions
    if (typeof showDeploymentDetailsModal === 'function') {
        showDeploymentDetailsModal(deploymentId);
    } else {
        // Fallback: navigate to deployment page
        window.location.href = `/signal-gen/deployment/${deploymentId}`;
    }
}

/**
 * Pause deployment
 */
async function pauseDeployment(deploymentId) {
    if (!confirm('Are you sure you want to pause this deployment?')) {
        return;
    }
    
    const reason = prompt('Enter reason for pause (optional):') || 'Manual pause';
    if (reason === null) {
        return; // User cancelled
    }
    
    try {
        const response = await fetch(`/api/signal-gen/deployment/${deploymentId}/pause`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reason })
        });
        
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        
        await loadDeployments();
        showSuccess('Deployment paused successfully');
    } catch (error) {
        console.error('Error pausing deployment:', error);
        showError('Failed to pause deployment');
    }
}

/**
 * Resume deployment
 */
async function resumeDeployment(deploymentId) {
    try {
        const response = await fetch(`/api/signal-gen/deployment/${deploymentId}/resume`, {
            method: 'POST'
        });
        
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        
        await loadDeployments();
        showSuccess('Deployment resumed successfully');
    } catch (error) {
        console.error('Error resuming deployment:', error);
        showError('Failed to resume deployment');
    }
}

/**
 * Helper functions
 */
function getStatusBadge(active, pausedUntil) {
    if (!active) {
        return '<span class="badge badge-secondary">Inactive</span>';
    }
    if (pausedUntil) {
        return '<span class="badge badge-warning">Paused</span>';
    }
    return '<span class="badge badge-success">Active</span>';
}

function getPositionBadge(position) {
    if (!position || position === 'flat') {
        return '<span class="badge badge-secondary">Flat</span>';
    }
    if (position === 'long') {
        return '<span class="badge badge-success">Long</span>';
    }
    if (position === 'short') {
        return '<span class="badge badge-danger">Short</span>';
    }
    return '<span class="badge badge-secondary">' + position + '</span>';
}

function getConfidenceBadge(confidence) {
    if (confidence >= 80) {
        return `<span class="badge badge-success">${confidence}%</span>`;
    }
    if (confidence >= 60) {
        return `<span class="badge badge-warning">${confidence}%</span>`;
    }
    return `<span class="badge badge-danger">${confidence}%</span>`;
}

function getSignalStatusBadge(status) {
    if (!status) {
        return '<span class="badge badge-secondary">Pending</span>';
    }
    if (status === 'executed') {
        return '<span class="badge badge-success">Executed</span>';
    }
    if (status === 'rejected') {
        return '<span class="badge badge-danger">Rejected</span>';
    }
    return '<span class="badge badge-secondary">' + status + '</span>';
}

function formatTimestamp(timestamp) {
    if (!timestamp) {
        return 'N/A';
    }
    const date = new Date(timestamp);
    return date.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    });
}

function showError(message) {
    // TODO: Implement proper error notification
    console.error(message);
    alert(message);
}

function showSuccess(message) {
    // TODO: Implement proper success notification
    console.log(message);
    // Could use Bootstrap toast or similar
}

/**
 * Load TSN Filter Activity Chart (Phase 8.7)
 */
async function loadTSNFilterActivityChart() {
    try {
        // Fetch TSN filter activity data for last 24 hours
        const response = await fetch('/api/signal-gen/tsn-activity?hours=24');
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const data = await response.json();
        
        // Process data into hourly buckets
        const chartData = processTSNChartData(data);
        
        // Create or update chart
        createTSNFilterActivityChart(chartData);
    } catch (error) {
        console.error('Error loading TSN filter activity chart:', error);
        // Show error message or empty chart
        if (tsnFilterActivityChart) {
            tsnFilterActivityChart.destroy();
            tsnFilterActivityChart = null;
        }
    }
}

/**
 * Process TSN chart data into hourly buckets
 */
function processTSNChartData(data) {
    // Generate hourly buckets for last 24 hours
    const now = new Date();
    const buckets = [];
    
    for (let i = 23; i >= 0; i--) {
        const hour = new Date(now);
        hour.setHours(hour.getHours() - i);
        hour.setMinutes(0);
        hour.setSeconds(0);
        hour.setMilliseconds(0);
        
        const nextHour = new Date(hour);
        nextHour.setHours(nextHour.getHours() + 1);
        
        buckets.push({
            hour: hour,
            label: hour.toLocaleString('en-US', { 
                month: 'short', 
                day: 'numeric', 
                hour: '2-digit',
                hour12: false 
            }),
            signalsGenerated: 0,
            signalsBlocked: 0,
            signalsFilled: 0,
            blockedByFilter: {} // Breakdown by filter type
        });
    }
    
    // Process signals data
    if (data.signals) {
        data.signals.forEach(signal => {
            const signalTime = new Date(signal.timestamp);
            const bucketIndex = buckets.findIndex(b => 
                signalTime >= b.hour && signalTime < new Date(b.hour.getTime() + 60 * 60 * 1000)
            );
            
            if (bucketIndex >= 0) {
                const bucket = buckets[bucketIndex];
                
                // Count signals generated
                bucket.signalsGenerated++;
                
                // Count signals filled
                if (signal.status === 'FILLED' || signal.status === 'EXECUTED') {
                    bucket.signalsFilled++;
                }
                
                // Count signals blocked by TSN
                if (signal.status === 'BLOCKED_BY_TSN' || signal.tsn_filter) {
                    bucket.signalsBlocked++;
                    
                    // Track which filter blocked it
                    const filterName = signal.tsn_filter || 'UNKNOWN';
                    bucket.blockedByFilter[filterName] = (bucket.blockedByFilter[filterName] || 0) + 1;
                }
            }
        });
    }
    
    // Process TSN filter results if available
    if (data.tsnFilterResults) {
        data.tsnFilterResults.forEach(result => {
            const resultTime = new Date(result.timestamp);
            const bucketIndex = buckets.findIndex(b => 
                resultTime >= b.hour && resultTime < new Date(b.hour.getTime() + 60 * 60 * 1000)
            );
            
            if (bucketIndex >= 0 && result.blocked) {
                const bucket = buckets[bucketIndex];
                bucket.signalsBlocked++;
                
                const filterName = result.filter_name || 'UNKNOWN';
                bucket.blockedByFilter[filterName] = (bucket.blockedByFilter[filterName] || 0) + 1;
            }
        });
    }
    
    return buckets;
}

/**
 * Create TSN Filter Activity Chart
 */
function createTSNFilterActivityChart(chartData) {
    const ctx = document.getElementById('tsnFilterActivityChart');
    if (!ctx) {
        console.error('TSN Filter Activity Chart canvas not found');
        return;
    }
    
    // Destroy existing chart if it exists
    if (tsnFilterActivityChart) {
        tsnFilterActivityChart.destroy();
    }
    
    // Prepare chart data
    const labels = chartData.map(b => b.label);
    const signalsGeneratedData = chartData.map(b => b.signalsGenerated);
    const signalsBlockedData = chartData.map(b => b.signalsBlocked);
    const signalsFilledData = chartData.map(b => b.signalsFilled);
    
    // Create stacked bar chart
    tsnFilterActivityChart = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [
                {
                    label: 'Signals Generated',
                    data: signalsGeneratedData,
                    backgroundColor: 'rgba(78, 115, 223, 0.8)', // Blue
                    borderColor: 'rgba(78, 115, 223, 1)',
                    borderWidth: 1
                },
                {
                    label: 'Signals Blocked by TSN',
                    data: signalsBlockedData,
                    backgroundColor: 'rgba(220, 53, 69, 0.8)', // Red
                    borderColor: 'rgba(220, 53, 69, 1)',
                    borderWidth: 1
                },
                {
                    label: 'Signals Filled',
                    data: signalsFilledData,
                    backgroundColor: 'rgba(40, 167, 69, 0.8)', // Green
                    borderColor: 'rgba(40, 167, 69, 1)',
                    borderWidth: 1
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                x: {
                    stacked: true,
                    grid: {
                        display: false
                    },
                    ticks: {
                        maxRotation: 45,
                        minRotation: 45
                    }
                },
                y: {
                    stacked: true,
                    beginAtZero: true,
                    ticks: {
                        stepSize: 1,
                        precision: 0
                    },
                    title: {
                        display: true,
                        text: 'Count of Signals'
                    },
                    grid: {
                        color: 'rgba(234, 236, 244, 1)',
                        drawBorder: false
                    }
                }
            },
            plugins: {
                legend: {
                    display: true,
                    position: 'top',
                    onClick: function(e, legendItem) {
                        // Toggle dataset visibility
                        const index = legendItem.datasetIndex;
                        const chart = this.chart;
                        const meta = chart.getDatasetMeta(index);
                        
                        meta.hidden = meta.hidden === null ? !chart.data.datasets[index].hidden : null;
                        chart.update();
                    }
                },
                tooltip: {
                    mode: 'index',
                    intersect: false,
                    callbacks: {
                        afterLabel: function(context) {
                            // Show breakdown by filter type for blocked signals
                            if (context.datasetIndex === 1 && context.parsed.y > 0) {
                                const bucketIndex = context.dataIndex;
                                const bucket = chartData[bucketIndex];
                                const filterBreakdown = bucket.blockedByFilter;
                                
                                if (Object.keys(filterBreakdown).length > 0) {
                                    const breakdownLines = Object.entries(filterBreakdown)
                                        .map(([filter, count]) => `  ${filter}: ${count}`)
                                        .join('\n');
                                    return `\nBreakdown by filter:\n${breakdownLines}`;
                                }
                            }
                            return '';
                        }
                    }
                }
            },
            interaction: {
                mode: 'index',
                intersect: false
            }
        }
    });
}

/**
 * Refresh TSN Chart
 */
function refreshTSNChart() {
    loadTSNFilterActivityChart();
}

/**
 * Load Signal Quality Metrics Chart (Phase 8.8)
 */
async function loadSignalQualityChart() {
    try {
        // Fetch signals data for confidence distribution
        const response = await fetch('/api/signal-gen/signals/recent?limit=1000');
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const signals = await response.json();
        
        // Process data into confidence buckets
        const chartData = processQualityChartData(signals);
        
        // Create or update chart
        createSignalQualityChart(chartData);
    } catch (error) {
        console.error('Error loading signal quality chart:', error);
        // Show error message or empty chart
        if (signalQualityChart) {
            signalQualityChart.destroy();
            signalQualityChart = null;
        }
    }
}

/**
 * Process signal data into confidence score buckets
 */
function processQualityChartData(signals) {
    // Define confidence buckets
    const buckets = [
        { label: '0-20', min: 0, max: 20, color: 'rgba(220, 53, 69, 0.8)' }, // Red
        { label: '21-40', min: 21, max: 40, color: 'rgba(255, 193, 7, 0.8)' }, // Orange/Yellow
        { label: '41-60', min: 41, max: 60, color: 'rgba(255, 235, 59, 0.8)' }, // Yellow
        { label: '61-80', min: 61, max: 80, color: 'rgba(40, 167, 69, 0.6)' }, // Light Green
        { label: '81-100', min: 81, max: 100, color: 'rgba(40, 167, 69, 0.8)' } // Green
    ];
    
    // Initialize counts
    buckets.forEach(bucket => {
        bucket.count = 0;
    });
    
    // Calculate average confidence
    let totalConfidence = 0;
    let validSignals = 0;
    
    // Count signals in each bucket
    signals.forEach(signal => {
        const confidence = signal.confidence || 0;
        
        if (confidence >= 0 && confidence <= 100) {
            validSignals++;
            totalConfidence += confidence;
            
            // Find the bucket for this confidence score
            const bucket = buckets.find(b => confidence >= b.min && confidence <= b.max);
            if (bucket) {
                bucket.count++;
            }
        }
    });
    
    const avgConfidence = validSignals > 0 ? totalConfidence / validSignals : 0;
    
    return {
        buckets: buckets,
        avgConfidence: avgConfidence,
        totalSignals: validSignals
    };
}

/**
 * Create Signal Quality Metrics Chart
 */
function createSignalQualityChart(chartData) {
    const ctx = document.getElementById('signalQualityChart');
    if (!ctx) {
        console.error('Signal Quality Chart canvas not found');
        return;
    }
    
    // Destroy existing chart if it exists
    if (signalQualityChart) {
        signalQualityChart.destroy();
    }
    
    // Update average confidence display
    $('#avg-confidence-display strong').text(chartData.avgConfidence.toFixed(1) + '%');
    
    // Prepare chart data
    const labels = chartData.buckets.map(b => b.label);
    const counts = chartData.buckets.map(b => b.count);
    const colors = chartData.buckets.map(b => b.color);
    
    // Create bar chart with color gradient
    signalQualityChart = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [
                {
                    label: 'Signal Count',
                    data: counts,
                    backgroundColor: colors,
                    borderColor: colors.map(c => c.replace('0.8', '1').replace('0.6', '1')),
                    borderWidth: 1
                },
                {
                    label: 'Average Confidence',
                    data: Array(labels.length).fill(chartData.avgConfidence),
                    type: 'line',
                    borderColor: 'rgba(78, 115, 223, 1)', // Blue line
                    backgroundColor: 'rgba(78, 115, 223, 0.1)',
                    borderWidth: 2,
                    borderDash: [5, 5],
                    pointRadius: 0,
                    pointHoverRadius: 5,
                    fill: false,
                    yAxisID: 'y'
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                x: {
                    title: {
                        display: true,
                        text: 'Confidence Score Range'
                    },
                    grid: {
                        display: false
                    }
                },
                y: {
                    beginAtZero: true,
                    ticks: {
                        stepSize: 1,
                        precision: 0
                    },
                    title: {
                        display: true,
                        text: 'Count of Signals'
                    },
                    grid: {
                        color: 'rgba(234, 236, 244, 1)',
                        drawBorder: false
                    }
                }
            },
            plugins: {
                legend: {
                    display: true,
                    position: 'top',
                    onClick: function(e, legendItem) {
                        // Toggle dataset visibility
                        const index = legendItem.datasetIndex;
                        const chart = this.chart;
                        const meta = chart.getDatasetMeta(index);
                        
                        meta.hidden = meta.hidden === null ? !chart.data.datasets[index].hidden : null;
                        chart.update();
                    }
                },
                tooltip: {
                    mode: 'index',
                    intersect: false,
                    callbacks: {
                        label: function(context) {
                            if (context.datasetIndex === 0) {
                                // Bar chart tooltip
                                const label = context.dataset.label || '';
                                const value = context.parsed.y;
                                const percentage = chartData.totalSignals > 0 
                                    ? ((value / chartData.totalSignals) * 100).toFixed(1)
                                    : 0;
                                return `${label}: ${value} (${percentage}%)`;
                            } else {
                                // Line chart tooltip (average)
                                return `Average Confidence: ${context.parsed.y.toFixed(1)}%`;
                            }
                        },
                        afterLabel: function(context) {
                            if (context.datasetIndex === 0) {
                                const bucketIndex = context.dataIndex;
                                const bucket = chartData.buckets[bucketIndex];
                                return `Range: ${bucket.min}-${bucket.max}`;
                            }
                            return '';
                        }
                    }
                }
            },
            interaction: {
                mode: 'index',
                intersect: false
            }
        }
    });
}

/**
 * Refresh Quality Chart
 */
function refreshQualityChart() {
    loadSignalQualityChart();
}

/**
 * Load Deployment Performance Dropdown (Phase 8.9)
 */
async function loadDeploymentPerformanceDropdown() {
    try {
        const response = await fetch('/api/signal-gen/deployments?filter=all');
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const deployments = await response.json();
        
        const select = $('#deployment-performance-select');
        // Keep "Select Deployment..." option, remove old options
        select.find('option:not(:first)').remove();
        
        if (deployments.length > 0) {
            deployments.forEach(deployment => {
                const deploymentName = deployment.name || `Deployment ${deployment.id}`;
                const label = `${deploymentName} - ${deployment.symbol || 'N/A'} (${deployment.strategy_name || 'N/A'})`;
                select.append(`<option value="${deployment.id}">${label}</option>`);
            });
        }
    } catch (error) {
        console.error('Error loading deployment performance dropdown:', error);
    }
}

/**
 * Load Deployment Performance Data (Phase 8.9)
 */
async function loadDeploymentPerformance() {
    const deploymentId = $('#deployment-performance-select').val();
    
    if (!deploymentId) {
        $('#deployment-performance-content').html(`
            <div class="text-center text-muted py-5">
                <i class="fas fa-chart-line fa-3x mb-3"></i>
                <p>Select a deployment to view performance metrics</p>
            </div>
        `);
        return;
    }
    
    selectedDeploymentId = deploymentId;
    
    try {
        // Fetch deployment performance data
        const response = await fetch(`/api/signal-gen/deployment/${deploymentId}/performance`);
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const data = await response.json();
        
        // Render performance metrics
        renderDeploymentPerformance(data);
    } catch (error) {
        console.error('Error loading deployment performance:', error);
        $('#deployment-performance-content').html(`
            <div class="alert alert-danger">
                <i class="fas fa-exclamation-triangle"></i> Error loading performance data. Please try again.
            </div>
        `);
    }
}

/**
 * Render Deployment Performance Metrics (Phase 8.9)
 */
function renderDeploymentPerformance(data) {
    const content = $('#deployment-performance-content');
    
    // Calculate anomaly indicators
    const anomalies = detectAnomalies(data);
    
    let html = `
        <div class="row mb-4">
            <!-- Metrics Cards -->
            <div class="col-md-6 mb-4">
                <h5 class="mb-3"><i class="fas fa-signal"></i> Signal Metrics</h5>
                <div class="row">
                    <div class="col-6 mb-3">
                        <div class="card border-left-primary h-100">
                            <div class="card-body">
                                <div class="text-xs font-weight-bold text-primary text-uppercase mb-1">Signals (24h)</div>
                                <div class="h5 mb-0 font-weight-bold text-gray-800">${data.signals24h || 0}</div>
                                ${anomalies.signals24h ? '<span class="badge badge-warning">Anomaly</span>' : ''}
                            </div>
                        </div>
                    </div>
                    <div class="col-6 mb-3">
                        <div class="card border-left-info h-100">
                            <div class="card-body">
                                <div class="text-xs font-weight-bold text-info text-uppercase mb-1">Signals (7d)</div>
                                <div class="h5 mb-0 font-weight-bold text-gray-800">${data.signals7d || 0}</div>
                            </div>
                        </div>
                    </div>
                    <div class="col-6 mb-3">
                        <div class="card border-left-success h-100">
                            <div class="card-body">
                                <div class="text-xs font-weight-bold text-success text-uppercase mb-1">Signals (30d)</div>
                                <div class="h5 mb-0 font-weight-bold text-gray-800">${data.signals30d || 0}</div>
                            </div>
                        </div>
                    </div>
                    <div class="col-6 mb-3">
                        <div class="card border-left-warning h-100">
                            <div class="card-body">
                                <div class="text-xs font-weight-bold text-warning text-uppercase mb-1">Fill Rate</div>
                                <div class="h5 mb-0 font-weight-bold text-gray-800">${((data.fillRate || 0) * 100).toFixed(1)}%</div>
                                ${anomalies.fillRate ? '<span class="badge badge-danger">Low</span>' : ''}
                            </div>
                        </div>
                    </div>
                </div>
            </div>
            
            <div class="col-md-6 mb-4">
                <h5 class="mb-3"><i class="fas fa-chart-bar"></i> Quality Metrics</h5>
                <div class="row">
                    <div class="col-6 mb-3">
                        <div class="card border-left-info h-100">
                            <div class="card-body">
                                <div class="text-xs font-weight-bold text-info text-uppercase mb-1">Avg Confidence</div>
                                <div class="h5 mb-0 font-weight-bold text-gray-800">${(data.avgConfidence || 0).toFixed(1)}%</div>
                                ${anomalies.confidence ? '<span class="badge badge-warning">Low</span>' : ''}
                            </div>
                        </div>
                    </div>
                    <div class="col-6 mb-3">
                        <div class="card border-left-success h-100">
                            <div class="card-body">
                                <div class="text-xs font-weight-bold text-success text-uppercase mb-1">Win Rate</div>
                                <div class="h5 mb-0 font-weight-bold text-gray-800">${data.winRate ? (data.winRate * 100).toFixed(1) + '%' : 'N/A'}</div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
        
        <!-- TSN Blocks by Filter Type -->
        <div class="row mb-4">
            <div class="col-12">
                <h5 class="mb-3"><i class="fas fa-shield-alt"></i> TSN Filter Blocks</h5>
                <div class="table-responsive">
                    <table class="table table-sm table-bordered">
                        <thead>
                            <tr>
                                <th>Filter Type</th>
                                <th>Blocks (24h)</th>
                                <th>Blocks (7d)</th>
                                <th>Blocks (30d)</th>
                            </tr>
                        </thead>
                        <tbody id="tsn-blocks-table">
                            ${renderTSNBlocksTable(data.tsnBlocks || {})}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
        
        <!-- Position State History -->
        <div class="row mb-4">
            <div class="col-12">
                <h5 class="mb-3"><i class="fas fa-exchange-alt"></i> Position State History</h5>
                <div class="table-responsive">
                    <table class="table table-sm table-bordered">
                        <thead>
                            <tr>
                                <th>State</th>
                                <th>Duration</th>
                                <th>Last Changed</th>
                            </tr>
                        </thead>
                        <tbody id="position-history-table">
                            ${renderPositionHistory(data.positionHistory || [])}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
        
        <!-- Mini Chart: Signal Generation Over Time -->
        <div class="row">
            <div class="col-12">
                <h5 class="mb-3"><i class="fas fa-chart-area"></i> Signal Generation Over Time</h5>
                <div class="chart-area" style="position: relative; height: 300px;">
                    <canvas id="deploymentPerformanceChart"></canvas>
                </div>
            </div>
        </div>
    `;
    
    content.html(html);
    
    // Create mini chart
    if (data.signalHistory && data.signalHistory.length > 0) {
        createDeploymentPerformanceChart(data.signalHistory);
    }
}

/**
 * Render TSN Blocks Table
 */
function renderTSNBlocksTable(tsnBlocks) {
    if (!tsnBlocks || Object.keys(tsnBlocks).length === 0) {
        return '<tr><td colspan="4" class="text-center text-muted">No TSN blocks recorded</td></tr>';
    }
    
    let html = '';
    Object.entries(tsnBlocks).forEach(([filterType, counts]) => {
        html += `
            <tr>
                <td><strong>${filterType}</strong></td>
                <td>${counts.last24h || 0}</td>
                <td>${counts.last7d || 0}</td>
                <td>${counts.last30d || 0}</td>
            </tr>
        `;
    });
    
    return html;
}

/**
 * Render Position History Table
 */
function renderPositionHistory(positionHistory) {
    if (!positionHistory || positionHistory.length === 0) {
        return '<tr><td colspan="3" class="text-center text-muted">No position history available</td></tr>';
    }
    
    let html = '';
    positionHistory.forEach(entry => {
        const positionBadge = getPositionBadge(entry.state);
        html += `
            <tr>
                <td>${positionBadge}</td>
                <td>${formatDuration(entry.duration)}</td>
                <td>${formatTimestamp(entry.lastChanged)}</td>
            </tr>
        `;
    });
    
    return html;
}

/**
 * Format Duration
 */
function formatDuration(seconds) {
    if (!seconds) return 'N/A';
    
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    
    if (hours > 0) {
        return `${hours}h ${minutes}m`;
    }
    return `${minutes}m`;
}

/**
 * Detect Anomalies in Performance Data
 */
function detectAnomalies(data) {
    const anomalies = {
        signals24h: false,
        fillRate: false,
        confidence: false
    };
    
    // Anomaly: Signals 24h is 0 when 7d average suggests it should be higher
    if (data.signals24h === 0 && data.signals7d > 0) {
        const avgDaily = data.signals7d / 7;
        if (avgDaily > 1) {
            anomalies.signals24h = true;
        }
    }
    
    // Anomaly: Fill rate is very low (< 30%)
    if (data.fillRate && data.fillRate < 0.3) {
        anomalies.fillRate = true;
    }
    
    // Anomaly: Average confidence is very low (< 40%)
    if (data.avgConfidence && data.avgConfidence < 40) {
        anomalies.confidence = true;
    }
    
    return anomalies;
}

/**
 * Create Deployment Performance Mini Chart
 */
function createDeploymentPerformanceChart(signalHistory) {
    const ctx = document.getElementById('deploymentPerformanceChart');
    if (!ctx) {
        console.error('Deployment Performance Chart canvas not found');
        return;
    }
    
    // Destroy existing chart if it exists
    if (deploymentPerformanceChart) {
        deploymentPerformanceChart.destroy();
    }
    
    // Process signal history data
    const labels = signalHistory.map(item => {
        const date = new Date(item.date);
        return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    });
    const counts = signalHistory.map(item => item.count || 0);
    
    // Create line chart
    deploymentPerformanceChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: labels,
            datasets: [{
                label: 'Signals Generated',
                data: counts,
                borderColor: 'rgba(78, 115, 223, 1)',
                backgroundColor: 'rgba(78, 115, 223, 0.1)',
                borderWidth: 2,
                fill: true,
                tension: 0.4
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                x: {
                    title: {
                        display: true,
                        text: 'Date'
                    },
                    grid: {
                        display: false
                    }
                },
                y: {
                    beginAtZero: true,
                    ticks: {
                        stepSize: 1,
                        precision: 0
                    },
                    title: {
                        display: true,
                        text: 'Signal Count'
                    },
                    grid: {
                        color: 'rgba(234, 236, 244, 1)',
                        drawBorder: false
                    }
                }
            },
            plugins: {
                legend: {
                    display: true,
                    position: 'top'
                },
                tooltip: {
                    mode: 'index',
                    intersect: false
                }
            },
            interaction: {
                mode: 'index',
                intersect: false
            }
        }
    });
}

/**
 * Refresh Deployment Performance
 */
function refreshDeploymentPerformance() {
    if (selectedDeploymentId) {
        loadDeploymentPerformance();
    } else {
        const select = $('#deployment-performance-select');
        if (select.val()) {
            loadDeploymentPerformance();
        }
    }
}

