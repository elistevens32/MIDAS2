/**
 * Session Manager - Global Session Validation and 401/403 Handling
 * 
 * Phase 1.1: Global Frontend Session Manager
 * Phase 1.1 (Security Updates): Extended to handle 403 authentication errors
 * Phase 0: Enhanced to stop all polling on 401 and show user feedback
 * 
 * This module provides:
 * - Global fetch interceptor for 401 and authentication-related 403 responses
 * - Session validation on page load
 * - Periodic session checks
 * - Automatic redirect to login on session invalidation
 * - Polling registry to stop all active polling on session expiration
 * - User feedback toast/banner on session expiration
 */

class SessionManager {
    constructor() {
        this.validationInterval = null;
        this.checkInterval = 5 * 60 * 1000; // 5 minutes
        this.isValidating = false;
        this.redirecting = false;
        this.pollingRegistry = []; // Registry of active polling intervals/timeouts
        this.feedbackShown = false; // Track if feedback message has been shown
        
        // Initialize global polling registry if it doesn't exist
        if (!window.activePollingIntervals) {
            window.activePollingIntervals = [];
        }
        if (!window.activePollingTimeouts) {
            window.activePollingTimeouts = [];
        }
        
        this.init();
    }
    
    init() {
        console.log('🔒 [SESSION] Initializing Session Manager...');
        
        // Override global fetch to intercept 401 responses
        this.setupFetchInterceptor();
        
        // Validate session on page load
        this.validateSessionOnLoad();
        
        // Set up periodic session validation
        this.startPeriodicValidation();
        
        // Listen for visibility changes (tab focus)
        this.setupVisibilityListener();
        
        console.log('✅ [SESSION] Session Manager initialized');
    }
    
    /**
     * Override global fetch to intercept 401 and authentication-related 403 responses
     * Phase 1.1: Extended to handle 403 responses that indicate authentication failures
     * Phase 0: Enhanced to stop all polling and show user feedback before redirect
     */
    setupFetchInterceptor() {
        const originalFetch = window.fetch;
        const self = this;
        
        window.fetch = async function(...args) {
            try {
                const response = await originalFetch(...args);
                
                // Check for 401 Unauthorized - always redirect
                // Skip interception if already on login/logout page to prevent redirect loops
                if (response.status === 401) {
                    // Don't intercept 401s when already on login/logout page
                    if (window.location.pathname === '/login' || window.location.pathname === '/logout') {
                        return response; // Let the login page handle 401s normally
                    }
                    
                    // Phase 0: Only handle first 401 to prevent multiple redirects
                    if (!self.redirecting) {
                        console.warn('🚨 [SESSION] 401 Unauthorized detected, stopping polling and redirecting...');
                        self.handleSessionInvalid();
                    }
                    return response; // Return response but don't process further
                }
                
                // Phase 1.1: Check for 403 Forbidden - determine if it's authentication-related
                if (response.status === 403) {
                    // Don't intercept 403s when already on login/logout page to prevent redirect loops
                    if (window.location.pathname === '/login' || window.location.pathname === '/logout') {
                        return response; // Let the login page handle 403s normally
                    }
                    
                    try {
                        // Clone response to read body without consuming it
                        const responseClone = response.clone();
                        const responseText = await responseClone.text();
                        
                        // Check if response body contains authentication-related keywords
                        const authKeywords = [
                            'authentication',
                            'session',
                            'not authenticated',
                            'authentication required',
                            'session invalid',
                            'session expired',
                            'unauthorized'
                        ];
                        
                        const isAuthError = authKeywords.some(keyword => 
                            responseText.toLowerCase().includes(keyword.toLowerCase())
                        );
                        
                        if (isAuthError) {
                            // Phase 0: Only handle first 403 auth error to prevent multiple redirects
                            if (!self.redirecting) {
                                console.warn('🚨 [SESSION] 403 Authentication error detected, stopping polling and redirecting...');
                                self.handleSessionInvalid();
                            }
                            return response;
                        }
                        // Otherwise, it's a legitimate 403 authorization error - allow normal handling
                    } catch (error) {
                        // If we can't read the response body, log and allow normal handling
                        console.warn('⚠️ [SESSION] Could not read 403 response body, allowing normal handling:', error);
                    }
                }
                
                return response;
            } catch (error) {
                // Network errors are handled by caller
                throw error;
            }
        };
    }
    
