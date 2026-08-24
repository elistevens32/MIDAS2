/**
 * MIDAS Topbar Global JavaScript - SIMPLIFIED VERSION
 * 
 * Handles all topbar functionality across all pages:
 * - EST Time Display
 * - Health Monitor (Heartbeat)
 * - User Dropdown (Bootstrap dependent)
 * 
 * This file is loaded on every page via header.ejs
 */

// Simple EST Time Display
function initializeEstTime() {
    const timeElement = document.getElementById('currentEstTime');
    if (!timeElement) {
        console.log('⚠️ EST time element not found');
        return;
    }
    
    function updateTime() {
        try {
            const now = new Date();
            const timeString = now.toLocaleTimeString('en-US', {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hour12: false,
                timeZone: 'America/New_York'
            });
            timeElement.textContent = timeString;
        } catch (error) {
            console.error('❌ Error updating EST time:', error);
        }
    }
    
    // Initial update
    updateTime();
    
    // Update every second
    setInterval(updateTime, 1000);
    
    console.log('✅ EST time display initialized');
}

// Health Monitor Configuration
// Phase 1.10: Enhanced health monitor with periodic polling and proper status handling
const HEALTH_CHECK_CONFIG = {
    HEARTBEAT_URL: window.HEARTBEAT_URL || 'http://localhost:4000',
    CHECK_INTERVAL: 30000, // 30 seconds
    CONNECTION_TIMEOUT: 5000, // 5 seconds
    MAX_CONSECUTIVE_FAILURES: 3 // Show critical after 3 consecutive connection failures
};

// Health Monitor State
let healthMonitorState = {
    intervalId: null,
    consecutiveFailures: 0,
    lastSuccessfulCheck: null,
    isInitialized: false
};

// Simple Health Monitor
// Phase 1.10: Enhanced with periodic polling, proper status handling, and error differentiation
function initializeHealthMonitor() {
    const healthCircle = document.getElementById('healthCircle');
    const overallStatus = document.getElementById('overallStatus');
    const lastCheckTimestamp = document.getElementById('lastCheckTimestamp');
    const dbStatus = document.getElementById('dbStatus');
    const redisStatus = document.getElementById('redisStatus');
    const jobsStatus = document.getElementById('jobsStatus');
    
    if (!healthCircle) {
        console.log('⚠️ Health circle element not found');
        return;
    }
    
    // Set initial state
    updateHealthIndicator(healthCircle, 'unknown', 'Unknown');
    if (overallStatus) {
        updateStatusBadge(overallStatus, 'unknown', 'Unknown');
    }
    if (lastCheckTimestamp) {
        lastCheckTimestamp.textContent = 'Never';
    }
    
    // Initial health check
    updateHealthStatus();
    
    // Set up periodic polling
    healthMonitorState.intervalId = setInterval(() => {
        updateHealthStatus();
    }, HEALTH_CHECK_CONFIG.CHECK_INTERVAL);
    
    healthMonitorState.isInitialized = true;
    console.log('✅ Health monitor initialized with periodic polling (30s interval)');
}

/**
 * Update health status from heartbeat service
 * Phase 1.10: Enhanced error handling and status mapping
 */
