/**
 * MIDAS Jobs Monitor Dashboard JavaScript
 * 
 * This module handles all the interactive functionality for the Jobs Monitor page,
 * including dashboard data management, queue operations, and UI updates.
 */

// Ensure all fetch calls include credentials and identify as AJAX
(function patchFetchForAuth() {
    if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
        return;
    }

    const originalFetch = window.fetch.bind(window);

    window.fetch = function(resource, init = {}) {
        const options = { ...init };
        options.credentials = options.credentials || 'same-origin';

        let headers;
        if (options.headers instanceof Headers) {
            headers = new Headers(options.headers);
        } else {
            headers = new Headers(options.headers || {});
        }

        if (!headers.has('X-Requested-With')) {
            headers.set('X-Requested-With', 'XMLHttpRequest');
        }

        options.headers = headers;

        return originalFetch(resource, options);
    };
})();

// Dashboard data
let dashboardData = {
    overview: null,
    queueStatus: null,
    scheduledJobs: [],
    flows: [],
    errors: null
};

// Flow monitoring state
let flowMonitoringState = {
    activeConnections: new Map(), // Map<flowId, connectionInfo>
    realtimeUpdates: true,
    lastUpdate: null,
    currentView: 'grid', // 'grid', 'tree', 'table'
    analyticsData: null
};

// Initialize dashboard on page load
document.addEventListener('DOMContentLoaded', function() {
    console.log('Jobs Monitor Dashboard initialized');
    
    // Initialize WebSocket flow monitoring
    initializeFlowMonitoring();
    
    // Initialize flow visualization
    initializeFlowVisualization();
    
    refreshDashboard();
    
    // Phase 2.4: Load flow history on page load
    updateFlowHistory();
    
    // Phase 3.1: Load execution metrics and resource usage on page load
    updateExecutionMetrics();
    updateResourceUsage();
    
    // Phase 1 Step 8: Start worker status polling
    startWorkerStatusPolling();
    
    // Phase 0: Register polling intervals with SessionManager
    // Set up auto-refresh every 30 seconds (reduced frequency due to WebSocket)
    const dashboardInterval = setInterval(refreshDashboard, 30000);
    if (window.sessionManager) {
        window.sessionManager.registerPollingInterval(dashboardInterval);
    }
    
    // Phase 3.1: Set up auto-refresh for metrics (every 10 seconds for real-time feel)
    const metricsInterval = setInterval(() => {
        updateExecutionMetrics();
        updateResourceUsage();
    }, 10000);
    if (window.sessionManager) {
        window.sessionManager.registerPollingInterval(metricsInterval);
    }
    
    // Phase 3: Set up auto-refresh for flow execution history (every 5 seconds for real-time job completion updates)
    const flowHistoryInterval = setInterval(updateFlowHistory, 5000);
    if (window.sessionManager) {
        window.sessionManager.registerPollingInterval(flowHistoryInterval);
    }
    
    // Phase 0: Listen for session-invalid event to stop polling
    window.addEventListener('session-invalid', function() {
        console.log('🛑 [JOBS-MONITOR] Session invalid event received, stopping polling...');
        if (dashboardInterval) clearInterval(dashboardInterval);
        if (metricsInterval) clearInterval(metricsInterval);
        if (flowHistoryInterval) clearInterval(flowHistoryInterval);
    });

    // Reset Everything button handler
    const resetButton = document.getElementById('reset-everything-button');
    if (resetButton) {
        resetButton.addEventListener('click', async () => {
            const confirmed = window.confirm(
                'This will clear ALL Redis queues and remove ALL jobs. ' +
                'Are you sure you want to reset everything?'
            );
            if (!confirmed) {
                return;
            }

            try {
                resetButton.disabled = true;
                resetButton.innerHTML = '<span class="spinner-border spinner-border-sm" role="status"></span> Resetting...';

                const response = await fetch('/api/jobs/reset-everything', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    }
                });

                if (!response.ok) {
                    const text = await response.text();
                    throw new Error(`HTTP ${response.status}: ${text.substring(0, 200)}`);
                }

                const result = await response.json();
                console.log('Reset Everything result:', result);
                alert('All Redis queues have been reset successfully.');

                // Refresh dashboard to reflect cleared queues
                refreshDashboard();
            } catch (error) {
                console.error('Error resetting everything:', error);
                alert('Failed to reset everything: ' + error.message);
            } finally {
                resetButton.disabled = false;
                resetButton.innerHTML = '<i class="fas fa-exclamation-triangle"></i> Reset Everything';
            }
        });
    }
});

// Refresh entire dashboard
async function refreshDashboard() {
    try {
        console.log('Refreshing dashboard...');
        
        // Load all dashboard data with proper error handling
        const [overview, queueStats, scheduledJobs, flows, errors] = await Promise.all([
            fetch('/api/dashboard/overview').then(async r => {
                if (!r.ok) throw new Error(`HTTP ${r.status}: ${r.statusText}`);
                const text = await r.text();
                try {
                    return JSON.parse(text);
                } catch (e) {
                    throw new Error(`Invalid JSON response: ${text.substring(0, 100)}...`);
                }
            }),
            fetch('/api/dashboard/queue-stats').then(async r => {
                if (!r.ok) throw new Error(`HTTP ${r.status}: ${r.statusText}`);
                const text = await r.text();
                try {
                    return JSON.parse(text);
                } catch (e) {
                    throw new Error(`Invalid JSON response: ${text.substring(0, 100)}...`);
                }
            }),
            fetch('/api/dashboard/scheduled-jobs').then(async r => {
                if (!r.ok) throw new Error(`HTTP ${r.status}: ${r.statusText}`);
                const text = await r.text();
                try {
                    return JSON.parse(text);
                } catch (e) {
                    throw new Error(`Invalid JSON response: ${text.substring(0, 100)}...`);
                }
            }),
            fetch('/api/dashboard/flows').then(async r => {
                if (!r.ok) throw new Error(`HTTP ${r.status}: ${r.statusText}`);
                const text = await r.text();
                try {
                    return JSON.parse(text);
                } catch (e) {
                    throw new Error(`Invalid JSON response: ${text.substring(0, 100)}...`);
                }
            }),
            fetch('/api/dashboard/errors').then(async r => {
                if (!r.ok) throw new Error(`HTTP ${r.status}: ${r.statusText}`);
                const text = await r.text();
                try {
                    return JSON.parse(text);
                } catch (e) {
                    throw new Error(`Invalid JSON response: ${text.substring(0, 100)}...`);
                }
            })
        ]);

        // Update dashboard data
        dashboardData = {
            overview: overview.data,
            queueStats: queueStats.data,
            scheduledJobs: scheduledJobs.data.scheduledJobs || [],
            flows: flows.data.activeFlows || [],
            errors: errors.data
        };

        // Update UI
        updateSystemOverview();
        updateQueueStats();
        updateScheduledJobs();
        updateFlows();
        updateAnalytics();
        updateErrors();
        updateFlowHistory(); // Phase 2.4: Load flow execution history
        
        // Phase 3.1: Update execution metrics and resource usage
        updateExecutionMetrics();
        updateResourceUsage();

        console.log('Dashboard refreshed successfully');
    } catch (error) {
        console.error('Error refreshing dashboard:', error);
        showError('Failed to refresh dashboard: ' + error.message);
    }
}

// Update system overview cards
function updateSystemOverview() {
    if (!dashboardData.overview) return;

    const { systemHealth, totalQueues, healthyQueues } = dashboardData.overview;
    
    // Update system health
    const healthElement = document.getElementById('system-health');
    if (healthElement) {
        const badgeClass = systemHealth === 'healthy' ? 'badge-success' : 
                          systemHealth === 'warning' ? 'badge-warning' : 'badge-danger';
        healthElement.innerHTML = `<span class="badge ${badgeClass}">${systemHealth.toUpperCase()}</span>`;
    }

    // Update all-time completed jobs (historical from database)
    const allTimeCompletedElement = document.getElementById('alltime-completed-jobs');
    if (allTimeCompletedElement && dashboardData.overview) {
        const allTimeCompleted = dashboardData.overview.allTimeCompletedJobs || 0;
        allTimeCompletedElement.textContent = allTimeCompleted;
    }

    // Update failed jobs - Phase 1: Use flow_execution_history totals
    const failedJobsElement = document.getElementById('failed-jobs');
    if (failedJobsElement && dashboardData.overview) {
        const totalFailed = dashboardData.overview.totalFailedJobs || 0;
        failedJobsElement.textContent = totalFailed;
    }
}

// Update queue stats cards (Bull Board style)
function updateQueueStats() {
    if (!dashboardData.queueStats) return;

    const container = document.getElementById('queue-stats-cards');
    if (!container) return;

    container.innerHTML = '';

    Object.entries(dashboardData.queueStats).forEach(([queueName, stats]) => {
        const card = createQueueStatsCard(queueName, stats);
        container.appendChild(card);
    });
}

// Create queue stats card (Bull Board style)
function createQueueStatsCard(queueName, stats) {
    const col = document.createElement('div');
    col.className = 'col-md-6 col-lg-4 mb-3';

    const { counts, totalJobs } = stats;
    
    // Create bar chart segments
    const segments = [];
    
    // Map job statuses to custom CSS classes
    const statusClassMap = {
        active: 'progress-bar-active',           // Blue
        waiting: 'progress-bar-waiting',         // Yellow
        waitingChildren: 'progress-bar-waiting-children', // Light Blue/Cyan
        completed: 'progress-bar-completed',     // Green
        failed: 'progress-bar-failed',           // Red
        delayed: 'progress-bar-delayed',         // Dark Gray
        paused: 'progress-bar-paused',           // Light Gray
        prioritized: 'progress-bar-prioritized'  // Gray
    };

    // Calculate percentages for bar segments
    const maxCount = Math.max(counts.active, counts.waiting, counts.completed, counts.failed, counts.delayed, counts.paused, counts.prioritized);
    const total = totalJobs || 0;

    if (total > 0) {
        // Define status priority order (left to right in progress bar)
        const statusOrder = [
            { key: 'failed', className: statusClassMap.failed, label: 'Failed' },
            { key: 'completed', className: statusClassMap.completed, label: 'Completed' },
            { key: 'delayed', className: statusClassMap.delayed, label: 'Delayed' },
            { key: 'paused', className: statusClassMap.paused, label: 'Paused' },
            { key: 'prioritized', className: statusClassMap.prioritized, label: 'Prioritized' },
            { key: 'active', className: statusClassMap.active, label: 'Active' },
            { key: 'waiting', className: statusClassMap.waiting, label: 'Waiting' },
            { key: 'waitingChildren', className: statusClassMap.waitingChildren, label: 'Waiting Children' }
        ];

        // Create segments in priority order
        statusOrder.forEach(status => {
            const count = counts[status.key] || 0;
            if (count > 0) {
                const width = (count / total) * 100;
                const textColor = status.key === 'paused' ? '#000' : '#fff';
                segments.push(
                    `<div class="progress-bar ${status.className}" style="width: ${width}%; color: ${textColor};" title="${status.label}: ${count} jobs">${count}</div>`
                );
            }
        });
    }

    col.innerHTML = `
        <div class="card shadow h-100">
            <div class="card-body">
                <div class="d-flex justify-content-between align-items-center mb-2">
                    <h6 class="card-title text-uppercase font-weight-bold mb-0">${queueName}</h6>
                    <div class="d-flex align-items-center">
                        <button class="btn btn-xs btn-outline-danger mr-2" onclick="clearQueue('${queueName}')" title="Clear all jobs from this queue" style="font-size: 0.75rem; padding: 0.25rem 0.5rem;">
                            Clear
                        </button>
                        <span class="badge badge-info">${totalJobs} Jobs</span>
                    </div>
                </div>
                <div class="progress mb-3" style="height: 20px;">
                    ${segments.join('')}
                </div>
            </div>
        </div>
    `;

    return col;
}

