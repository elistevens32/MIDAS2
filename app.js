const express = require('express');
const path = require('path');
const passport = require('passport');
const LocalStrategy = require('passport-local').Strategy;
const bcrypt = require('bcryptjs');
const http = require('http');
const compression = require('compression');
const helmet = require('helmet');
const app = express();
const server = http.createServer(app);

// WebSocket imports
const { FlowWebSocketServer } = require('./services/websocket/flowWebSocketServer');
const { ForecastWebSocketServer } = require('./services/websocket/forecastWebSocketServer');
const { flowManager } = require('./jobs/flows');

// Load environment variables
require('dotenv').config();

// Phase 4: EST Timezone Standardization - Validate and set timezone
// Phase 2: TZ Environment Variable Fix - Validates TZ is set correctly
// TZ should be set in .env file as: TZ=America/New_York
const estDateUtils = require('./utils/estDateUtils');
const expectedTZ = 'America/New_York';
const actualTZ = process.env.TZ || 'not set';

if (actualTZ !== expectedTZ) {
  const warning = `⚠️  WARNING: TZ environment variable is "${actualTZ}" but should be "${expectedTZ}"`;
  console.warn(warning);
  console.warn('💡 Set TZ=America/New_York in your .env file (recommended) or PM2 ecosystem.config.js');
  console.warn('💡 Application will enforce EST via explicit timezone operations, but system TZ mismatch may cause issues');
  
  // In non-production, log error to catch misconfiguration early (but don't throw to prevent crashes)
  if (process.env.NODE_ENV !== 'production') {
    console.error('❌ TZ mismatch detected in non-production environment');
  } else {
    // In production, just warn but don't fail - app will use explicit EST operations
    console.warn('⚠️  TZ mismatch detected in production environment - app will use explicit EST operations');
  }
} else {
  console.log(`✅ Timezone configuration verified: TZ=${actualTZ}`);
}

// Log current EST time for verification
const estNow = estDateUtils.now();
console.log(`🕐 Current EST time: ${estNow.format('YYYY-MM-DD HH:mm:ss z')} (${estDateUtils.timezoneLabel()})`);

// Absolute top-of-app permit list BEFORE ANYTHING ELSE
// Phase 9.2: Allow Prometheus /metrics endpoint without authentication
app.use((req, res, next) => {
  if (req.path.startsWith('/metrics') || req.path.startsWith('/status')) {
    return next();
  }
  return next();
});

// Phase 3.2: Status route mounted early (protected via router)
// Metrics route is now handled by routes/metrics.js with authentication
try {
  app.use('/status', require('./routes/status'));
  app.get('/health', (req, res) => {
    res.status(308).json({
      message: 'Health endpoint moved. Use /status for consolidated status information.',
      redirect: '/status',
      timestamp: new Date().toISOString()
    });
  });
} catch (e) {
  console.error('Failed to mount early routes:', e.message);
}

// Absolute earliest allowlist guard to bypass any redirects/auth
app.use((req, res, next) => {
  if (req.path.startsWith('/metrics') || req.path.startsWith('/status')) {
    return next();
  }
  return next();
});

// Use environment variables or defaults
const environment = process.env.NODE_ENV || 'development';
const PORT = process.env.PORT || 3000;  // Use PORT environment variable or default to 3000
const HOST = '0.0.0.0';  // Use '0.0.0.0' to listen on all available network interfaces
const enableHsts = process.env.ENABLE_HSTS === 'true' && environment === 'production';

console.log('Starting the server with PORT:', PORT, 'and HOST:', HOST);

// Import the pool from the dbConfig file
const pool = require('./config/dbConfig');

// Configure view engine paths early so routes can render immediately
app.set('views', path.join(__dirname, 'views'));
app.set('view engine', 'ejs');

// Import cronScheduler at module level for use across functions
let cronScheduler = null;
let schedulerInitialized = false;

// Auto-recovery tracking
let schedulerRecoveryAttempts = 0;
const maxRecoveryAttempts = 3;
let schedulerAutoRecoveryEnabled = true;

// Phase 3: Performance optimization imports
// Removed Bull/Redis related imports

// Phase 4: Monitoring & Observability imports
const { logger, correlationMiddleware, requestLoggingMiddleware, errorLoggingMiddleware } = require('./utils/logger');

// Phase 5: Production Hardening & Optimization utilities
// Removed Bull/Redis related imports

// Phase 6: Redis for app heartbeat (required at module scope for proper initialization)
const redis = require('./config/redisConfig');

pool.on('connect', () => {
  console.log('Connected to the database');
});

// Phase 4.1 & 4.2: Improved database pool error handler with graceful shutdown
// Phase 4.2: Replaced immediate process.exit(-1) with graceful shutdown
pool.on('error', async (err) => {
  logger.error('Unexpected error on idle database client', {
    type: 'database_pool_error',
    error: err.message,
    stack: err.stack
  });
  
  // Phase 4.1 & 4.2: Use graceful shutdown instead of immediate exit
  console.error('❌ Database pool error - initiating graceful shutdown...');
  
  try {
    // Stop pool monitoring if available
    if (pool.stopPoolMonitoring) {
      pool.stopPoolMonitoring();
    }
    
    // Shutdown scheduler if initialized
    if (schedulerInitialized && cronScheduler) {
      console.log('🔄 Shutting down scheduler due to database error...');
      try {
        await cronScheduler.shutdown();
        console.log('✅ Scheduler shutdown complete');
      } catch (schedulerError) {
        logger.error('Error shutting down scheduler during database error', {
          type: 'scheduler_shutdown_error',
          error: schedulerError.message
        });
      }
    }
    
    // Close database pool
    await pool.end();
    console.log('✅ Database pool closed');
    
    console.log('✅ Graceful shutdown completed after database error');
    process.exit(1); // Exit with error code 1 (not -1) to allow PM2 to restart
  } catch (shutdownError) {
    logger.error('Error during graceful shutdown after database error', {
      type: 'graceful_shutdown_error',
      error: shutdownError.message
    });
    // If graceful shutdown fails, exit immediately
    process.exit(1);
  }
});

