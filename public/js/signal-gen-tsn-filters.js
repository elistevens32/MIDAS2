/**
 * Signal Gen TSN Filters JavaScript
 * 
 * Handles TSN Filters page functionality:
 * - Loading and displaying TSN filter status
 * - Loading and displaying recent TSN activity
 * - Filtering by deployment
 * - Exporting TSN results to CSV
 * - Refreshing TSN filter data
 */

let currentDeploymentFilter = 'all';
let tsnFiltersData = []; // Store filters data for sorting/filtering
let tsnFiltersSortColumn = null;
let tsnFiltersSortDirection = 'asc';
let tsnFiltersFilter = { filterName: 'all', status: 'all', deployment: 'all' };

/**
 * Initialize page on load
 */
$(document).ready(function() {
    console.log('Signal Gen TSN Filters: Initializing...');
    
    // Phase 8.10: Register with real-time updates system
    if (window.signalGenRealTime) {
        // Register update callback
        window.signalGenRealTime.registerUpdateCallback(loadTSNFiltersData);
        
        // Initial load
        loadTSNFiltersData();
        loadDeploymentList();
    } else {
        // Fallback to interval-based updates
        console.warn('⚠️ Signal Gen Real-Time system not available, using fallback intervals');
        loadTSNFiltersData();
        loadDeploymentList();
        setInterval(loadTSNFiltersData, 30000);
    }
});

/**
 * Load all TSN filters data
 */
async function loadTSNFiltersData() {
    try {
        await Promise.all([
            loadOverviewCards(),
            loadTSNFiltersTable(),
            loadRecentActivity()
        ]);
    } catch (error) {
        console.error('Error loading TSN filters data:', error);
        showError('Failed to load TSN filter data. Please refresh the page.');
    }
}

/**
 * Load overview cards data
 */
async function loadOverviewCards() {
    try {
        const response = await fetch('/api/signal-gen/tsn-filters/overview');
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const data = await response.json();
        
        // Update cards
        $('#total-blocks-today').text(data.totalBlocksToday || 0);
        $('#active-filters-count').text(data.activeFilters || 0);
        $('#currently-blocking-count').text(data.currentlyBlocking || 0);
        $('#paused-deployments-count').text(data.pausedDeployments || 0);
    } catch (error) {
        console.error('Error loading overview cards:', error);
        $('#total-blocks-today').html('<span class="text-danger">Error</span>');
        $('#active-filters-count').html('<span class="text-danger">Error</span>');
        $('#currently-blocking-count').html('<span class="text-danger">Error</span>');
        $('#paused-deployments-count').html('<span class="text-danger">Error</span>');
    }
}

/**
 * Load TSN filters table
 */