// Update scheduled jobs table
function updateScheduledJobs() {
    const tbody = document.getElementById('scheduled-jobs-tbody');
    if (!tbody) return;

    tbody.innerHTML = '';

    if (dashboardData.scheduledJobs.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted">No scheduled jobs found</td></tr>';
        return;
    }

    dashboardData.scheduledJobs.forEach(job => {
        const row = document.createElement('tr');
        row.innerHTML = `
            <td>${job.name}</td>
            <td>${job.description}</td>
            <td>${job.queue}</td>
            <td><code>${job.cronExpression}</code></td>
            <td>
                <div class="toggle-switch">
                    <input type="checkbox" id="toggle-${job.jobId || job.name}" class="toggle-input" ${job.enabled ? 'checked' : ''} onchange="toggleJobStatus('${job.jobId || job.name}', this.checked)">
                    <label for="toggle-${job.jobId || job.name}" class="toggle-label">
                        <span class="toggle-text">${job.enabled ? 'Enabled' : 'Inactive'}</span>
                    </label>
                </div>
            </td>
            <td>
                <div class="d-flex align-items-center justify-content-between">
                    <span class="next-run-time">${job.nextRunFormatted || job.nextRun || 'Unknown'}</span>
                    <button class="btn btn-sm btn-outline-primary ml-2" onclick="openEditModal('${job.jobId || job.name}')" title="Edit next run time">
                        <i class="fas fa-edit"></i>
                    </button>
                </div>
            </td>
        `;
        tbody.appendChild(row);
    });
}

// Update flows table
function updateFlows() {
    const tbody = document.getElementById('flows-tbody');
    if (!tbody) return;

    tbody.innerHTML = '';

    if (dashboardData.flows.length === 0) {
        const emptyState = document.getElementById('table-empty-state');
        if (emptyState) emptyState.style.display = 'table-row';
        return;
    }

    // Hide empty state if we have flows
    const emptyState = document.getElementById('table-empty-state');
    if (emptyState) emptyState.style.display = 'none';

    dashboardData.flows.forEach(flow => {
        const row = document.createElement('tr');
        row.innerHTML = `
            <td>${flow.flowId}</td>
            <td><span class="badge badge-${flow.status === 'completed' ? 'success' : flow.status === 'failed' ? 'danger' : 'warning'}">${flow.status}</span></td>
            <td>${flow.createdAt ? new Date(flow.createdAt).toLocaleString() : 'Unknown'}</td>
            <td>${flow.childrenCount || 0}</td>
            <td>
                <button class="btn btn-sm btn-outline-primary" onclick="viewFlow('${flow.flowId}')">
                    <i class="fas fa-eye"></i> View
                </button>
            </td>
        `;
        tbody.appendChild(row);
    });
}

// Update error statistics
function updateErrors() {
    if (!dashboardData.errors) return;

    // Update errors by queue
    const errorsByQueueElement = document.getElementById('errors-by-queue');
    if (errorsByQueueElement) {
        const { errorsByQueue } = dashboardData.errors.errorStats || {};
        
        if (errorsByQueue && Object.keys(errorsByQueue).length > 0) {
            errorsByQueueElement.innerHTML = Object.entries(errorsByQueue)
                .map(([queue, count]) => `
                    <div class="d-flex justify-content-between align-items-center mb-2">
                        <span>${queue}</span>
                        <span class="badge badge-danger">${count}</span>
                    </div>
                `).join('');
        } else {
            errorsByQueueElement.innerHTML = '<p class="text-muted">No errors found</p>';
        }
    }

    // Update recent errors
    const recentErrorsElement = document.getElementById('recent-errors');
    if (recentErrorsElement) {
        const { recentErrors } = dashboardData.errors.errorStats || {};
        
        if (recentErrors && recentErrors.length > 0) {
            recentErrorsElement.innerHTML = recentErrors.slice(0, 5)
                .map(error => `
                    <div class="d-flex justify-content-between align-items-center mb-2">
                        <span class="text-truncate" title="${error.key}">${error.key}</span>
                        <span class="badge badge-warning">${error.count}</span>
                    </div>
                `).join('');
        } else {
            recentErrorsElement.innerHTML = '<p class="text-muted">No recent errors</p>';
        }
    }
}

// Individual refresh functions
async function refreshQueueStats() {
    try {
        const response = await fetch('/api/dashboard/queue-stats');
        const data = await response.json();
        dashboardData.queueStats = data.data;
        updateQueueStats();
    } catch (error) {
        console.error('Error refreshing queue stats:', error);
    }
}

async function refreshScheduledJobs() {
    try {
        const response = await fetch('/api/dashboard/scheduled-jobs');
        const data = await response.json();
        dashboardData.scheduledJobs = data.data.scheduledJobs || [];
        updateScheduledJobs();
    } catch (error) {
        console.error('Error refreshing scheduled jobs:', error);
    }
}

async function refreshFlows() {
    try {
        const response = await fetch('/api/dashboard/flows');
        const data = await response.json();
        dashboardData.flows = data.data.activeFlows || [];
        updateFlows();
        
        // Subscribe to real-time updates for all active flows
        subscribeToActiveFlows();
    } catch (error) {
        console.error('Error refreshing flows:', error);
    }
}

async function refreshErrors() {
    try {
        const response = await fetch('/api/dashboard/errors');
        const data = await response.json();
        dashboardData.errors = data.data;
        updateErrors();
    } catch (error) {
        console.error('Error refreshing errors:', error);
    }
}

// Bull Board functions
// Phase 1.1: Enhanced with absolute URLs and error handling
// Phase 1.2: Fix - Ensure function is globally accessible and works reliably
function openBullBoard(event) {
    // Prevent default if event is provided
    if (event) {
        event.preventDefault();
        event.stopPropagation();
    }
    
    console.log('🔵 Bull Board button clicked');
    
    try {
        // Get dashboard path from global variable or use default
        const dashboardPath = window.dashboardPath || '/admin/queues';
        console.log('📋 Dashboard path from window:', dashboardPath);
        
        // Convert to absolute URL if relative path
        let url = dashboardPath;
        if (!url.startsWith('http://') && !url.startsWith('https://')) {
            // Use current window location to build absolute URL
            url = `${window.location.origin}${dashboardPath.startsWith('/') ? dashboardPath : '/' + dashboardPath}`;
        }
        
        console.log('🔗 Opening Bull Board at:', url);
        
        // Try to open in new tab
        const newWindow = window.open(url, '_blank', 'noopener,noreferrer');
        
        // Check if popup was blocked - more reliable check
        if (!newWindow) {
            console.error('❌ Failed to open Bull Board - popup blocked or window.open returned null');
            // Fallback: Navigate in current window if popup is blocked
            const shouldNavigate = confirm(
                'Unable to open Bull Board in a new tab. Your browser may be blocking popups.\n\n' +
                'Would you like to navigate to Bull Board in this window instead?'
            );
            if (shouldNavigate) {
                window.location.href = url;
            }
        } else {
            // Check if window was immediately closed (blocked)
            setTimeout(() => {
                if (newWindow.closed) {
                    console.error('⚠️ Popup window was closed immediately - likely blocked');
                } else {
                    console.log('✅ Bull Board opened successfully in new tab');
                }
            }, 100);
        }
    } catch (error) {
        console.error('❌ Error opening Bull Board:', error);
        console.error('Error stack:', error.stack);
        
        // Fallback: Try direct navigation
        try {
            const dashboardPath = window.dashboardPath || '/admin/queues';
            const url = dashboardPath.startsWith('http') ? dashboardPath : `${window.location.origin}${dashboardPath}`;
            console.log('🔄 Attempting fallback navigation to:', url);
            window.location.href = url;
        } catch (fallbackError) {
            console.error('❌ Fallback navigation also failed:', fallbackError);
            alert('Failed to open Bull Board. Please check the browser console for details.');
        }
    }
    
    return false; // Prevent any default action
}

// Ensure function is globally accessible
window.openBullBoard = openBullBoard;

// Phase 1.2: Add event listener as backup in case onclick doesn't work
document.addEventListener('DOMContentLoaded', function() {
    const bullBoardButton = document.getElementById('bull-board-button');
    if (bullBoardButton) {
        console.log('✅ Bull Board button found, adding event listener');
        bullBoardButton.addEventListener('click', function(e) {
            e.preventDefault();
            e.stopPropagation();
            openBullBoard(e);
            return false;
        });
    } else {
        console.warn('⚠️ Bull Board button not found by ID');
    }
});

// Utility functions
function showError(message) {
    // You can implement a toast notification or alert here
    console.error(message);
}

function viewFlow(flowId) {
    // You can implement flow viewing functionality here
    console.log('Viewing flow:', flowId);
}

// Flow WebSocket Monitoring Functions
function initializeFlowMonitoring() {
    console.log('🔌 Initializing Flow WebSocket monitoring...');
    
    // Wait for WebSocket to be available
    if (typeof window.flowWebSocket === 'undefined') {
        setTimeout(initializeFlowMonitoring, 100);
        return;
    }
    
    // Set up WebSocket event handlers
    window.flowWebSocket.on('connected', () => {
        console.log('✅ Flow WebSocket connected');
        updateConnectionStatus(true);
        subscribeToActiveFlows();
    });
    
    window.flowWebSocket.on('disconnected', (reason) => {
        console.log('❌ Flow WebSocket disconnected:', reason);
        updateConnectionStatus(false);
    });
    
    window.flowWebSocket.on('flow-status-update', (data) => {
        handleFlowStatusUpdate(data);
    });
    
    window.flowWebSocket.on('flow-completed', (data) => {
        handleFlowCompleted(data);
    });
    
    window.flowWebSocket.on('flow-error', (data) => {
        handleFlowError(data);
    });
    
    window.flowWebSocket.on('flow-created', (data) => {
        handleFlowCreated(data);
    });
    
    window.flowWebSocket.on('error', (error) => {
        console.error('Flow WebSocket error:', error);
        showError('Flow monitoring connection error: ' + error.message);
    });
    
    console.log('✅ Flow WebSocket monitoring initialized');
}