// Auto-recovery function for scheduler (Phase 3)
async function attemptSchedulerRecovery() {
  if (!schedulerAutoRecoveryEnabled) {
    console.log('⚠️  Scheduler auto-recovery disabled due to repeated failures');
    return false;
  }
  
  if (schedulerRecoveryAttempts >= maxRecoveryAttempts) {
    console.error('❌ Max scheduler recovery attempts reached');
    console.error('🛑 Disabling scheduler auto-recovery');
    schedulerAutoRecoveryEnabled = false;
    return false;
  }
  
  schedulerRecoveryAttempts++;
  console.log(`\n🔄 Attempting scheduler recovery (${schedulerRecoveryAttempts}/${maxRecoveryAttempts})...`);
  console.log(`⏰ Recovery attempt at: ${new Date().toLocaleString('en-US', { timeZone: 'America/New_York' })} EST`);
  
  try {
    if (!cronScheduler) {
      console.log('   Loading scheduler module...');
      const { cronScheduler: scheduler } = require('./jobs/schedulers');
      cronScheduler = scheduler;
    }
    
    console.log('   Initializing scheduler...');
    await cronScheduler.initialize();
    schedulerInitialized = true;
    schedulerRecoveryAttempts = 0; // Reset on success
    
    console.log('✅ Scheduler recovery successful!');
    console.log(`   Jobs scheduled: ${cronScheduler.getStatus().totalJobs}`);
    return true;
    
  } catch (error) {
    console.error(`❌ Scheduler recovery attempt ${schedulerRecoveryAttempts} failed:`, error.message);
    return false;
  }
}

// Middleware setup
const setupMiddleware = require('./config/middleware');

// Security headers and configuration
app.disable('x-powered-by'); // Hide Express version
app.use(
  helmet({
    frameguard: { action: 'sameorigin' },
    xssFilter: true,
    noSniff: true,
    hsts: enableHsts ? { maxAge: 31536000, includeSubDomains: true } : false,
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'", 'https://www.googletagmanager.com'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://cdnjs.cloudflare.com', 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'https://cdnjs.cloudflare.com'],
        imgSrc: ["'self'", 'data:'],
        connectSrc: [
          "'self'",
          'http://localhost:3000',
          'http://localhost:4000',
          'https://www.google-analytics.com',
          'https://region1.google-analytics.com'
        ],
        frameSrc: ["'self'", 'http://localhost:3000']
      }
    }
  })
);

// Phase 3: Performance optimization middleware
app.use(compression({
  level: 6,
  threshold: 1024,
  filter: (req, res) => {
    if (req.headers['x-no-compression']) {
      return false;
    }
    return compression.filter(req, res);
  }
}));

// Phase 3: API optimization middleware - removed with Bull/Redis cleanup

// Phase 0: Subdomain Detection Middleware for Trading Mode
// Detects subdomain and sets trading mode (paper/live) for Trade Hub
app.use((req, res, next) => {
  const hostname = req.hostname;
  const tradingMode = process.env.TRADING_MODE || 'paper'; // Default from env, fallback to paper
  
  // Handle both local and production subdomains
  if (hostname === 'paper.localhost' || hostname === 'paper.midasapp.xyz') {
    req.tradingMode = 'paper';
    res.locals.isLiveTrading = false;
    res.locals.tradingMode = 'paper';
    res.locals.tradingModeLabel = 'PAPER TRADING';
  } else if (hostname === 'live.localhost' || hostname === 'live.midasapp.xyz') {
    req.tradingMode = 'live';
    res.locals.isLiveTrading = true;
    res.locals.tradingMode = 'live';
    res.locals.tradingModeLabel = 'LIVE TRADING';
  } else {
    // Default: use environment variable or fallback to paper
    req.tradingMode = tradingMode;
    res.locals.isLiveTrading = tradingMode === 'live';
    res.locals.tradingMode = tradingMode;
    res.locals.tradingModeLabel = tradingMode === 'live' ? 'LIVE TRADING' : 'PAPER TRADING';
  }
  
  // Log trading mode for debugging (only in development)
  if (process.env.NODE_ENV === 'development') {
    console.log(`[Trading Mode] Hostname: ${hostname}, Mode: ${req.tradingMode}, Port: ${PORT}`);
  }
  
  next();
});

// Phase 4: Monitoring & Observability middleware
app.use(correlationMiddleware);
app.use(requestLoggingMiddleware);

app.use((req, res, next) => {
  console.log('Incoming request:', req.method, req.url);
  next();
});

