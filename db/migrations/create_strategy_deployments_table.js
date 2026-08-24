/**
 * Create Strategy Deployments Table
 * 
 * Tracks live strategy deployments and TSN overrides
 * 
 * PHASE 1.2.2: Foundation - Database Schema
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
 * Create strategy_deployments table
 */
const createStrategyDeploymentsTable = async (pool) => {
  const tableName = 'strategy_deployments';
  
  if (await tableExists(pool, tableName)) {
    console.log(`✅ Table ${tableName} already exists`);
    return;
  }

  // First check if strategies table exists (required for foreign key)
  if (!(await tableExists(pool, 'strategies'))) {
    throw new Error('strategies table must exist before creating strategy_deployments table. Run create_strategies_table.js first.');
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      strategy_id INTEGER NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
      symbol VARCHAR(50) NOT NULL,
      active BOOLEAN DEFAULT TRUE,
      
      -- TSN overrides (Thou Shalt Not filters)
      tsn_overrides JSONB DEFAULT '{}', -- { adx: false, vix: false, etc. }
      
      -- Consecutive losses tracking
      consecutive_losses INTEGER DEFAULT 0,
      last_loss_at TIMESTAMP WITH TIME ZONE,
      
      -- Deployment metadata
      deployed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      paused_at TIMESTAMP WITH TIME ZONE,
      pause_reason VARCHAR(255),
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );
    
    -- Create indexes for performance
    CREATE INDEX IF NOT EXISTS idx_strategy_deployments_strategy_id ON ${tableName}(strategy_id);
    CREATE INDEX IF NOT EXISTS idx_strategy_deployments_active ON ${tableName}(active);
    CREATE INDEX IF NOT EXISTS idx_strategy_deployments_symbol ON ${tableName}(symbol);
    CREATE INDEX IF NOT EXISTS idx_strategy_deployments_strategy_symbol ON ${tableName}(strategy_id, symbol);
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
 * Drop strategy_deployments table (for rollback)
 */
const dropStrategyDeploymentsTable = async (pool) => {
  const tableName = 'strategy_deployments';
  
  if (!(await tableExists(pool, tableName))) {
    console.log(`ℹ️  Table ${tableName} does not exist`);
    return;
  }

  const query = `DROP TABLE IF EXISTS ${tableName} CASCADE;`;

  try {
    await pool.query(query);
    console.log(`✅ Dropped table ${tableName}`);
  } catch (error) {
    console.error(`❌ Error dropping table ${tableName}:`, error);
    throw error;
  }
};

/**
 * Main function to run the migration
 */
const main = async () => {
  try {
    console.log('🚀 Starting Phase 1.2.2: Strategy Deployments Table Migration...');
    
    // Setup EST timezone first (per MIDAS standards)
    await pool.query("SET timezone TO 'America/New_York';");
    
    // Create strategy_deployments table
    await createStrategyDeploymentsTable(pool);
    
    console.log('✅ Phase 1.2.2 migration completed successfully');
    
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

// Export for use with Knex migrations (if Knex is added later)
exports.up = async function(knex) {
  // If using Knex, convert to Knex format
  if (knex && typeof knex.schema !== 'undefined') {
    await knex.schema.createTable('strategy_deployments', (table) => {
      table.increments('id').primary();
      table.integer('strategy_id').references('strategies.id').onDelete('CASCADE');
      table.string('symbol', 50).notNullable();
      table.boolean('active').defaultTo(true);
      
      // TSN overrides (Thou Shalt Not filters)
      table.jsonb('tsn_overrides').defaultTo('{}'); // { adx: false, vix: false, etc. }
      
      // Consecutive losses tracking
      table.integer('consecutive_losses').defaultTo(0);
      table.timestamp('last_loss_at');
      
      // Deployment metadata
      table.timestamp('deployed_at').defaultTo(knex.fn.now());
      table.timestamp('paused_at');
      table.string('pause_reason', 255);
      table.timestamp('created_at').defaultTo(knex.fn.now());
      table.timestamp('updated_at').defaultTo(knex.fn.now());
    });
    
    await knex.schema.raw(`
      CREATE INDEX IF NOT EXISTS idx_strategy_deployments_strategy_id ON strategy_deployments(strategy_id);
      CREATE INDEX IF NOT EXISTS idx_strategy_deployments_active ON strategy_deployments(active);
    `);
  } else {
    // Fallback to direct pool query
    await createStrategyDeploymentsTable(pool);
  }
};

exports.down = async function(knex) {
  // If using Knex, convert to Knex format
  if (knex && typeof knex.schema !== 'undefined') {
    await knex.schema.dropTable('strategy_deployments');
  } else {
    // Fallback to direct pool query
    await dropStrategyDeploymentsTable(pool);
  }
};

module.exports = {
  createStrategyDeploymentsTable,
  dropStrategyDeploymentsTable,
  main
};