function subscribeToActiveFlows() {
    if (!window.flowWebSocket || !window.flowWebSocket.isConnected) {
        console.log('WebSocket not connected, skipping flow subscriptions');
        return;
    }
    
    dashboardData.flows.forEach(flow => {
        const flowId = flow.flowId || flow.id;
        if (flowId && !flowMonitoringState.activeConnections.has(flowId)) {
            console.log(`📡 Subscribing to flow: ${flowId}`);
            window.flowWebSocket.subscribeToFlow(flowId);
            
            flowMonitoringState.activeConnections.set(flowId, {
                flowId: flowId,
                subscribed: true,
                lastUpdate: new Date(),
                status: flow.status || 'unknown'
            });
        }
    });
}

function handleFlowStatusUpdate(data) {
    const { flowId, data: statusData, timestamp } = data;
    
    console.log(`📊 Flow status update: ${flowId}`, statusData);
    
    // Update flow in dashboard data
    const flowIndex = dashboardData.flows.findIndex(f => (f.flowId || f.id) === flowId);
    if (flowIndex !== -1) {
        dashboardData.flows[flowIndex] = {
            ...dashboardData.flows[flowIndex],
            ...statusData,
            lastUpdate: timestamp
        };
        
        // Update UI
        updateFlowRow(flowId, dashboardData.flows[flowIndex]);
        
        // Update monitoring state
        if (flowMonitoringState.activeConnections.has(flowId)) {
            const connection = flowMonitoringState.activeConnections.get(flowId);
            connection.lastUpdate = new Date();
            connection.status = statusData.status;
        }
    }
}

function handleFlowCompleted(data) {
    const { flowId, data: completionData, timestamp } = data;
    
    console.log(`✅ Flow completed: ${flowId}`, completionData);
    
    // Update flow status
    const flowIndex = dashboardData.flows.findIndex(f => (f.flowId || f.id) === flowId);
    if (flowIndex !== -1) {
        dashboardData.flows[flowIndex].status = 'completed';
        dashboardData.flows[flowIndex].completedAt = timestamp;
        dashboardData.flows[flowIndex].result = completionData.result;
        
        // Update UI
        updateFlowRow(flowId, dashboardData.flows[flowIndex]);
        
        // Show completion notification
        showFlowNotification(flowId, 'completed', 'Flow completed successfully');
        
        // Unsubscribe from completed flow after delay
        setTimeout(() => {
            unsubscribeFromFlow(flowId);
        }, 30000); // 30 seconds
    }
}

function handleFlowError(data) {
    const { flowId, data: errorData, timestamp } = data;
    
    console.log(`❌ Flow error: ${flowId}`, errorData);
    
    // Update flow status
    const flowIndex = dashboardData.flows.findIndex(f => (f.flowId || f.id) === flowId);
    if (flowIndex !== -1) {
        dashboardData.flows[flowIndex].status = 'failed';
        dashboardData.flows[flowIndex].failedAt = timestamp;
        dashboardData.flows[flowIndex].error = errorData.error;
        
        // Update UI
        updateFlowRow(flowId, dashboardData.flows[flowIndex]);
        
        // Show error notification
        showFlowNotification(flowId, 'error', 'Flow failed: ' + errorData.error);
    }
}

function handleFlowCreated(data) {
    const { flowId, data: creationData, timestamp } = data;
    
    console.log(`🆕 New flow created: ${flowId}`, creationData);
    
    // Add new flow to dashboard data
    const newFlow = {
        flowId: flowId,
        status: 'created',
        createdAt: timestamp,
        totalJobs: creationData.totalJobs,
        ...creationData
    };
    
    dashboardData.flows.unshift(newFlow);
    
    // Update UI
    updateFlows();
    
    // Subscribe to new flow
    subscribeToFlow(flowId);
    
    // Show creation notification
    showFlowNotification(flowId, 'created', 'New flow created');
}

function subscribeToFlow(flowId) {
    if (window.flowWebSocket && window.flowWebSocket.isConnected) {
        window.flowWebSocket.subscribeToFlow(flowId);
        
        flowMonitoringState.activeConnections.set(flowId, {
            flowId: flowId,
            subscribed: true,
            lastUpdate: new Date(),
            status: 'subscribed'
        });
        
        console.log(`📡 Subscribed to flow: ${flowId}`);
    }
}

function unsubscribeFromFlow(flowId) {
    if (window.flowWebSocket && window.flowWebSocket.isConnected) {
        window.flowWebSocket.unsubscribeFromFlow(flowId);
        
        flowMonitoringState.activeConnections.delete(flowId);
        
        console.log(`📡 Unsubscribed from flow: ${flowId}`);
    }
}

function updateFlowRow(flowId, flowData) {
    const tbody = document.getElementById('flows-tbody');
    if (!tbody) return;
    
    // Find existing row or create new one
    let row = tbody.querySelector(`tr[data-flow-id="${flowId}"]`);
    if (!row) {
        row = createFlowRow(flowId, flowData);
        tbody.appendChild(row);
    } else {
        updateExistingFlowRow(row, flowData);
    }
}

// Phase 2.5 Step 2.4: Get priority badge HTML
function getPriorityBadge(priority) {
    const priorityNum = parseInt(priority, 10) || 5;
    const priorityMap = {
        1: { label: 'Critical', class: 'danger', icon: 'exclamation-circle' },
        3: { label: 'High', class: 'warning', icon: 'arrow-up' },
        5: { label: 'Normal', class: 'info', icon: 'minus' },
        7: { label: 'Low', class: 'secondary', icon: 'arrow-down' },
        9: { label: 'Background', class: 'light', icon: 'clock' }
    };
    
    const priorityInfo = priorityMap[priorityNum] || priorityMap[5];
    return `<span class="badge badge-${priorityInfo.class}" title="Priority ${priorityNum}: ${priorityInfo.label}">
      <i class="fas fa-${priorityInfo.icon}"></i> ${priorityInfo.label}
    </span>`;
}

// Phase 2.5 Step 2.4: Get priority selector HTML
function getPrioritySelector(flowId, currentPriority = 5) {
    const priorityOptions = [
        { value: 1, label: 'Critical', description: 'Highest priority (e.g., daily-summary-email-flow)' },
        { value: 3, label: 'High', description: 'High priority (e.g., data ingestion, calculations)' },
        { value: 5, label: 'Normal', description: 'Normal priority (default)' },
        { value: 7, label: 'Low', description: 'Low priority (e.g., cleanup, maintenance)' },
        { value: 9, label: 'Background', description: 'Background priority (e.g., analytics, reporting)' }
    ];
    
    return `
      <select class="form-control form-control-sm priority-selector" 
              data-flow-id="${flowId}" 
              onchange="updateFlowPriority('${flowId}', this.value)"
              title="Change flow priority">
        ${priorityOptions.map(opt => `
          <option value="${opt.value}" ${opt.value === parseInt(currentPriority, 10) ? 'selected' : ''} 
                  data-description="${opt.description}">
            ${opt.value} - ${opt.label}
          </option>
        `).join('')}
      </select>
    `;
}

// Phase 2.5 Step 2.4: Update flow priority
async function updateFlowPriority(flowId, priority) {
    try {
        console.log(`📊 Updating priority for flow ${flowId} to ${priority}`);
        
        const response = await fetch(`/api/dashboard/flows/${flowId}/priority`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ priority: parseInt(priority, 10) })
        });
        
        const result = await response.json();
        
        if (result.success) {
            showSuccess(`Flow priority updated to ${priority}`);
            
            // Refresh flows
            refreshDashboard();
        } else {
            throw new Error(result.error || 'Failed to update priority');
        }
    } catch (error) {
        console.error(`❌ Failed to update priority for flow ${flowId}:`, error);
        showError(`Failed to update priority: ${error.message}`);
    }
}

function createFlowRow(flowId, flowData) {
    const row = document.createElement('tr');
    row.setAttribute('data-flow-id', flowId);
    row.setAttribute('data-priority', flowData.priority || 5);
    
    const statusBadge = getStatusBadge(flowData.status);
    const progressBar = createProgressBar(flowData);
    const priorityBadge = getPriorityBadge(flowData.priority || 5);
    const prioritySelector = getPrioritySelector(flowId, flowData.priority || 5);
    
    row.innerHTML = `
        <td>
            <strong>${flowId}</strong>
            ${flowData.flowName ? `<br><small class="text-muted">${flowData.flowName}</small>` : ''}
        </td>
        <td>${statusBadge}</td>
        <td>${priorityBadge}</td>
        <td>${formatDate(flowData.createdAt || flowData.startTime)}</td>
        <td>
            ${progressBar}
            ${flowData.totalJobs ? `<small class="text-muted d-block">${getCompletedJobs(flowData)} / ${flowData.totalJobs} jobs</small>` : ''}
        </td>
        <td>
            ${prioritySelector}
        </td>
        <td>
            <div class="btn-group btn-group-sm" role="group">
                <button class="btn btn-outline-primary btn-sm" onclick="viewFlowDetails('${flowId}')" title="View Details">
                    <i class="fas fa-eye"></i>
                </button>
                <button class="btn btn-outline-info btn-sm" onclick="getFlowDependencies('${flowId}')" title="Dependencies">
                    <i class="fas fa-project-diagram"></i>
                </button>
                ${flowData.status === 'created' || flowData.status === 'queued' || flowData.status === 'scheduled' ? `
                    <button class="btn btn-outline-success btn-sm" onclick="triggerFlowManually('${flowId}')" title="Play - Trigger Immediately">
                        <i class="fas fa-play"></i> Play
                    </button>
                ` : ''}
                ${flowData.status === 'active' || flowData.status === 'running' ? `
                    <button class="btn btn-outline-warning btn-sm" onclick="pauseFlow('${flowId}')" title="Pause">
                        <i class="fas fa-pause"></i>
                    </button>
                ` : ''}
                ${flowData.status === 'paused' ? `
                    <button class="btn btn-outline-success btn-sm" onclick="resumeFlow('${flowId}')" title="Resume">
                        <i class="fas fa-play"></i> Resume
                    </button>
                ` : ''}
                ${flowData.status === 'failed' ? `
                    <button class="btn btn-outline-info btn-sm" onclick="retryFlow('${flowId}')" title="Retry">
                        <i class="fas fa-redo"></i> Retry
                    </button>
                ` : ''}
                <button class="btn btn-outline-danger btn-sm" onclick="cancelFlow('${flowId}')" title="Cancel">
                    <i class="fas fa-times"></i>
                </button>
            </div>
        </td>
    `;
    
    return row;
}

