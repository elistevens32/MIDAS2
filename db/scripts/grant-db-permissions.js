#!/usr/bin/env node

/**
 * Database Permissions Grant Script
 * 
 * This script grants necessary permissions to the database user.
 * 
 * IMPORTANT: This script must be run as a PostgreSQL superuser (typically 'postgres')
 * 
 * Usage:
 *   - Connect as postgres user: psql -U postgres -d midas
 *   - Or set DB_USER to postgres in .env temporarily
 *   - Or run: sudo -u postgres psql -d midas
 */

// Load environment variables first
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

const { Pool } = require('pg');
const os = require('os');

// Determine environment
const getEnvironment = () => {
  const hostname = os.hostname();
  if (hostname.includes('ip-') || process.env.HOSTNAME === 'production') {
    return 'production';
  } else if (hostname.includes('localhost') || process.env.HOSTNAME === 'development') {
    return 'development';
  } else {
    return process.env.NODE_ENV || 'production';
  }
};

const environment = getEnvironment();

// Helper to mask sensitive values
const maskValue = (value) => {
  if (!value) return 'Not set';
  if (value.length <= 4) return value;
  return value.substring(0, 2) + '***' + value.substring(value.length - 2);
};

console.log('═══════════════════════════════════════════════════════════');
console.log('🔐 Database Permissions Grant Script');
console.log('═══════════════════════════════════════════════════════════\n');

// Get credentials based on environment
let dbConfig;
let targetUser;
let targetDatabase;

if (environment === 'production') {
  targetUser = process.env.DB_USER_AWS;
  targetDatabase = process.env.DB_NAME_AWS;
  
  // Try to use postgres superuser, or fall back to AWS user
  // User can override by setting DB_SUPERUSER and DB_SUPERUSER_PASSWORD in .env
  dbConfig = {
    user: process.env.DB_SUPERUSER || 'postgres',
    host: process.env.DB_HOST_AWS,
    database: process.env.DB_SUPERUSER_DB || 'postgres', // Connect to postgres db first
    password: process.env.DB_SUPERUSER_PASSWORD || process.env.DB_PASSWORD_AWS,
    port: parseInt(process.env.DB_PORT_AWS, 10) || 5432,
    ssl: false
  };
} else {
  targetUser = process.env.DB_USER_LOCAL;
  targetDatabase = process.env.DB_NAME_LOCAL;
  
  dbConfig = {
    user: process.env.DB_SUPERUSER || 'postgres',
    host: process.env.DB_HOST_LOCAL,
    database: process.env.DB_SUPERUSER_DB || 'postgres',
    password: process.env.DB_SUPERUSER_PASSWORD || process.env.DB_PASSWORD_LOCAL,
    port: parseInt(process.env.DB_PORT_LOCAL, 10) || 5432,
    ssl: false
  };
}

console.log('📋 Configuration:');
console.log('   Environment:', environment);
console.log('   Target user:', maskValue(targetUser));
console.log('   Target database:', maskValue(targetDatabase));
console.log('   Connecting as:', maskValue(dbConfig.user));
console.log('   Connecting to database:', maskValue(dbConfig.database));
console.log('');

if (!targetUser || !targetDatabase) {
  console.error('❌ ERROR: Target user or database not set!');
  console.error('   Make sure DB_USER_AWS/DB_USER_LOCAL and DB_NAME_AWS/DB_NAME_LOCAL are set in .env');
  process.exit(1);
}

const pool = new Pool(dbConfig);