async function updateHealthStatus() {
    const healthCircle = document.getElementById('healthCircle');
    const overallStatus = document.getElementById('overallStatus');
    const lastCheckTimestamp = document.getElementById('lastCheckTimestamp');
    const dbStatus = document.getElementById('dbStatus');
    const redisStatus = document.getElementById('redisStatus');
    const jobsStatus = document.getElementById('jobsStatus');
    
    if (!healthCircle) {
        return;
    }
    
    try {
        // Create abort controller for timeout
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), HEALTH_CHECK_CONFIG.CONNECTION_TIMEOUT);
        
        const response = await fetch(`${HEALTH_CHECK_CONFIG.HEARTBEAT_URL}/status`, {
            signal: controller.signal,
            headers: {
                'Accept': 'application/json'
            }
        });
        
        clearTimeout(timeoutId);
        
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }
        
        const data = await response.json();
        
        // Reset consecutive failures on successful connection
        healthMonitorState.consecutiveFailures = 0;
        healthMonitorState.lastSuccessfulCheck = new Date();
        
        // Map heartbeat status to UI status
        // Heartbeat returns: 'healthy' | 'unhealthy' | 'warning' | 'critical'
        // We need to handle all these cases
        let uiStatus = 'unknown';
        let statusText = 'Unknown';
        
        if (data.overall === 'healthy') {
            uiStatus = 'healthy';
            statusText = 'Healthy';
        } else if (data.overall === 'warning') {
            uiStatus = 'warning';
            statusText = 'Warning';
        } else if (data.overall === 'unhealthy' || data.overall === 'critical') {
            uiStatus = 'critical';
            statusText = 'Critical';
        } else {
            // Fallback for unknown status values
            uiStatus = 'unknown';
            statusText = 'Unknown';
        }
        
        // Update health circle
        updateHealthIndicator(healthCircle, uiStatus, statusText);
        
        // Update dropdown status
        if (overallStatus) {
            updateStatusBadge(overallStatus, uiStatus, statusText);
        }
        
        // Update last check timestamp
        if (lastCheckTimestamp) {
            const checkTime = data.lastCheck 
                ? new Date(data.lastCheck).toLocaleTimeString('en-US', { 
                    hour: '2-digit', 
                    minute: '2-digit', 
                    second: '2-digit',
                    hour12: false 
                })
                : new Date().toLocaleTimeString('en-US', { 
                    hour: '2-digit', 
                    minute: '2-digit', 
                    second: '2-digit',
                    hour12: false 
                });
            lastCheckTimestamp.textContent = checkTime;
        }
        
        // Update individual service statuses from checks array
        // The API returns checks as an array, but we can also check for details object (backward compatibility)
        if (data.checks && Array.isArray(data.checks)) {
            // Find specific checks by name
            const dbCheck = data.checks.find(c => c.name === 'database');
            const redisCheck = data.checks.find(c => c.name === 'redis');
            const jobsCheck = data.checks.find(c => c.name === 'jobs-monitor');
            
            if (dbStatus && dbCheck) {
                updateServiceStatus(dbStatus, dbCheck.status);
            }
            if (redisStatus && redisCheck) {
                updateServiceStatus(redisStatus, redisCheck.status);
            }
            if (jobsStatus && jobsCheck) {
                updateServiceStatus(jobsStatus, jobsCheck.status);
            }
        } else if (data.details) {
            // Fallback to details object (backward compatibility)
            if (dbStatus && data.details.database) {
                updateServiceStatus(dbStatus, data.details.database.status || 'unknown');
            }
            if (redisStatus && data.details.redis) {
                updateServiceStatus(redisStatus, data.details.redis.status || 'unknown');
            }
            if (jobsStatus && data.details['jobs-monitor']) {
                updateServiceStatus(jobsStatus, data.details['jobs-monitor'].status || 'unknown');
            }
        }
        
        console.log(`✅ Health status updated: ${statusText}`, {
            overall: data.overall,
            uiStatus: uiStatus,
            timestamp: new Date().toISOString()
        });
        
    } catch (error) {
        // Handle different types of errors
        healthMonitorState.consecutiveFailures++;
        
        // Distinguish between connection errors and actual failures
        const isConnectionError = error.name === 'AbortError' || 
                                  error.message.includes('Failed to fetch') ||
                                  error.message.includes('NetworkError') ||
                                  error.message.includes('timeout');
        
        if (isConnectionError) {
            // Connection error - show unknown (not critical) unless multiple consecutive failures
            if (healthMonitorState.consecutiveFailures >= HEALTH_CHECK_CONFIG.MAX_CONSECUTIVE_FAILURES) {
                // After multiple consecutive failures, show critical
                updateHealthIndicator(healthCircle, 'critical', 'Connection Failed');
                if (overallStatus) {
                    updateStatusBadge(overallStatus, 'critical', 'Connection Failed');
                }
                console.warn(`⚠️ Health monitor connection failed ${healthMonitorState.consecutiveFailures} times - showing critical`);
            } else {
                // Show unknown for connection errors
                updateHealthIndicator(healthCircle, 'unknown', 'Unknown');
                if (overallStatus) {
                    updateStatusBadge(overallStatus, 'unknown', 'Unknown');
                }
                console.warn(`⚠️ Health monitor connection failed (${healthMonitorState.consecutiveFailures}/${HEALTH_CHECK_CONFIG.MAX_CONSECUTIVE_FAILURES}):`, error.message);
            }
        } else {
            // Actual error (not connection) - show critical
            updateHealthIndicator(healthCircle, 'critical', 'Error');
            if (overallStatus) {
                updateStatusBadge(overallStatus, 'critical', 'Error');
            }
            console.error('❌ Health monitor error:', error.message);
        }
        
        // Update last check timestamp even on error
        if (lastCheckTimestamp) {
            lastCheckTimestamp.textContent = 'Error';
        }
    }
}