async function loadTSNFiltersTable() {
    try {
        const url = currentDeploymentFilter === 'all' 
            ? '/api/signal-gen/tsn-filters'
            : `/api/signal-gen/tsn-filters?deploymentId=${currentDeploymentFilter}`;
        
        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const filters = await response.json();
        
        const tbody = $('#tsn-filters-tbody');
        tbody.empty();
        
        if (filters.length === 0) {
            tbody.append(`
                <tr>
                    <td colspan="9" class="text-center text-muted">
                        <i class="fas fa-inbox fa-2x mb-2"></i>
                        <p>No TSN filter data found</p>
                    </td>
                </tr>
            `);
            return;
        }
        
        // Store filters data for sorting/filtering
        tsnFiltersData = filters;
        
        // Apply filters
        let filteredFilters = applyTSNFilters(filters);
        
        // Apply sorting
        if (tsnFiltersSortColumn) {
            filteredFilters = sortTSNFiltersData(filteredFilters, tsnFiltersSortColumn, tsnFiltersSortDirection);
        }
        
        filteredFilters.forEach(filter => {
            const statusBadge = getFilterStatusBadge(filter.status, filter.blocked);
            const actionBadge = getActionBadge(filter.action);
            
            // Color coding for filter status
            let rowClass = '';
            if (filter.blocked) {
                rowClass = 'table-danger'; // Red for blocking
            } else if (filter.status === 'active') {
                rowClass = 'table-success'; // Green for active
            } else if (filter.status === 'warning') {
                rowClass = 'table-warning'; // Yellow for warning
            }
            
            const row = `
                <tr class="${getFilterRowClass(filter.status, filter.blocked)}">
                    <td><strong>${filter.filterName || 'N/A'}</strong></td>
                    <td>${filter.deploymentName || filter.deploymentId || 'N/A'}</td>
                    <td>${statusBadge}</td>
                    <td>${formatValue(filter.currentValue, filter.filterName)}</td>
                    <td>${formatValue(filter.threshold, filter.filterName)}</td>
                    <td>${filter.blocksToday || 0}</td>
                    <td>${formatTimestamp(filter.lastBlocked)}</td>
                    <td>${actionBadge}</td>
                    <td>
                        <button class="btn btn-sm btn-outline-info" onclick="viewFilterDetails('${filter.filterName}', ${filter.deploymentId})" title="View Details">
                            <i class="fas fa-info-circle"></i>
                        </button>
                        ${filter.blocked ? 
                            `<button class="btn btn-sm btn-outline-warning" onclick="resetFilter('${filter.filterName}', ${filter.deploymentId})" title="Reset Filter">
                                <i class="fas fa-redo"></i>
                            </button>` : ''
                        }
                    </td>
                </tr>
            `;
            tbody.append(row);
        });
    } catch (error) {
        console.error('Error loading TSN filters table:', error);
        $('#tsn-filters-tbody').html(`
            <tr>
                <td colspan="9" class="text-center text-danger">
                    <i class="fas fa-exclamation-triangle"></i> Error loading TSN filter data
                </td>
            </tr>
        `);
    }
}

/**
 * Load recent TSN activity
 */
async function loadRecentActivity() {
    try {
        const url = currentDeploymentFilter === 'all'
            ? '/api/signal-gen/tsn-activity?limit=50'
            : `/api/signal-gen/tsn-activity?deploymentId=${currentDeploymentFilter}&limit=50`;
        
        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const activity = await response.json();
        
        const tbody = $('#tsn-activity-tbody');
        tbody.empty();
        
        if (activity.length === 0) {
            tbody.append(`
                <tr>
                    <td colspan="8" class="text-center text-muted">
                        <i class="fas fa-inbox fa-2x mb-2"></i>
                        <p>No TSN activity found</p>
                    </td>
                </tr>
            `);
            return;
        }
        
        activity.forEach(activityItem => {
            const statusBadge = activityItem.blocked 
                ? '<span class="badge badge-danger">Blocked</span>'
                : '<span class="badge badge-success">Passed</span>';
            const actionBadge = getActionBadge(activityItem.action);
            
            const row = `
                <tr>
                    <td>${formatTimestamp(activityItem.timestamp)}</td>
                    <td><strong>${activityItem.filterName || 'N/A'}</strong></td>
                    <td>${activityItem.deploymentName || activityItem.deploymentId || 'N/A'}</td>
                    <td>${statusBadge}</td>
                    <td>${formatValue(activityItem.currentValue, activityItem.filterName)}</td>
                    <td>${formatValue(activityItem.threshold, activityItem.filterName)}</td>
                    <td>${actionBadge}</td>
                    <td><small>${activityItem.reason || 'N/A'}</small></td>
                </tr>
            `;
            tbody.append(row);
        });
    } catch (error) {
        console.error('Error loading recent activity:', error);
        $('#tsn-activity-tbody').html(`
            <tr>
                <td colspan="8" class="text-center text-danger">
                    <i class="fas fa-exclamation-triangle"></i> Error loading TSN activity
                </td>
            </tr>
        `);
    }
}

