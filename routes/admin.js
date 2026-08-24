const express = require('express');
const router = express.Router();
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
require('dotenv').config();

const pool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: process.env.DB_PORT,
});

// Middleware to ensure user is authenticated
function ensureAuthenticated(req, res, next) {
    if (req.isAuthenticated()) {
        return next();
    }
    res.redirect('/login');
}

// Handle adding a new user
router.post('/admin/add-user', ensureAuthenticated, async (req, res) => {
    const { username, password } = req.body;
    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        await pool.query('INSERT INTO users (username, password) VALUES ($1, $2)', [username, hashedPassword]);
        res.redirect('/admin');
    } catch (err) {
        console.error('Error adding user', err);
        res.status(500).send('Error adding user');
    }
});

// Handle removing a user
router.post('/admin/remove-user', ensureAuthenticated, async (req, res) => {
    const { userId } = req.body;
    try {
        await pool.query('DELETE FROM users WHERE id = $1', [userId]);
        res.redirect('/admin');
    } catch (err) {
        console.error('Error removing user', err);
        res.status(500).send('Error removing user');
    }
});

// Handle editing a user
router.post('/admin/edit-user', ensureAuthenticated, async (req, res) => {
    const { userId, username, password } = req.body;
    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        await pool.query('UPDATE users SET username = $1, password = $2 WHERE id = $3', [username, hashedPassword, userId]);
        res.redirect('/admin');
    } catch (err) {
        console.error('Error editing user', err);
        res.status(500).send('Error editing user');
    }
});

module.exports = router;