function updateExistingFlowRow(row, flowData) {
    const statusCell = row.cells[1];
    const progressCell = row.cells[3];
    
    // Update status
    statusCell.innerHTML = getStatusBadge(flowData.status);
    
    // Update progress
    progressCell.innerHTML = `
        ${createProgressBar(flowData)}
        ${flowData.totalJobs ? `<small class="text-muted d-block">${getCompletedJobs(flowData)} / ${flowData.totalJobs} jobs</small>` : ''}
    `;
    
    // Add real-time update indicator
    row.classList.add('flow-updated');
    setTimeout(() => {
        row.classList.remove('flow-updated');
    }, 2000);
}

function createProgressBar(flowData) {
    const percentage = calculateProgressPercentage(flowData);
    const color = getProgressColor(flowData.status, percentage);
    
    return `
        <div class="progress" style="height: 20px;">
            <div class="progress-bar ${color}" role="progressbar" style="width: ${percentage}%" 
                 aria-valuenow="${percentage}" aria-valuemin="0" aria-valuemax="100">
                ${percentage}%
            </div>
        </div>
    `;
}

function calculateProgressPercentage(flowData) {
    if (flowData.progress !== undefined) {
        return Math.round(flowData.progress);
    }
    
    if (flowData.totalJobs && flowData.completedJobs !== undefined) {
        return Math.round((flowData.completedJobs / flowData.totalJobs) * 100);
    }
    
    if (flowData.dependencies) {
        const { totalChildren, completedChildren } = flowData.dependencies;
        if (totalChildren > 0) {
            return Math.round((completedChildren / totalChildren) * 100);
        }
    }
    
    return 0;
}

function getCompletedJobs(flowData) {
    if (flowData.completedJobs !== undefined) {
        return flowData.completedJobs;
    }
    
    if (flowData.dependencies && flowData.dependencies.completedChildren !== undefined) {
        return flowData.dependencies.completedChildren;
    }
    
    return 0;
}

function getProgressColor(status, percentage) {
    if (status === 'failed' || status === 'error') return 'bg-danger';
    if (status === 'completed') return 'bg-success';
    if (status === 'paused') return 'bg-warning';
    if (percentage >= 90) return 'bg-success';
    if (percentage >= 50) return 'bg-info';
    return 'bg-primary';
}

function getStatusBadge(status) {
    const statusColors = {
        'created': 'badge-secondary',
        'active': 'badge-primary',
        'waiting-children': 'badge-warning',
        'completed': 'badge-success',
        'failed': 'badge-danger',
        'paused': 'badge-warning',
        'cancelled': 'badge-secondary'
    };
    
    const color = statusColors[status] || 'badge-secondary';
    return `<span class="badge ${color}">${status}</span>`;
}

function showFlowNotification(flowId, type, message) {
    // Simple notification - you can enhance this with a proper toast system
    const notification = document.createElement('div');
    notification.className = `alert alert-${type === 'error' ? 'danger' : type === 'completed' ? 'success' : 'info'} alert-dismissible fade show position-fixed`;
    notification.style.cssText = 'top: 20px; right: 20px; z-index: 9999; min-width: 300px;';
    
    notification.innerHTML = `
        <strong>Flow ${type}:</strong> ${flowId}
        <br><small>${message}</small>
        <button type="button" class="btn-close" data-bs-dismiss="alert"></button>
    `;
    
    document.body.appendChild(notification);
    
    // Auto-remove after 5 seconds
    setTimeout(() => {
        if (notification.parentNode) {
            notification.remove();
        }
    }, 5000);
}

function updateConnectionStatus(connected) {
    // Update connection status indicator in UI
    const statusIndicator = document.getElementById('websocket-status');
    if (statusIndicator) {
        statusIndicator.className = `badge ${connected ? 'badge-success' : 'badge-danger'}`;
        statusIndicator.textContent = connected ? 'Connected' : 'Disconnected';
    }
    
    // Update flows table header
    const flowsHeader = document.querySelector('#flows-table thead th:first-child');
    if (flowsHeader) {
        const indicator = connected ? '🔌' : '❌';
        if (!flowsHeader.textContent.includes(indicator)) {
            flowsHeader.innerHTML = `${indicator} Flow ID`;
        }
    }
}

// Flow action functions
function viewFlowDetails(flowId) {
    console.log('Viewing flow details:', flowId);
    // Request flow tree structure
    if (window.flowWebSocket && window.flowWebSocket.isConnected) {
        window.flowWebSocket.requestFlowTree(flowId);
    }
}

function getFlowDependencies(flowId) {
    console.log('Getting flow dependencies:', flowId);
    // Request flow dependencies
    if (window.flowWebSocket && window.flowWebSocket.isConnected) {
        window.flowWebSocket.requestFlowDependencies(flowId);
    }
}

function pauseFlow(flowId) {
    console.log('Pausing flow:', flowId);
    // Implement flow pause functionality
    fetch(`/api/dashboard/flows/${flowId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pause' })
    }).then(response => response.json())
      .then(data => {
          if (data.success) {
              showFlowNotification(flowId, 'info', 'Flow paused successfully');
          } else {
              showError('Failed to pause flow: ' + data.error);
          }
      })
      .catch(error => {
          console.error('Error pausing flow:', error);
          showError('Error pausing flow: ' + error.message);
      });
}

function resumeFlow(flowId) {
    console.log('Resuming flow:', flowId);
    // Implement flow resume functionality
    fetch(`/api/dashboard/flows/${flowId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'resume' })
    }).then(response => response.json())
      .then(data => {
          if (data.success) {
              showFlowNotification(flowId, 'info', 'Flow resumed successfully');
          } else {
              showError('Failed to resume flow: ' + data.error);
          }
      })
      .catch(error => {
          console.error('Error resuming flow:', error);
          showError('Error resuming flow: ' + error.message);
      });
}

function cancelFlow(flowId) {
    if (!confirm(`Are you sure you want to cancel flow ${flowId}?`)) {
        return;
    }
    
    console.log('Cancelling flow:', flowId);
    // Implement flow cancellation functionality
    fetch(`/api/dashboard/flows/${flowId}`, {
        method: 'DELETE'
    }).then(response => response.json())
      .then(data => {
          if (data.success) {
              showFlowNotification(flowId, 'info', 'Flow cancelled successfully');
              // Remove from dashboard
              dashboardData.flows = dashboardData.flows.filter(f => (f.flowId || f.id) !== flowId);
              updateFlows();
              unsubscribeFromFlow(flowId);
          } else {
              showError('Failed to cancel flow: ' + data.error);
          }
      })
      .catch(error => {
          console.error('Error cancelling flow:', error);
          showError('Error cancelling flow: ' + error.message);
      });
}

/**
 * Phase 3: Manually trigger a flow for immediate execution
 */
function triggerFlowManually(flowId) {
    if (!confirm(`Trigger flow ${flowId} for immediate execution?`)) {
        return;
    }
    
    console.log('▶️ [PHASE 3] Manually triggering flow:', flowId);
    
    // Show loading indicator
    showFlowNotification(flowId, 'info', 'Triggering flow for immediate execution...');
    
    fetch(`/api/dashboard/flows/${flowId}/trigger`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            parameters: {} // Can add custom parameters if needed
        })
    })
    .then(response => response.json())
    .then(data => {
        if (data.success) {
            console.log('✅ [PHASE 3] Flow triggered successfully:', data.data);
            showFlowNotification(flowId, 'success', `Flow triggered successfully! New Flow ID: ${data.data.flowId}`);
            
            // Add the new manually triggered flow to dashboard
            const newFlow = {
                flowId: data.data.flowId,
                originalFlowId: flowId,
                templateId: data.data.templateId,
                status: data.data.status,
                totalJobs: data.data.totalJobs,
                createdAt: data.data.timestamp,
                triggeredBy: 'manual'
            };
            
            // Add to active flows and refresh
            dashboardData.flows.push(newFlow);
            updateFlows();
            
            // Subscribe to new flow updates
            subscribeToFlow(data.data.flowId);
            
            // Auto-refresh to show new flow
            setTimeout(() => {
                loadDashboardData();
            }, 2000);
        } else {
            showError('Failed to trigger flow: ' + data.error);
        }
    })
    .catch(error => {
        console.error('❌ [PHASE 3] Error triggering flow:', error);
        showError('Error triggering flow: ' + error.message);
    });
}

/**
 * Phase 3: Retry a failed flow
 */
function retryFlow(flowId) {
    if (!confirm(`Retry failed flow ${flowId}?`)) {
        return;
    }
    
    console.log('🔄 [PHASE 3] Retrying flow:', flowId);
    
    // Show loading indicator
    showFlowNotification(flowId, 'info', 'Retrying flow...');
    
    fetch(`/api/dashboard/flows/${flowId}/trigger`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            parameters: {},
            retry: true
        })
    })
    .then(response => response.json())
    .then(data => {
        if (data.success) {
            console.log('✅ [PHASE 3] Flow retry triggered successfully:', data.data);
            showFlowNotification(flowId, 'success', `Flow retry triggered! New Flow ID: ${data.data.flowId}`);
            
            // Add the retry flow to dashboard
            const retryFlow = {
                flowId: data.data.flowId,
                originalFlowId: flowId,
                templateId: data.data.templateId,
                status: data.data.status,
                totalJobs: data.data.totalJobs,
                createdAt: data.data.timestamp,
                triggeredBy: 'retry'
            };
            
            dashboardData.flows.push(retryFlow);
            updateFlows();
            
            // Subscribe to retry flow updates
            subscribeToFlow(data.data.flowId);
            
            // Auto-refresh
            setTimeout(() => {
                loadDashboardData();
            }, 2000);
        } else {
            showError('Failed to retry flow: ' + data.error);
        }
    })
    .catch(error => {
        console.error('❌ [PHASE 3] Error retrying flow:', error);
        showError('Error retrying flow: ' + error.message);
    });
}

/**
 * Phase 3: Pause a running flow
 */
function pauseFlow(flowId) {
    console.log('⏸️ [PHASE 3] Pausing flow:', flowId);
    showFlowNotification(flowId, 'info', 'Pause functionality coming soon in Phase 3...');
    // TODO: Implement pause functionality
}

/**
 * Phase 3: Resume a paused flow
 */
function resumeFlow(flowId) {
    console.log('▶️ [PHASE 3] Resuming flow:', flowId);
    showFlowNotification(flowId, 'info', 'Resume functionality coming soon in Phase 3...');
    // TODO: Implement resume functionality
}

// Utility functions for flow monitoring
function formatDate(dateString) {
    if (!dateString) return 'Unknown';
    
    try {
        const date = new Date(dateString);
        return date.toLocaleString();
    } catch (error) {
        return dateString;
    }
}

// Flow Visualization Functions
function initializeFlowVisualization() {
    console.log('🎨 Initializing Flow Visualization...');
    
    // Set up view toggle handlers
    document.querySelectorAll('input[name="flowView"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            if (e.target.checked) {
                switchFlowView(e.target.id);
            }
        });
    });
    
    // Set up time range handlers for analytics
    document.querySelectorAll('input[name="timeRange"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            if (e.target.checked) {
                refreshAnalytics(e.target.id);
            }
        });
    });
    
    console.log('✅ Flow Visualization initialized');
}