/**
 * Update health circle indicator
 * Phase 1.10: Proper status class management
 */
function updateHealthIndicator(element, status, text) {
    // Remove all status classes
    element.classList.remove('healthy', 'warning', 'critical', 'unknown');
    
    // Add new status class
    element.classList.add(status);
    
    // Update title attribute for tooltip
    element.setAttribute('title', `System Health: ${text}`);
}

/**
 * Update status badge in dropdown
 * Phase 1.10: Proper badge class management
 */
function updateStatusBadge(element, status, text) {
    // Remove all badge classes
    element.classList.remove('badge-success', 'badge-warning', 'badge-danger', 'badge-secondary');
    
    // Add appropriate badge class
    if (status === 'healthy') {
        element.classList.add('badge-success');
    } else if (status === 'warning') {
        element.classList.add('badge-warning');
    } else if (status === 'critical') {
        element.classList.add('badge-danger');
    } else {
        element.classList.add('badge-secondary');
    }
    
    // Update text
    element.textContent = text;
}

/**
 * Update individual service status badge
 * Phase 1.10: Service-specific status updates
 */
function updateServiceStatus(element, status) {
    // Remove all badge classes
    element.classList.remove('badge-success', 'badge-warning', 'badge-danger', 'badge-secondary');
    
    // Map status to badge class and text
    if (status === 'healthy') {
        element.classList.add('badge-success');
        element.textContent = 'OK';
    } else if (status === 'warning' || status === 'unhealthy') {
        element.classList.add('badge-warning');
        element.textContent = 'Warning';
    } else if (status === 'error' || status === 'critical') {
        element.classList.add('badge-danger');
        element.textContent = 'Error';
    } else {
        element.classList.add('badge-secondary');
        element.textContent = 'Unknown';
    }
}