// Test connection first
pool.query('SELECT version()')
  .then(() => {
    console.log('✅ Connected to database as superuser');
    console.log('');
    
    // Check if target user exists
    return pool.query(`
      SELECT 1 FROM pg_roles WHERE rolname = $1
    `, [targetUser]);
  })
  .then((result) => {
    if (result.rows.length === 0) {
      console.error(`❌ ERROR: User '${targetUser}' does not exist!`);
      console.error('   Please create the user first or check the username in .env');
      process.exit(1);
    }
    
    console.log(`✅ User '${targetUser}' exists`);
    console.log('');
    
    // Check if target database exists
    return pool.query(`
      SELECT 1 FROM pg_database WHERE datname = $1
    `, [targetDatabase]);
  })
  .then((result) => {
    if (result.rows.length === 0) {
      console.error(`❌ ERROR: Database '${targetDatabase}' does not exist!`);
      console.error('   Please create the database first or check the database name in .env');
      process.exit(1);
    }
    
    console.log(`✅ Database '${targetDatabase}' exists`);
    console.log('');
    
    console.log('🔐 Granting permissions...');
    console.log('');
    
    // Grant privileges on database
    return pool.query(`
      GRANT ALL PRIVILEGES ON DATABASE ${targetDatabase} TO ${targetUser};
    `);
  })
  .then(() => {
    console.log(`   ✅ Granted ALL PRIVILEGES on database '${targetDatabase}' to '${targetUser}'`);
    
    // Connect to target database to grant schema privileges
    pool.end();
    const targetDbConfig = {
      ...dbConfig,
      database: targetDatabase
    };
    const targetPool = new Pool(targetDbConfig);
    
    return targetPool.query('SELECT version()')
      .then(() => {
        // Grant privileges on public schema
        return targetPool.query(`
          GRANT ALL PRIVILEGES ON SCHEMA public TO ${targetUser};
        `);
      })
      .then(() => {
        console.log(`   ✅ Granted ALL PRIVILEGES on schema 'public' to '${targetUser}'`);
        
        // Grant privileges on all existing tables (if any)
        return targetPool.query(`
          GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO ${targetUser};
        `);
      })
      .then(() => {
        console.log(`   ✅ Granted ALL PRIVILEGES on all existing tables to '${targetUser}'`);
        
        // Grant privileges on all sequences (for SERIAL columns)
        return targetPool.query(`
          GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO ${targetUser};
        `);
      })
      .then(() => {
        console.log(`   ✅ Granted ALL PRIVILEGES on all sequences to '${targetUser}'`);
        
        // Set default privileges for future tables
        return targetPool.query(`
          ALTER DEFAULT PRIVILEGES IN SCHEMA public 
          GRANT ALL PRIVILEGES ON TABLES TO ${targetUser};
        `);
      })
      .then(() => {
        console.log(`   ✅ Set default privileges for future tables to '${targetUser}'`);
        
        // Set default privileges for future sequences
        return targetPool.query(`
          ALTER DEFAULT PRIVILEGES IN SCHEMA public 
          GRANT ALL PRIVILEGES ON SEQUENCES TO ${targetUser};
        `);
      })
      .then(() => {
        console.log(`   ✅ Set default privileges for future sequences to '${targetUser}'`);
        
        console.log('');
        console.log('✅ All permissions granted successfully!');
        console.log('');
        console.log('📋 Summary:');
        console.log(`   - User '${targetUser}' now has full privileges on database '${targetDatabase}'`);
        console.log(`   - User can CREATE tables, indexes, and other objects in public schema`);
        console.log(`   - Default privileges set for future objects`);
        console.log('');
        console.log('💡 Next steps:');
        console.log('   - Run: node seed-app/1-create-db-tables.js');
        console.log('   - This should now work without permission errors');
        console.log('═══════════════════════════════════════════════════════════');
        
        return targetPool.end();
      });
  })
  .catch((error) => {
    console.error('');
    console.error('❌ Error granting permissions:');
    console.error('   Error code:', error.code);
    console.error('   Error message:', error.message);
    console.error('');
    
    if (error.code === '28P01' || error.message.includes('password authentication failed')) {
      console.error('💡 Authentication Failed:');
      console.error('   - The script needs to connect as a PostgreSQL superuser');
      console.error('   - Options:');
      console.error('     1. Set DB_SUPERUSER and DB_SUPERUSER_PASSWORD in .env');
      console.error('     2. Or run manually as postgres user:');
      console.error(`        sudo -u postgres psql -d ${targetDatabase}`);
      console.error('        Then run the SQL commands shown below');
    } else if (error.code === '42501' || error.message.includes('permission denied')) {
      console.error('💡 Permission Denied:');
      console.error('   - You must run this script as a PostgreSQL superuser');
      console.error('   - The current user does not have permission to grant privileges');
    }
    
    console.error('');
    console.error('📋 Manual SQL Commands (run as postgres superuser):');
    console.error(`   psql -U postgres -d ${targetDatabase}`);
    console.error('');
    console.error(`   GRANT ALL PRIVILEGES ON DATABASE ${targetDatabase} TO ${targetUser};`);
    console.error(`   \\c ${targetDatabase}`);
    console.error(`   GRANT ALL PRIVILEGES ON SCHEMA public TO ${targetUser};`);
    console.error(`   GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO ${targetUser};`);
    console.error(`   GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO ${targetUser};`);
    console.error(`   ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL PRIVILEGES ON TABLES TO ${targetUser};`);
    console.error(`   ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL PRIVILEGES ON SEQUENCES TO ${targetUser};`);
    console.error('');
    
    process.exit(1);
  });

