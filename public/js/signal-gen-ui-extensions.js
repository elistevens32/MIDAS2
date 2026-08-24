/**
 * Signal Gen UI Extensions
 * Phase 8.12: Additional UI Recommendations
 * 
 * Provides additional UI features:
 * - Signal Gen Status Badge in topbar
 * - Quick Actions Panel
 * - Signal Gen Logs Viewer
 * - TSN Filter Configuration Panel
 * - Deployment Details Modal
 */

/**
 * Initialize Signal Gen UI Extensions
 */
$(document).ready(function() {
    console.log('Signal Gen UI Extensions: Initializing...');
    
    // Initialize Signal Gen Status Badge
    initializeSignalGenStatusBadge();
    
    // Initialize Quick Actions Panel
    initializeQuickActionsPanel();
    
    // Initialize Logs Viewer
    initializeLogsViewer();
    
    // Initialize TSN Filter Configuration Panel
    initializeTSNConfigPanel();
    
    // Set up auto-refresh for status badge
    setInterval(updateSignalGenStatusBadge, 30000); // Every 30 seconds
    
    console.log('✅ Signal Gen UI Extensions initialized');
});

/**
 * Phase 8.12: Initialize Signal Gen Status Badge
 */
function initializeSignalGenStatusBadge() {
    // Update status badge on page load
    updateSignalGenStatusBadge();
    
    // Register with real-time updates if available
    if (window.signalGenRealTime) {
        window.signalGenRealTime.registerUpdateCallback(updateSignalGenStatusBadge);
    }
}

/**
 * Update Signal Gen Status Badge
 */
async function updateSignalGenStatusBadge() {
    try {
        const response = await fetch('/api/signal-gen/overview');
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const data = await response.json();
        
        const badge = $('#signalGenStatusBadge');
        const overallStatus = $('#signalGenOverallStatus');
        const activeDeployments = $('#signalGenActiveDeployments');
        const pausedDeployments = $('#signalGenPausedDeployments');
        const signals24h = $('#signalGenSignals24h');
        
        // Update badge color based on status
        badge.removeClass('badge-success badge-warning badge-danger badge-secondary');
        
        if (data.pausedDeployments > 0 && data.activeDeployments === 0) {
            // All paused
            badge.addClass('badge-warning');
            overallStatus.removeClass('badge-success badge-danger').addClass('badge-warning').text('Paused');
        } else if (data.pausedDeployments > 0) {
            // Some paused
            badge.addClass('badge-warning');
            overallStatus.removeClass('badge-success badge-danger').addClass('badge-warning').text('Partial');
        } else if (data.activeDeployments > 0) {
            // All operational
            badge.addClass('badge-success');
            overallStatus.removeClass('badge-warning badge-danger').addClass('badge-success').text('Healthy');
        } else {
            // No active deployments
            badge.addClass('badge-secondary');
            overallStatus.removeClass('badge-success badge-warning').addClass('badge-secondary').text('Inactive');
        }
        
        // Update details
        activeDeployments.text(data.activeDeployments || 0);
        pausedDeployments.text(data.pausedDeployments || 0);
        signals24h.text(data.signals24h || 0);
        
    } catch (error) {
        console.error('Error updating Signal Gen status badge:', error);
        const badge = $('#signalGenStatusBadge');
        badge.removeClass('badge-success badge-warning badge-danger').addClass('badge-secondary');
    }
}

/**
 * Phase 8.12: Initialize Quick Actions Panel
 */
function initializeQuickActionsPanel() {
    // Panel is hidden by default, toggle button shows/hides it
    // Styling handled in CSS
}

/**
 * Toggle Quick Actions Panel
 */
function toggleQuickActions() {
    const panel = $('#quickActionsPanel');
    const button = $('#quickActionsButton');
    
    if (panel.is(':visible')) {
        panel.fadeOut(200);
        button.removeClass('active');
    } else {
        panel.fadeIn(200);
        button.addClass('active');
    }
}

/**
 * Pause All Deployments
 */
