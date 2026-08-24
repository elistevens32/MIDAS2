/**
 * Create Strategy Live P&L Table
 * 
 * Realized P&L tracking for Dark Forest feedback loop
 * 
 * PHASE 1.2.4: Foundation - Database Schema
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
 * Create strategy_live_pnl table
 */
const createStrategyLivePnLTable = async (pool) => {
  const tableName = 'strategy_live_pnl';
  
  if (await tableExists(pool, tableName)) {
    console.log(`✅ Table ${tableName} already exists`);
    return;
  }

  // Check if strategies table exists (required for foreign key)
  const strategiesExists = await tableExists(pool, 'strategies');
  if (!strategiesExists) {
    throw new Error('strategies table must exist before creating strategy_live_pnl table. Run create_strategies_table.js first.');
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      strategy_id INTEGER NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
      symbol VARCHAR(50) NOT NULL,
      realized_pnl DECIMAL(10, 2) NOT NULL,
      entry_price DECIMAL(10, 2) NOT NULL,
      exit_price DECIMAL(10, 2) NOT NULL,
      entry_time TIMESTAMP WITH TIME ZONE NOT NULL,
      exit_time TIMESTAMP WITH TIME ZONE NOT NULL,
      holding_period_seconds INTEGER,
      fill_quantity INTEGER NOT NULL,
      
      -- Trade metadata
      direction VARCHAR(10) NOT NULL, -- 'long' | 'short'
      stop_price DECIMAL(10, 2),
      target_price DECIMAL(10, 2),
      exit_reason VARCHAR(50), -- 'STOP' | 'TARGET' | 'MANUAL' | 'TIMEOUT'
      
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );
    
    -- Create indexes for performance
    CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_strategy_id ON ${tableName}(strategy_id);
    CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_exit_time ON ${tableName}(exit_time DESC);
    CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_symbol ON ${tableName}(symbol);
    CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_strategy_exit_time ON ${tableName}(strategy_id, exit_time DESC);
    CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_exit_reason ON ${tableName}(exit_reason);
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
 * Drop strategy_live_pnl table (for rollback)
 */
const dropStrategyLivePnLTable = async (pool) => {
  const tableName = 'strategy_live_pnl';
  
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
    console.log('🚀 Starting Phase 1.2.4: Strategy Live P&L Table Migration...');
    
    // Setup EST timezone first (per MIDAS standards)
    await pool.query("SET timezone TO 'America/New_York';");
    
    // Create strategy_live_pnl table
    await createStrategyLivePnLTable(pool);
    
    console.log('✅ Phase 1.2.4 migration completed successfully');
    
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
    await knex.schema.createTable('strategy_live_pnl', (table) => {
      table.increments('id').primary();
      table.integer('strategy_id').references('strategies.id').onDelete('CASCADE');
      table.string('symbol', 50).notNullable();
      table.decimal('realized_pnl', 10, 2).notNullable();
      table.decimal('entry_price', 10, 2).notNullable();
      table.decimal('exit_price', 10, 2).notNullable();
      table.timestamp('entry_time').notNullable();
      table.timestamp('exit_time').notNullable();
      table.integer('holding_period_seconds');
      table.integer('fill_quantity').notNullable();
      
      // Trade metadata
      table.string('direction', 10).notNullable(); // 'long' | 'short'
      table.decimal('stop_price', 10, 2);
      table.decimal('target_price', 10, 2);
      table.string('exit_reason', 50); // 'STOP' | 'TARGET' | 'MANUAL' | 'TIMEOUT'
      
      table.timestamp('created_at').defaultTo(knex.fn.now());
    });
    
    await knex.schema.raw(`
      CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_strategy_id ON strategy_live_pnl(strategy_id);
      CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_exit_time ON strategy_live_pnl(exit_time DESC);
    `);
  } else {
    // Fallback to direct pool query
    await createStrategyLivePnLTable(pool);
  }
};

exports.down = async function(knex) {
  // If using Knex, convert to Knex format
  if (knex && typeof knex.schema !== 'undefined') {
    await knex.schema.dropTable('strategy_live_pnl');
  } else {
    // Fallback to direct pool query
    await dropStrategyLivePnLTable(pool);
  }
};

module.exports = {
  createStrategyLivePnLTable,
  dropStrategyLivePnLTable,
  main
};