    /**
     * Validate session on page load
     */
    async validateSessionOnLoad() {
        // Skip validation on login/logout pages
        if (window.location.pathname === '/login' || window.location.pathname === '/logout') {
            return;
        }
        
        // Small delay to ensure page is fully loaded
        setTimeout(async () => {
            await this.validateSession();
        }, 500);
    }
    
    /**
     * Start periodic session validation
     */
    startPeriodicValidation() {
        // Clear any existing interval
        if (this.validationInterval) {
            clearInterval(this.validationInterval);
        }
        
        // Validate session every 5 minutes
        this.validationInterval = setInterval(() => {
            this.validateSession();
        }, this.checkInterval);
        
        console.log(`⏰ [SESSION] Periodic validation started (every ${this.checkInterval / 1000}s)`);
    }
    
    /**
     * Stop periodic validation
     */
    stopPeriodicValidation() {
        if (this.validationInterval) {
            clearInterval(this.validationInterval);
            this.validationInterval = null;
            console.log('⏹️ [SESSION] Periodic validation stopped');
        }
    }
    
    /**
     * Validate current session with server
     */
    async validateSession() {
        // Prevent concurrent validation calls
        if (this.isValidating) {
            return;
        }
        
        // Skip validation on login/logout pages
        if (window.location.pathname === '/login' || window.location.pathname === '/logout') {
            return;
        }
        
        this.isValidating = true;
        
        try {
            const response = await fetch('/api/auth/validate-session', {
                method: 'GET',
                credentials: 'include', // Include cookies
                headers: {
                    'Content-Type': 'application/json'
                }
            });
            
            if (!response.ok) {
                if (response.status === 401) {
                    console.warn('🚨 [SESSION] Session validation failed - session invalid');
                    this.handleSessionInvalid();
                } else {
                    console.error('❌ [SESSION] Session validation error:', response.status);
                }
            } else {
                const data = await response.json();
                if (data.success && data.valid) {
                    console.log('✅ [SESSION] Session is valid');
                } else {
                    console.warn('🚨 [SESSION] Session validation returned invalid');
                    this.handleSessionInvalid();
                }
            }
        } catch (error) {
            // Network errors - don't invalidate session, just log
            console.error('❌ [SESSION] Session validation network error:', error);
        } finally {
            this.isValidating = false;
        }
    }
    
    /**
     * Handle session invalidation
     * Phase 0: Enhanced to stop all polling, show feedback, then redirect
     */
    handleSessionInvalid() {
        // Prevent multiple redirects
        if (this.redirecting) {
            return;
        }
        
        // CRITICAL FIX: Don't redirect if already on login/logout page
        // This prevents infinite redirect loops when 401 responses occur on the login page
        if (window.location.pathname === '/login' || window.location.pathname === '/logout') {
            console.log('🔄 [SESSION] Already on login/logout page, skipping redirect to prevent loop');
            return;
        }
        
        this.redirecting = true;
        
        console.log('🔄 [SESSION] Handling session invalidation...');
        
        // Phase 0: Stop all active polling immediately
        this.stopAllPolling();
        
        // Phase 0: Emit custom event for other components to listen
        this.emitSessionInvalidEvent();
        
        // Stop periodic validation
        this.stopPeriodicValidation();
        
        // Phase 0: Show user feedback message
        this.showSessionExpiredFeedback();
        
        // Clear any cached session data
        this.clearSessionData();
        
        // Phase 0: Wait 1-2 seconds before redirect to show feedback
        setTimeout(() => {
            // Redirect to login with return URL
            // Only include returnUrl if current path is not already login-related
            const currentPath = window.location.pathname + window.location.search;
            let loginUrl = '/login';
            
            // Only add returnUrl if we're not already on a login-related page
            if (!currentPath.startsWith('/login') && !currentPath.startsWith('/logout')) {
                const returnUrl = encodeURIComponent(currentPath);
                loginUrl = `/login?returnUrl=${returnUrl}`;
            }
            
            console.log(`🔀 [SESSION] Redirecting to: ${loginUrl}`);
            
            // Use window.location for full page redirect
            window.location.href = loginUrl;
        }, 1500); // 1.5 second delay to show feedback
    }
    