async function pauseAllDeployments() {
    if (!confirm('Are you sure you want to pause all deployments?')) {
        return;
    }
    
    try {
        const response = await fetch('/api/signal-gen/deployments?filter=active');
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const deployments = await response.json();
        
        const pausePromises = deployments.map(deployment => 
            fetch(`/api/signal-gen/deployment/${deployment.id}/pause`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reason: 'Manual pause all' })
            })
        );
        
        await Promise.all(pausePromises);
        
        alert('All deployments paused successfully');
        if (window.signalGenRealTime) {
            window.signalGenRealTime.refresh();
        }
    } catch (error) {
        console.error('Error pausing all deployments:', error);
        alert('Error pausing deployments: ' + error.message);
    }
}

/**
 * Resume All Deployments
 */
async function resumeAllDeployments() {
    if (!confirm('Are you sure you want to resume all paused deployments?')) {
        return;
    }
    
    try {
        const response = await fetch('/api/signal-gen/deployments?filter=paused');
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const deployments = await response.json();
        
        const resumePromises = deployments.map(deployment => 
            fetch(`/api/signal-gen/deployment/${deployment.id}/resume`, {
                method: 'POST'
            })
        );
        
        await Promise.all(resumePromises);
        
        alert('All deployments resumed successfully');
        if (window.signalGenRealTime) {
            window.signalGenRealTime.refresh();
        }
    } catch (error) {
        console.error('Error resuming all deployments:', error);
        alert('Error resuming deployments: ' + error.message);
    }
}

/**
 * Emergency Pause All Signals
 */
async function emergencyPauseAll() {
    if (!confirm('⚠️ EMERGENCY PAUSE: This will pause ALL signal generation immediately. Continue?')) {
        return;
    }
    
    const reason = prompt('Enter reason for emergency pause (optional):') || 'EMERGENCY_PAUSE';
    
    try {
        const response = await fetch('/api/v1/signal-gen/pause-all', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reason })
        });
        
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        
        const result = await response.json();
        alert('✅ Emergency pause activated: ' + result.message);
        
        if (window.signalGenRealTime) {
            window.signalGenRealTime.refresh();
        }
        
        // Update status badge
        updateSignalGenStatusBadge();
    } catch (error) {
        console.error('Error in emergency pause:', error);
        alert('Error activating emergency pause: ' + error.message);
    }
}

/**
 * Clear Signal Gen Cache
 */
async function clearSignalGenCache() {
    if (!confirm('Are you sure you want to clear the Signal Gen cache? This may temporarily slow down signal generation.')) {
        return;
    }
    
    try {
        // This would call a cache clearing endpoint if it exists
        // For now, just show a message
        alert('Cache clearing functionality will be implemented when cache management API is available.');
    } catch (error) {
        console.error('Error clearing cache:', error);
        alert('Error clearing cache: ' + error.message);
    }
}

/**
 * Phase 8.12: Initialize Logs Viewer
 */
function initializeLogsViewer() {
    // Load logs on initialization
    loadLogs();
    
    // Set up auto-refresh
    setInterval(loadLogs, 60000); // Every minute
}

/**
 * Toggle Logs Viewer
 */
function toggleLogsViewer() {
    const body = $('#logsViewerBody');
    const chevron = $('#logsViewerChevron');
    
    if (body.is(':visible')) {
        body.slideUp(200);
        chevron.removeClass('fa-chevron-up').addClass('fa-chevron-down');
    } else {
        body.slideDown(200);
        chevron.removeClass('fa-chevron-down').addClass('fa-chevron-up');
        loadLogs(); // Reload logs when expanded
    }
}

/**
 * Load Signal Gen Logs
 */
async function loadLogs() {
    try {
        // For now, we'll simulate logs or fetch from a logs endpoint if available
        // In production, this would fetch from /api/signal-gen/logs
        
        const container = $('#logsContainer');
        container.html('<div class="text-center text-muted py-3"><i class="fas fa-spinner fa-spin"></i> Loading logs...</div>');
        
        // Simulated logs for now - replace with actual API call when available
        const logs = [
            { timestamp: new Date().toISOString(), level: 'info', message: 'Signal Gen system operational' },
            { timestamp: new Date(Date.now() - 60000).toISOString(), level: 'info', message: 'Processing deployment 1' },
            { timestamp: new Date(Date.now() - 120000).toISOString(), level: 'warn', message: 'TSN filter blocked signal' }
        ];
        
        renderLogs(logs);
        
    } catch (error) {
        console.error('Error loading logs:', error);
        $('#logsContainer').html('<div class="text-center text-danger py-3">Error loading logs</div>');
    }
}

