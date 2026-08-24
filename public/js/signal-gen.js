/**
 * Signal Gen Real-Time Updates Module
 * Phase 8.10: Real-Time Updates
 * 
 * Provides real-time updates for all Signal Gen pages:
 * - Auto-refresh interval from config.monitoring.refreshIntervalSeconds
 * - Update cards, tables, and charts
 * - Show "Last updated" timestamp
 * - Handle disconnection gracefully
 * - Visual indicator when updating
 * - Shared JavaScript module for all Signal Gen pages
 */

class SignalGenRealTime {
    constructor() {
        this.refreshInterval = null;
        this.refreshIntervalSeconds = 30; // Default, will be loaded from config
        this.isUpdating = false;
        this.lastUpdateTime = null;
        this.updateCallbacks = [];
        this.connectionStatus = 'connected'; // 'connected', 'disconnected', 'error'
        
        // Initialize on page load
        this.init();
    }
    
    /**
     * Initialize real-time updates
     */
    async init() {
        try {
            // Load refresh interval from config
            await this.loadConfig();
            
            // Set up update timestamp display
            this.setupUpdateTimestamp();
            
            // Set up connection status indicator
            this.setupConnectionStatus();
            
            // Start auto-refresh
            this.startAutoRefresh();
            
            // Set up page visibility handling
            this.setupPageVisibilityHandling();
            
            console.log('✅ Signal Gen Real-Time Updates initialized');
        } catch (error) {
            console.error('❌ Failed to initialize Signal Gen Real-Time Updates:', error);
            this.connectionStatus = 'error';
            this.updateConnectionStatus();
        }
    }
    
    /**
     * Load configuration from API
     */
    async loadConfig() {
        try {
            const response = await fetch('/api/signal-gen/config');
            if (response.ok) {
                const config = await response.json();
                if (config.monitoring && config.monitoring.refreshIntervalSeconds) {
                    this.refreshIntervalSeconds = config.monitoring.refreshIntervalSeconds;
                }
            }
        } catch (error) {
            console.warn('⚠️ Failed to load config, using default refresh interval:', error);
        }
    }
    
    /**
     * Set up update timestamp display
     */
    setupUpdateTimestamp() {
        // Create or update timestamp element
        let timestampElement = document.getElementById('signal-gen-last-updated');
        if (!timestampElement) {
            // Try to find existing timestamp container or create one
            const header = document.querySelector('.card-header');
            if (header) {
                timestampElement = document.createElement('div');
                timestampElement.id = 'signal-gen-last-updated';
                timestampElement.className = 'text-muted small mt-2';
                timestampElement.style.cssText = 'text-align: right;';
                header.appendChild(timestampElement);
            }
        }
        
        if (timestampElement) {
            this.updateTimestamp();
        }
    }
    
    /**
     * Set up connection status indicator
     */
    setupConnectionStatus() {
        // Create connection status indicator
        let statusElement = document.getElementById('signal-gen-connection-status');
        if (!statusElement) {
            const header = document.querySelector('.card-header');
            if (header) {
                statusElement = document.createElement('span');
                statusElement.id = 'signal-gen-connection-status';
                statusElement.className = 'badge badge-secondary ml-2';
                statusElement.style.cssText = 'cursor: pointer;';
                statusElement.title = 'Connection status';
                header.appendChild(statusElement);
            }
        }
        
        if (statusElement) {
            this.updateConnectionStatus();
        }
    }
    
    /**
     * Update connection status display
     */
    updateConnectionStatus() {
        const statusElement = document.getElementById('signal-gen-connection-status');
        if (!statusElement) return;
        
        statusElement.className = 'badge ml-2';
        
        switch (this.connectionStatus) {
            case 'connected':
                statusElement.className += ' badge-success';
                statusElement.textContent = '●';
                statusElement.title = 'Connected - Real-time updates active';
                break;
            case 'disconnected':
                statusElement.className += ' badge-warning';
                statusElement.textContent = '○';
                statusElement.title = 'Disconnected - Updates paused';
                break;
            case 'error':
                statusElement.className += ' badge-danger';
                statusElement.textContent = '✕';
                statusElement.title = 'Error - Unable to connect';
                break;
            default:
                statusElement.className += ' badge-secondary';
                statusElement.textContent = '?';
        }
    }
    
