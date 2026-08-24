const { Pool } = require('pg');
const uuid = require('uuid');
const pool = require('../config/dbConfig');

// Function to log the cron job results in the cron_job_logs table
const logCronJob = async (status, description, scriptName, duration = '0 seconds') => {
  const query = `
    INSERT INTO cron_job_logs 
    (id, status, description, processed_date, script_name, duration) 
    VALUES ($1, $2, $3, CURRENT_TIMESTAMP, $4, $5)
  `;
  try {
    await pool.query(query, [uuid.v4(), status, description, scriptName, duration]);
    console.log(`Logged cron job with status: ${status}`);
  } catch (error) {
    console.error('Error logging cron job:', error.message);
  }
};

// Export the function so it can be used in other scripts
module.exports = logCronJob;