    /**
     * Phase 0: Stop all active polling intervals and timeouts
     */
    stopAllPolling() {
        console.log('🛑 [SESSION] Stopping all active polling...');
        
        // Stop all registered intervals
        if (window.activePollingIntervals && window.activePollingIntervals.length > 0) {
            window.activePollingIntervals.forEach(intervalId => {
                if (intervalId) {
                    clearInterval(intervalId);
                }
            });
            console.log(`✅ [SESSION] Stopped ${window.activePollingIntervals.length} polling intervals`);
            window.activePollingIntervals = [];
        }
        
        // Stop all registered timeouts (that are polling-related)
        if (window.activePollingTimeouts && window.activePollingTimeouts.length > 0) {
            window.activePollingTimeouts.forEach(timeoutId => {
                if (timeoutId) {
                    clearTimeout(timeoutId);
                }
            });
            console.log(`✅ [SESSION] Stopped ${window.activePollingTimeouts.length} polling timeouts`);
            window.activePollingTimeouts = [];
        }
        
        // Also stop any intervals in the registry
        if (this.pollingRegistry && this.pollingRegistry.length > 0) {
            this.pollingRegistry.forEach(intervalId => {
                if (intervalId) {
                    clearInterval(intervalId);
                }
            });
            this.pollingRegistry = [];
        }
    }
    
    /**
     * Phase 0: Emit custom event for session invalidation
     */
    emitSessionInvalidEvent() {
        const event = new CustomEvent('session-invalid', {
            detail: {
                timestamp: Date.now(),
                reason: 'authentication-failed'
            }
        });
        window.dispatchEvent(event);
        console.log('📢 [SESSION] Emitted session-invalid event');
    }
    
    /**
     * Phase 0: Show user feedback toast/banner for session expiration
     */
    showSessionExpiredFeedback() {
        // Only show once
        if (this.feedbackShown) {
            return;
        }
        this.feedbackShown = true;
        
        // Check if Bootstrap is available (for toast)
        if (typeof bootstrap !== 'undefined' && bootstrap.Toast) {
            // Use Bootstrap toast
            this.showBootstrapToast();
        } else {
            // Fallback to simple banner
            this.showSimpleBanner();
        }
    }
    
    /**
     * Phase 0: Show Bootstrap toast notification
     */
    showBootstrapToast() {
        // Create toast container if it doesn't exist
        let toastContainer = document.getElementById('session-toast-container');
        if (!toastContainer) {
            toastContainer = document.createElement('div');
            toastContainer.id = 'session-toast-container';
            toastContainer.className = 'toast-container position-fixed top-0 end-0 p-3';
            toastContainer.style.zIndex = '9999';
            document.body.appendChild(toastContainer);
        }
        
        // Create toast element
        const toastId = 'session-expired-toast';
        const toastHtml = `
            <div id="${toastId}" class="toast" role="alert" aria-live="assertive" aria-atomic="true" data-bs-autohide="false">
                <div class="toast-header bg-warning text-dark">
                    <i class="fas fa-exclamation-triangle me-2"></i>
                    <strong class="me-auto">Session Expired</strong>
                    <button type="button" class="btn-close" data-bs-dismiss="toast" aria-label="Close"></button>
                </div>
                <div class="toast-body">
                    Your session has expired. Redirecting to login...
                </div>
            </div>
        `;
        
        toastContainer.innerHTML = toastHtml;
        const toastElement = document.getElementById(toastId);
        
        // Show toast
        const toast = new bootstrap.Toast(toastElement, {
            autohide: false,
            delay: 3000
        });
        toast.show();
        
        // Auto-hide after 3 seconds
        setTimeout(() => {
            if (toastElement && toastElement.parentNode) {
                toast.hide();
            }
        }, 3000);
    }
    
