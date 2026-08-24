const express = require('express');
const session = require('express-session');
// connect-redis v6: import the RedisStore constructor (no .default)
// connect-redis v6 exports RedisStore as a named export
const { RedisStore } = require('connect-redis');
const passport = require('passport');
const flash = require('connect-flash');
const path = require('path');
const { createClient } = require('redis');

const DEFAULT_SESSION_SECRET = 'midas_session_secret_2025';

/**
 * Phase 1.2 (Security Updates): Clear all sessions on application restart
 * Phase 1 (Process Logs): Made optional via CLEAR_SESSIONS_ON_RESTART environment variable
 * 
 * This function clears all sessions from Redis when the application starts,
 * forcing all users to re-authenticate after restart for security.
 * 
 * SECURITY CONSIDERATIONS:
 * - Default behavior (CLEAR_SESSIONS_ON_RESTART not set or true): Sessions are cleared
 *   This is the SECURE default - all users must re-authenticate after restart
 * - Development mode (CLEAR_SESSIONS_ON_RESTART=false): Sessions are preserved
 *   This is convenient for development but should NEVER be used in production
 * 
 * WHY CLEAR SESSIONS ON RESTART?
 * - Prevents session fixation attacks
 * - Ensures users re-authenticate after server restarts
 * - Invalidates potentially compromised sessions
 * - Provides clean slate after deployments
 * 
 * @param {Object} redisClient - Redis client instance
 * @param {boolean} redisConnected - Whether Redis is connected
 */
async function clearSessionsOnStartup(redisClient, redisConnected) {
    // Phase 1: Check environment variable to determine if sessions should be cleared
    // Default to true (clear sessions) for security if variable is not set
    const shouldClearSessions = process.env.CLEAR_SESSIONS_ON_RESTART !== 'false';
    
    if (!shouldClearSessions) {
        console.log('ℹ️ [SESSION] CLEAR_SESSIONS_ON_RESTART=false - Sessions will be preserved across restart');
        console.warn('⚠️ [SECURITY] WARNING: Session preservation is enabled. This should only be used in development!');
        return; // Exit early - don't clear sessions
    }
    
    try {
        if (redisConnected && redisClient) {
            // Get all session keys with midas:sess: prefix
            const keys = await redisClient.keys('midas:sess:*');
            
            if (keys.length > 0) {
                // Delete all session keys
                await redisClient.del(keys);
                console.log(`🧹 [SECURITY] Cleared ${keys.length} sessions on application restart`);
                console.log('✅ [SECURITY] All users must re-authenticate after restart (secure default)');
            } else {
                console.log('✅ [SECURITY] No sessions to clear on application restart');
            }
        } else {
            console.warn('⚠️ [SECURITY] Redis not connected - cannot clear sessions on restart');
            // Skip session clearing, log warning (sessions may persist if Redis comes back online)
        }
    } catch (error) {
        console.error('❌ [SECURITY] Error clearing sessions on restart:', error);
        // Don't fail startup if session clearing fails, but log the error
    }
}

