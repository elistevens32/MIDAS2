/**
 * MIDAS V2 - Phase 0
 *
 * Minimal Express application that starts and does nothing.
 * This is the clean foundation for V2 development.
 */

const express = require('express');
const path = require('path');
const session = require('express-session');
const flash = require('connect-flash');
const passport = require('passport');
const LocalStrategy = require('passport-local').Strategy;
const bcrypt = require('bcryptjs');
const compression = require('compression');
const helmet = require('helmet');

// Load environment variables
require('dotenv').config();

// Set git commit ID if not already set
if (!process.env.GIT_COMMIT) {
  try {
    const { execSync } = require('child_process');
    process.env.GIT_COMMIT = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
  } catch (err) {
    // Git might not be available
  }
}

// Initialize database
const db = require('./src/core/db');
const dbPath = process.env.MIDAS_DB_PATH || './data/midas.db';
try {
  db.getDb({ path: dbPath, walMode: true });
  console.log(`Database initialized: ${dbPath}`);
} catch (err) {
  console.log(`Database not initialized: ${err.message} (migrations may be needed)`);
}

// Routes
const healthRoutes = require('./routes/health');
const chartDataRoutes = require('./routes/chart-data');
const controlRoutes = require('./routes/controls');
const strategiesRoutes = require('./routes/strategies');
const alertsRoutes = require('./routes/alerts');
const controlStrategyRoutes = require('./routes/control-strategy');
const reportsRoutes = require('./routes/reports');

// Health data collection
const healthCollector = require('./src/ui/health-collector');

// Orchestrator (Phase 5) - replaces direct scheduler and IBKR connection
const orchestrator = require('./src/startup/orchestrator');

// Trading modes for startup failure handling
const tradingModes = require('./src/safety/trading-modes');

const app = express();
const PORT = process.env.PORT || 3000;
const PHASE = 0;  // Current development phase

// Security middleware
app.use(helmet({
  contentSecurityPolicy: false  // Allow inline scripts for Bootstrap
}));
app.use(compression());

// Body parsing
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Static files
app.use(express.static(path.join(__dirname, 'public')));

// View engine
app.set('views', path.join(__dirname, 'views'));
app.set('view engine', 'ejs');

// Session configuration
app.use(session({
  secret: process.env.SESSION_SECRET || 'dev-secret-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    maxAge: 24 * 60 * 60 * 1000  // 24 hours
  }
}));

// Flash messages
app.use(flash());

// Passport initialization
app.use(passport.initialize());
app.use(passport.session());

// Temporary user store (pulled from PostgreSQL midas_users table)
// Phase 1 will migrate to SQLite
const users = [
  {
    id: 1,
    username: 'spacemonkey',
    password: '$2b$10$qdQ/M/hsDZRD/D7doT5N.Oz3T5QyHLw08DYcbO6mjV.tLOFr/Fwbe'
  },
  {
    id: 2,
    username: 'comandante',
    password: '$2b$10$o/46cvqwmhoY22.G2LwN.OdEu6N4nPqzLPNHlub70nkmqCt2XQHHm'
  }
];

// Passport local strategy
passport.use(new LocalStrategy(
  async (username, password, done) => {
    const user = users.find(u => u.username === username);
    if (!user) {
      return done(null, false, { message: 'Invalid username' });
    }
    const isValid = await bcrypt.compare(password, user.password);
    if (!isValid) {
      return done(null, false, { message: 'Invalid password' });
    }
    return done(null, user);
  }
));

passport.serializeUser((user, done) => {
  done(null, user.id);
});

passport.deserializeUser((id, done) => {
  const user = users.find(u => u.id === id);
  done(null, user);
});

// Auth middleware
function ensureAuthenticated(req, res, next) {
  if (req.isAuthenticated()) {
    return next();
  }
  res.redirect('/login');
}

// Make common variables available to all views
app.use((req, res, next) => {
  res.locals.user = req.user;
  res.locals.messages = req.flash();
  res.locals.phase = PHASE;
  next();
});

// Routes

// Health routes (unauthenticated for API, authenticated for dashboard)
app.use('/health', healthRoutes);