    /**
     * Phase 0: Show simple banner (fallback if Bootstrap not available)
     */
    showSimpleBanner() {
        // Remove existing banner if any
        const existingBanner = document.getElementById('session-expired-banner');
        if (existingBanner) {
            existingBanner.remove();
        }
        
        // Create banner
        const banner = document.createElement('div');
        banner.id = 'session-expired-banner';
        banner.className = 'alert alert-warning alert-dismissible fade show position-fixed top-0 start-0 end-0';
        banner.style.cssText = 'z-index: 9999; margin: 0; border-radius: 0;';
        banner.innerHTML = `
            <div class="container-fluid">
                <i class="fas fa-exclamation-triangle me-2"></i>
                <strong>Session Expired:</strong> Your session has expired. Redirecting to login...
                <button type="button" class="btn-close" data-bs-dismiss="alert" aria-label="Close"></button>
            </div>
        `;
        
        document.body.insertBefore(banner, document.body.firstChild);
        
        // Auto-remove after 3 seconds
        setTimeout(() => {
            if (banner && banner.parentNode) {
                banner.remove();
            }
        }, 3000);
    }
    
    /**
     * Phase 0: Register a polling interval
     * @param {number} intervalId - The interval ID returned by setInterval
     */
    registerPollingInterval(intervalId) {
        if (!window.activePollingIntervals) {
            window.activePollingIntervals = [];
        }
        window.activePollingIntervals.push(intervalId);
    }
    
    /**
     * Phase 0: Register a polling timeout
     * @param {number} timeoutId - The timeout ID returned by setTimeout
     */
    registerPollingTimeout(timeoutId) {
        if (!window.activePollingTimeouts) {
            window.activePollingTimeouts = [];
        }
        window.activePollingTimeouts.push(timeoutId);
    }
    
    /**
     * Phase 0: Unregister a polling interval
     * @param {number} intervalId - The interval ID to remove
     */
    unregisterPollingInterval(intervalId) {
        if (window.activePollingIntervals) {
            const index = window.activePollingIntervals.indexOf(intervalId);
            if (index > -1) {
                window.activePollingIntervals.splice(index, 1);
            }
        }
    }
    
    /**
     * Phase 0: Unregister a polling timeout
     * @param {number} timeoutId - The timeout ID to remove
     */
    unregisterPollingTimeout(timeoutId) {
        if (window.activePollingTimeouts) {
            const index = window.activePollingTimeouts.indexOf(timeoutId);
            if (index > -1) {
                window.activePollingTimeouts.splice(index, 1);
            }
        }
    }
    
    /**
     * Clear session-related data from storage
     */
    clearSessionData() {
        try {
            // Clear localStorage items that might be session-related
            const sessionKeys = ['jwt_token', 'user_data', 'session_data'];
            sessionKeys.forEach(key => {
                if (localStorage.getItem(key)) {
                    localStorage.removeItem(key);
                }
            });
            
            // Clear sessionStorage
            sessionStorage.clear();
            
            console.log('🧹 [SESSION] Session data cleared');
        } catch (error) {
            console.error('❌ [SESSION] Error clearing session data:', error);
        }
    }
    
    /**
     * Setup visibility change listener (tab focus)
     * Validates session when user returns to tab
     */
    setupVisibilityListener() {
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) {
                // Tab became visible - validate session
                console.log('👁️ [SESSION] Tab became visible, validating session...');
                this.validateSession();
            }
        });
    }
    
    /**
     * Public method to manually validate session
     */
    async checkSession() {
        await this.validateSession();
    }
    
    /**
     * Cleanup method
     */
    destroy() {
        this.stopPeriodicValidation();
        console.log('🧹 [SESSION] Session Manager destroyed');
    }
}

// Initialize Session Manager when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        window.sessionManager = new SessionManager();
    });
} else {
    // DOM already loaded
    window.sessionManager = new SessionManager();
}

// Export for potential use in other scripts
if (typeof module !== 'undefined' && module.exports) {
    module.exports = SessionManager;
}

