/**
 * Create Strategies Table
 * 
 * Strategy Registry - stores all discovered strategies from Alpha Miner
 * 
 * PHASE 1.2.1: Foundation - Database Schema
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
 * Create strategies table for Strategy Registry
 */
const createStrategiesTable = async (pool) => {
  const tableName = 'strategies';
  
  if (await tableExists(pool, tableName)) {
    console.log(`✅ Table ${tableName} already exists`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) UNIQUE NOT NULL,
      strategy_file VARCHAR(255) NOT NULL,
      bar_type VARCHAR(10) NOT NULL, -- '1m', '5m', '15m', etc.
      parameters JSONB NOT NULL,
      
      -- Performance metrics
      sharpe DECIMAL(10, 4),
      max_drawdown DECIMAL(10, 4),
      half_life_months DECIMAL(10, 2),
      darkforest_score DECIMAL(10, 2),
      toxicity_score DECIMAL(10, 4),
      predator_score DECIMAL(10, 4),
      total_trades INTEGER,
      trades_per_year DECIMAL(10, 2), -- Must be ≥40
      win_rate DECIMAL(5, 4),
      profit_factor DECIMAL(10, 4),
      
      -- Validation metrics
      oos_is_ratio DECIMAL(10, 2), -- Must be ≥3.0
      slippage_sharpe_degradation DECIMAL(10, 4), -- Must be <0.30
      
      -- Regime-filtered half-life (optional)
      regime_half_life_low_vix DECIMAL(10, 2),
      regime_half_life_high_vix DECIMAL(10, 2),
      regime_half_life_trending DECIMAL(10, 2),
      regime_half_life_mean_reverting DECIMAL(10, 2),
      
      -- Spoofing test (optional)
      spoofing_test_passed BOOLEAN DEFAULT FALSE,
      spoofing_sharpe_degradation DECIMAL(10, 4),
      
      -- Strategy DNA fingerprint (optional)
      dna_fingerprint VARCHAR(255),
      
      -- Status
      active BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );
    
    -- Create indexes for performance
    CREATE INDEX IF NOT EXISTS idx_strategies_active ON ${tableName}(active);
    CREATE INDEX IF NOT EXISTS idx_strategies_darkforest_score ON ${tableName}(darkforest_score DESC);
    CREATE INDEX IF NOT EXISTS idx_strategies_sharpe ON ${tableName}(sharpe DESC);
    CREATE INDEX IF NOT EXISTS idx_strategies_bar_type ON ${tableName}(bar_type);
    CREATE INDEX IF NOT EXISTS idx_strategies_name ON ${tableName}(name);
    CREATE INDEX IF NOT EXISTS idx_strategies_toxicity ON ${tableName}(toxicity_score);
    CREATE INDEX IF NOT EXISTS idx_strategies_predator_score ON ${tableName}(predator_score);
    CREATE INDEX IF NOT EXISTS idx_strategies_trades_per_year ON ${tableName}(trades_per_year);
    CREATE INDEX IF NOT EXISTS idx_strategies_created_at ON ${tableName}(created_at DESC);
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
 * Drop strategies table (for rollback)
 */
const dropStrategiesTable = async (pool) => {
  const tableName = 'strategies';
  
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
    console.log('🚀 Starting Phase 1.2.1: Strategies Table Migration...');
    
    // Setup EST timezone first (per MIDAS standards)
    await pool.query("SET timezone TO 'America/New_York';");
    
    // Create strategies table
    await createStrategiesTable(pool);
    
    console.log('✅ Phase 1.2.1 migration completed successfully');
    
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
    await knex.schema.createTable('strategies', (table) => {
      table.increments('id').primary();
      table.string('name', 255).unique().notNullable();
      table.string('strategy_file', 255).notNullable();
      table.string('bar_type', 10).notNullable();
      table.jsonb('parameters').notNullable();
      
      // Performance metrics
      table.decimal('sharpe', 10, 4);
      table.decimal('max_drawdown', 10, 4);
      table.decimal('half_life_months', 10, 2);
      table.decimal('darkforest_score', 10, 2);
      table.decimal('toxicity_score', 10, 4);
      table.decimal('predator_score', 10, 4);
      table.integer('total_trades');
      table.decimal('trades_per_year', 10, 2);
      table.decimal('win_rate', 5, 4);
      table.decimal('profit_factor', 10, 4);
      
      // Validation metrics
      table.decimal('oos_is_ratio', 10, 2);
      table.decimal('slippage_sharpe_degradation', 10, 4);
      
      // Regime-filtered half-life (optional)
      table.decimal('regime_half_life_low_vix', 10, 2);
      table.decimal('regime_half_life_high_vix', 10, 2);
      table.decimal('regime_half_life_trending', 10, 2);
      table.decimal('regime_half_life_mean_reverting', 10, 2);
      
      // Spoofing test (optional)
      table.boolean('spoofing_test_passed').defaultTo(false);
      table.decimal('spoofing_sharpe_degradation', 10, 4);
      
      // Strategy DNA fingerprint (optional)
      table.string('dna_fingerprint', 255);
      
      // Status
      table.boolean('active').defaultTo(false);
      table.timestamp('created_at').defaultTo(knex.fn.now());
      table.timestamp('updated_at').defaultTo(knex.fn.now());
    });
    
    // Indexes
    await knex.schema.raw(`
      CREATE INDEX IF NOT EXISTS idx_strategies_active ON strategies(active);
      CREATE INDEX IF NOT EXISTS idx_strategies_darkforest_score ON strategies(darkforest_score DESC);
      CREATE INDEX IF NOT EXISTS idx_strategies_sharpe ON strategies(sharpe DESC);
    `);
  } else {
    // Fallback to direct pool query
    await createStrategiesTable(pool);
  }
};

exports.down = async function(knex) {
  // If using Knex, convert to Knex format
  if (knex && typeof knex.schema !== 'undefined') {
    await knex.schema.dropTable('strategies');
  } else {
    // Fallback to direct pool query
    await dropStrategiesTable(pool);
  }
};

module.exports = {
  createStrategiesTable,
  dropStrategiesTable,
  main
};

