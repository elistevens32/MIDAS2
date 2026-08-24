#!/usr/bin/env node

/**
 * Database EST Timezone Setup Script
 * 
 * This script ensures that the MIDAS database always uses EST timezone
 * and sets up the proper timezone configuration for all connections.
 */

const { Pool } = require('pg');
const dotenv = require('dotenv');

// Load environment variables
dotenv.config();

console.log('🕐 Setting up EST timezone for MIDAS database...');

const environment = process.env.NODE_ENV || 'development';

const config = {
  production: {
    user: process.env.DB_USER_AWS,
    host: process.env.DB_HOST_AWS,
    database: process.env.DB_NAME_AWS,
    password: process.env.DB_PASSWORD_AWS,
    port: parseInt(process.env.DB_PORT_AWS, 10),
    ssl: false
  },
  development: {
    user: process.env.DB_USER_LOCAL,
    host: process.env.DB_HOST_LOCAL,
    database: process.env.DB_NAME_LOCAL,
    password: process.env.DB_PASSWORD_LOCAL,
    port: parseInt(process.env.DB_PORT_LOCAL, 10),
    ssl: false
  }
};

const dbConfig = config[environment];

// Create pool with EST timezone configuration
const pool = new Pool({
  ...dbConfig,
  options: `-c timezone=America/New_York`
});

const setupESTTimezone = async () => {
  try {
    console.log('📡 Connecting to database...');
    
    // Test connection and set timezone
    const client = await pool.connect();
    
    // Set timezone for the current session
    await client.query("SET timezone TO 'America/New_York';");
    
    // Verify timezone is set correctly
    const timezoneResult = await client.query("SHOW timezone;");
    console.log(`✅ Database timezone set to: ${timezoneResult.rows[0].TimeZone}`);
    
    // Set timezone for the database (persistent)
    await client.query("ALTER DATABASE " + dbConfig.database + " SET timezone TO 'America/New_York';");
    console.log(`✅ Database '${dbConfig.database}' timezone set to EST`);
    
    // Test timezone functionality
    const testTimeResult = await client.query("SELECT NOW() as current_time, CURRENT_TIMESTAMP as current_timestamp;");
    console.log(`✅ Current database time: ${testTimeResult.rows[0].current_time}`);
    console.log(`✅ Current timestamp: ${testTimeResult.rows[0].current_timestamp}`);
    
    client.release();
    
    console.log('🎉 EST timezone setup completed successfully!');
    
  } catch (error) {
    console.error('❌ Error setting up EST timezone:', error);
    process.exit(1);
  } finally {
    await pool.end();
  }
};

// Run the setup
setupESTTimezone(); 