/**
 * Load deployment list for filter dropdown
 */
async function loadDeploymentList() {
    try {
        const response = await fetch('/api/signal-gen/deployments?filter=all');
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const deployments = await response.json();
        
        const dropdown = $('#deployment-filter-dropdown');
        // Keep "All Deployments" option, remove old deployment items
        dropdown.find('.dropdown-divider').nextAll().remove();
        
        if (deployments.length > 0) {
            deployments.forEach(deployment => {
                const item = `
                    <a class="dropdown-item" href="#" onclick="setDeploymentFilter(${deployment.id}); return false;">
                        ${deployment.strategy_name || 'Strategy'} - ${deployment.symbol || 'N/A'} (${deployment.id})
                    </a>
                `;
                dropdown.append(item);
            });
        }
    } catch (error) {
        console.error('Error loading deployment list:', error);
    }
}

/**
 * Set deployment filter and reload data
 */
function setDeploymentFilter(deploymentId) {
    currentDeploymentFilter = deploymentId;
    tsnFiltersFilter.deployment = deploymentId;
    updateTSNFilterBadge();
    loadTSNFiltersData();
}

/**
 * Refresh TSN filters data
 */
function refreshTSNFilters() {
    console.log('Refreshing TSN filters...');
    
    // Use real-time system if available
    if (window.signalGenRealTime) {
        window.signalGenRealTime.refresh();
    } else {
        // Fallback to direct calls
        loadTSNFiltersData();
    }
    
    // Show visual feedback
    const refreshBtn = $('button[onclick="refreshTSNFilters()"]');
    refreshBtn.find('i').addClass('fa-spin');
    setTimeout(() => {
        refreshBtn.find('i').removeClass('fa-spin');
    }, 1000);
}

/**
 * Export TSN results to CSV (Phase 8.10.1)
 */