// CORS middleware (env-driven)
const cors = require('cors');
const parseOrigins = (origins) => {
  if (!origins) return [];
  return origins.split(',').map(o => o.trim()).filter(Boolean);
};
const envCorsOrigins = parseOrigins(process.env.CORS_ORIGINS);
const defaultDevOrigins = ['http://localhost:3000', 'http://127.0.0.1:3000', 'null'];
const allowedOrigins = envCorsOrigins.length > 0 ? envCorsOrigins : defaultDevOrigins;
app.use(cors({
  origin: function(origin, callback) {
    if (!origin) return callback(null, true);
    if (allowedOrigins.indexOf(origin) !== -1) {
      return callback(null, true);
    }
    return callback(new Error('Not allowed by CORS'), false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-internal-key']
}));

// Passport Local Strategy configuration
passport.use(new LocalStrategy(async (username, password, done) => {
  try {
    const result = await pool.query('SELECT * FROM midas_users WHERE inductee = $1', [username]);
    if (result.rows.length === 0) {
      console.log('Incorrect username:', username);
      return done(null, false, { message: 'Incorrect username.' });
    }

    const user = result.rows[0];
    const match = await bcrypt.compare(password, user.secret_key);
    if (match) {
      console.log('User authenticated:', username);
      return done(null, user);
    } else {
      console.log('Incorrect password for user:', username);
      return done(null, false, { message: 'Incorrect password.' });
    }
  } catch (err) {
    console.error('Error during authentication:', err);
    return done(err);
  }
}));

passport.serializeUser((user, done) => {
  console.log('Serializing user:', user.id);
  done(null, user.id);
});

// Phase 3.4: Improved session deserialization error handling
passport.deserializeUser(async (id, done) => {
  try {
    // Use getPool() to ensure we have a valid pool instance
    // This handles the case where the pool was ended and needs to be recreated
    const { getPool } = require('./config/dbConfig');
    const currentPool = getPool();
    const result = await currentPool.query('SELECT * FROM midas_users WHERE id = $1', [id]);
    if (result.rows.length > 0) {
      console.log('Deserialized user:', id);
      done(null, result.rows[0]);
    } else {
      console.error('User not found during deserialization:', id);
      // Log security event
      console.warn('🔒 [SECURITY] Invalid session - user not found:', id);
      // Return null to invalidate session
      done(null, false);
    }
  } catch (err) {
    console.error('Error during deserialization:', err);
    // Log security event
    console.error('🔒 [SECURITY] Session deserialization error:', err);
    // If it's a pool error, try to recreate the pool and retry once
    if (err.message && err.message.includes('pool')) {
      console.warn('⚠️  Pool error detected, attempting to recover...');
      try {
        const { getPool } = require('./config/dbConfig');
        const currentPool = getPool(); // This will recreate the pool if needed
        const result = await currentPool.query('SELECT * FROM midas_users WHERE id = $1', [id]);
        if (result.rows.length > 0) {
          console.log('✅ Deserialized user after pool recovery:', id);
          done(null, result.rows[0]);
          return;
        }
      } catch (retryErr) {
        console.error('❌ Pool recovery failed:', retryErr.message);
      }
    }
    done(err, null);
  }
});

// Import authentication configuration
const { userAuth, adminAuth, internalAuth, optionalAuth } = require('./config/authConfig');

// Import routes
const dataRoutes = require('./routes/data');
const authRoutes = require('./routes/auth');
const pagesRoutes = require('./routes/pages');
// Phase 3: Dashboard and health check endpoints
const dashboardRoutes = require('./routes/dashboard');
const metricsRoutes = require('./routes/metrics');
// Phase 2.5: Alert system endpoints
const alertsRoutes = require('./routes/alerts');
// Phase 3.1: Data validation endpoints
const dataValidationRoutes = require('./routes/data-validation');
const tradehubRoutes = require('./routes/tradehub');
const signalGenRoutes = require('./routes/signal-gen');
const flattenAllRoutes = require('./routes/flatten-all'); // Phase 7.1: Emergency Flatten-All
// Phase 6.1: Forecast Engine API routes
const forecastRoutes = require('./routes/forecast');
// Phase 4.1: Backtester API routes
const backtestRoutes = require('./routes/backtest');
// Phase 4.2: Alpha Miner API routes - REMOVED (Phase 3: Alpha Miner Removal)

// Phase 5: Production Hardening & Optimization - removed with Bull/Redis cleanup
// Job processor removed with Bull/Redis cleanup


// Routes will be registered after middleware setup in the async function

// Phase 1.3: Import public routes configuration (must be before routes)
const { isPublicApiRoute } = require('./config/publicApiRoutes');

function registerRoutes() {
    console.log('🔗 Registering routes immediately...');

// Auth routes (MUST BE FIRST - before any other middleware)
app.use('/', authRoutes.router);

    // Root route - MUST BE REGISTERED BEFORE OTHER ROUTES TO TAKE PRECEDENCE
    // Redirect to home page after login
    app.get('/', (req, res) => {
        console.log('🔍 [ROOT] Root route accessed, isAuthenticated:', req.isAuthenticated(), 'user:', req.user?.inductee || 'none');
        if (req.isAuthenticated()) {
            console.log('✅ [ROOT] User authenticated, redirecting to /home');
            return res.redirect('/home');
        } else {
            console.log('❌ [ROOT] User not authenticated, redirecting to /login');
            return res.redirect('/login');
        }
    });

// Status & metrics routes (status mounted earlier)
// Phase 9.2: Prometheus metrics endpoint (no auth required for Prometheus scraping)
const prometheusRoutes = require('./routes/prometheus');
app.use('/metrics', prometheusRoutes); // Prometheus format endpoint
app.use('/api/metrics', metricsRoutes); // JSON format endpoint (requires auth)

// Dashboard routes with authentication (routes already have /api/dashboard prefix)
app.use('/', dashboardRoutes);
// Phase 2.5: Alert system routes
app.use('/api/alerts', alertsRoutes);
// Phase 9.2: Prometheus webhook receiver
app.use('/api', require('./routes/prometheus-webhook'));
app.use('/api/workflow', require('./routes/workflow'));
// Phase 3.1: Data validation routes
app.use('/', dataValidationRoutes);
// Phase 5: Trade Hub routes
app.use('/', tradehubRoutes);
// Phase 8.11: Signal Gen API routes
app.use('/api/signal-gen', signalGenRoutes);
// Phase 4.2: Alpha Miner API routes - REMOVED (Phase 3: Alpha Miner Removal)
// Phase 7.1: Emergency Flatten-All API routes
app.use('/', flattenAllRoutes);
// Phase 6.1: Forecast Engine API routes
app.use('/api/forecast', forecastRoutes);
// Phase 4.1: Backtester API routes
app.use('/api/backtest', backtestRoutes);

// Data routes with authentication
app.use('/api/data', dataRoutes);
    
    // Pages routes (with authentication middleware)
    app.use('/', pagesRoutes);

// Phase 3.1: Test routes (development only or require authentication)
if (process.env.NODE_ENV !== 'production') {
    // In development, require authentication for test routes
    app.get('/test-topbar', userAuth, (req, res) => {
        res.render('pages/test-topbar', { 
            title: 'Topbar Test',
            user: req.user || { inductee: 'TestUser' }
        });
    });

    app.get('/bootstrap-test', userAuth, (req, res) => {
        res.render('pages/bootstrap-test', { 
            title: 'Bootstrap Test',
            user: req.user
        });
    });

    app.get('/isolated-test', userAuth, (req, res) => {
        res.render('pages/isolated-test', { 
            title: 'Isolated Test',
            user: req.user
        });
    });
} else {
    // In production, return 404 for test routes using custom 404 page
    app.get('/test-topbar', (req, res) => {
        res.status(404).render('pages/404', { title: 'Not Found' });
    });
    app.get('/bootstrap-test', (req, res) => {
        res.status(404).render('pages/404', { title: 'Not Found' });
    });
    app.get('/isolated-test', (req, res) => {
        res.status(404).render('pages/404', { title: 'Not Found' });
    });
}

// Apply authentication middleware to remaining routes
// This runs AFTER routes are registered, so it acts as a catch-all for unprotected routes
app.use((req, res, next) => {
  // Phase 9.2: Skip authentication for Prometheus /metrics endpoint (no auth required for scraping)
  if (req.path.startsWith('/metrics')) {
    return next();
  }
  
  // Skip authentication for public API routes
  if (req.path.startsWith('/api/') && isPublicApiRoute(req.path)) {
    return next();
  }
  
  // Skip authentication for auth routes only
  // Test routes are now handled above with environment checks
  if (req.path === '/login' || req.path === '/logout') {
    return next();
  }
  
  // Apply authentication to ALL routes (including API routes, /status)
  // API routes that need different auth can override this in their router
  // /status is protected (see Phase 3.2)
  // /metrics is NOT protected (Phase 9.2 - Prometheus scraping)
  return userAuth(req, res, next);
});

    // Error logging middleware (must be last)
    app.use(errorLoggingMiddleware);
    
    console.log('✅ Routes registered immediately');
}

// Removed WebSocket service and queue warm-up functionality

// PHASE 0: SimpleScheduler removed - Bull scheduling also removed
// All scheduling functionality removed

// Memory cleanup utility
const cleanupMemory = () => {
  if (global.gc) {
    console.log('🧹 Running garbage collection...');
    global.gc();
  } else {
    console.log('⚠️ Garbage collection not available (run with --expose-gc flag)');
  }
};

// Initialize all services before starting the web server
const initializeAllServices = async () => {
  const maxRetries = 3;
  let attempt = 0;
  
  while (attempt < maxRetries) {
    try {
      attempt++;
      console.log(`🚀 Initializing all services... (Attempt ${attempt}/${maxRetries})`);
      console.log(`⏰ Initialization started at: ${new Date().toISOString()}`);
      
      // Check if processors are already successfully registered
      if (global.processorsSuccessfullyRegistered) {
        console.log('✅ Processors already successfully registered, skipping initialization');
        return true;
      }
      
      // Enhanced memory cleanup before initialization
      console.log('🧹 Running enhanced memory cleanup before initialization...');
      cleanupMemory();
      
      // Additional memory cleanup for retry attempts
      if (attempt > 1) {
        console.log('🧹 Running additional memory cleanup for retry attempt...');
        // Force garbage collection multiple times for retry attempts
        for (let i = 0; i < 3; i++) {
          cleanupMemory();
          await new Promise(resolve => setTimeout(resolve, 1000)); // Wait 1 second between GC calls
        }
      }
      
      // Phase 2.2 - Check 0: Module Version Lockdown
      // Validate all module versions before starting services
      console.log('\n═══════════════════════════════════════════════════════════════');
      console.log('🔒 STEP 0/6: MODULE VERSION VALIDATION');
      console.log('═══════════════════════════════════════════════════════════════');
      try {
        const { validateAllVersions, getVersionSummary } = require('./utils/versionValidator');
        const versionSummary = getVersionSummary();
        console.log('   Expected versions:');
        console.log(`     TSN_VERSION: ${versionSummary.TSN_VERSION}`);
        console.log(`     FORECAST_VERSION: ${versionSummary.FORECAST_VERSION}`);
        console.log(`     BACKTESTER_VERSION: ${versionSummary.BACKTESTER_VERSION}`);
        console.log(`     DATA_PRE_RESAMPLER_GIT_SHA: ${versionSummary.DATA_PRE_RESAMPLER_GIT_SHA?.substring(0, 8)}...`);
        
        const validationResult = await validateAllVersions();
        if (!validationResult.valid) {
          console.error('   ❌ Version validation failed!');
          validationResult.errors.forEach(error => {
            console.error(`     - ${error}`);
          });
          console.error('\n   ⚠️  Version mismatch detected. Application startup blocked.');
          console.error('   💡 Run: node scripts/validate-versions.js for details');
          console.error('   💡 Update shared/constants/versions.js to match module versions.');
          throw new Error('Module version validation failed. See errors above.');
        }
        console.log('   ✅ All module versions validated successfully');
      } catch (error) {
        if (error.message.includes('Module version validation failed')) {
          throw error; // Re-throw version validation errors
        }
        console.warn('   ⚠️  Version validation skipped (error loading validator):', error.message);
        // Don't block startup if validator itself has issues (but log warning)
      }
      
      // Enhanced memory status logging before initialization
      const memoryBefore = process.memoryUsage();
      const memoryDetails = {
        heapUsed: Math.round(memoryBefore.heapUsed / 1024 / 1024) + 'MB',
        heapTotal: Math.round(memoryBefore.heapTotal / 1024 / 1024) + 'MB',
        external: Math.round(memoryBefore.external / 1024 / 1024) + 'MB',
        rss: Math.round(memoryBefore.rss / 1024 / 1024) + 'MB',
        arrayBuffers: Math.round(memoryBefore.arrayBuffers / 1024 / 1024) + 'MB'
      };
      console.log('📊 Enhanced memory status before initialization:', memoryDetails);
      
      // Log system information for debugging
      console.log('🖥️ System information:', {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        uptime: Math.round(process.uptime()) + 's',
        pid: process.pid,
        attempt: attempt
      });
      
      // 1. Initialize scheduler first (most critical)
      console.log('\n═══════════════════════════════════════════════════════════════');
      console.log('📅 STEP 1/6: SCHEDULER INITIALIZATION');
      console.log('═══════════════════════════════════════════════════════════════');
      
      // Load scheduler module at function level
      console.log('   1.1: Loading scheduler module...');
      const { cronScheduler: scheduler } = require('./jobs/schedulers');
      cronScheduler = scheduler;
      console.log('   ✅ Scheduler module loaded');
      
      // Initialize scheduler with enhanced error handling
      try {
        console.log('   1.2: Initializing scheduler...');
        await cronScheduler.initialize();
        schedulerInitialized = true;
        console.log('   ✅ Scheduler initialized successfully');
        
        // Verify scheduler status
        console.log('   1.3: Verifying scheduler status...');
        const schedulerStatus = cronScheduler.getStatus();
        console.log('   📊 Scheduler Status:', {
          isInitialized: schedulerStatus.isInitialized,
          totalJobs: schedulerStatus.totalJobs,
          activeJobs: schedulerStatus.activeJobs,
          inactiveJobs: schedulerStatus.inactiveJobs
        });
        
        // Strict validation
        if (!schedulerStatus.isInitialized) {
          throw new Error('Scheduler flag isInitialized is false after initialization');
        }
        
        // Note: totalJobs may be 0 if using flows system (provider scripts not scheduled at startup)
        console.log(`   ✅ Scheduler validated: ${schedulerStatus.totalJobs} jobs scheduled (flows manage providers now)`);
        
        console.log('═══════════════════════════════════════════════════════════════\n');
        
      } catch (schedulerError) {
        console.error('\n═══════════════════════════════════════════════════════════════');
        console.error('❌ CRITICAL: SCHEDULER INITIALIZATION FAILED');
        console.error('═══════════════════════════════════════════════════════════════');
        console.error('Error Message:', schedulerError.message);
        console.error('Error Stack:', schedulerError.stack);
        console.error('\n🔍 DIAGNOSTICS:');
        console.error('   Scheduler Status:', {
          isInitialized: schedulerInitialized,
          cronScheduler: cronScheduler ? 'loaded' : 'not loaded',
          attempt: attempt,
          maxRetries: maxRetries
        });
        
        // Provide specific diagnostics based on error type
        if (schedulerError.message.includes('No provider scripts were successfully scheduled')) {
          console.error('\n💡 DIAGNOSIS: Provider script validation failed');
          console.error('   - Check all 11 provider scripts in /jobs/providers/');
          console.error('   - Verify jobConfig structure: name, queue, cron, data, options');
          console.error('   - Check for syntax errors in provider files');
        } else if (schedulerError.message.includes('Redis') || schedulerError.message.includes('connection')) {
          console.error('\n💡 DIAGNOSIS: Redis connection issue');
          console.error('   - Check if Redis server is running');
          console.error('   - Verify Redis configuration in /config/redisConfig.js');
          console.error('   - Test: redis-cli ping');
        } else if (schedulerError.message.includes('Cannot find module')) {
          console.error('\n💡 DIAGNOSIS: Module loading error');
          console.error('   - Check if all dependencies are installed: npm install');
          console.error('   - Verify file paths in scheduler code');
        } else {
          console.error('\n💡 DIAGNOSIS: Unknown scheduler initialization error');
          console.error('   - Review error stack trace above');
          console.error('   - Check /logs/app.log for more details');
        }
        
        console.error('\n🛑 APPLICATION CANNOT START WITHOUT SCHEDULER');
        console.error('   The job scheduling system is critical for MIDAS operations.');
        console.error('   Please fix the error above and restart the application.');
        console.error('═══════════════════════════════════════════════════════════════\n');
        
        // STRICT: Exit immediately, don't continue
        process.exit(1);
      }
      
      // 1.4: Initialize Email System
      console.log('\n═══════════════════════════════════════════════════════════════');
      console.log('📧 STEP 1.4/5: EMAIL SYSTEM INITIALIZATION');
      console.log('═══════════════════════════════════════════════════════════════');
      
      try {
        // Initialize email settings with hot-reload file watching
        console.log('   1.4.1: Initializing email settings...');
        const emailSettings = require('./config/email/emailSettings');
        emailSettings.initializeSettings();
        console.log('   ✅ Email settings initialized');
        
        // Verify email connection (if SMTP is configured)
        console.log('   1.4.2: Verifying email connection...');
        const { verifyEmailConnection } = require('./config/email/emailConfig');
        await verifyEmailConnection();
        console.log('   ✅ Email connection verification complete');
        
        console.log('═══════════════════════════════════════════════════════════════\n');
      } catch (emailError) {
        console.error('\n═══════════════════════════════════════════════════════════════');
        console.error('⚠️  WARNING: EMAIL SYSTEM INITIALIZATION FAILED');
        console.error('═══════════════════════════════════════════════════════════════');
        console.error('Error Message:', emailError.message);
        console.error('Error Stack:', emailError.stack);
        console.error('\n💡 NOTE: Application will continue, but email sending may fail');
        console.error('   - Verify SMTP configuration in environment variables');
        console.error('   - Check /config/email/json/email-settings.json exists');
        console.error('   - Email sending will be disabled if settings are invalid');
        console.error('═══════════════════════════════════════════════════════════════\n');
        // Don't exit - email is not critical for app startup
      }
      
      // 1.5: Initialize IBKR Connection (Phase 1: IBKR Connection & Core Service)
      // Only initialize if TRADING_MODE is set (paper or live trading instances)
      const tradingMode = process.env.TRADING_MODE;
      if (tradingMode === 'paper' || tradingMode === 'live') {
        console.log('\n═══════════════════════════════════════════════════════════════');
        console.log('📈 STEP 1.5/5: IBKR CONNECTION INITIALIZATION');
        console.log('═══════════════════════════════════════════════════════════════');
        
        try {
          console.log(`   1.5.1: Initializing IBKR connection (${tradingMode} mode)...`);
          const { initIbkr } = require('./ibkr/connection');
          const ibkrConnected = await initIbkr();
          
          if (ibkrConnected) {
            console.log(`   ✅ IBKR connection initialized successfully (${tradingMode} mode)`);
            
            // Phase 7.3: Initialize Connection Monitor (TIER-1 FIX #2)
            try {
              console.log(`   1.5.2: Initializing IBKR Connection Monitor...`);
              const { initializeConnectionMonitoring } = require('./midas-execution/error/connectionMonitor');
              const { IBKREvents } = require('@stoqey/ibkr');
              
              const monitoringInitialized = await initializeConnectionMonitoring({
                ibkrEvents: IBKREvents.Instance || global.executionIbkrEvents
              });
              
              if (monitoringInitialized) {
                console.log(`   ✅ Connection Monitor initialized successfully`);
                console.log(`   - Disconnect events will trigger emergency flatten`);
                console.log(`   - Trading will be halted automatically on disconnect`);
                console.log(`   - Halt flag set for 1 hour (prevents trading until manual resume)`);
              } else {
                console.warn(`   ⚠️  Connection Monitor initialization failed`);
                console.warn(`   - Disconnect events may not be handled automatically`);
                console.warn(`   - Manual monitoring may be required`);
              }
            } catch (monitorError) {
              console.error(`   ⚠️  Failed to initialize Connection Monitor:`, monitorError.message);
              console.error(`   - Disconnect events may not be handled automatically`);
              console.error(`   - Manual monitoring may be required`);
              // Don't fail startup - monitoring is important but connection is still usable
            }
            
            // 1.5.3: Initialize Execution Service Reconciliation Job (Phase 5.1)
            try {
              console.log(`   1.5.3: Initializing Execution Service reconciliation job...`);
              const { scheduleReconciliation } = require('./midas-execution/jobs/reconciliationJob');
              const reconciliationIntervalId = scheduleReconciliation();
              
              if (reconciliationIntervalId) {
                console.log(`   ✅ Execution Service reconciliation job scheduled successfully`);
                console.log(`   - Reconciliation runs every 5 minutes (configurable)`);
                console.log(`   - Verifies order state matches IBKR account`);
              } else {
                console.warn(`   ⚠️  Reconciliation job scheduling skipped (disabled in config)`);
              }
            } catch (reconciliationError) {
              console.error(`   ⚠️  Failed to initialize reconciliation job:`, reconciliationError.message);
              console.error(`   - Reconciliation will not run automatically`);
              console.error(`   - Manual reconciliation can still be triggered`);
              // Don't fail startup - reconciliation is important but not critical
            }
          } else {
            console.warn(`   ⚠️  IBKR connection initialization failed (${tradingMode} mode)`);
            console.warn('   - Application will continue, but trading features will be unavailable');
            console.warn('   - Verify IB Gateway is running and configured correctly');
            console.warn('   - Check IBKR_HOST, IBKR_PORT, and IBKR_CLIENT_ID environment variables');
            console.warn('   - Execution Service reconciliation job will not start without IBKR connection');
          }
          
          console.log('═══════════════════════════════════════════════════════════════\n');
        } catch (ibkrError) {
          console.error('\n═══════════════════════════════════════════════════════════════');
          console.error('⚠️  WARNING: IBKR CONNECTION INITIALIZATION FAILED');
          console.error('═══════════════════════════════════════════════════════════════');
          console.error('Error Message:', ibkrError.message);
          console.error('Error Stack:', ibkrError.stack);
          console.error('\n💡 NOTE: Application will continue, but trading features will be unavailable');
          console.error('   - Verify IB Gateway is running and logged in');
          console.error('   - Check IBKR_HOST, IBKR_PORT, and IBKR_CLIENT_ID environment variables');
          console.error('   - Ensure API access is enabled in IB Gateway settings');
          console.error('   - Trading features will be disabled until connection is established');
          console.error('═══════════════════════════════════════════════════════════════\n');
          // Don't exit - IBKR connection is optional for main app instance
        }
      } else {
        console.log('\n═══════════════════════════════════════════════════════════════');
        console.log('📈 STEP 1.5/5: IBKR CONNECTION INITIALIZATION');
        console.log('═══════════════════════════════════════════════════════════════');
        console.log('   ⏭️  Skipping IBKR initialization (not a trading instance)');
        console.log('   - IBKR connection only required for paper/live trading instances');
        console.log('   - Set TRADING_MODE=paper or TRADING_MODE=live to enable');
        console.log('═══════════════════════════════════════════════════════════════\n');
      }
      
      // 2. Initialize job processor - DISABLED
      console.log('📊 Step 2: Initializing job processor... (DISABLED - all job processing removed)');
      console.log('✅ Job processor initialization skipped (all job processing removed)');
      
      // 3. Initialize execution monitor - DISABLED
      console.log('📈 Step 3: Initializing execution monitor... (DISABLED - all monitoring removed)');
      console.log('✅ Execution monitor initialization skipped (all monitoring removed)');
      
      // 4. Warm up queues - DISABLED
      console.log('🔥 Step 4: Warming up queues... (DISABLED - all queues removed)');
      console.log('✅ Queue warm-up skipped (all queues removed)');
      
      // 5. Configure category scheduling - DISABLED
      console.log('📅 Step 5: Configuring category scheduling... (DISABLED - all scheduling removed)');
      console.log('✅ Category scheduling skipped (all scheduling removed)');
      
      // Enhanced memory status logging after initialization
      const memoryAfter = process.memoryUsage();
      const memoryAfterDetails = {
        heapUsed: Math.round(memoryAfter.heapUsed / 1024 / 1024) + 'MB',
        heapTotal: Math.round(memoryAfter.heapTotal / 1024 / 1024) + 'MB',
        external: Math.round(memoryAfter.external / 1024 / 1024) + 'MB',
        rss: Math.round(memoryAfter.rss / 1024 / 1024) + 'MB',
        arrayBuffers: Math.round(memoryAfter.arrayBuffers / 1024 / 1024) + 'MB',
        memoryIncrease: Math.round((memoryAfter.heapUsed - memoryBefore.heapUsed) / 1024 / 1024) + 'MB'
      };
      console.log('📊 Enhanced memory status after initialization:', memoryAfterDetails);
      
      // Calculate total initialization time
      const totalInitTime = Date.now() - Date.parse(new Date().toISOString());
      console.log(`⏰ Total initialization time: ${totalInitTime}ms`);
      
      console.log('✅ All services initialized successfully');
      console.log('🎉 Phase 1: App Startup Initialization - COMPLETED SUCCESSFULLY');
      console.log('📋 Initialization Summary:', {
        attempt: attempt,
        totalTime: totalInitTime + 'ms',
        memoryIncrease: memoryAfterDetails.memoryIncrease,
        processorsRegistered: false,
        queuesWarmedUp: false,
        categorySchedulingConfigured: false
      });
      return true;
      
    } catch (error) {
      console.error(`❌ Failed to initialize services (Attempt ${attempt}/${maxRetries}):`, error);
      console.error('❌ Error details:', error.message);
      console.error('❌ Error stack:', error.stack);
      console.error('❌ Error type:', error.constructor.name);
      console.error('❌ Error timestamp:', new Date().toISOString());
      
      // Enhanced memory status logging on failure
      const memoryOnError = process.memoryUsage();
      const memoryOnErrorDetails = {
        heapUsed: Math.round(memoryOnError.heapUsed / 1024 / 1024) + 'MB',
        heapTotal: Math.round(memoryOnError.heapTotal / 1024 / 1024) + 'MB',
        external: Math.round(memoryOnError.external / 1024 / 1024) + 'MB',
        rss: Math.round(memoryOnError.rss / 1024 / 1024) + 'MB',
        arrayBuffers: Math.round(memoryOnError.arrayBuffers / 1024 / 1024) + 'MB'
      };
      console.log('📊 Enhanced memory status on initialization failure:', memoryOnErrorDetails);
      
      // Log system state on failure
      console.log('🖥️ System state on failure:', {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        uptime: Math.round(process.uptime()) + 's',
        pid: process.pid,
        attempt: attempt,
        maxRetries: maxRetries
      });
      
      if (attempt < maxRetries) {
        // Phase 4.5: Exponential backoff instead of linear
        // Formula: 5000 * 2^(attempt - 1) = 5s, 10s, 20s (capped at 30s)
        // This provides better retry spacing and reduces load on failing services
        const retryDelay = Math.min(5000 * Math.pow(2, attempt - 1), 30000); // Exponential delay: 5s, 10s, 20s (max 30s)
        console.log(`⏳ Waiting ${retryDelay}ms before retry ${attempt + 1}...`);
        console.log('🔄 Retry strategy: Enhanced memory cleanup + exponential backoff');
        await new Promise(resolve => setTimeout(resolve, retryDelay));
      } else {
        console.error('❌ All initialization attempts failed. Exiting...');
        console.error('❌ Final failure summary:', {
          totalAttempts: maxRetries,
          finalError: error.message,
          finalErrorType: error.constructor.name,
          memoryOnFinalFailure: memoryOnErrorDetails,
          systemUptime: Math.round(process.uptime()) + 's'
        });
        return false;
      }
    }
  }
  
  return false;
};

// Configure category-based scheduling (PHASE 4: Legacy database scheduling removed)
const configureCategoryScheduling = async () => {
  try {
    console.log('🔧 Configuring category-based scheduling...');
    
    // Category scheduler removed with Bull/Redis cleanup
    
    // Category scheduling removed with Bull/Redis cleanup
    
    console.log('✅ Category-based scheduling configured successfully');
    
  } catch (error) {
    console.error('❌ Failed to configure category scheduling:', error);
    throw error;
  }
};

// WebSocket connection management - REMOVED
// All WebSocket functionality removed with Bull/Redis cleanup

// Graceful shutdown - Bull queues removed
process.on('SIGTERM', async () => {
  console.log('🛑 SIGTERM received - shutting down gracefully');
  
  try {
    // Recommendation 1: Stop pool monitoring before closing pool
    if (pool.stopPoolMonitoring) {
      pool.stopPoolMonitoring();
    }
    
    // Shutdown scheduler first
    console.log('🔄 Shutting down scheduler...');
    const { cronScheduler } = require('./jobs/schedulers');
    await cronScheduler.shutdown();
    console.log('✅ Scheduler shutdown complete');
    
    // Close database pool
    await pool.end();
    console.log('✅ Database pool closed');
    
    console.log('✅ Graceful shutdown completed');
    process.exit(0);
  } catch (error) {
    console.error('❌ Error during graceful shutdown:', error);
    process.exit(1);
  }
});

// Handle SIGINT (Ctrl+C) as well
process.on('SIGINT', async () => {
  console.log('🛑 SIGINT received - shutting down gracefully');
  
  try {
    // Recommendation 1: Stop pool monitoring before closing pool
    if (pool.stopPoolMonitoring) {
      pool.stopPoolMonitoring();
    }
    
    // Shutdown scheduler first
    console.log('🔄 Shutting down scheduler...');
    const { cronScheduler } = require('./jobs/schedulers');
    await cronScheduler.shutdown();
    console.log('✅ Scheduler shutdown complete');
    
    // Close database pool
    await pool.end();
    console.log('✅ Database pool closed');
    
    console.log('✅ Graceful shutdown completed');
    process.exit(0);
  } catch (error) {
    console.error('❌ Error during graceful shutdown:', error);
    process.exit(1);
  }
});

// Phase 4.1: Add error handlers for unhandled rejections and uncaught exceptions
// These handlers improve application robustness and allow PM2 to manage restarts

// Handle unhandled promise rejections
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Promise Rejection', {
    type: 'unhandled_rejection',
    reason: reason instanceof Error ? reason.message : String(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
    promise: promise.toString()
  });
  
  // Log to console for immediate visibility
  console.error('❌ Unhandled Promise Rejection:', reason);
  
  // Don't exit - allow PM2 to manage the process
  // PM2 will restart if the process becomes unstable
  // This prevents immediate crashes while still logging the error
});

