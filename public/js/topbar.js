/**
 * MIDAS Topbar Global JavaScript
 * 
 * Handles all topbar functionality across all pages:
 * - EST Time Display
 * - Health Monitor (Heartbeat)
 * - User Dropdown (Bootstrap dependent)
 * 
 * This file is loaded on every page via header.ejs
 */

class TopbarManager {
    constructor() {
        this.estTimeInterval = null;
        this.healthMonitor = null;
        // Phase 6: EST Timezone Standardization - Backend sync tracking
        this.lastBackendSync = null;
        this.lastBackendTime = null;
        
        this.init();
    }
    
    init() {
        console.log('🔧 Initializing Topbar Manager...');
        
        // Initialize EST time display
        this.initializeEstTimeDisplay();
        
        // Initialize health monitor
        this.initializeHealthMonitor();
        
        // Initialize Bootstrap dropdowns
        this.initializeDropdowns();
        
        console.log('✅ Topbar Manager initialized');
    }
    
    /**
     * Initialize Bootstrap dropdowns
     */
    initializeDropdowns() {
        console.log('🔽 [DROPDOWN] Initializing Bootstrap dropdowns...');
        
        // Check if Bootstrap is available
        if (typeof $ !== 'undefined' && $.fn.dropdown) {
            console.log('✅ [DROPDOWN] Bootstrap dropdown plugin found');
            
            // Initialize all dropdowns
            $('.dropdown-toggle').dropdown();
            
            // Test the user dropdown specifically
            const userDropdown = document.getElementById('userDropdown');
            if (userDropdown) {
                console.log('✅ [DROPDOWN] User dropdown element found');
                
                // Add click event listener as backup
                userDropdown.addEventListener('click', (e) => {
                    e.preventDefault();
                    console.log('🖱️ [DROPDOWN] User dropdown clicked');
                    
                    // Find the dropdown menu - it's a sibling of the li element containing the anchor
                    const liElement = userDropdown.closest('li');
                    const dropdownMenu = liElement ? liElement.querySelector('.dropdown-menu') : null;
                    
                    if (dropdownMenu && dropdownMenu.classList.contains('dropdown-menu')) {
                        dropdownMenu.classList.toggle('show');
                        dropdownMenu.style.display = dropdownMenu.classList.contains('show') ? 'block' : 'none';
                        console.log('🔄 [DROPDOWN] Toggled dropdown menu, display:', dropdownMenu.style.display);
                    } else {
                        console.log('❌ [DROPDOWN] Dropdown menu not found');
                    }
                });
                
                // Add click outside handler to close dropdown
                document.addEventListener('click', (e) => {
                    if (!userDropdown.contains(e.target)) {
                        const liElement = userDropdown.closest('li');
                        const dropdownMenu = liElement ? liElement.querySelector('.dropdown-menu') : null;
                        if (dropdownMenu && dropdownMenu.classList.contains('dropdown-menu')) {
                            dropdownMenu.classList.remove('show');
                            dropdownMenu.style.display = 'none';
                        }
                    }
                });
            } else {
                console.log('❌ [DROPDOWN] User dropdown element not found');
            }
        } else {
            console.log('❌ [DROPDOWN] Bootstrap dropdown plugin not found');
        }
    }
    
    /**
     * Initialize EST time display
     */
    initializeEstTimeDisplay() {
        console.log('🕐 [EST TIME] Initializing EST time display...');
        
        // Check if EST time element exists
        const timeElement = document.getElementById('currentEstTime');
        if (!timeElement) {
            console.log('⚠️ [EST TIME] EST time element not found, skipping initialization');
            return;
        }
        
        // Initial time update
        this.updateEstTime();
        
        // Update every second
        this.estTimeInterval = setInterval(() => {
            this.updateEstTime();
        }, 1000);
        
        console.log('✅ [EST TIME] EST time display initialized');
    }
    