const setupMiddleware = async (app) => {
    app.use(express.json()); // Parse JSON request bodies
    app.use(express.urlencoded({ extended: false }));
    
    const isProduction = process.env.NODE_ENV === 'production';
    
    // Production Security: SESSION_SECRET is REQUIRED in production
    if (isProduction && !process.env.SESSION_SECRET) {
        console.error('❌ CRITICAL: SESSION_SECRET environment variable is REQUIRED in production');
        console.error('❌ Application cannot start without a secure session secret');
        console.error('💡 Set SESSION_SECRET in your .env file or environment variables');
        throw new Error('SESSION_SECRET environment variable is required in production');
    }
    
    // Generate secure session secret if not provided (development only)
    const sessionSecret = process.env.SESSION_SECRET || DEFAULT_SESSION_SECRET;
    if (!process.env.SESSION_SECRET) {
        console.warn('⚠️ SESSION_SECRET not set; falling back to default secret. Set SESSION_SECRET in environment for improved security.');
    }
    
    // Note: REDIS_PASSWORD is optional - only required if Redis server requires authentication
    // If Redis server has no password, it's fine to leave REDIS_PASSWORD unset
    
    // Phase 4: Redis AUTH Errors Fix - Use development/production specific Redis config
    // Determine Redis connection settings based on environment
    const getRedisConfig = () => {
        if (isProduction) {
            // Only set password if it's actually provided - don't send empty string
            const password = process.env.REDIS_PASSWORD_AWS || process.env.REDIS_PASSWORD;
            // Treat empty strings as undefined (empty string is truthy but shouldn't be sent)
            const passwordValue = (password && password.trim() !== '') ? password : undefined;
            return {
                host: process.env.REDIS_HOST_AWS || process.env.REDIS_HOST || '127.0.0.1',
                port: parseInt(process.env.REDIS_PORT_AWS || process.env.REDIS_PORT || '6379', 10),
                password: passwordValue // Only set if provided and not empty, otherwise undefined (no password sent)
            };
        } else {
            // Development environment - use local Redis config (can be empty if Redis has no password)
            const localPassword = process.env.REDIS_PASSWORD_LOCAL || process.env.REDIS_PASSWORD;
            // Treat empty strings as undefined
            const passwordValue = (localPassword && localPassword.trim() !== '') ? localPassword : undefined;
            return {
                host: process.env.REDIS_HOST_LOCAL || process.env.REDIS_HOST || '127.0.0.1',
                port: parseInt(process.env.REDIS_PORT_LOCAL || process.env.REDIS_PORT || '6379', 10),
                password: passwordValue // Allow undefined for development if Redis has no password
            };
        }
    };
    
    const redisConfig = getRedisConfig();
    
    // Create Redis client for session store
    // Only include password in config if it's actually set (not undefined)
    const redisClientConfig = {
        socket: {
            host: redisConfig.host,
            port: redisConfig.port,
            connectTimeout: 3000, // 3 second timeout for connection attempts in development
            reconnectStrategy: false // Don't auto-reconnect if initial connection fails
        }
    };
    
    // Only add password if it's provided - don't send undefined password to Redis client
    if (redisConfig.password) {
        redisClientConfig.password = redisConfig.password;
    }
    
    const redisClient = createClient(redisClientConfig);
    
    if (!redisConfig.password && !isProduction) {
        console.warn('⚠️ REDIS_PASSWORD_LOCAL not set; attempting connection without password. Set REDIS_PASSWORD_LOCAL if Redis requires authentication.');
    }
    
    // Connect to Redis and wait for connection
    let redisConnected = false;
    
    // Add error event listener
    redisClient.on('error', (err) => {
        // Phase 4: Don't spam logs with AUTH errors in development
        if (!err.message.includes('WRONGPASS') && !err.message.includes('AUTH')) {
            console.error('❌ Redis client error:', err.message);
        }
        redisConnected = false;
    });
    
    redisClient.on('connect', () => {
        console.log('✅ Redis client connected');
        redisConnected = true;
    });
    
    // Phase 4: Add timeout for Redis connection to prevent hanging during development
    const connectionPromise = redisClient.connect().then(() => {
        console.log('✅ Redis connected for session storage');
        redisConnected = true;
        return true;
    }).catch((error) => {
        console.error('❌ Redis connection failed for sessions:', error.message);
        // Phase 4: Provide helpful error message for AUTH errors
        const isPasswordNotNeeded = error.message.includes('does not require a password') || 
                                     error.message.includes('without any password configured');
        
        if (isPasswordNotNeeded && redisConfig.password) {
            console.warn('⚠️  Redis AUTH warning: Password provided but Redis server does not require one');
            console.warn('💡 SOLUTION: Remove REDIS_PASSWORD_AWS from .env file or set it to empty');
        } else if (error.message.includes('WRONGPASS') || error.message.includes('AUTH') || error.message.includes('NOAUTH')) {
            if (!isProduction) {
                console.log('💡 For local development: Set REDIS_PASSWORD_LOCAL in .env file to match Redis server password, or configure Redis without password');
            } else {
                console.log('💡 For production: Set REDIS_PASSWORD_AWS in .env file and ensure Redis server password matches');
            }
        }
        console.log('⚠️ Falling back to MemoryStore for sessions');
        redisConnected = false;
        return false;
    });
    
    // Add timeout wrapper to prevent hanging
    const timeoutPromise = new Promise((resolve) => {
        setTimeout(() => {
            if (!redisConnected) {
                console.warn('⚠️ Redis connection timeout (3s) - falling back to MemoryStore for sessions');
                console.warn('💡 Session storage will use in-memory store. Sessions will be lost on restart.');
                redisConnected = false;
                resolve(false);
            }
        }, 3000);
    });
    
    try {
        await Promise.race([connectionPromise, timeoutPromise]);
    } catch (error) {
        console.error('❌ Unexpected error during Redis connection:', error.message);
        redisConnected = false;
    }
    
    // Phase 1.2 (Security Updates): Clear all sessions on application restart
    // This ensures all users must re-authenticate after restart for security
    await clearSessionsOnStartup(redisClient, redisConnected);
    
    const envSecureFlag = process.env.SESSION_COOKIE_SECURE;
    const normalizedSecureFlag = envSecureFlag ? envSecureFlag.toLowerCase() : undefined;
    const useSecureCookies = normalizedSecureFlag === 'true'
        ? true
        : normalizedSecureFlag === 'false'
            ? false
            : normalizedSecureFlag === 'auto'
                ? 'auto'
                : (isProduction ? 'auto' : false);
    const sameSiteMode = process.env.SESSION_COOKIE_SAMESITE || 'strict';

    // Secure session configuration with Redis store or MemoryStore fallback
    // Phase 1.2: Updated for 20-minute inactivity timeout with rolling sessions
    const sessionConfig = {
        secret: sessionSecret,
        resave: false,
        saveUninitialized: false, // Security improvement - don't create sessions for unauthenticated users
        cookie: {
            secure: useSecureCookies,
            httpOnly: true, // Prevent XSS attacks
            maxAge: 20 * 60 * 1000, // 20 minutes of inactivity
            sameSite: sameSiteMode // CSRF protection
        },
        // Add rolling option to reset timer on activity
        rolling: true // Reset expiration on activity
    };
    
    // Add Redis store only if connection is successful
    if (redisConnected) {
        sessionConfig.store = new RedisStore({ 
            client: redisClient,
            prefix: 'midas:sess:'
        });
        console.log('✅ Using RedisStore for sessions');
    } else {
        console.log('⚠️ Using MemoryStore for sessions (Redis unavailable)');
    }
    
    // Additional production security settings
    if (isProduction && normalizedSecureFlag === undefined) {
        sessionConfig.cookie.secure = 'auto';
        sessionConfig.cookie.sameSite = sameSiteMode;
    }
    
    if (process.env.TRUST_PROXY === 'true' || process.env.NODE_ENV === 'production') {
        app.set('trust proxy', 1);
    }

    app.use(session(sessionConfig));
    app.use(passport.initialize());
    app.use(passport.session());
    
    // Phase 3.4: Session deserialization error handling middleware
    // Import alert system
    const { sendAlert } = require('../utils/alerting');
    
    // Add after passport.session() to catch deserialization failures
    app.use(async (req, res, next) => {
        // Check if deserialization failed
        if (req.session && req.session.passport && !req.user) {
            // Session exists but user is null - invalidate session
            console.warn('🔒 [SECURITY] Session exists but user is null, invalidating session');
            
            // Create alert for internal authorization error
            try {
                await sendAlert({
                    type: 'session_authorization_error',
                    category: 'security',
                    severity: 'warning',
                    title: 'Session Authorization Error',
                    message: 'Application detected invalid session during deserialization. Session invalidated.',
                    context_data: {
                        path: req.path,
                        method: req.method,
                        ip: req.ip,
                        userAgent: req.get('user-agent')
                    },
                    source: 'session-deserialization-middleware'
                });
            } catch (alertError) {
                // Don't fail request if alert fails
                console.error('Failed to create session authorization alert:', alertError);
            }
            
            req.logout((err) => {
                if (err) {
                    console.error('Error logging out invalid session:', err);
                }
            });
            
            // Clear session
            req.session.destroy((err) => {
                if (err) {
                    console.error('Error destroying invalid session:', err);
                }
            });
            
            // Redirect to login for page requests with specific error code
            if (!req.path.startsWith('/api/')) {
                return res.redirect('/login?error=session_expired');
            }
            
            // Return 401 for API requests
            return res.status(401).json({
                success: false,
                error: 'Session invalid'
            });
        }
        
        next();
    });
    
    // Phase 1.2: Session activity tracking middleware
    // Touch session on authenticated requests to reset inactivity timer
    app.use((req, res, next) => {
        if (req.isAuthenticated() && req.session) {
            req.session.touch();
        }
        next();
    });
    
    // Phase 2.3: Add cache control headers for authenticated pages
    // Prevent caching of authenticated pages to ensure session validation
    app.use((req, res, next) => {
        if (req.isAuthenticated()) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
            res.setHeader('Surrogate-Control', 'no-store'); // CDN compatibility
        }
        next();
    });
    
    app.use(flash());

    // Make flash messages available in templates
    app.use((req, res, next) => {
        res.locals.success_msg = req.flash('success_msg');
        res.locals.error_msg = req.flash('error_msg');
        res.locals.error = req.flash('error');
        res.locals.user = req.user || null;
        
        // Add environment detection for templates (for Font Awesome source selection)
        const os = require('os');
        const hostname = os.hostname();
        const isProduction = hostname.includes('ip-') || process.env.HOSTNAME === 'production';
        const isLocalhost = hostname.includes('localhost') || req.hostname === 'localhost' || req.hostname === '127.0.0.1';
        res.locals.isProduction = isProduction;
        res.locals.isLocalhost = isLocalhost;
        res.locals.useLocalFontAwesome = isLocalhost || process.env.USE_LOCAL_FONTAWESOME === 'true';
        
        next();
    });

    // Serve static files from the "public" directory
    // Phase 5.2: Session monitoring middleware (track 401 responses)
    const sessionMonitoring = require('../utils/session-monitoring');
    app.use((req, res, next) => {
        sessionMonitoring.trackRequest(req, res);
        next();
    });

    app.use(express.static(path.join(__dirname, '../public')));
};

module.exports = setupMiddleware;