/**
 * Render Logs
 */
function renderLogs(logs) {
    const container = $('#logsContainer');
    const levelFilter = $('#logsLevelFilter').val();
    const searchTerm = $('#logsSearch').val().toLowerCase();
    
    let filteredLogs = logs;
    
    // Filter by level
    if (levelFilter !== 'all') {
        filteredLogs = filteredLogs.filter(log => log.level === levelFilter);
    }
    
    // Filter by search term
    if (searchTerm) {
        filteredLogs = filteredLogs.filter(log => 
            log.message.toLowerCase().includes(searchTerm) ||
            log.timestamp.toLowerCase().includes(searchTerm)
        );
    }
    
    // Update count badge
    $('#logsCountBadge').text(filteredLogs.length);
    
    if (filteredLogs.length === 0) {
        container.html('<div class="text-center text-muted py-3">No logs found</div>');
        return;
    }
    
    const logsHtml = filteredLogs.map(log => {
        const levelBadge = {
            'info': '<span class="badge badge-info">INFO</span>',
            'warn': '<span class="badge badge-warning">WARN</span>',
            'error': '<span class="badge badge-danger">ERROR</span>'
        }[log.level] || '<span class="badge badge-secondary">LOG</span>';
        
        const timestamp = new Date(log.timestamp).toLocaleString('en-US', {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        });
        
        return `
            <div class="log-entry mb-2 p-2 border-bottom">
                <div class="d-flex justify-content-between align-items-start">
                    <div class="flex-grow-1">
                        ${levelBadge}
                        <span class="ml-2 text-muted small">${timestamp}</span>
                        <div class="mt-1">${log.message}</div>
                    </div>
                </div>
            </div>
        `;
    }).join('');
    
    container.html(logsHtml);
}

/**
 * Filter Logs
 */
function filterLogs() {
    // Reload logs with current filters
    loadLogs();
}

/**
 * Export Logs
 */
function exportLogs() {
    // Get current filtered logs and export as CSV
    alert('Log export functionality will be implemented when logs API is available.');
}

/**
 * Phase 8.12: Initialize TSN Filter Configuration Panel
 */
function initializeTSNConfigPanel() {
    loadTSNConfig();
}

/**
 * Load TSN Filter Configuration
 */