    /**
     * Update EST time display
     * Phase 6: EST Timezone Standardization - Syncs with backend every 30 seconds
     */
    async updateEstTime() {
        try {
            // Phase 6: Primary - Use backend authoritative EST time (sync every 30 seconds)
            const now = Date.now();
            const shouldSync = !this.lastBackendSync || (now - this.lastBackendSync) >= 30000;
            
            if (shouldSync) {
                try {
                    const response = await fetch('/api/est-time');
                    if (response.ok) {
                        const data = await response.json();
                        const timeElement = document.getElementById('currentEstTime');
                        if (timeElement) {
                            timeElement.textContent = data.estTime;
                            const wasFirstSync = !this.lastBackendSync;
                            this.lastBackendSync = now;
                            this.lastBackendTime = data.estTime; // Store for reference
                            // Log successful sync (only on first sync to avoid spam)
                            if (wasFirstSync) {
                                console.log(`✅ [EST TIME] Synced with backend: ${data.estTime} ${data.timezoneLabel}`);
                            }
                            return;
                        }
                    }
                } catch (fetchError) {
                    console.warn('⚠️ [EST TIME] Backend sync failed, using client-side fallback:', fetchError.message);
                }
            }
            
            // Fallback/Update: Client-side EST time (runs every second for smooth display)
            const nowDate = new Date();
            const timeString = nowDate.toLocaleTimeString('en-US', {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hour12: false,
                timeZone: 'America/New_York'
            });
            
            const timeElement = document.getElementById('currentEstTime');
            if (timeElement) {
                timeElement.textContent = timeString;
            }
        } catch (error) {
            console.error('❌ [EST TIME] Error updating EST time:', error);
        }
    }
    
    /**
     * Initialize Health Monitor
     */
    initializeHealthMonitor() {
        console.log('🏥 [HEALTH] Initializing Health Monitor...');
        
        // Check if health indicator elements exist
        const healthCircle = document.getElementById('healthCircle');
        if (!healthCircle) {
            console.log('⚠️ [HEALTH] Health indicator elements not found, skipping health monitor initialization');
            return;
        }
        
        // Initialize health monitor
        this.healthMonitor = new HealthMonitor();
        console.log('✅ [HEALTH] Health Monitor initialized');
    }
    
    /**
     * Cleanup method
     */
    destroy() {
        if (this.estTimeInterval) {
            clearInterval(this.estTimeInterval);
            this.estTimeInterval = null;
        }
        
        if (this.healthMonitor) {
            this.healthMonitor.disconnect();
            this.healthMonitor = null;
        }
        
        console.log('🧹 Topbar Manager cleaned up');
    }
}

/**
 * Health Monitor Class
 * Handles WebSocket connection to heartbeat service and UI updates
 */
class HealthMonitor {
    constructor() {
        this.heartbeatUrl = 'ws://localhost:4000'; // WebSocket URL
        this.httpUrl = 'http://localhost:4000'; // HTTP fallback URL
        this.updateInterval = 30000; // 30 seconds fallback polling
        this.intervalId = null;
        this.ws = null;
        this.isConnected = false;
        this.lastUpdate = null;
        this.reconnectAttempts = 0;
        this.maxReconnectAttempts = 5;
        this.reconnectDelay = 5000; // 5 seconds
        
        // DOM elements
        this.healthCircle = document.getElementById('healthCircle');
        this.overallStatus = document.getElementById('overallStatus');
        this.lastCheckTimestamp = document.getElementById('lastCheckTimestamp');
        this.dbStatus = document.getElementById('dbStatus');
        this.redisStatus = document.getElementById('redisStatus');
        this.jobsStatus = document.getElementById('jobsStatus');
        
        this.init();
    }
    
    init() {
        console.log('🏥 Initializing Health Monitor...');
        this.connectWebSocket();
        this.startFallbackPolling();
        
        // Add click handler for manual refresh
        const healthDropdown = document.getElementById('healthDropdown');
        if (healthDropdown) {
            healthDropdown.addEventListener('click', () => {
                this.refresh();
            });
        }
    }
    
    connectWebSocket() {
        try {
            console.log('🔌 Connecting to WebSocket...');
            this.ws = new WebSocket(this.heartbeatUrl);
            
            this.ws.onopen = () => {
                console.log('✅ WebSocket connected');
                this.isConnected = true;
                this.reconnectAttempts = 0;
                this.updateConnectionStatus(true);
            };
            
            this.ws.onmessage = (event) => {
                try {
                    const data = JSON.parse(event.data);
                    this.handleWebSocketMessage(data);
                } catch (error) {
                    console.error('❌ Failed to parse WebSocket message:', error);
                }
            };
            
            this.ws.onclose = () => {
                console.log('🔌 WebSocket disconnected');
                this.isConnected = false;
                this.updateConnectionStatus(false);
                this.attemptReconnect();
            };
            
            this.ws.onerror = (error) => {
                console.error('❌ WebSocket error:', error);
                this.isConnected = false;
                this.updateConnectionStatus(false);
            };
            
        } catch (error) {
            console.error('❌ Failed to create WebSocket connection:', error);
            this.isConnected = false;
            this.updateConnectionStatus(false);
        }
    }
    