function switchFlowView(viewId) {
    // Hide all views
    document.querySelectorAll('.flow-view').forEach(view => {
        view.style.display = 'none';
    });
    
    // Show selected view
    let viewElement;
    switch (viewId) {
        case 'gridView':
            viewElement = document.getElementById('grid-view');
            flowMonitoringState.currentView = 'grid';
            break;
        case 'treeView':
            viewElement = document.getElementById('tree-view');
            flowMonitoringState.currentView = 'tree';
            break;
        case 'tableView':
            viewElement = document.getElementById('table-view');
            flowMonitoringState.currentView = 'table';
            break;
    }
    
    if (viewElement) {
        viewElement.style.display = 'block';
        
        // Refresh the view with current data
        refreshCurrentView();
    }
}

function refreshCurrentView() {
    switch (flowMonitoringState.currentView) {
        case 'grid':
            updateFlowGrid();
            break;
        case 'tree':
            updateFlowTree();
            break;
        case 'table':
            updateFlowTable();
            break;
    }
}

function updateFlowGrid() {
    if (typeof window.flowVisualization !== 'undefined') {
        window.flowVisualization.renderFlowGrid(dashboardData.flows, 'flow-grid');
    } else {
        // Fallback: show empty state if no flows
        const gridContainer = document.getElementById('flow-grid');
        const emptyState = document.getElementById('grid-empty-state');
        
        if (dashboardData.flows && dashboardData.flows.length > 0) {
            if (emptyState) emptyState.style.display = 'none';
            // Show flows data
            if (gridContainer) {
                gridContainer.innerHTML = dashboardData.flows.map(flow => 
                    createFlowCardHTML(flow)
                ).join('');
            }
        } else {
            if (emptyState) emptyState.style.display = 'block';
        }
    }
}

function updateFlowTree() {
    const treeContainer = document.getElementById('flow-tree-container');
    const emptyState = document.getElementById('tree-empty-state');
    
    if (dashboardData.flows && dashboardData.flows.length > 0) {
        if (emptyState) emptyState.style.display = 'none';
        
        // Check if we have large-scale flows that need special visualization
        const largeFlows = dashboardData.flows.filter(flow => 
            (flow.totalJobs || flow.dependencies?.totalChildren || 0) >= 1000
        );
        
        if (largeFlows.length > 0 && typeof window.largeScaleFlowViz !== 'undefined') {
            // Render large-scale flow visualization
            const firstLargeFlow = largeFlows[0];
            window.largeScaleFlowViz.renderLargeScaleFlow(firstLargeFlow.flowId || firstLargeFlow.id, {
                name: firstLargeFlow.name || firstLargeFlow.flowId || firstLargeFlow.id,
                status: firstLargeFlow.status,
                totalJobs: firstLargeFlow.totalJobs,
                completedJobs: firstLargeFlow.completedJobs,
                failedJobs: firstLargeFlow.failedJobs,
                pendingJobs: firstLargeFlow.pendingJobs,
                dependencies: firstLargeFlow.dependencies,
                createdAt: firstLargeFlow.createdAt || firstLargeFlow.startTime
            }, 'flow-tree-container');
        } else if (typeof window.flowVisualization !== 'undefined') {
            // Use regular flow visualization for smaller flows
            const firstFlow = dashboardData.flows[0];
            window.flowVisualization.renderFlowTree(firstFlow.flowId || firstFlow.id, {
                name: firstFlow.name || firstFlow.flowId || firstFlow.id,
                status: firstFlow.status,
                totalJobs: firstFlow.totalJobs,
                progress: calculateProgressPercentage(firstFlow),
                type: 'flow',
                children: [] // Would be populated with actual children data
            }, 'flow-tree-container');
        } else {
            // Fallback: show basic flow info
            if (treeContainer) {
                treeContainer.innerHTML = dashboardData.flows.map(flow => 
                    `<div class="alert alert-info">
                        <strong>${flow.name || flow.flowId || flow.id}</strong> - ${flow.status}
                        <br><small>Total Jobs: ${flow.totalJobs || 0}</small>
                    </div>`
                ).join('');
            }
        }
    } else {
        if (emptyState) emptyState.style.display = 'block';
    }
}

function updateFlowTable() {
    // This is already implemented in the existing updateFlows function
    updateFlows();
}

function toggleFlowView() {
    const currentView = flowMonitoringState.currentView;
    let nextView;
    
    switch (currentView) {
        case 'grid':
            nextView = 'treeView';
            break;
        case 'tree':
            nextView = 'tableView';
            break;
        case 'table':
            nextView = 'gridView';
            break;
        default:
            nextView = 'gridView';
    }
    
    document.getElementById(nextView).checked = true;
    document.getElementById(nextView).dispatchEvent(new Event('change'));
}

// Analytics Functions
async function updateAnalytics() {
    try {
        console.log('📊 Updating analytics...');
        
        // Get analytics data
        const response = await fetch('/api/dashboard/flows/analytics?timeRange=24h');
        const result = await response.json();
        
        if (result.success) {
            flowMonitoringState.analyticsData = result.data;
            updateAnalyticsUI(result.data);
            
            // Update charts if flow visualization is available
            if (typeof window.flowVisualization !== 'undefined') {
                window.flowVisualization.updateAnalyticsCharts(result.data);
            }
        }
        
    } catch (error) {
        console.error('Error updating analytics:', error);
    }
}

function updateAnalyticsUI(analyticsData) {
    // Update system metrics
    const basicMetrics = analyticsData.basicMetrics;
    if (basicMetrics) {
        updateElement('active-flows-count', basicMetrics.active_flows || 0);
        updateElement('total-jobs-count', basicMetrics.total_jobs_processed || 0);
        
        // Calculate success rate
        const totalFlows = basicMetrics.total_flows || 0;
        const completedFlows = basicMetrics.completed_flows || 0;
        const successRate = totalFlows > 0 ? Math.round((completedFlows / totalFlows) * 100) : 0;
        updateElement('success-rate-percent', `${successRate}%`);
    }
    
    // Update performance metrics
    const performanceMetrics = analyticsData.performanceMetrics;
    if (performanceMetrics && performanceMetrics.avg_execution_time_seconds) {
        const avgTime = Math.round(performanceMetrics.avg_execution_time_seconds);
        updateElement('avg-execution-time', `${avgTime}s`);
    }
    
    // Show/hide chart placeholders based on data
    const hasPerformanceData = analyticsData.trendData && analyticsData.trendData.length > 0;
    const performanceChart = document.getElementById('performance-chart');
    const performancePlaceholder = document.getElementById('performance-chart-placeholder');
    
    if (performanceChart && performancePlaceholder) {
        if (hasPerformanceData) {
            performanceChart.style.display = 'block';
            performancePlaceholder.style.display = 'none';
        } else {
            performanceChart.style.display = 'none';
            performancePlaceholder.style.display = 'block';
        }
    }
    
    const hasSuccessData = basicMetrics && basicMetrics.total_flows > 0;
    const successChart = document.getElementById('success-rate-chart');
    const successPlaceholder = document.getElementById('success-rate-chart-placeholder');
    
    if (successChart && successPlaceholder) {
        if (hasSuccessData) {
            successChart.style.display = 'block';
            successPlaceholder.style.display = 'none';
        } else {
            successChart.style.display = 'none';
            successPlaceholder.style.display = 'block';
        }
    }
    
    // Update recommendations
    updateRecommendations(analyticsData);
}

function updateElement(id, value) {
    const element = document.getElementById(id);
    if (element) {
        element.textContent = value;
    }
}

function updateRecommendations(analyticsData) {
    const recommendationsList = document.getElementById('recommendations-list');
    if (!recommendationsList) return;
    
    // For now, show basic recommendations based on analytics
    const basicMetrics = analyticsData.basicMetrics;
    const recommendations = [];
    
    if (basicMetrics) {
        const successRate = ((basicMetrics.completed_flows || 0) / (basicMetrics.total_flows || 1)) * 100;
        
        if (successRate < 90) {
            recommendations.push({
                priority: 'high',
                title: 'Low Success Rate',
                description: `Success rate is ${Math.round(successRate)}%`,
                suggestion: 'Investigate failed flows and improve error handling'
            });
        }
        
        if (basicMetrics.active_flows > 10) {
            recommendations.push({
                priority: 'medium',
                title: 'High Active Flow Count',
                description: `${basicMetrics.active_flows} active flows detected`,
                suggestion: 'Monitor system resources and consider flow scheduling'
            });
        }
    }
    
    // Render recommendations
    if (recommendations.length === 0) {
        recommendationsList.innerHTML = '<div class="text-center text-muted">No recommendations at this time</div>';
    } else {
        recommendationsList.innerHTML = recommendations.map(rec => `
            <div class="recommendation-item ${rec.priority}-priority">
                <div class="recommendation-title">${rec.title}</div>
                <div class="recommendation-description">${rec.description}</div>
                <div class="recommendation-suggestion">${rec.suggestion}</div>
            </div>
        `).join('');
    }
}

async function refreshAnalytics(timeRange = '24h') {
    try {
        console.log(`📊 Refreshing analytics for ${timeRange}...`);
        
        const response = await fetch(`/api/dashboard/flows/analytics?timeRange=${timeRange}`);
        const result = await response.json();
        
        if (result.success) {
            flowMonitoringState.analyticsData = result.data;
            updateAnalyticsUI(result.data);
            
            // Update charts if flow visualization is available
            if (typeof window.flowVisualization !== 'undefined') {
                window.flowVisualization.updateAnalyticsCharts(result.data);
            }
            
            console.log('✅ Analytics refreshed successfully');
        } else {
            console.error('Failed to refresh analytics:', result.error);
        }
        
    } catch (error) {
        console.error('Error refreshing analytics:', error);
    }
}

function showRecommendations() {
    if (flowMonitoringState.analyticsData) {
        // Show detailed recommendations modal
        const recommendations = flowMonitoringState.analyticsData.recommendations || [];
        
        if (recommendations.length === 0) {
            alert('No recommendations available at this time.');
            return;
        }
        
        const recommendationsText = recommendations.map(rec => 
            `${rec.priority.toUpperCase()} PRIORITY: ${rec.message}\n${rec.suggestion}`
        ).join('\n\n');
        
        alert(`Flow Recommendations:\n\n${recommendationsText}`);
    } else {
        alert('Analytics data not available. Please refresh the page.');
    }
}

