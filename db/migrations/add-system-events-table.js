/**
 * Add System Events Table for Error Correlation
 * PHASE 4: Error Logging System Enhancement
 * 
 * This migration creates the system_events table to support error correlation,
 * pattern detection, and enhanced error logging capabilities.
 */

const pool = require('../../config/dbConfig');

// Function to check if a table exists
const tableExists = async (pool, tableName) => {
  const query = `
    SELECT EXISTS (
      SELECT FROM information_schema.tables 
      WHERE table_schema = 'public'
      AND table_name = $1
    );
  `;
  try {
    const result = await pool.query(query, [tableName]);
    return result.rows[0].exists;
  } catch (error) {
    console.error(`Error checking if table ${tableName} exists:`, error);
    return false;
  }
};

/**
 * Create system_events table for error correlation and system event tracking
 */
const createSystemEventsTable = async (pool) => {
  const tableName = 'system_events';
  
  if (await tableExists(pool, tableName)) {
    console.log(`✅ Table ${tableName} already exists`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      event_type VARCHAR(100) NOT NULL,
      event_data JSONB,
      correlation_id VARCHAR(50),
      severity VARCHAR(20) DEFAULT 'info', -- 'info', 'warning', 'critical'
      source VARCHAR(100), -- 'heartbeat', 'job-processor', 'recovery', etc.
      timestamp TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );
    
    -- Create indexes for performance
    CREATE INDEX IF NOT EXISTS idx_system_events_type ON ${tableName}(event_type);
    CREATE INDEX IF NOT EXISTS idx_system_events_correlation ON ${tableName}(correlation_id);
    CREATE INDEX IF NOT EXISTS idx_system_events_timestamp ON ${tableName}(timestamp);
    CREATE INDEX IF NOT EXISTS idx_system_events_severity ON ${tableName}(severity);
    CREATE INDEX IF NOT EXISTS idx_system_events_source ON ${tableName}(source);
    
    -- Create composite index for correlation queries
    CREATE INDEX IF NOT EXISTS idx_system_events_correlation_time ON ${tableName}(correlation_id, timestamp);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName} with indexes`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

/**
 * Main function to run the migration
 */
const main = async () => {
  try {
    console.log('🚀 Starting Phase 4: System Events Table Migration...');
    
    // Setup EST timezone first
    await pool.query("SET timezone TO 'America/New_York';");
    
    // Create system events table
    await createSystemEventsTable(pool);
    
    console.log('✅ Phase 4 migration completed successfully');
    
  } catch (error) {
    console.error('❌ Migration failed:', error);
    process.exit(1);
  } finally {
    await pool.end();
  }
};

// Run migration if called directly
if (require.main === module) {
  main();
}

module.exports = {
  createSystemEventsTable,
  main
};
