const express = require('express');
const router = express.Router();
const passport = require('passport');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');
const uuid = require('uuid');
const crypto = require('crypto');

const pool = require('../config/dbConfig');

// Internal API Key for internal application calls
const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY || crypto.randomBytes(32).toString('hex');

// Ensure Authentication Middleware
function ensureAuthenticated(req, res, next) {
  // Allow unauthenticated access to metrics and health endpoints
  if (req.path.startsWith('/metrics') || req.path.startsWith('/status')) {
    return next();
  }
  // Phase 3.3: REMOVED - Query parameter support
  // Check for internal API key first (for internal calls) - header only
  const internalKey = req.headers['x-internal-key'];
  
  // Log warning if query parameter is used (for migration)
  if (req.query.internal_key) {
    console.warn('⚠️ [AUTH] Query parameter authentication deprecated. Use x-internal-key header instead:', req.path);
  }
  if (internalKey === INTERNAL_API_KEY) {
    return next();
  }
  
  // Check for session authentication (for UI calls)
  if (req.isAuthenticated()) {
    return next();
  }
  
  // For API calls, return JSON error instead of redirect
  if (req.path.startsWith('/api/')) {
    return res.status(401).json({
      success: false,
      error: 'Authentication required'
    });
  }
  
  // For page requests, redirect to login
  res.redirect('/login');
}

// Middleware to check if user is admin
function ensureAdmin(req, res, next) {
  if (req.isAuthenticated() && req.user && req.user.admin) {
    return next();
  }
  req.flash('error_msg', 'You do not have permission to view this page');
  res.redirect('/');
}

// Login Page
router.get('/login', (req, res) => {
    const messages = req.flash('error');
    res.render('pages/login', { message: messages });
});

// Login Post
router.post('/login', (req, res, next) => {
    passport.authenticate('local', (err, user, info) => {
        if (err) {
            console.error('❌ [AUTH] Login error:', err);
            return next(err);
        }
        if (!user) {
            console.log('❌ [AUTH] Login failed:', info?.message || 'Invalid credentials');
            req.flash('error', info?.message || 'Invalid username or password');
            return res.redirect('/login');
        }
        req.logIn(user, (loginErr) => {
            if (loginErr) {
                console.error('❌ [AUTH] Login session error:', loginErr);
                return next(loginErr);
            }
            // Explicitly save session before redirect
            req.session.save((saveErr) => {
                if (saveErr) {
                    console.error('❌ [AUTH] Session save error:', saveErr);
                    req.flash('error', 'Session error. Please try again.');
                    return res.redirect('/login');
                }
                console.log('✅ [AUTH] Login successful for user:', user.inductee);
                return res.redirect('/');
            });
        });
    })(req, res, next);
});

// Logout Route
router.get('/logout', (req, res) => {
    req.logout((err) => {
        if (err) {
            return next(err);
        }
        res.redirect('/login');
    });
});

// User Admin Page (Add, Remove, Edit Users)
router.get('/user-settings', ensureAuthenticated, ensureAdmin, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM midas_users');
    res.render('pages/user-settings', { users: result.rows });
  } catch (err) {
    console.error('Error fetching users:', err);
    res.status(500).send('Error fetching users');
  }
});

// Route to display cron job logs
router.get('/cron-job-logs', ensureAuthenticated, ensureAdmin, async (req, res) => {
  try {
    // Query the cron_job_logs table
    const result = await pool.query('SELECT * FROM cron_job_logs ORDER BY processed_date DESC');
    
    // Render the cron-job-logs page with the logs data
    res.render('pages/cron-job-logs', { logs: result.rows });
  } catch (err) {
    console.error('Error fetching cron job logs:', err);
    res.status(500).send('Error fetching cron job logs');
  }
});

// Add User
router.post('/add-user', ensureAuthenticated, ensureAdmin, async (req, res) => {
  const { username, password } = req.body;
  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    await pool.query('INSERT INTO midas_users (id, inductee, secret_key, created_at, admin) VALUES ($1, $2, $3, CURRENT_TIMESTAMP, $4)', [uuid.v4(), username, hashedPassword, false]);
    req.flash('success_msg', 'User added successfully');
    res.redirect('/user-admin');
  } catch (err) {
    console.error('Error adding user:', err);
    req.flash('error_msg', 'Error adding user');
    res.redirect('/user-admin');
  }
});

// Delete User
router.post('/delete-user/:id', ensureAuthenticated, ensureAdmin, async (req, res) => {
  const userId = req.params.id;
  try {
    await pool.query('DELETE FROM midas_users WHERE id = $1', [userId]);
    req.flash('success_msg', 'User deleted successfully');
    res.redirect('/user-admin');
  } catch (err) {
    console.error('Error deleting user:', err);
    req.flash('error_msg', 'Error deleting user');
    res.redirect('/user-admin');
  }
});

/**
 * Phase 1.2: GET /api/auth/validate-session
 * Validate current user session
 * Returns session validity and user information
 * Also updates session activity timestamp to reset inactivity timer
 */
const rateLimit = require('express-rate-limit');

const validateSessionLimiter = rateLimit({
    windowMs: 1 * 60 * 1000, // 1 minute
    max: 120, // 120 requests per minute (increased to support multiple tabs + polling + other requests)
    message: 'Too many session validation requests',
    standardHeaders: true,
    legacyHeaders: false
});

router.get('/api/auth/validate-session', validateSessionLimiter, (req, res) => {
    try {
        // Check if user is authenticated
        if (req.isAuthenticated() && req.user) {
            // Verify user still exists in database
            // This prevents issues if user was deleted while session is active
            pool.query('SELECT id, inductee, admin FROM midas_users WHERE id = $1', [req.user.id])
                .then(result => {
                    if (result.rows.length > 0) {
                        const user = result.rows[0];

                        // Update session activity timestamp to reset inactivity timer
                        // Touch the session to reset maxAge
                        req.session.touch();

                        res.json({
                            success: true,
                            valid: true,
                            user: {
                                id: user.id,
                                username: user.inductee,
                                admin: user.admin
                            }
                        });
                    } else {
                        // User not found in database - invalidate session
                        // Log security event only when user is not found (reduce log noise)
                        console.warn('🔒 [SECURITY] User not found during session validation - invalidating session:', req.user.id);
                        req.logout((err) => {
                            if (err) {
                                console.error('Error logging out invalid user:', err);
                            }
                        });
                        res.status(401).json({
                            success: false,
                            valid: false,
                            error: 'User not found'
                        });
                    }
                })
                .catch(err => {
                    console.error('Error validating session:', err);
                    res.status(500).json({
                        success: false,
                        valid: false,
                        error: 'Session validation error'
                    });
                });
        } else {
            // Not authenticated
            res.status(401).json({
                success: false,
                valid: false,
                error: 'Not authenticated'
            });
        }
    } catch (error) {
        console.error('Error in validate-session endpoint:', error);
        res.status(500).json({
            success: false,
            valid: false,
            error: 'Internal server error'
        });
    }
});

module.exports = { router, ensureAuthenticated };