// Helper function to create flow card HTML
function createFlowCardHTML(flow) {
    const flowId = flow.flowId || flow.id;
    const status = flow.status || 'unknown';
    const progress = calculateProgressPercentage(flow);
    
    return `
        <div class="flow-card" data-flow-id="${flowId}">
            <div class="flow-card-header">
                <h6 class="flow-card-title">${flow.name || flowId}</h6>
                <div class="flow-card-actions">
                    <button class="btn btn-sm btn-outline-primary" data-flow-action="view" data-flow-id="${flowId}" title="View Details">
                        <i class="fas fa-eye"></i>
                    </button>
                    ${status === 'active' ? `
                        <button class="btn btn-sm btn-outline-warning" data-flow-action="pause" data-flow-id="${flowId}" title="Pause">
                            <i class="fas fa-pause"></i>
                        </button>
                    ` : ''}
                    ${status === 'paused' ? `
                        <button class="btn btn-sm btn-outline-success" data-flow-action="resume" data-flow-id="${flowId}" title="Resume">
                            <i class="fas fa-play"></i>
                        </button>
                    ` : ''}
                    ${status === 'failed' ? `
                        <button class="btn btn-sm btn-outline-info" data-flow-action="retry" data-flow-id="${flowId}" title="Retry">
                            <i class="fas fa-redo"></i>
                        </button>
                    ` : ''}
                    <button class="btn btn-sm btn-outline-danger" data-flow-action="cancel" data-flow-id="${flowId}" title="Cancel">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
            </div>
            
            <div class="flow-card-body">
                <div class="progress-indicator">
                    <div class="circular-progress" style="--progress: ${progress}deg">
                        <span class="progress-percentage">${progress}%</span>
                    </div>
                    <div class="linear-progress">
                        <div class="linear-progress-bar" style="width: ${progress}%"></div>
                    </div>
                    <div class="progress-details">
                        <small class="text-muted">
                            ${flow.totalJobs ? `${flow.completedJobs || 0} / ${flow.totalJobs} jobs completed` : 'Progress tracking unavailable'}
                        </small>
                    </div>
                </div>
                
                <div class="flow-card-meta">
                    <small class="text-muted">
                        <i class="fas fa-clock me-1"></i>
                        ${formatDate(flow.createdAt || flow.startTime)}
                    </small>
                    <small class="text-muted ms-3">
                        <i class="fas fa-tasks me-1"></i>
                        ${flow.totalJobs || 0} jobs
                    </small>
                </div>
            </div>
        </div>
    `;
}

async function clearErrors() {
    if (confirm('Are you sure you want to clear all error statistics?')) {
        try {
            const response = await fetch('/api/dashboard/clear-errors', {
                method: 'POST'
            });
            const data = await response.json();
            
            if (data.success) {
                await refreshErrors();
                console.log('Error statistics cleared successfully');
            } else {
                throw new Error(data.error);
            }
        } catch (error) {
            console.error('Error clearing error statistics:', error);
            showError('Failed to clear error statistics: ' + error.message);
        }
    }
}

// Clear individual queue
async function clearQueue(queueName) {
    if (confirm(`Are you sure you want to clear all jobs from the ${queueName}? This action cannot be undone.`)) {
        try {
            console.log(`Clearing queue: ${queueName}`);
            
            const response = await fetch('/api/dashboard/clear-queue', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ queueName })
            });
            
            const data = await response.json();
            
            if (data.success) {
                console.log(`Queue ${queueName} cleared successfully`);
                // Refresh the queue stats to show updated counts
                await refreshQueueStats();
                showSuccess(`Queue ${queueName} cleared successfully`);
            } else {
                throw new Error(data.error || 'Failed to clear queue');
            }
        } catch (error) {
            console.error(`Error clearing queue ${queueName}:`, error);
            showError(`Failed to clear queue ${queueName}: ${error.message}`);
        }
    }
}

// Utility function to show success messages
function showSuccess(message) {
    // You can implement a toast notification or alert here
    console.log('SUCCESS:', message);
    // For now, we'll use a simple alert
    alert(message);
}

// Global variable to store current job being edited
let currentEditingJob = null;

// Open edit modal for scheduled job
function openEditModal(jobId) {
    console.log('Opening edit modal for job:', jobId);
    
    // Find the job in the current data
    const job = dashboardData.scheduledJobs.find(j => (j.jobId || j.name) === jobId);
    if (!job) {
        showError('Job not found');
        return;
    }
    
    currentEditingJob = job;
    
    // Populate modal fields
    document.getElementById('editJobName').value = job.name;
    document.getElementById('editJobDescription').value = job.description;
    document.getElementById('editCurrentNextRun').value = job.nextRunFormatted || job.nextRun || 'Unknown';
    
    // Set default time to current next run time in EST
    if (job.nextRunTimestamp) {
        // Get the time in EST timezone - use separate calls for reliability
        const nextRunDate = new Date(job.nextRunTimestamp);
        
        // Get hours and minutes directly in EST timezone
        const hours = parseInt(nextRunDate.toLocaleString('en-US', { 
            timeZone: 'America/New_York',
            hour12: false,
            hour: '2-digit'
        }));
        
        const minutes = parseInt(nextRunDate.toLocaleString('en-US', { 
            timeZone: 'America/New_York',
            minute: '2-digit'
        }));
        
        document.getElementById('editNewTimeHours').value = hours;
        document.getElementById('editNewTimeMinutes').value = minutes;
        console.log('Pre-filled time (24h EST):', `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`);
    } else {
        // Default to current EST time + 1 hour
        const now = new Date();
        const estNow = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' }));
        const defaultTime = new Date(estNow.getTime() + 60 * 60 * 1000);
        const hours = defaultTime.getHours();
        const minutes = defaultTime.getMinutes();
        
        document.getElementById('editNewTimeHours').value = hours;
        document.getElementById('editNewTimeMinutes').value = minutes;
        console.log('Default time (24h EST, +1 hour):', `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`);
    }
    
    // Set default schedule type to daily
    document.getElementById('editScheduleType').value = 'daily';
    
    // Show the modal
    $('#editScheduledJobModal').modal('show');
}

// Save scheduled job changes
async function saveScheduledJob() {
    if (!currentEditingJob) {
        showError('No job selected for editing');
        return;
    }
    
    const hoursInput = document.getElementById('editNewTimeHours').value;
    const minutesInput = document.getElementById('editNewTimeMinutes').value;
    const scheduleType = document.getElementById('editScheduleType').value;
    
    if (!hoursInput && hoursInput !== 0) {
        showError('Please select hours (0-23)');
        return;
    }
    
    if (!minutesInput && minutesInput !== 0) {
        showError('Please select minutes (0-59)');
        return;
    }
    
    // Validate ranges
    const hours = parseInt(hoursInput);
    const minutes = parseInt(minutesInput);
    
    if (hours < 0 || hours > 23) {
        showError('Hours must be between 0 and 23');
        return;
    }
    
    if (minutes < 0 || minutes > 59) {
        showError('Minutes must be between 0 and 59');
        return;
    }
    
    try {
        // Show loading state
        const saveBtn = document.getElementById('saveScheduledJobBtn');
        const originalText = saveBtn.innerHTML;
        saveBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving...';
        saveBtn.disabled = true;
        
        // PURE EST - NO CONVERSIONS AT ALL
        // Get current date/time in EST using string manipulation only
        const now = new Date();
        const estDateString = now.toLocaleDateString('en-US', { timeZone: 'America/New_York' });
        const estTimeString = now.toLocaleTimeString('en-US', { 
            timeZone: 'America/New_York',
            hour12: false,
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        });
        
        // Parse current EST date parts (MM/DD/YYYY)
        const [currentMonth, currentDay, currentYear] = estDateString.split('/');
        
        // Parse current EST time parts (HH:MM:SS)
        const [currentHour, currentMinute, currentSecond] = estTimeString.split(':').map(n => parseInt(n));
        
        // Determine if selected time is in the future or past
        const selectedTimeInMinutes = (hours * 60) + minutes;
        const currentTimeInMinutes = (currentHour * 60) + currentMinute;
        
        // Calculate target date (today or tomorrow)
        let targetYear = parseInt(currentYear);
        let targetMonth = parseInt(currentMonth);
        let targetDay = parseInt(currentDay);
        
        if (selectedTimeInMinutes <= currentTimeInMinutes) {
            // Time has passed today, schedule for tomorrow
            targetDay += 1;
            
            // Handle month/year overflow
            const daysInMonth = new Date(targetYear, targetMonth, 0).getDate();
            if (targetDay > daysInMonth) {
                targetDay = 1;
                targetMonth += 1;
                if (targetMonth > 12) {
                    targetMonth = 1;
                    targetYear += 1;
                }
            }
            console.log(`Selected time ${hours}:${minutes} has passed. Scheduling for tomorrow.`);
        } else {
            console.log(`Selected time ${hours}:${minutes} is in the future. Scheduling for today.`);
        }
        
        // Format as YYYY-MM-DD HH:MM:SS in EST (pure string, no conversion)
        const monthStr = String(targetMonth).padStart(2, '0');
        const dayStr = String(targetDay).padStart(2, '0');
        const hoursStr = String(hours).padStart(2, '0');
        const minutesStr = String(minutes).padStart(2, '0');
        const apiDateTime = `${targetYear}-${monthStr}-${dayStr} ${hoursStr}:${minutesStr}:00`;
        
        console.log('═══════════════════════════════════════');
        console.log('Updating job:', currentEditingJob.jobId || currentEditingJob.name);
        console.log('Current EST date:', estDateString);
        console.log('Current EST time:', estTimeString);
        console.log('Selected time (24h):', `${hoursStr}:${minutesStr}`);
        console.log('Target EST date/time:', apiDateTime);
        console.log('Schedule for:', selectedTimeInMinutes <= currentTimeInMinutes ? 'TOMORROW' : 'TODAY');
        console.log('═══════════════════════════════════════');
        
        const response = await fetch('/api/dashboard/update-scheduled-job', {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                jobId: currentEditingJob.jobId || currentEditingJob.name,
                newDateTime: apiDateTime
            })
        });
        
        const data = await response.json();
        
        if (data.success) {
            console.log('Job updated successfully:', data);
            showSuccess(`Job "${currentEditingJob.name}" updated successfully`);
            
            // Close modal
            $('#editScheduledJobModal').modal('hide');
            
            // Refresh the scheduled jobs data
            await refreshScheduledJobs();
        } else {
            throw new Error(data.error || 'Failed to update job');
        }
        
    } catch (error) {
        console.error('Error updating scheduled job:', error);
        showError('Failed to update job: ' + error.message);
    } finally {
        // Restore button state
        const saveBtn = document.getElementById('saveScheduledJobBtn');
        saveBtn.innerHTML = '<i class="fas fa-save"></i> Save Changes';
        saveBtn.disabled = false;
    }
}

// Convert datetime-local to EST format
function convertDateTimeToEST(dateTimeLocal) {
    const date = new Date(dateTimeLocal);
    return date.toLocaleString('en-US', {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    });
}

// Format time in EST for display
function formatTimeInEST(timestamp) {
    if (!timestamp) return 'Unknown';
    
    const date = new Date(timestamp);
    return date.toLocaleString('en-US', {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    }) + ' EST';
}