async function loadTSNConfig() {
    try {
        const response = await fetch('/api/signal-gen/config');
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const config = await response.json();
        
        const tsnConfig = config.tsnFilters || {};
        const content = $('#tsnConfigContent');
        
        let html = '<div class="row">';
        
        // ADX Filter
        if (tsnConfig.adx) {
            html += `
                <div class="col-md-6 mb-3">
                    <div class="card border-left-primary">
                        <div class="card-body">
                            <h6 class="font-weight-bold">ADX Choppy Market Filter</h6>
                            <p class="small text-muted mb-2">${tsnConfig.adx.description || ''}</p>
                            <div class="small">
                                <strong>Min ADX Global:</strong> ${tsnConfig.adx.minAdxGlobal || 'N/A'}<br>
                                <strong>Default Threshold:</strong> ${tsnConfig.adx.defaultThreshold || 'N/A'}
                            </div>
                        </div>
                    </div>
                </div>
            `;
        }
        
        // Session Filter
        if (tsnConfig.session) {
            html += `
                <div class="col-md-6 mb-3">
                    <div class="card border-left-info">
                        <div class="card-body">
                            <h6 class="font-weight-bold">Opening Session Noise Filter</h6>
                            <p class="small text-muted mb-2">${tsnConfig.session.description || ''}</p>
                            <div class="small">
                                <strong>Skip First:</strong> ${tsnConfig.session.skipFirstMins || 'N/A'} min<br>
                                <strong>Skip Last:</strong> ${tsnConfig.session.skipLastMins || 'N/A'} min<br>
                                <strong>Session:</strong> ${tsnConfig.session.sessionStart || 'N/A'} - ${tsnConfig.session.sessionEnd || 'N/A'}
                            </div>
                        </div>
                    </div>
                </div>
            `;
        }
        
        // VIX Filter
        if (tsnConfig.vix) {
            html += `
                <div class="col-md-6 mb-3">
                    <div class="card border-left-warning">
                        <div class="card-body">
                            <h6 class="font-weight-bold">VIX & Gap Filter</h6>
                            <p class="small text-muted mb-2">${tsnConfig.vix.description || ''}</p>
                            <div class="small">
                                <strong>Max VIX:</strong> ${tsnConfig.vix.maxVix || 'N/A'}<br>
                                <strong>Gap Threshold:</strong> ${(tsnConfig.vix.gapThreshold * 100).toFixed(2) || 'N/A'}%
                            </div>
                        </div>
                    </div>
                </div>
            `;
        }
        
        // Consecutive Loss Filter
        if (tsnConfig.consecutiveLoss) {
            html += `
                <div class="col-md-6 mb-3">
                    <div class="card border-left-danger">
                        <div class="card-body">
                            <h6 class="font-weight-bold">Consecutive Loss Killswitch</h6>
                            <p class="small text-muted mb-2">${tsnConfig.consecutiveLoss.description || ''}</p>
                            <div class="small">
                                <strong>Max Losses:</strong> ${tsnConfig.consecutiveLoss.maxLosses || 'N/A'}<br>
                                <strong>Pause Hours:</strong> ${tsnConfig.consecutiveLoss.pauseHours || 'N/A'}
                            </div>
                        </div>
                    </div>
                </div>
            `;
        }
        
        // ATR Spike Filter
        if (tsnConfig.atrSpike) {
            html += `
                <div class="col-md-6 mb-3">
                    <div class="card border-left-secondary">
                        <div class="card-body">
                            <h6 class="font-weight-bold">ATR Explosion Filter</h6>
                            <p class="small text-muted mb-2">${tsnConfig.atrSpike.description || ''}</p>
                            <div class="small">
                                <strong>Max ATR Ratio:</strong> ${tsnConfig.atrSpike.maxAtrRatio || 'N/A'}<br>
                                <strong>Lookback Days:</strong> ${tsnConfig.atrSpike.lookbackDays || 'N/A'}<br>
                                <strong>Action:</strong> ${tsnConfig.atrSpike.action || 'N/A'}
                            </div>
                        </div>
                    </div>
                </div>
            `;
        }
        
        html += '</div>';
        content.html(html);
        
    } catch (error) {
        console.error('Error loading TSN config:', error);
        $('#tsnConfigContent').html('<div class="text-center text-danger py-3">Error loading TSN filter configuration</div>');
    }
}

/**
 * Phase 8.12: Show Deployment Details Modal
 */
