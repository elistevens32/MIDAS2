/**
 * Create Positions Table
 * 
 * Tracks open positions for max holding watchdog
 * 
 * PHASE 1.2.3: Foundation - Database Schema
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
 * Create positions table
 */
const createPositionsTable = async (pool) => {
  const tableName = 'positions';
  
  if (await tableExists(pool, tableName)) {
    console.log(`✅ Table ${tableName} already exists`);
    return;
  }

  // Check if strategies table exists (for foreign key reference)
  // Note: strategy_id can be NULL, so this is optional but recommended
  const strategiesExists = await tableExists(pool, 'strategies');
  if (!strategiesExists) {
    console.warn('⚠️  Warning: strategies table does not exist. Foreign key constraint will be skipped.');
  }

  let foreignKeyConstraint = '';
  if (strategiesExists) {
    foreignKeyConstraint = 'strategy_id INTEGER REFERENCES strategies(id) ON DELETE SET NULL,';
  } else {
    foreignKeyConstraint = 'strategy_id INTEGER,';
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      ${foreignKeyConstraint}
      symbol VARCHAR(50) NOT NULL,
      direction VARCHAR(10) NOT NULL, -- 'long' | 'short'
      quantity INTEGER NOT NULL,
      entry_price DECIMAL(10, 2) NOT NULL,
      stop_price DECIMAL(10, 2) NOT NULL,
      target_price DECIMAL(10, 2),
      
      -- Order tracking
      entry_order_id VARCHAR(100),
      stop_order_id VARCHAR(100),
      target_order_id VARCHAR(100),
      
      -- Status
      status VARCHAR(20) DEFAULT 'OPEN', -- 'OPEN' | 'CLOSED' | 'FLATTENED'
      opened_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      closed_at TIMESTAMP WITH TIME ZONE,
      realized_pnl DECIMAL(10, 2),
      
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );
    
    -- Create indexes for performance
    CREATE INDEX IF NOT EXISTS idx_positions_strategy_id ON ${tableName}(strategy_id);
    CREATE INDEX IF NOT EXISTS idx_positions_status ON ${tableName}(status);
    CREATE INDEX IF NOT EXISTS idx_positions_symbol ON ${tableName}(symbol);
    CREATE INDEX IF NOT EXISTS idx_positions_direction ON ${tableName}(direction);
    CREATE INDEX IF NOT EXISTS idx_positions_opened_at ON ${tableName}(opened_at);
    CREATE INDEX IF NOT EXISTS idx_positions_strategy_status ON ${tableName}(strategy_id, status);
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
 * Drop positions table (for rollback)
 */
const dropPositionsTable = async (pool) => {
  const tableName = 'positions';
  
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
    console.log('🚀 Starting Phase 1.2.3: Positions Table Migration...');
    
    // Setup EST timezone first (per MIDAS standards)
    await pool.query("SET timezone TO 'America/New_York';");
    
    // Create positions table
    await createPositionsTable(pool);
    
    console.log('✅ Phase 1.2.3 migration completed successfully');
    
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
    await knex.schema.createTable('positions', (table) => {
      table.increments('id').primary();
      table.integer('strategy_id').references('strategies.id').onDelete('SET NULL');
      table.string('symbol', 50).notNullable();
      table.string('direction', 10).notNullable(); // 'long' | 'short'
      table.integer('quantity').notNullable();
      table.decimal('entry_price', 10, 2).notNullable();
      table.decimal('stop_price', 10, 2).notNullable();
      table.decimal('target_price', 10, 2);
      
      // Order tracking
      table.string('entry_order_id', 100);
      table.string('stop_order_id', 100);
      table.string('target_order_id', 100);
      
      // Status
      table.string('status', 20).defaultTo('OPEN'); // 'OPEN' | 'CLOSED' | 'FLATTENED'
      table.timestamp('opened_at').defaultTo(knex.fn.now());
      table.timestamp('closed_at');
      table.decimal('realized_pnl', 10, 2);
      
      table.timestamp('created_at').defaultTo(knex.fn.now());
      table.timestamp('updated_at').defaultTo(knex.fn.now());
    });
    
    await knex.schema.raw(`
      CREATE INDEX IF NOT EXISTS idx_positions_strategy_id ON positions(strategy_id);
      CREATE INDEX IF NOT EXISTS idx_positions_status ON positions(status);
      CREATE INDEX IF NOT EXISTS idx_positions_symbol ON positions(symbol);
    `);
  } else {
    // Fallback to direct pool query
    await createPositionsTable(pool);
  }
};

exports.down = async function(knex) {
  // If using Knex, convert to Knex format
  if (knex && typeof knex.schema !== 'undefined') {
    await knex.schema.dropTable('positions');
  } else {
    // Fallback to direct pool query
    await dropPositionsTable(pool);
  }
};

module.exports = {
  createPositionsTable,
  dropPositionsTable,
  main
};