// Toggle job status
async function toggleJobStatus(jobId, enabled) {
    try {
        console.log(`Toggling job ${jobId} to ${enabled ? 'enabled' : 'disabled'}`);
        
        const response = await fetch('/api/dashboard/toggle-job-status', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                jobId: jobId,
                enabled: enabled
            })
        });
        
        const data = await response.json();
        
        if (data.success) {
            console.log(`Job ${jobId} ${enabled ? 'enabled' : 'disabled'} successfully`);
            showSuccess(`Job "${jobId}" ${enabled ? 'enabled' : 'disabled'} successfully`);
            
            // Update the toggle text
            const toggleLabel = document.querySelector(`label[for="toggle-${jobId}"] .toggle-text`);
            if (toggleLabel) {
                toggleLabel.textContent = enabled ? 'Enabled' : 'Inactive';
            }
            
            // Refresh the scheduled jobs data to get updated status
            await refreshScheduledJobs();
        } else {
            throw new Error(data.error || 'Failed to toggle job status');
        }
        
    } catch (error) {
        console.error('Error toggling job status:', error);
        showError('Failed to toggle job status: ' + error.message);
        
        // Revert the toggle state on error
        const toggleInput = document.getElementById(`toggle-${jobId}`);
        if (toggleInput) {
            toggleInput.checked = !enabled;
            const toggleLabel = document.querySelector(`label[for="toggle-${jobId}"] .toggle-text`);
            if (toggleLabel) {
                toggleLabel.textContent = !enabled ? 'Enabled' : 'Inactive';
            }
        }
    }
}

// Check scheduler status and update UI (Phase 3)
async function checkSchedulerStatus() {
    try {
        const response = await fetch('/api/dashboard/scheduler-status');
        const result = await response.json();
        
        if (result.success && result.data) {
            const status = result.data;
            
            // Update UI based on scheduler status
            if (!status.canEdit) {
                // Disable all edit buttons
                document.querySelectorAll('.btn-outline-primary[onclick^="openEditModal"]').forEach(btn => {
                    btn.disabled = true;
                    btn.title = 'Scheduler is not available - editing disabled';
                    btn.classList.add('btn-secondary');
                    btn.classList.remove('btn-outline-primary');
                });
                
                // Show warning banner
                showSchedulerWarning(status);
            } else {
                // Enable all edit buttons
                document.querySelectorAll('button[onclick^="openEditModal"]').forEach(btn => {
                    btn.disabled = false;
                    btn.title = 'Edit next run time';
                    btn.classList.add('btn-outline-primary');
                    btn.classList.remove('btn-secondary');
                });
                
                // Hide warning banner
                hideSchedulerWarning();
            }
        }
    } catch (error) {
        console.error('Error checking scheduler status:', error);
    }
}

// Show scheduler warning banner
function showSchedulerWarning(status) {
    const warningDiv = document.getElementById('schedulerWarning');
    if (!warningDiv) return;
    
    const messageSpan = document.getElementById('schedulerWarningMessage');
    const recoverySpan = document.getElementById('schedulerRecoveryInfo');
    
    if (messageSpan) {
        messageSpan.textContent = 'The job scheduler is currently not running. Job editing is disabled.';
    }
    
    if (recoverySpan && status.autoRecoveryEnabled) {
        recoverySpan.textContent = `Auto-recovery active (attempt ${status.recoveryAttempts}/3)`;
    } else if (recoverySpan && !status.autoRecoveryEnabled) {
        recoverySpan.innerHTML = '<strong class="text-danger">Auto-recovery disabled - manual intervention required</strong>';
    }
    
    warningDiv.style.display = 'block';
}

// Hide scheduler warning banner
function hideSchedulerWarning() {
    const warningDiv = document.getElementById('schedulerWarning');
    if (warningDiv) {
        warningDiv.style.display = 'none';
    }
}

// Initialize modal event listeners
document.addEventListener('DOMContentLoaded', function() {
    // Check scheduler status on load (Phase 3)
    checkSchedulerStatus();
    
    // Phase 0: Register scheduler status polling with SessionManager
    // Recheck scheduler status every 30 seconds
    const schedulerStatusInterval = setInterval(checkSchedulerStatus, 30000);
    if (window.sessionManager) {
        window.sessionManager.registerPollingInterval(schedulerStatusInterval);
    }
    
    // Phase 0: Listen for session-invalid event to stop polling
    window.addEventListener('session-invalid', function() {
        console.log('🛑 [SCHEDULER-STATUS] Session invalid event received, stopping polling...');
        if (schedulerStatusInterval) clearInterval(schedulerStatusInterval);
    });
    
    // Add event listener for save button
    document.getElementById('saveScheduledJobBtn').addEventListener('click', saveScheduledJob);
    
    // Add event listener for modal close to reset state
    $('#editScheduledJobModal').on('hidden.bs.modal', function() {
        currentEditingJob = null;
        document.getElementById('editScheduledJobForm').reset();
    });
    
    // Add validation for number inputs
    const hoursInput = document.getElementById('editNewTimeHours');
    const minutesInput = document.getElementById('editNewTimeMinutes');
    
    if (hoursInput) {
        // Enforce 0-23 range for hours
        hoursInput.addEventListener('change', function(e) {
            let value = parseInt(e.target.value);
            if (isNaN(value) || value < 0) {
                e.target.value = 0;
            } else if (value > 23) {
                e.target.value = 23;
            }
        });
        
        // Auto-pad with leading zero on blur
        hoursInput.addEventListener('blur', function(e) {
            if (e.target.value) {
                e.target.value = String(parseInt(e.target.value)).padStart(2, '0');
            }
        });
    }
    
    if (minutesInput) {
        // Enforce 0-59 range for minutes
        minutesInput.addEventListener('change', function(e) {
            let value = parseInt(e.target.value);
            if (isNaN(value) || value < 0) {
                e.target.value = 0;
            } else if (value > 59) {
                e.target.value = 59;
            }
        });
        
        // Auto-pad with leading zero on blur
        minutesInput.addEventListener('blur', function(e) {
            if (e.target.value) {
                e.target.value = String(parseInt(e.target.value)).padStart(2, '0');
            }
        });
    }
});

// Phase 2.4: Flow Execution History Functions
async function fetchFlowHistory() {
    try {
        const response = await fetch('/api/dashboard/flow-history');
        const data = await response.json();
        
        if (data.success) {
            return data.data.executions;
        }
        return [];
    } catch (error) {
        console.error('Error fetching flow history:', error);
        return [];
    }
}

function formatDateTime(datetimeString) {
    if (!datetimeString) return 'Running...';
    
    // Parse the datetime string (from database UTC) and convert to EST
    const date = new Date(datetimeString);
    
    // Format in EST timezone using Intl.DateTimeFormat for accurate conversion
    const options = {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    };
    
    const formatter = new Intl.DateTimeFormat('en-US', options);
    const parts = formatter.formatToParts(date);
    
    const year = parts.find(p => p.type === 'year').value;
    const month = parts.find(p => p.type === 'month').value;
    const day = parts.find(p => p.type === 'day').value;
    const hours = parts.find(p => p.type === 'hour').value;
    const minutes = parts.find(p => p.type === 'minute').value;
    
    return `${year}-${month}-${day} ${hours}:${minutes} EST`;
}

