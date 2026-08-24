/**
 * Migration: Add Flow → Provider Architecture
 * 
 * Creates tables and columns needed for Provider-based Flow management.
 * This migration supports the transition from Flow → Jobs to Flow → Provider architecture.
 * 
 * Tables created:
 * - flow_providers: Tracks Provider scripts associated with Flows
 * - flow_cross_dependencies: Tracks cross-flow dependencies between Flows
 * 
 * Columns added to flow_metadata:
 * - execution_interval, interval_cron, total_providers, completed_providers,
 *   failed_providers, dependency_flow_id, dependency_type
 */

const pool = require('../../config/dbConfig');

/**
 * Apply the migration (up)
 */
async function up() {
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');
    
    console.log('🚀 Starting Flow → Provider schema migration...\n');
    
    // 1. Update flow_metadata table
    console.log('📝 Step 1: Updating flow_metadata table...');
    await client.query(`
      ALTER TABLE flow_metadata 
      ADD COLUMN IF NOT EXISTS execution_interval VARCHAR(50) DEFAULT 'daily',
      ADD COLUMN IF NOT EXISTS interval_cron VARCHAR(100),
      ADD COLUMN IF NOT EXISTS total_providers INTEGER DEFAULT 0,
      ADD COLUMN IF NOT EXISTS completed_providers INTEGER DEFAULT 0,
      ADD COLUMN IF NOT EXISTS failed_providers INTEGER DEFAULT 0,
      ADD COLUMN IF NOT EXISTS dependency_flow_id VARCHAR(255),
      ADD COLUMN IF NOT EXISTS dependency_type VARCHAR(50) DEFAULT 'none'
    `);
    console.log('   ✅ flow_metadata table updated\n');
    
    // 2. Create flow_providers table
    console.log('📝 Step 2: Creating flow_providers table...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS flow_providers (
        id SERIAL PRIMARY KEY,
        flow_id VARCHAR(255) NOT NULL,
        provider_name VARCHAR(255) NOT NULL,
        provider_path VARCHAR(500) NOT NULL,
        provider_file VARCHAR(255) NOT NULL,
        provider_queue VARCHAR(100) NOT NULL,
        execution_order INTEGER DEFAULT 1,
        dependency_provider_id INTEGER,
        jobs_created INTEGER DEFAULT 0,
        jobs_completed INTEGER DEFAULT 0,
        jobs_failed INTEGER DEFAULT 0,
        execution_status VARCHAR(50) DEFAULT 'pending',
        started_at TIMESTAMP NULL,
        completed_at TIMESTAMP NULL,
        failed_at TIMESTAMP NULL,
        error_message TEXT,
        execution_metadata JSONB,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        
        CONSTRAINT fk_flow_providers_flow 
          FOREIGN KEY (flow_id) 
          REFERENCES flow_metadata(flow_id) 
          ON DELETE CASCADE,
        
        CONSTRAINT fk_flow_providers_dependency 
          FOREIGN KEY (dependency_provider_id) 
          REFERENCES flow_providers(id) 
          ON DELETE SET NULL
      )
    `);
    console.log('   ✅ flow_providers table created\n');
    
    // 3. Create indexes for flow_providers
    console.log('📝 Step 3: Creating indexes for flow_providers...');
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_flow_providers_flow_id 
        ON flow_providers(flow_id)
    `);
    console.log('   ✅ Index created: idx_flow_providers_flow_id');
    
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_flow_providers_status 
        ON flow_providers(execution_status)
    `);
    console.log('   ✅ Index created: idx_flow_providers_status');
    
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_flow_providers_order 
        ON flow_providers(flow_id, execution_order)
    `);
    console.log('   ✅ Index created: idx_flow_providers_order');
    
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_flow_providers_queue 
        ON flow_providers(provider_queue)
    `);
    console.log('   ✅ Index created: idx_flow_providers_queue\n');
    
    // 4. Create flow_cross_dependencies table
    console.log('📝 Step 4: Creating flow_cross_dependencies table...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS flow_cross_dependencies (
        id SERIAL PRIMARY KEY,
        dependent_flow_id VARCHAR(255) NOT NULL,
        dependency_flow_id VARCHAR(255) NOT NULL,
        dependency_type VARCHAR(50) DEFAULT 'all_jobs_completed',
        dependency_status VARCHAR(50) DEFAULT 'pending',
        checked_at TIMESTAMP NULL,
        satisfied_at TIMESTAMP NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        
        CONSTRAINT fk_flow_dependencies_dependent 
          FOREIGN KEY (dependent_flow_id) 
          REFERENCES flow_metadata(flow_id) 
          ON DELETE CASCADE,
        
        CONSTRAINT fk_flow_dependencies_dependency 
          FOREIGN KEY (dependency_flow_id) 
          REFERENCES flow_metadata(flow_id) 
          ON DELETE CASCADE,
          
        CONSTRAINT unique_flow_dependency 
          UNIQUE (dependent_flow_id, dependency_flow_id)
      )
    `);
    console.log('   ✅ flow_cross_dependencies table created\n');
    
    // 5. Create indexes for flow_cross_dependencies
    console.log('📝 Step 5: Creating indexes for flow_cross_dependencies...');
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_flow_cross_dependencies_dependent 
        ON flow_cross_dependencies(dependent_flow_id)
    `);
    console.log('   ✅ Index created: idx_flow_cross_dependencies_dependent');
    
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_flow_cross_dependencies_dependency 
        ON flow_cross_dependencies(dependency_flow_id)
    `);
    console.log('   ✅ Index created: idx_flow_cross_dependencies_dependency');
    
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_flow_cross_dependencies_status 
        ON flow_cross_dependencies(dependency_status)
    `);
    console.log('   ✅ Index created: idx_flow_cross_dependencies_status\n');
    
    // 6. Add comments for documentation
    console.log('📝 Step 6: Adding table and column comments...');
    await client.query(`
      COMMENT ON COLUMN flow_metadata.execution_interval IS 
        'Execution frequency: 30-seconds, 1-minute, hourly, daily, weekdays, weekly-monday through weekly-sunday, monthly, quarterly'
    `);
    await client.query(`
      COMMENT ON COLUMN flow_metadata.dependency_flow_id IS 
        'Flow ID this flow depends on (for cross-flow dependencies)'
    `);
    await client.query(`
      COMMENT ON COLUMN flow_metadata.dependency_type IS 
        'Type of dependency: none, sequential, parallel, cross-flow, event-driven'
    `);
    
    await client.query(`
      COMMENT ON TABLE flow_providers IS 
        'Tracks Provider scripts associated with Flows and their execution status'
    `);
    await client.query(`
      COMMENT ON COLUMN flow_providers.execution_order IS 
        'Order of execution within Flow (1 = first, 2 = second, etc.)'
    `);
    await client.query(`
      COMMENT ON COLUMN flow_providers.dependency_provider_id IS 
        'ID of Provider this Provider depends on (NULL = no dependency)'
    `);
    await client.query(`
      COMMENT ON COLUMN flow_providers.execution_metadata IS 
        'JSON data about Provider execution (job IDs, timing, metrics, etc.)'
    `);
    
    await client.query(`
      COMMENT ON TABLE flow_cross_dependencies IS 
        'Tracks cross-flow dependencies between Flows for orchestration'
    `);
    await client.query(`
      COMMENT ON COLUMN flow_cross_dependencies.dependency_type IS 
        'Type: all_jobs_completed, any_job_completed, flow_completed, provider_completed'
    `);
    console.log('   ✅ Comments added\n');
    
    await client.query('COMMIT');
    
    console.log('═'.repeat(80));
    console.log('✅ Migration completed successfully: Flow → Provider schema created');
    console.log('═'.repeat(80));
    console.log('Tables created:');
    console.log('  • flow_providers (with 4 indexes)');
    console.log('  • flow_cross_dependencies (with 3 indexes)');
    console.log('Columns added to flow_metadata:');
    console.log('  • execution_interval, interval_cron, total_providers');
    console.log('  • completed_providers, failed_providers');
    console.log('  • dependency_flow_id, dependency_type');
    console.log('═'.repeat(80) + '\n');
    
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Migration failed:', error);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Rollback the migration (down)
 */
async function down() {
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');
    
    console.log('🔄 Rolling back Flow → Provider schema migration...\n');
    
    // Drop tables in reverse order (dependencies first)
    console.log('📝 Dropping flow_cross_dependencies table...');
    await client.query('DROP TABLE IF EXISTS flow_cross_dependencies CASCADE');
    console.log('   ✅ flow_cross_dependencies table dropped\n');
    
    console.log('📝 Dropping flow_providers table...');
    await client.query('DROP TABLE IF EXISTS flow_providers CASCADE');
    console.log('   ✅ flow_providers table dropped\n');
    
    // Remove columns from flow_metadata
    console.log('📝 Removing columns from flow_metadata...');
    await client.query(`
      ALTER TABLE flow_metadata 
      DROP COLUMN IF EXISTS execution_interval,
      DROP COLUMN IF EXISTS interval_cron,
      DROP COLUMN IF EXISTS total_providers,
      DROP COLUMN IF EXISTS completed_providers,
      DROP COLUMN IF EXISTS failed_providers,
      DROP COLUMN IF EXISTS dependency_flow_id,
      DROP COLUMN IF EXISTS dependency_type
    `);
    console.log('   ✅ Columns removed from flow_metadata\n');
    
    await client.query('COMMIT');
    
    console.log('═'.repeat(80));
    console.log('✅ Rollback completed: Flow → Provider schema removed');
    console.log('═'.repeat(80) + '\n');
    
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Rollback failed:', error);
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { up, down };

// Run migration if executed directly
if (require.main === module) {
  const command = process.argv[2] || 'up';
  
  if (command === 'up') {
    up()
      .then(() => {
        console.log('✅ Migration completed successfully');
        process.exit(0);
      })
      .catch((error) => {
        console.error('❌ Migration failed:', error);
        process.exit(1);
      });
  } else if (command === 'down') {
    down()
      .then(() => {
        console.log('✅ Rollback completed successfully');
        process.exit(0);
      })
      .catch((error) => {
        console.error('❌ Rollback failed:', error);
        process.exit(1);
      });
  } else {
    console.error('❌ Invalid command. Use "up" or "down"');
    process.exit(1);
  }
}