// Chart data routes (authenticated)
app.use('/chart-data', ensureAuthenticated, chartDataRoutes);

// Control routes (authenticated)
app.use('/controls', ensureAuthenticated, controlRoutes);
app.use('/control', ensureAuthenticated, controlRoutes);

// Strategy dashboard routes (authenticated)
app.use('/strategies', ensureAuthenticated, strategiesRoutes);

// Alert routes (authenticated)
app.use('/alerts', ensureAuthenticated, alertsRoutes);

// Control Strategy Diagnostic routes (authenticated)
app.use('/control-strategy', ensureAuthenticated, controlStrategyRoutes);

// Reports (authenticated)
app.use('/reports', ensureAuthenticated, reportsRoutes);

// Charts page (authenticated)
app.get('/charts', ensureAuthenticated, (req, res) => {
  res.render('pages/charts', {
    title: 'MIDAS - Charts',
    user: req.user
  });
});

// Login page
app.get('/login', (req, res) => {
  if (req.isAuthenticated()) {
    return res.redirect('/');
  }
  res.render('pages/login', {
    title: 'Login - MIDAS',
    error: req.flash('error')
  });
});

// Login POST
app.post('/login', passport.authenticate('local', {
  successRedirect: '/',
  failureRedirect: '/login',
  failureFlash: true
}));

// Logout
app.get('/logout', (req, res) => {
  req.logout(() => {
    res.redirect('/login');
  });
});

// Home (authenticated)
app.get('/', ensureAuthenticated, (req, res) => {
  res.render('pages/home', {
    title: 'MIDAS - Dashboard',
    user: req.user
  });
});

// 404 handler
app.use((req, res) => {
  res.status(404).render('pages/404', {
    title: '404 - Not Found'
  });
});

// Error handler
app.use((err, req, res, next) => {
  console.error('Error:', err.message);
  res.status(500).json({
    error: 'Internal server error',
    message: process.env.NODE_ENV === 'development' ? err.message : undefined
  });
});

// Start server
// CRITICAL: Express starts FIRST and unconditionally.
// Orchestrator runs AFTER, and its failure is CONTAINED.
app.listen(PORT, () => {
  console.log(`MIDAS V2 running on port ${PORT}`);
  console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);

  // Process health (Hookup H1.8): event-loop delay and disk space monitors
  const processHealth = require('./src/core/process-health').start();

  // Start health data collection BEFORE orchestrator
  healthCollector.init({ eventLoopMonitor: processHealth.eventLoopMonitor || undefined });
  healthCollector.start(1000);
  console.log('Health collector started');

  // Orchestrator runs AFTER Express is serving
  // Its failure is CONTAINED - Express KEEPS RUNNING
  orchestrator.startup()
    .then(() => {
      console.log('Trading system started');
    })
    .catch((err) => {
      console.error('Orchestrator failed:', err.message);
      console.error(err.stack);

      // Set system to reduce_only so Health Dashboard shows the failure
      tradingModes.raiseCause({
        causeKey: 'orchestrator_startup_failed',
        mode: 'reduce_only',
        sourceModule: 'app',
        detail: err.message,
        clearCondition: 'Manual intervention after fixing startup'
      });

      // Express KEEPS RUNNING - Health Dashboard remains reachable
      console.log('Express continues serving - Health Dashboard available for diagnostics');
    });
});

// Graceful shutdown (Hookup Plan H1.2): stop new entries, wait for orders in
// flight, close connections and the database, then exit. See
// src/safety/shutdown-wiring.js. Switch: hookup.h1 / h1_shutdown.
const hookup = require('./src/core/hookup');
if (hookup.isEnabled('h1') && hookup.isEnabled('h1_shutdown')) {
  require('./src/safety/shutdown-wiring').install({
    stopIntake: () => require('./src/startup/start-scheduler').stopScheduler(),
    closeConnections: () => orchestrator.shutdown()
  });
} else {
  process.on('SIGTERM', () => {
    console.log('SIGTERM received, shutting down...');
    orchestrator.shutdown().finally(() => process.exit(0));
  });

  process.on('SIGINT', () => {
    console.log('SIGINT received, shutting down...');
    orchestrator.shutdown().finally(() => process.exit(0));
  });
}