// Simple Dropdown Handler
function initializeDropdown() {
    // Handle user dropdown
    const userDropdown = document.getElementById('userDropdown');
    if (userDropdown) {
        console.log('✅ User dropdown element found');
        
        userDropdown.addEventListener('click', function(e) {
            e.preventDefault();
            console.log('🖱️ User dropdown clicked');
            
            const dropdownMenu = this.nextElementSibling;
            if (dropdownMenu && dropdownMenu.classList.contains('dropdown-menu')) {
                const isVisible = dropdownMenu.style.display === 'block';
                dropdownMenu.style.display = isVisible ? 'none' : 'block';
                console.log('🔄 User dropdown toggled, visible:', !isVisible);
            }
        });
    } else {
        console.log('⚠️ User dropdown element not found');
    }
    
    // Handle health dropdown
    const healthDropdown = document.getElementById('healthDropdown');
    if (healthDropdown) {
        console.log('✅ Health dropdown element found');
        
        healthDropdown.addEventListener('click', function(e) {
            e.preventDefault();
            console.log('🖱️ Health dropdown clicked');
            
            const dropdownMenu = this.nextElementSibling;
            if (dropdownMenu && dropdownMenu.classList.contains('dropdown-menu')) {
                const isVisible = dropdownMenu.style.display === 'block';
                dropdownMenu.style.display = isVisible ? 'none' : 'block';
                console.log('🔄 Health dropdown toggled, visible:', !isVisible);
            }
        });
    } else {
        console.log('⚠️ Health dropdown element not found');
    }
    
    // Handle alerts dropdown (Phase 2.6)
    const alertsDropdown = document.getElementById('alertsDropdown');
    if (alertsDropdown) {
        console.log('✅ Alerts dropdown element found');
        
        alertsDropdown.addEventListener('click', function(e) {
            e.preventDefault();
            console.log('🖱️ Alerts dropdown clicked');
            
            // Find the dropdown menu (it's inside the same li parent)
            const liElement = this.closest('li');
            const dropdownMenu = liElement ? liElement.querySelector('.dropdown-menu') : null;
            
            if (dropdownMenu && dropdownMenu.classList.contains('dropdown-menu')) {
                const isVisible = dropdownMenu.style.display === 'block' || dropdownMenu.classList.contains('show');
                dropdownMenu.style.display = isVisible ? 'none' : 'block';
                dropdownMenu.classList.toggle('show', !isVisible);
                console.log('🔄 Alerts dropdown toggled, visible:', !isVisible);
                
                // Trigger loadAlerts when dropdown becomes visible
                if (!isVisible && window.alertManagerUI) {
                    console.log('📡 Triggering alert load...');
                    setTimeout(() => {
                        window.alertManagerUI.loadAlerts();
                    }, 100);
                }
            } else {
                console.log('⚠️ Alerts dropdown menu not found');
            }
        });
    } else {
        console.log('⚠️ Alerts dropdown element not found');
    }
    
    // Close dropdowns when clicking outside
    document.addEventListener('click', function(e) {
        // Close user dropdown
        if (userDropdown && !userDropdown.contains(e.target)) {
            const dropdownMenu = userDropdown.nextElementSibling;
            if (dropdownMenu && dropdownMenu.classList.contains('dropdown-menu')) {
                dropdownMenu.style.display = 'none';
            }
        }
        
        // Close health dropdown
        if (healthDropdown && !healthDropdown.contains(e.target)) {
            const dropdownMenu = healthDropdown.nextElementSibling;
            if (dropdownMenu && dropdownMenu.classList.contains('dropdown-menu')) {
                dropdownMenu.style.display = 'none';
                dropdownMenu.classList.remove('show');
            }
        }
        
        // Close alerts dropdown
        if (alertsDropdown && !alertsDropdown.contains(e.target)) {
            const liElement = alertsDropdown.closest('li');
            const dropdownMenu = liElement ? liElement.querySelector('.dropdown-menu') : null;
            if (dropdownMenu && dropdownMenu.classList.contains('dropdown-menu')) {
                dropdownMenu.style.display = 'none';
                dropdownMenu.classList.remove('show');
            }
        }
    });
    
    console.log('✅ Dropdown handlers initialized');
}

// Initialize everything when DOM is ready
document.addEventListener('DOMContentLoaded', function() {
    console.log('🔧 Initializing topbar components...');
    
    initializeEstTime();
    initializeHealthMonitor();
    initializeDropdown();
    
    console.log('✅ Topbar initialization complete');
});

// Test function for debugging
window.testTopbar = function() {
    console.log('🧪 Testing topbar components...');
    
    const estTime = document.getElementById('currentEstTime');
    const healthCircle = document.getElementById('healthCircle');
    const userDropdown = document.getElementById('userDropdown');
    const healthDropdown = document.getElementById('healthDropdown');
    
    console.log('EST Time element:', estTime ? 'Found' : 'Not found');
    console.log('Health Circle element:', healthCircle ? 'Found' : 'Not found');
    console.log('User Dropdown element:', userDropdown ? 'Found' : 'Not found');
    console.log('Health Dropdown element:', healthDropdown ? 'Found' : 'Not found');
    
    if (userDropdown) {
        userDropdown.click();
        console.log('🖱️ Triggered user dropdown click');
    }
    
    if (healthDropdown) {
        healthDropdown.click();
        console.log('🖱️ Triggered health dropdown click');
    }
};