function formatDateTimeWithSeconds(datetimeString) {
    if (!datetimeString) return 'N/A';
    
    // Parse the datetime string (from database UTC) and convert to EST
    const date = new Date(datetimeString);
    
    // Format in EST timezone using Intl.DateTimeFormat for accurate conversion
    const options = {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    };
    
    const formatter = new Intl.DateTimeFormat('en-US', options);
    const parts = formatter.formatToParts(date);
    
    const year = parts.find(p => p.type === 'year').value;
    const month = parts.find(p => p.type === 'month').value;
    const day = parts.find(p => p.type === 'day').value;
    const hours = parts.find(p => p.type === 'hour').value;
    const minutes = parts.find(p => p.type === 'minute').value;
    const seconds = parts.find(p => p.type === 'second').value;
    
    return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

function renderFlowHistory(executions) {
    const tbody = document.getElementById('flow-history-tbody');
    if (!tbody) return;
    
    if (!executions || executions.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="6" class="text-center text-muted">
                    <i class="fas fa-inbox fa-2x mb-2"></i><br>
                    No flow execution history available
                </td>
            </tr>
        `;
        return;
    }
    
    // Phase 3: Render flow execution history with real-time job completion counts
    // Phase 1: Each flow appears as a single row (UPSERT pattern)
    // Phase 2b: Job completion counts update in real-time as jobs complete
    tbody.innerHTML = executions.map(exec => {
        const isRunning = !exec.flow_end_time;
        const rowClass = isRunning ? 'table-info' : ''; // Highlight running flows
        
        return `
        <tr class="${rowClass}">
            <td>${exec.flow_name || 'N/A'}</td>
            <td>${formatDateTime(exec.flow_start_time)}</td>
            <td>${exec.last_job_run_time ? formatDateTimeWithSeconds(exec.last_job_run_time) : 'N/A'}</td>
            <td>${exec.total_jobs_completed || 0}</td>
            <td>${exec.total_jobs_failed || 0}</td>
            <td>${exec.flow_end_time ? formatDateTime(exec.flow_end_time) : '<span class="badge badge-warning">Running...</span>'}</td>
        </tr>
    `;
    }).join('');
}

// Phase 3.1: Update execution metrics (concurrent flows, execution times)
async function updateExecutionMetrics() {
    try {
        const response = await fetch('/api/dashboard/execution-metrics?timeRange=24h');
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }
        
        const result = await response.json();
        
        // Check for error response
        if (!result.success) {
            throw new Error(result.error || 'API returned unsuccessful response');
        }
        
        // Handle missing data gracefully
        if (!result.data) {
            console.warn('Execution metrics API returned no data');
            // Set default values instead of error
            const concurrentElement = document.getElementById('concurrent-flows');
            const peakElement = document.getElementById('peak-concurrent-flows');
            const avgTimeElement = document.getElementById('avg-execution-time');
            const execCountElement = document.getElementById('execution-count');
            
            if (concurrentElement) concurrentElement.textContent = '0';
            if (peakElement) peakElement.textContent = '0';
            if (avgTimeElement) avgTimeElement.textContent = 'N/A';
            if (execCountElement) execCountElement.textContent = '0';
            return;
        }
        
        const metrics = result.data;
        
        // Update concurrent flows
        const concurrentElement = document.getElementById('concurrent-flows');
        const peakElement = document.getElementById('peak-concurrent-flows');
        if (concurrentElement) {
            const current = metrics.concurrent?.current ?? metrics.concurrent?.databaseCount ?? 0;
            concurrentElement.textContent = current;
        }
        if (peakElement) {
            const peak = metrics.concurrent?.peak ?? 0;
            peakElement.textContent = peak;
        }
        
        // Update average execution time
        const avgTimeElement = document.getElementById('avg-execution-time');
        const execCountElement = document.getElementById('execution-count');
        if (avgTimeElement) {
            const avgDuration = metrics.execution?.averageDuration || 'N/A';
            avgTimeElement.textContent = avgDuration;
        }
        if (execCountElement) {
            const execCount = metrics.execution?.executionCount ?? 0;
            execCountElement.textContent = execCount;
        }
        
    } catch (error) {
        console.error('Error updating execution metrics:', error);
        // Set default values instead of "Error" text
        const concurrentElement = document.getElementById('concurrent-flows');
        const peakElement = document.getElementById('peak-concurrent-flows');
        const avgTimeElement = document.getElementById('avg-execution-time');
        const execCountElement = document.getElementById('execution-count');
        
        if (concurrentElement) concurrentElement.textContent = '0';
        if (peakElement) peakElement.textContent = '-';
        if (avgTimeElement) avgTimeElement.textContent = 'N/A';
        if (execCountElement) execCountElement.textContent = '0';
    }
}

// Phase 3.1: Update resource usage (DB pool, memory)
async function updateResourceUsage() {
    try {
        const response = await fetch('/api/dashboard/resource-usage');
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }
        
        const result = await response.json();
        
        // Check for error response
        if (!result.success) {
            throw new Error(result.error || 'API returned unsuccessful response');
        }
        
        // Handle missing data gracefully
        if (!result.data) {
            console.warn('Resource usage API returned no data');
            // Set default values instead of error
            const dbPoolElement = document.getElementById('db-pool-usage');
            const dbPoolDetailElement = document.getElementById('db-pool-detail');
            const dbPoolProgressElement = document.getElementById('db-pool-progress');
            const memoryElement = document.getElementById('memory-usage');
            const memoryDetailElement = document.getElementById('memory-detail');
            const memoryProgressElement = document.getElementById('memory-progress');
            
            if (dbPoolElement) dbPoolElement.textContent = '0%';
            if (dbPoolDetailElement) dbPoolDetailElement.textContent = '0/30 active';
            if (dbPoolProgressElement) {
                dbPoolProgressElement.style.width = '0%';
                dbPoolProgressElement.className = 'progress-bar bg-info';
            }
            if (memoryElement) memoryElement.textContent = '0%';
            if (memoryDetailElement) memoryDetailElement.textContent = '0MB / 0MB';
            if (memoryProgressElement) {
                memoryProgressElement.style.width = '0%';
                memoryProgressElement.className = 'progress-bar bg-secondary';
            }
            return;
        }
        
        const resources = result.data;
        
        // Update database pool usage
        const dbPoolElement = document.getElementById('db-pool-usage');
        const dbPoolDetailElement = document.getElementById('db-pool-detail');
        const dbPoolProgressElement = document.getElementById('db-pool-progress');
        
        if (dbPoolElement) {
            const db = resources.database || {};
            const usagePercent = db.usagePercent ?? 0;
            dbPoolElement.textContent = `${usagePercent}%`;
            
            if (dbPoolDetailElement) {
                // Show active connections prominently since usagePercent is now based on active connections
                // This provides a more stable metric by excluding idle connections
                const total = db.total ?? 0;
                const active = db.active ?? 0;
                const max = db.max ?? 30;
                // Display format: "2/30 active (6 total)" - active first since percentage is based on active
                if (active !== total && total > 0) {
                    dbPoolDetailElement.textContent = `${active}/${max} active (${total} total)`;
                } else {
                    dbPoolDetailElement.textContent = `${active}/${max} active`;
                }
            }
            
            if (dbPoolProgressElement) {
                dbPoolProgressElement.style.width = `${usagePercent}%`;
                // Color based on usage
                if (usagePercent >= 85) {
                    dbPoolProgressElement.className = 'progress-bar bg-danger';
                } else if (usagePercent >= 70) {
                    dbPoolProgressElement.className = 'progress-bar bg-warning';
                } else {
                    dbPoolProgressElement.className = 'progress-bar bg-info';
                }
            }
        }
        
        // Update memory usage
        const memoryElement = document.getElementById('memory-usage');
        const memoryDetailElement = document.getElementById('memory-detail');
        const memoryProgressElement = document.getElementById('memory-progress');
        
        if (memoryElement) {
            const mem = resources.memory || {};
            const usagePercent = mem.usagePercent ?? 0;
            memoryElement.textContent = `${usagePercent}%`;
            
            if (memoryDetailElement) {
                // Show heap used vs max heap (not current allocation)
                const heapUsed = mem.heapUsed ?? 0;
                const heapMax = mem.heapMax ?? mem.heapTotal ?? 0;
                const rss = mem.rss ?? 0;
                // Display format: "38MB / 512MB (RSS: 42MB)" to show both heap and total process memory
                if (rss > 0 && rss !== heapUsed) {
                    memoryDetailElement.textContent = `${heapUsed}MB / ${heapMax}MB (RSS: ${rss}MB)`;
                } else {
                    memoryDetailElement.textContent = `${heapUsed}MB / ${heapMax}MB`;
                }
            }
            
            if (memoryProgressElement) {
                memoryProgressElement.style.width = `${usagePercent}%`;
                // Color based on usage
                if (usagePercent >= 85) {
                    memoryProgressElement.className = 'progress-bar bg-danger';
                } else if (usagePercent >= 70) {
                    memoryProgressElement.className = 'progress-bar bg-warning';
                } else {
                    memoryProgressElement.className = 'progress-bar bg-secondary';
                }
            }
        }
        
    } catch (error) {
        console.error('Error updating resource usage:', error);
        // Set default values instead of "Error" text
        const dbPoolElement = document.getElementById('db-pool-usage');
        const dbPoolDetailElement = document.getElementById('db-pool-detail');
        const dbPoolProgressElement = document.getElementById('db-pool-progress');
        const memoryElement = document.getElementById('memory-usage');
        const memoryDetailElement = document.getElementById('memory-detail');
        const memoryProgressElement = document.getElementById('memory-progress');
        
        if (dbPoolElement) dbPoolElement.textContent = '0%';
        if (dbPoolDetailElement) dbPoolDetailElement.textContent = '0/30 active';
        if (dbPoolProgressElement) {
            dbPoolProgressElement.style.width = '0%';
            dbPoolProgressElement.className = 'progress-bar bg-info';
        }
        if (memoryElement) memoryElement.textContent = '0%';
        if (memoryDetailElement) memoryDetailElement.textContent = '0MB / 0MB';
        if (memoryProgressElement) {
            memoryProgressElement.style.width = '0%';
            memoryProgressElement.className = 'progress-bar bg-secondary';
        }
    }
}

async function updateFlowHistory() {
    try {
        const executions = await fetchFlowHistory();
        renderFlowHistory(executions);
    } catch (error) {
        console.error('Error updating flow history:', error);
        const tbody = document.getElementById('flow-history-tbody');
        if (tbody) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="5" class="text-center text-danger">
                        <i class="fas fa-exclamation-triangle"></i> Error loading flow history
                    </td>
                </tr>
            `;
        }
    }
}

// Worker Status Functions - Phase 1, Step 8
async function updateWorkerStatus() {
  try {
    const response = await fetch('/api/workers/status');
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    const data = await response.json();
    
    const container = document.getElementById('worker-status-container');
    if (!container) return;
    
    if (!data.workers) {
      container.innerHTML = '<div class="col-12 text-center text-muted py-3">No worker data available</div>';
      return;
    }
    
    const workerCards = Object.entries(data.workers).map(([key, worker]) => {
      const statusClass = worker.running ? 'running' : 'stopped';
      const badgeClass = worker.running ? 'running' : 'stopped';
      const statusText = worker.running ? 'Running' : 'Stopped';
      const icon = worker.running ? 'fa-check-circle' : 'fa-times-circle';
      
      return `
        <div class="col-md-6 col-lg-4">
          <div class="worker-status-card ${statusClass}">
            <div class="worker-status-header">
              <h6 class="worker-status-name">${worker.name}</h6>
              <span class="worker-status-badge ${badgeClass}" aria-label="Worker status: ${statusText}">
                <i class="fas ${icon} me-1" aria-hidden="true"></i>${statusText}
              </span>
            </div>
            <div class="worker-status-details">
              <div class="worker-status-details-item">
                <i class="fas fa-list-alt"></i>
                <span>Queue: ${worker.queue}</span>
              </div>
              ${worker.queueStats && !worker.queueStats.error ? `
                <div class="worker-status-details-item">
                  <i class="fas fa-tasks"></i>
                  <span>Active: ${worker.queueStats.active || 0}</span>
                </div>
                <div class="worker-status-details-item">
                  <i class="fas fa-clock"></i>
                  <span>Waiting: ${worker.queueStats.waiting || 0}</span>
                </div>
                <div class="worker-status-details-item">
                  <i class="fas fa-exclamation-triangle"></i>
                  <span>Stalled: ${worker.queueStats.stalled || 0}</span>
                </div>
              ` : ''}
            </div>
          </div>
        </div>
      `;
    }).join('');
    
    container.innerHTML = workerCards || '<div class="col-12 text-center text-muted py-3">No workers found</div>';
    
  } catch (error) {
    console.error('Error updating worker status:', error);
    const container = document.getElementById('worker-status-container');
    if (container) {
      container.innerHTML = `
        <div class="col-12 text-center text-danger py-3">
          <i class="fas fa-exclamation-triangle me-2"></i>
          Error loading worker status: ${error.message}
        </div>
      `;
    }
  }
}

function refreshWorkerStatus() {
  updateWorkerStatus();
}

// Auto-refresh worker status every 10-15 seconds (faster detection)
let workerStatusInterval;
let lastUpdateTime = 0;
const POLL_INTERVAL = 12000; // 12 seconds (between 10-15s recommendation)

function startWorkerStatusPolling() {
  updateWorkerStatus(); // Initial load
  workerStatusInterval = setInterval(() => {
    // Debounce: Don't update if last update was < 5 seconds ago
    const now = Date.now();
    if (now - lastUpdateTime > 5000) {
      updateWorkerStatus();
      lastUpdateTime = now;
    }
  }, POLL_INTERVAL);
  
  // Phase 0: Register worker status polling with SessionManager
  if (window.sessionManager && workerStatusInterval) {
    window.sessionManager.registerPollingInterval(workerStatusInterval);
  }
  
  // Phase 0: Listen for session-invalid event to stop polling
  window.addEventListener('session-invalid', function() {
    console.log('🛑 [WORKER-STATUS] Session invalid event received, stopping polling...');
    if (workerStatusInterval) {
      clearInterval(workerStatusInterval);
      workerStatusInterval = null;
    }
  });
}

function stopWorkerStatusPolling() {
  if (workerStatusInterval) {
    clearInterval(workerStatusInterval);
  }
}

// Stop polling when page is hidden
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopWorkerStatusPolling();
  } else {
    startWorkerStatusPolling();
  }
});