    /**
     * Update timestamp display
     */
    updateTimestamp() {
        const timestampElement = document.getElementById('signal-gen-last-updated');
        if (!timestampElement) return;
        
        if (this.lastUpdateTime) {
            const timeStr = new Date(this.lastUpdateTime).toLocaleTimeString('en-US', {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit'
            });
            timestampElement.textContent = `Last updated: ${timeStr}`;
        } else {
            timestampElement.textContent = 'Last updated: Never';
        }
    }
    
    /**
     * Start auto-refresh interval
     */
    startAutoRefresh() {
        // Clear existing interval
        if (this.refreshInterval) {
            clearInterval(this.refreshInterval);
        }
        
        // Set up new interval
        this.refreshInterval = setInterval(() => {
            this.triggerUpdate();
        }, this.refreshIntervalSeconds * 1000);
        
        console.log(`✅ Auto-refresh started (${this.refreshIntervalSeconds}s interval)`);
    }
    
    /**
     * Stop auto-refresh interval
     */
    stopAutoRefresh() {
        if (this.refreshInterval) {
            clearInterval(this.refreshInterval);
            this.refreshInterval = null;
            console.log('⏸️ Auto-refresh stopped');
        }
    }
    
    /**
     * Trigger update (call all registered callbacks)
     */
    async triggerUpdate() {
        if (this.isUpdating) {
            console.log('⏭️ Update already in progress, skipping...');
            return;
        }
        
        this.isUpdating = true;
        this.showUpdatingIndicator();
        
        try {
            // Call all registered update callbacks
            const updatePromises = this.updateCallbacks.map(callback => {
                try {
                    return Promise.resolve(callback());
                } catch (error) {
                    console.error('Error in update callback:', error);
                    return Promise.resolve();
                }
            });
            
            await Promise.all(updatePromises);
            
            this.connectionStatus = 'connected';
            this.lastUpdateTime = new Date();
            this.updateTimestamp();
            this.updateConnectionStatus();
            
        } catch (error) {
            console.error('❌ Error during update:', error);
            this.connectionStatus = 'error';
            this.updateConnectionStatus();
        } finally {
            this.isUpdating = false;
            this.hideUpdatingIndicator();
        }
    }
    
    /**
     * Show updating indicator
     */
    showUpdatingIndicator() {
        // Add spinner to connection status
        const statusElement = document.getElementById('signal-gen-connection-status');
        if (statusElement) {
            statusElement.innerHTML = '<span class="spinner-border spinner-border-sm" role="status"></span>';
            statusElement.className = 'badge badge-info ml-2';
        }
    }
    
    /**
     * Hide updating indicator
     */
    hideUpdatingIndicator() {
        this.updateConnectionStatus();
    }
    
    /**
     * Register update callback
     */
    registerUpdateCallback(callback) {
        if (typeof callback === 'function') {
            this.updateCallbacks.push(callback);
            console.log(`✅ Registered update callback (total: ${this.updateCallbacks.length})`);
        }
    }
    
    /**
     * Unregister update callback
     */
    unregisterUpdateCallback(callback) {
        const index = this.updateCallbacks.indexOf(callback);
        if (index > -1) {
            this.updateCallbacks.splice(index, 1);
            console.log(`✅ Unregistered update callback (remaining: ${this.updateCallbacks.length})`);
        }
    }
    
    /**
     * Set up page visibility handling
     */
    setupPageVisibilityHandling() {
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) {
                // Page is hidden, pause updates
                console.log('⏸️ Page hidden, pausing updates');
                this.stopAutoRefresh();
                this.connectionStatus = 'disconnected';
                this.updateConnectionStatus();
            } else {
                // Page is visible, resume updates
                console.log('▶️ Page visible, resuming updates');
                this.startAutoRefresh();
                this.connectionStatus = 'connected';
                this.updateConnectionStatus();
                // Trigger immediate update
                this.triggerUpdate();
            }
        });
    }
    
    /**
     * Manual refresh trigger
     */
    async refresh() {
        console.log('🔄 Manual refresh triggered');
        await this.triggerUpdate();
    }
    
    /**
     * Get connection status
     */
    getConnectionStatus() {
        return {
            status: this.connectionStatus,
            isUpdating: this.isUpdating,
            lastUpdateTime: this.lastUpdateTime,
            refreshIntervalSeconds: this.refreshIntervalSeconds
        };
    }
}

// Create global instance
window.signalGenRealTime = new SignalGenRealTime();

// Export for module systems
if (typeof module !== 'undefined' && module.exports) {
    module.exports = SignalGenRealTime;
}