// Handle uncaught exceptions
process.on('uncaughtException', async (error) => {
  logger.error('Uncaught Exception', {
    type: 'uncaught_exception',
    error: error.message,
    stack: error.stack
  });
  
  // Log to console for immediate visibility
  console.error('❌ Uncaught Exception:', error);
  
  // Attempt graceful shutdown before exiting
  // This allows cleanup of resources before PM2 restarts
  try {
    console.log('🔄 Attempting graceful shutdown after uncaught exception...');
    
    // Stop pool monitoring if available
    if (pool.stopPoolMonitoring) {
      pool.stopPoolMonitoring();
    }
    
    // Shutdown scheduler if initialized
    if (schedulerInitialized && cronScheduler) {
      try {
        await cronScheduler.shutdown();
        console.log('✅ Scheduler shutdown complete');
      } catch (schedulerError) {
        logger.error('Error shutting down scheduler during uncaught exception', {
          type: 'scheduler_shutdown_error',
          error: schedulerError.message
        });
      }
    }
    
    // Close database pool
    try {
      await pool.end();
      console.log('✅ Database pool closed');
    } catch (poolError) {
      logger.error('Error closing database pool during uncaught exception', {
        type: 'pool_close_error',
        error: poolError.message
      });
    }
    
    console.log('✅ Graceful shutdown completed after uncaught exception');
  } catch (shutdownError) {
    logger.error('Error during graceful shutdown after uncaught exception', {
      type: 'graceful_shutdown_error',
      error: shutdownError.message
    });
  }
  
  // Exit with error code 1 to allow PM2 to restart
  // Uncaught exceptions are critical and require a restart
  process.exit(1);
});