    handleWebSocketMessage(data) {
        console.log('📨 WebSocket message received:', data.type);
        
        switch (data.type) {
            case 'status_update':
                this.lastUpdate = new Date();
                this.updateUI(data.data);
                console.log('✅ Health status updated via WebSocket');
                break;
            case 'pong':
                console.log('🏓 Pong received');
                break;
            default:
                console.log(`⚠️ Unknown WebSocket message type: ${data.type}`);
        }
    }
    
    attemptReconnect() {
        if (this.reconnectAttempts >= this.maxReconnectAttempts) {
            console.log('❌ Max reconnection attempts reached, falling back to HTTP polling');
            return;
        }
        
        this.reconnectAttempts++;
        console.log(`🔄 Attempting to reconnect (${this.reconnectAttempts}/${this.maxReconnectAttempts}) in ${this.reconnectDelay/1000}s...`);
        
        setTimeout(() => {
            this.connectWebSocket();
        }, this.reconnectDelay);
    }
    
    updateConnectionStatus(connected) {
        // You could add a connection indicator to the UI here if needed
        if (connected) {
            console.log('🟢 WebSocket connection active');
        } else {
            console.log('🔴 WebSocket connection lost');
        }
    }
    
    async updateHealthStatus() {
        try {
            console.log('🔄 Updating health status via HTTP...');
            const response = await fetch(`${this.httpUrl}/status`);
            
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            }
            
            const data = await response.json();
            this.isConnected = true;
            this.lastUpdate = new Date();
            
            this.updateUI(data);
            console.log('✅ Health status updated via HTTP');
            
        } catch (error) {
            console.error('❌ Failed to update health status:', error);
            this.isConnected = false;
            this.showErrorState();
        }
    }
    
    updateUI(data) {
        const overallStatus = data.overall || 'unknown';
        const checks = data.checks || [];
        
        // Convert checks array to details object for easier access
        const details = {};
        checks.forEach(check => {
            details[check.name] = {
                healthy: check.status === 'healthy',
                message: check.message,
                data: check.data
            };
        });
        
        // Update health circle
        this.updateHealthCircle(overallStatus);
        
        // Update overall status badge
        this.updateOverallStatus(overallStatus);
        
        // Update individual component statuses
        this.updateComponentStatus('dbStatus', details.database);
        this.updateComponentStatus('redisStatus', details.redis);
        this.updateComponentStatus('jobsStatus', details['jobs-monitor']);
        
        // Update timestamp
        this.updateTimestamp(data.lastCheck);
    }
    
    updateHealthCircle(status) {
        if (!this.healthCircle) return;
        
        // Remove all status classes
        this.healthCircle.classList.remove('healthy', 'warning', 'critical', 'unknown');
        
        // Add appropriate status class
        switch (status.toLowerCase()) {
            case 'healthy':
                this.healthCircle.classList.add('healthy');
                break;
            case 'warning':
                this.healthCircle.classList.add('warning');
                break;
            case 'critical':
                this.healthCircle.classList.add('critical');
                break;
            default:
                this.healthCircle.classList.add('unknown');
        }
    }
    
    updateOverallStatus(status) {
        if (!this.overallStatus) return;
        
        // Remove all badge classes
        this.overallStatus.classList.remove('badge-success', 'badge-warning', 'badge-danger', 'badge-secondary');
        
        // Add appropriate badge class and text
        switch (status.toLowerCase()) {
            case 'healthy':
                this.overallStatus.classList.add('badge-success');
                this.overallStatus.textContent = 'Healthy';
                break;
            case 'warning':
                this.overallStatus.classList.add('badge-warning');
                this.overallStatus.textContent = 'Warning';
                break;
            case 'critical':
                this.overallStatus.classList.add('badge-danger');
                this.overallStatus.textContent = 'Critical';
                break;
            default:
                this.overallStatus.classList.add('badge-secondary');
                this.overallStatus.textContent = 'Unknown';
        }
    }
    
    updateComponentStatus(elementId, componentData) {
        const element = document.getElementById(elementId);
        if (!element || !componentData) return;
        
        // Remove all badge classes
        element.classList.remove('badge-success', 'badge-warning', 'badge-danger', 'badge-secondary');
        
        // Determine status based on component data
        let status = 'unknown';
        let statusClass = 'badge-secondary';
        
        if (componentData.healthy === true) {
            status = 'OK';
            statusClass = 'badge-success';
        } else if (componentData.healthy === false) {
            status = 'Error';
            statusClass = 'badge-danger';
        } else {
            status = 'Unknown';
            statusClass = 'badge-secondary';
        }
        
        element.classList.add(statusClass);
        element.textContent = status;
    }
    
    updateTimestamp(timestamp) {
        if (!this.lastCheckTimestamp) return;
        
        if (timestamp) {
            const date = new Date(timestamp);
            this.lastCheckTimestamp.textContent = date.toLocaleString();
        } else {
            this.lastCheckTimestamp.textContent = 'Never';
        }
    }
    
    showErrorState() {
        console.log('🚨 Showing error state');
        
        // Update health circle to unknown
        this.updateHealthCircle('unknown');
        
        // Update overall status to error
        this.updateOverallStatus('critical');
        
        // Update all component statuses to error
        this.updateComponentStatus('dbStatus', { healthy: false });
        this.updateComponentStatus('redisStatus', { healthy: false });
        this.updateComponentStatus('jobsStatus', { healthy: false });
        
        // Update timestamp
        this.lastCheckTimestamp.textContent = 'Connection Failed';
    }
    
    startFallbackPolling() {
        if (this.intervalId) {
            clearInterval(this.intervalId);
        }
        
        // Fallback polling in case WebSocket fails
        this.intervalId = setInterval(() => {
            if (!this.isConnected) {
                this.updateHealthStatus();
            }
        }, this.updateInterval);
        
        console.log(`⏰ Started fallback polling every ${this.updateInterval / 1000} seconds`);
    }
    
    stopFallbackPolling() {
        if (this.intervalId) {
            clearInterval(this.intervalId);
            this.intervalId = null;
            console.log('⏹️ Stopped fallback polling');
        }
    }
    
    // Public method to manually refresh
    refresh() {
        if (this.isConnected && this.ws && this.ws.readyState === WebSocket.OPEN) {
            // Request status via WebSocket
            this.ws.send(JSON.stringify({
                type: 'request_status',
                timestamp: new Date().toISOString()
            }));
        } else {
            // Fallback to HTTP
            this.updateHealthStatus();
        }
    }
    
    // Send ping to WebSocket
    ping() {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({
                type: 'ping',
                timestamp: new Date().toISOString()
            }));
        }
    }
    
    // Close WebSocket connection
    disconnect() {
        if (this.ws) {
            this.ws.close();
            this.ws = null;
        }
        this.stopFallbackPolling();
    }
    
    // Get current connection status
    getConnectionStatus() {
        return {
            connected: this.isConnected,
            lastUpdate: this.lastUpdate,
            websocketUrl: this.heartbeatUrl,
            httpUrl: this.httpUrl,
            reconnectAttempts: this.reconnectAttempts
        };
    }
}

// Initialize topbar manager when DOM is loaded
document.addEventListener('DOMContentLoaded', function() {
    // Wait a bit to ensure Bootstrap is fully loaded
    setTimeout(() => {
        window.topbarManager = new TopbarManager();
        
        // Add test function for debugging
        window.testDropdown = function() {
            console.log('🧪 [TEST] Testing dropdown functionality...');
            const userDropdown = document.getElementById('userDropdown');
            if (userDropdown) {
                console.log('✅ [TEST] User dropdown found');
                userDropdown.click();
                console.log('🖱️ [TEST] Clicked user dropdown');
            } else {
                console.log('❌ [TEST] User dropdown not found');
            }
        };
        
        console.log('🧪 [TEST] Test function available: window.testDropdown()');
    }, 100);
});

// Export for potential use in other scripts
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { TopbarManager, HealthMonitor };
}
