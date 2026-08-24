/**
 * Public API Routes Configuration
 * Phase 1.3: API Route Authentication Fixes
 * 
 * Routes listed here are accessible without authentication.
 * All other API routes require authentication.
 */

const PUBLIC_API_ROUTES = [
    // Auth routes (handled by auth router)
    '/api/auth/login', // Required for initial login - must be public
    '/api/auth/logout', // Required for logout - must be public
    '/api/auth/validate-session', // Required for initial session checks - must be public for validation
    
    // Phase 9.2: Prometheus webhook receiver (internal service-to-service)
    // Note: In production, secure via internal API key or network restrictions
    '/api/prometheus-webhook', // Prometheus Alertmanager webhook receiver
    
    // Public metrics (if needed - review security implications)
    // '/api/metrics/public', // Only if public metrics are specifically required
    
    // Add other public routes here if needed with explanation
];

/**
 * Check if a route is public
 * @param {string} path - The request path
 * @returns {boolean} True if the route is public
 */
function isPublicApiRoute(path) {
    return PUBLIC_API_ROUTES.some(route => path === route || path.startsWith(route + '/'));
}

module.exports = {
    PUBLIC_API_ROUTES,
    isPublicApiRoute
};

