// Load environment variables first (before requiring dbConfig)
// Use explicit path to ensure .env is loaded from project root
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const bcrypt = require('bcryptjs');
const uuid = require('uuid');
const pool = require('../config/dbConfig');

async function addUser(inductee, secret_key, admin = false) {
  const hashedPassword = await bcrypt.hash(secret_key, 10);
  try {
    const result = await pool.query(
      'INSERT INTO midas_users (id, inductee, secret_key, created_at, admin) VALUES ($1, $2, $3, CURRENT_TIMESTAMP, $4) RETURNING *',
      [uuid.v4(), inductee, hashedPassword, admin]
    );
    console.log('User added:', result.rows[0]);
  } catch (err) {
    console.error('Error adding user:', err);
  }
}

// Replace these with your desired username and password
const e_inductee = process.env.E_INDUCTEE;
const e_secret_key = process.env.E_SECRET_KEY;

const b_inductee = process.env.B_INDUCTEE;
const b_secret_key = process.env.B_SECRET_KEY;

async function main() {
  await addUser(e_inductee, e_secret_key, true); // Add this user as an admin
  await addUser(b_inductee, b_secret_key, false); // Add this user as a non-admin
  await pool.end();
}

main();