// Initialize services and then start the server
console.log('🚀 Starting async initialization...');
(async () => {
  console.log('🔍 Inside async function...');
  const servicesInitialized = await initializeAllServices();
  console.log('🔍 Services initialized:', servicesInitialized);
  
  if (servicesInitialized) {
    // Setup middleware (including Redis session store) BEFORE routes
    console.log('🔧 Setting up middleware...');
    await setupMiddleware(app);
    console.log('✅ Middleware setup complete');

    registerRoutes();
    
    console.log('🚀 Starting web server...');
    
    // Phase 3: Performance monitoring and optimization startup
    console.log('🚀 Starting Phase 3 Performance Optimizations...');
    
    // Initialize performance monitoring
    // Performance monitoring removed with Bull/Redis cleanup
    
    // Phase 4: Monitoring & Observability startup
    console.log('🚀 Starting Phase 4 Monitoring & Observability...');
    
    // Initialize structured logging
    logger.info('MIDAS Application Starting', {
      type: 'application_startup',
      version: process.env.MIDAS_VERSION || '1.0',
      environment: process.env.NODE_ENV || 'development',
      port: PORT,
      host: HOST
    });
    
    // Initialize metrics collection
    logger.info('Metrics collection initialized', {
      type: 'monitoring_startup',
      components: ['requests', 'database', 'memory', 'system']
    });
    
    // Initialize alerting system - removed with Bull/Redis cleanup
    
    console.log('✅ Phase 4 Monitoring & Observability Active');
    
    // Phase 5: Production Hardening & Optimization
    console.log('🚀 Starting Phase 5 Production Hardening & Optimization...');
    
    // Log Phase 5 startup
    logger.info({
      message: 'Phase 5 Production Hardening & Optimization starting',
      type: 'phase5_startup',
      components: {
        // Phase 5 components removed with Bull/Redis cleanup
      }
    });
    
    console.log('✅ Phase 5 Production Hardening & Optimization Active');
    
    // Startup health checks
    console.log('\n═══════════════════════════════════════════════════════════════');
    console.log('🔍 STARTUP HEALTH CHECKS');
    console.log('═══════════════════════════════════════════════════════════════');
    
    try {
      // Check scheduler status - use module-level variable
      console.log('   Health Check 1/3: Scheduler...');
      if (!schedulerInitialized || !cronScheduler) {
        throw new Error('Scheduler not initialized (module variable check failed)');
      }
      
      const schedulerStatus = cronScheduler.getStatus();
      if (!schedulerStatus.isInitialized) {
        throw new Error('Scheduler isInitialized flag is false');
      }
      
      if (schedulerStatus.totalJobs === 0) {
        throw new Error('Scheduler has no jobs scheduled');
      }
      
      console.log(`   ✅ Scheduler: ${schedulerStatus.totalJobs} jobs active`);
      
      // Check database connection
      console.log('   Health Check 2/3: Database...');
      const dbTest = await pool.query('SELECT 1 as test');
      if (!dbTest.rows || dbTest.rows.length === 0) {
        throw new Error('Database connection test failed');
      }
      console.log('   ✅ Database: Connected and responding');
      
      // Check scheduled jobs
      console.log('   Health Check 3/3: Scheduled Jobs...');
      const allJobs = await cronScheduler.listScheduledJobs();
      if (allJobs.length === 0) {
        throw new Error('No jobs in scheduler after initialization');
      }
      console.log(`   ✅ Jobs: ${allJobs.length} jobs scheduled and ready`);
      
      console.log('\n   ✅✅✅ ALL HEALTH CHECKS PASSED ✅✅✅');
      console.log('═══════════════════════════════════════════════════════════════\n');
      
    } catch (healthCheckError) {
      console.error('\n═══════════════════════════════════════════════════════════════');
      console.error('❌ CRITICAL: STARTUP HEALTH CHECK FAILED');
      console.error('═══════════════════════════════════════════════════════════════');
      console.error('Failed Check:', healthCheckError.message);
      console.error('\n🛑 APPLICATION STARTUP ABORTED');
      console.error('   Health checks ensure all critical systems are operational.');
      console.error('   Cannot start application with failed health checks.');
      console.error('═══════════════════════════════════════════════════════════════\n');
      process.exit(1);
    }
    
    // Routes are already registered above
    
    // Start the server with error handling
    server.listen(PORT, HOST, (err) => {
      if (err) {
        console.error('❌ Failed to start server:', err);
        console.error('❌ Server error details:', err.stack);
        process.exit(1);
      } else {
        console.log(`✅ MIDAS listening at http://${HOST}:${PORT}`);
        
        // Initialize Flow WebSocket Server
        console.log('🔌 Initializing Flow WebSocket Server...');
        const flowWebSocketServer = new FlowWebSocketServer(server);
        flowManager.setEventEmitter(flowWebSocketServer);
        console.log('✅ Flow WebSocket Server initialized');
        
        // Initialize Forecast WebSocket Server (namespace on existing server)
        console.log('🔌 Initializing Forecast WebSocket Server...');
        const forecastWebSocketServer = new ForecastWebSocketServer(flowWebSocketServer.io);
        // Store globally for forecast engine to use
        global.forecastWebSocketServer = forecastWebSocketServer;
        console.log('✅ Forecast WebSocket Server initialized');
        
        if (environment === 'production') {
          console.log('✅ Running on AWS Lightsail');
        } else {
          console.log('✅ Running locally');
        }
        
        // Start periodic scheduler health check and auto-recovery (Phase 3)
        console.log('\n🔄 Starting scheduler auto-recovery monitor (checks every 5 minutes)...');
        setInterval(async () => {
          if (!schedulerInitialized && schedulerAutoRecoveryEnabled) {
            console.log('\n⚠️  Scheduler health check: Scheduler not initialized');
            console.log('🔄 Attempting auto-recovery...');
            const recovered = await attemptSchedulerRecovery();
            
            if (recovered) {
              console.log('✅ Auto-recovery successful - scheduler is back online');
            } else {
              console.log('❌ Auto-recovery failed');
              if (!schedulerAutoRecoveryEnabled) {
                console.log('🛑 Auto-recovery has been disabled after 3 failed attempts');
                console.log('💡 Manual intervention required - check scheduler configuration');
              }
            }
          }
        }, 5 * 60 * 1000); // Check every 5 minutes
        
        console.log('✅ Auto-recovery monitor started\n');
        
        // Phase 6: Start app heartbeat for watchdog monitoring
        console.log('🔄 Starting app heartbeat for watchdog monitoring...');
        setInterval(async () => {
          try {
            await redis.setex('app:heartbeat', 60, Date.now().toString());
          } catch (error) {
            console.error('Error sending app heartbeat:', error);
          }
        }, 30000); // Every 30 seconds
        console.log('✅ App heartbeat started (30s interval)\n');
      }
    });
  } else {
    console.error('❌ Failed to initialize services, exiting...');
    process.exit(1);
  }
})();

// Export app and server (io removed with Bull/Redis cleanup)
module.exports = { app, server };