async function exportTSNResults() {
    try {
        // Get filtered filters
        let filters = applyTSNFilters(tsnFiltersData);
        
        // Apply sorting if active
        if (tsnFiltersSortColumn) {
            filters = sortTSNFiltersData(filters, tsnFiltersSortColumn, tsnFiltersSortDirection);
        }
        
        if (filters.length === 0) {
            alert('No TSN filter data to export');
            return;
        }
        
        // Create CSV header
        const headers = ['Filter Name', 'Deployment', 'Status', 'Current Value', 'Threshold', 'Blocks Today', 'Last Blocked', 'Action Taken'];
        const csvRows = [headers.join(',')];
        
        // Add data rows
        filters.forEach(filter => {
            const filterName = filter.filterName || filter.filter_name || '';
            const deploymentName = filter.deploymentName || filter.deployment_name || filter.deploymentId || filter.deployment_id || '';
            const status = filter.blocked ? 'Blocking' : (filter.status || 'Inactive');
            const row = [
                filterName,
                deploymentName,
                status,
                formatValue(filter.currentValue || filter.current_value, filterName),
                formatValue(filter.threshold, filterName),
                filter.blocksToday || filter.blocks_today || 0,
                formatTimestamp(filter.lastBlocked || filter.last_blocked),
                filter.action || 'N/A'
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
        a.download = `tsn_filters_export_${new Date().toISOString().split('T')[0]}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
    } catch (error) {
        console.error('Error exporting TSN results to CSV:', error);
        alert('Error exporting TSN results to CSV');
    }
}

/**
 * View filter details
 */
function viewFilterDetails(filterName, deploymentId) {
    // TODO: Implement filter details modal
    console.log('View filter details:', filterName, deploymentId);
    alert(`Filter details for ${filterName} (Deployment ${deploymentId}) coming soon`);
}

/**
 * Reset filter
 */
async function resetFilter(filterName, deploymentId) {
    if (!confirm(`Are you sure you want to reset the ${filterName} filter for deployment ${deploymentId}?`)) {
        return;
    }
    
    try {
        const response = await fetch(`/api/signal-gen/tsn-filters/${filterName}/reset`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ deploymentId })
        });
        
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        
        await loadTSNFiltersData();
        showSuccess('Filter reset successfully');
    } catch (error) {
        console.error('Error resetting filter:', error);
        showError('Failed to reset filter');
    }
}

/**
 * Helper functions
 */
function getFilterStatusBadge(status, blocked) {
    if (blocked) {
        return '<span class="badge badge-danger">Blocking</span>';
    }
    if (status === 'active') {
        return '<span class="badge badge-success">Active</span>';
    }
    if (status === 'inactive') {
        return '<span class="badge badge-secondary">Inactive</span>';
    }
    return '<span class="badge badge-warning">Unknown</span>';
}

function getFilterRowClass(status, blocked) {
    if (blocked) {
        return 'table-danger';
    }
    if (status === 'active') {
        return 'table-success';
    }
    return '';
}

function getActionBadge(action) {
    if (!action) {
        return '<span class="badge badge-secondary">None</span>';
    }
    
    const actionMap = {
        'BLOCKED': '<span class="badge badge-danger">BLOCKED</span>',
        'PAUSED': '<span class="badge badge-warning">PAUSED</span>',
        'HALVE_SIZE': '<span class="badge badge-info">HALVE_SIZE</span>',
        'PASSED': '<span class="badge badge-success">PASSED</span>'
    };
    
    return actionMap[action] || `<span class="badge badge-secondary">${action}</span>`;
}

function formatValue(value, filterName) {
    if (value === null || value === undefined) {
        return 'N/A';
    }
    
    // Format based on filter type
    if (filterName === 'ADX' || filterName === 'VIX') {
        return value.toFixed(2);
    }
    if (filterName === 'ATR') {
        return value.toFixed(4);
    }
    if (filterName === 'Gap') {
        return value.toFixed(2) + '%';
    }
    if (filterName === 'Consecutive Loss') {
        return value.toString();
    }
    
    return value.toString();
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
        minute: '2-digit',
        second: '2-digit'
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
 * Apply TSN filters (Phase 8.10.1)
 */
function applyTSNFilters(filters) {
    let filtered = [...filters];
    
    // Filter by filter name
    if (tsnFiltersFilter.filterName !== 'all') {
        filtered = filtered.filter(f => {
            const filterName = ((f.filterName || f.filter_name) || '').toUpperCase();
            return filterName === tsnFiltersFilter.filterName.toUpperCase();
        });
    }
    
    // Filter by status
    if (tsnFiltersFilter.status !== 'all') {
        filtered = filtered.filter(f => {
            if (tsnFiltersFilter.status === 'blocking') {
                return f.blocked === true;
            } else if (tsnFiltersFilter.status === 'active') {
                return f.status === 'active' && !f.blocked;
            } else if (tsnFiltersFilter.status === 'inactive') {
                return f.status === 'inactive' || (!f.status && !f.blocked);
            }
            return true;
        });
    }
    
    // Filter by deployment (already handled by currentDeploymentFilter)
    if (currentDeploymentFilter !== 'all') {
        filtered = filtered.filter(f => 
            (f.deploymentId || f.deployment_id) == currentDeploymentFilter
        );
    }
    
    return filtered;
}

/**
 * Set TSN filter
 */
function setTSNFilter(filterType, value) {
    tsnFiltersFilter[filterType] = value;
    
    // Update filter badge
    updateTSNFilterBadge();
    
    // Reload table
    loadTSNFiltersTable();
}

/**
 * Update TSN filter badge
 */
function updateTSNFilterBadge() {
    const filters = [];
    if (tsnFiltersFilter.filterName !== 'all') filters.push(`Filter: ${tsnFiltersFilter.filterName}`);
    if (tsnFiltersFilter.status !== 'all') filters.push(`Status: ${tsnFiltersFilter.status}`);
    if (currentDeploymentFilter !== 'all') filters.push(`Deployment: ${currentDeploymentFilter}`);
    
    const badgeText = filters.length > 0 ? filters.join(', ') : 'All Deployments';
    $('#deployment-filter-badge').text(badgeText);
}

/**
 * Sort TSN filters table (Phase 8.10.1)
 */
function sortTSNFiltersTable(column) {
    // Toggle sort direction if clicking same column
    if (tsnFiltersSortColumn === column) {
        tsnFiltersSortDirection = tsnFiltersSortDirection === 'asc' ? 'desc' : 'asc';
    } else {
        tsnFiltersSortColumn = column;
        tsnFiltersSortDirection = 'asc';
    }
    
    // Update sort icons
    $('.fa-sort').removeClass('fa-sort-up fa-sort-down').addClass('fa-sort');
    const sortIcon = $(`#sort-tsn-${column}`);
    if (tsnFiltersSortDirection === 'asc') {
        sortIcon.removeClass('fa-sort fa-sort-down').addClass('fa-sort-up');
    } else {
        sortIcon.removeClass('fa-sort fa-sort-up').addClass('fa-sort-down');
    }
    
    // Reload table to apply sorting
    loadTSNFiltersTable();
}

/**
 * Sort TSN filters data
 */
function sortTSNFiltersData(filters, column, direction) {
    const sorted = [...filters];
    
    sorted.sort((a, b) => {
        let aVal, bVal;
        
        switch (column) {
            case 'filterName':
                aVal = ((a.filterName || a.filter_name) || '').toLowerCase();
                bVal = ((b.filterName || b.filter_name) || '').toLowerCase();
                break;
            case 'deployment':
                aVal = ((a.deploymentName || a.deployment_name || a.deploymentId || a.deployment_id) || '').toLowerCase();
                bVal = ((b.deploymentName || b.deployment_name || b.deploymentId || b.deployment_id) || '').toLowerCase();
                break;
            case 'status':
                aVal = a.blocked ? 'blocking' : (a.status || 'inactive');
                bVal = b.blocked ? 'blocking' : (b.status || 'inactive');
                break;
            case 'currentValue':
                aVal = parseFloat(a.currentValue || a.current_value) || 0;
                bVal = parseFloat(b.currentValue || b.current_value) || 0;
                break;
            case 'threshold':
                aVal = parseFloat(a.threshold) || 0;
                bVal = parseFloat(b.threshold) || 0;
                break;
            case 'blocksToday':
                aVal = a.blocksToday || a.blocks_today || 0;
                bVal = b.blocksToday || b.blocks_today || 0;
                break;
            case 'lastBlocked':
                aVal = (a.lastBlocked || a.last_blocked) ? new Date(a.lastBlocked || a.last_blocked).getTime() : 0;
                bVal = (b.lastBlocked || b.last_blocked) ? new Date(b.lastBlocked || b.last_blocked).getTime() : 0;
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
 * Apply TSN filters (Phase 8.10.1)
 */
function applyTSNFilters(filters) {
    let filtered = [...filters];
    
    // Filter by filter name
    if (tsnFiltersFilter.filterName !== 'all') {
        filtered = filtered.filter(f => {
            const filterName = (f.filterName || f.filter_name || '').toUpperCase();
            return filterName === tsnFiltersFilter.filterName.toUpperCase();
        });
    }
    
    // Filter by status
    if (tsnFiltersFilter.status !== 'all') {
        filtered = filtered.filter(f => {
            if (tsnFiltersFilter.status === 'blocking') {
                return f.blocked === true;
            } else if (tsnFiltersFilter.status === 'active') {
                return f.status === 'active' && !f.blocked;
            } else if (tsnFiltersFilter.status === 'inactive') {
                return f.status === 'inactive' || (!f.status && !f.blocked);
            }
            return true;
        });
    }
    
    // Filter by deployment (already handled by currentDeploymentFilter)
    if (currentDeploymentFilter !== 'all') {
        filtered = filtered.filter(f => 
            (f.deploymentId || f.deployment_id) == currentDeploymentFilter
        );
    }
    
    return filtered;
}

/**
 * Set TSN filter
 */
function setTSNFilter(filterType, value) {
    tsnFiltersFilter[filterType] = value;
    
    // Update filter badge
    updateTSNFilterBadge();
    
    // Reload table
    loadTSNFiltersTable();
}

/**
 * Update TSN filter badge
 */
function updateTSNFilterBadge() {
    const filters = [];
    if (tsnFiltersFilter.filterName !== 'all') filters.push(`Filter: ${tsnFiltersFilter.filterName}`);
    if (tsnFiltersFilter.status !== 'all') filters.push(`Status: ${tsnFiltersFilter.status}`);
    if (currentDeploymentFilter !== 'all') filters.push(`Deployment: ${currentDeploymentFilter}`);
    
    const badgeText = filters.length > 0 ? filters.join(', ') : 'All Deployments';
    $('#deployment-filter-badge').text(badgeText);
}

/**
 * Sort TSN filters table (Phase 8.10.1)
 */
function sortTSNFiltersTable(column) {
    // Toggle sort direction if clicking same column
    if (tsnFiltersSortColumn === column) {
        tsnFiltersSortDirection = tsnFiltersSortDirection === 'asc' ? 'desc' : 'asc';
    } else {
        tsnFiltersSortColumn = column;
        tsnFiltersSortDirection = 'asc';
    }
    
    // Update sort icons
    $('.fa-sort').removeClass('fa-sort-up fa-sort-down').addClass('fa-sort');
    const sortIcon = $(`#sort-tsn-${column}`);
    if (tsnFiltersSortDirection === 'asc') {
        sortIcon.removeClass('fa-sort fa-sort-down').addClass('fa-sort-up');
    } else {
        sortIcon.removeClass('fa-sort fa-sort-up').addClass('fa-sort-down');
    }
    
    // Reload table to apply sorting
    loadTSNFiltersTable();
}

/**
 * Sort TSN filters data
 */
function sortTSNFiltersData(filters, column, direction) {
    const sorted = [...filters];
    
    sorted.sort((a, b) => {
        let aVal, bVal;
        
        switch (column) {
            case 'filterName':
                aVal = ((a.filterName || a.filter_name) || '').toLowerCase();
                bVal = ((b.filterName || b.filter_name) || '').toLowerCase();
                break;
            case 'deployment':
                aVal = ((a.deploymentName || a.deployment_name || a.deploymentId || a.deployment_id) || '').toLowerCase();
                bVal = ((b.deploymentName || b.deployment_name || b.deploymentId || b.deployment_id) || '').toLowerCase();
                break;
            case 'status':
                aVal = a.blocked ? 'blocking' : (a.status || 'inactive');
                bVal = b.blocked ? 'blocking' : (b.status || 'inactive');
                break;
            case 'currentValue':
                aVal = parseFloat(a.currentValue || a.current_value) || 0;
                bVal = parseFloat(b.currentValue || b.current_value) || 0;
                break;
            case 'threshold':
                aVal = parseFloat(a.threshold) || 0;
                bVal = parseFloat(b.threshold) || 0;
                break;
            case 'blocksToday':
                aVal = a.blocksToday || a.blocks_today || 0;
                bVal = b.blocksToday || b.blocks_today || 0;
                break;
            case 'lastBlocked':
                aVal = (a.lastBlocked || a.last_blocked) ? new Date(a.lastBlocked || a.last_blocked).getTime() : 0;
                bVal = (b.lastBlocked || b.last_blocked) ? new Date(b.lastBlocked || b.last_blocked).getTime() : 0;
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