async function showDeploymentDetailsModal(deploymentId) {
    try {
        $('#deploymentDetailsModal').modal('show');
        const content = $('#deploymentDetailsContent');
        content.html('<div class="text-center py-5"><i class="fas fa-spinner fa-spin fa-2x"></i><p>Loading deployment details...</p></div>');
        
        // Fetch deployment details
        const [deploymentResponse, performanceResponse] = await Promise.all([
            fetch(`/api/signal-gen/deployments?filter=all`).then(r => r.json()),
            fetch(`/api/signal-gen/deployment/${deploymentId}/performance`).then(r => r.json())
        ]);
        
        const deployment = deploymentResponse.find(d => d.id == deploymentId);
        
        if (!deployment) {
            content.html('<div class="text-center text-danger py-5">Deployment not found</div>');
            return;
        }
        
        // Render deployment details
        const html = `
            <div class="row">
                <div class="col-md-6">
                    <h6 class="font-weight-bold mb-3">Deployment Information</h6>
                    <table class="table table-sm">
                        <tr><td><strong>ID:</strong></td><td>${deployment.id}</td></tr>
                        <tr><td><strong>Strategy:</strong></td><td>${deployment.strategy_name || 'N/A'}</td></tr>
                        <tr><td><strong>Symbol:</strong></td><td>${deployment.symbol || 'N/A'}</td></tr>
                        <tr><td><strong>Timeframe:</strong></td><td>${deployment.timeframe || 'N/A'}</td></tr>
                        <tr><td><strong>Status:</strong></td><td>${deployment.active ? '<span class="badge badge-success">Active</span>' : '<span class="badge badge-secondary">Inactive</span>'}</td></tr>
                        <tr><td><strong>Position:</strong></td><td>${deployment.current_position || 'flat'}</td></tr>
                        <tr><td><strong>Consecutive Losses:</strong></td><td>${deployment.consecutive_losses || 0}</td></tr>
                    </table>
                </div>
                <div class="col-md-6">
                    <h6 class="font-weight-bold mb-3">Performance Metrics</h6>
                    <table class="table table-sm">
                        <tr><td><strong>Signals (24h):</strong></td><td>${performanceResponse.signals24h || 0}</td></tr>
                        <tr><td><strong>Signals (7d):</strong></td><td>${performanceResponse.signals7d || 0}</td></tr>
                        <tr><td><strong>Signals (30d):</strong></td><td>${performanceResponse.signals30d || 0}</td></tr>
                        <tr><td><strong>Fill Rate:</strong></td><td>${(performanceResponse.fillRate * 100).toFixed(1) || 0}%</td></tr>
                        <tr><td><strong>Avg Confidence:</strong></td><td>${performanceResponse.avgConfidence || 0}%</td></tr>
                        <tr><td><strong>Win Rate:</strong></td><td>${performanceResponse.winRate ? (performanceResponse.winRate * 100).toFixed(1) + '%' : 'N/A'}</td></tr>
                    </table>
                </div>
            </div>
            <div class="row mt-3">
                <div class="col-12">
                    <h6 class="font-weight-bold mb-3">Actions</h6>
                    <div class="btn-group" role="group">
                        ${deployment.paused_until && new Date(deployment.paused_until) > new Date() 
                            ? `<button class="btn btn-sm btn-success" onclick="resumeDeployment(${deployment.id})">Resume</button>`
                            : `<button class="btn btn-sm btn-warning" onclick="pauseDeployment(${deployment.id})">Pause</button>`
                        }
                        <button class="btn btn-sm btn-primary" onclick="viewInTradeHub(${deployment.id})">View in Trade Hub</button>
                    </div>
                </div>
            </div>
        `;
        
        content.html(html);
        
        // Store deployment ID for view in Trade Hub
        $('#viewInTradeHubBtn').data('deployment-id', deploymentId);
        
    } catch (error) {
        console.error('Error loading deployment details:', error);
        $('#deploymentDetailsContent').html('<div class="text-center text-danger py-5">Error loading deployment details</div>');
    }
}

/**
 * Resume Deployment (from modal)
 */
async function resumeDeployment(deploymentId) {
    try {
        const response = await fetch(`/api/signal-gen/deployment/${deploymentId}/resume`, {
            method: 'POST'
        });
        
        if (!response.ok) {
            const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
            throw new Error(errorData.error || `HTTP error! status: ${response.status}`);
        }
        
        const result = await response.json();
        
        $('#deploymentDetailsModal').modal('hide');
        
        // Show success message
        if (typeof showSuccess === 'function') {
            showSuccess('Deployment resumed successfully');
        } else {
            alert('Deployment resumed successfully');
        }
        
        // Refresh data
        if (window.signalGenRealTime) {
            window.signalGenRealTime.refresh();
        } else if (typeof loadDashboardData === 'function') {
            loadDashboardData();
        }
        
        // Update status badge
        updateSignalGenStatusBadge();
    } catch (error) {
        console.error('Error resuming deployment:', error);
        alert('Error resuming deployment: ' + error.message);
    }
}

/**
 * Pause Deployment (from modal)
 */
async function pauseDeployment(deploymentId) {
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
            const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
            throw new Error(errorData.error || `HTTP error! status: ${response.status}`);
        }
        
        const result = await response.json();
        
        $('#deploymentDetailsModal').modal('hide');
        
        // Show success message
        if (typeof showSuccess === 'function') {
            showSuccess('Deployment paused successfully');
        } else {
            alert('Deployment paused successfully');
        }
        
        // Refresh data
        if (window.signalGenRealTime) {
            window.signalGenRealTime.refresh();
        } else if (typeof loadDashboardData === 'function') {
            loadDashboardData();
        }
        
        // Update status badge
        updateSignalGenStatusBadge();
    } catch (error) {
        console.error('Error pausing deployment:', error);
        alert('Error pausing deployment: ' + error.message);
    }
}

/**
 * View in Trade Hub
 */
function viewInTradeHub(deploymentId) {
    // Navigate to Trade Hub with deployment filter
    window.location.href = `/trade-hub?deployment=${deploymentId}`;
}

