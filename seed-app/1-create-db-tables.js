// Load environment variables first (before requiring dbConfig)
// Use explicit path to ensure .env is loaded from project root
const path = require('path');
const fs = require('fs');
const dotenvPath = path.join(__dirname, '..', '.env');

// Check if .env file exists
if (!fs.existsSync(dotenvPath)) {
  console.error(`❌ ERROR: .env file not found at: ${dotenvPath}`);
  console.error('💡 Make sure the .env file exists in the project root directory');
  process.exit(1);
}

// Load environment variables
const dotenvResult = require('dotenv').config({ path: dotenvPath });

if (dotenvResult.error) {
  console.error('❌ ERROR loading .env file:', dotenvResult.error);
  process.exit(1);
}

// Determine environment (same logic as dbConfig)
const os = require('os');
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

const pool = require('../config/dbConfig');

// Function to setup EST timezone
const setupESTTimezone = async (pool) => {
  try {
    console.log('🕐 Setting up EST timezone...');
    
    // Set timezone for the current session (this always works)
    await pool.query("SET timezone TO 'America/New_York';");
    
    // Verify session timezone is set correctly
    const timezoneResult = await pool.query("SHOW timezone;");
    console.log(`✅ Session timezone set to: ${timezoneResult.rows[0].timezone}`);
    
    // Try to set timezone for the database (persistent) - requires owner privileges
    // This is optional and will fail if user is not database owner, which is fine
    try {
      const dbName = environment === 'production' 
        ? (process.env.DB_NAME_AWS || 'midas_app_db')
        : (process.env.DB_NAME_LOCAL || 'midas_app_db');
      await pool.query("ALTER DATABASE " + dbName + " SET timezone TO 'America/New_York';");
      console.log(`✅ Database timezone set to: America/New_York (persistent)`);
    } catch (alterError) {
      // This is expected if user is not database owner - session timezone is sufficient
      if (alterError.code === '42501') {
        console.log('ℹ️  Note: Cannot set persistent database timezone (requires owner privileges). Session timezone is set correctly.');
      } else {
        throw alterError; // Re-throw if it's a different error
      }
    }
    
  } catch (error) {
    console.error('❌ Error setting up EST timezone:', error.message);
    // Don't exit, just log the error - session timezone might still work
  }
};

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

// Users table
const createUsersTable = async (pool) => {
  const tableName = 'midas_users';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE midas_users (
      id UUID PRIMARY KEY,
      inductee VARCHAR(255) UNIQUE NOT NULL,
      secret_key VARCHAR(255) NOT NULL,
      admin BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`Created table ${tableName}`);
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

// 20 min Massive stock history table
const create20minMassiveStockHistoryTable = async (pool) => {
  const tableName = 'min20_massive_stock_history';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id UUID PRIMARY KEY,
      stock_id VARCHAR(50) NOT NULL,
      trade_date DATE NOT NULL,
      price_bucket NUMERIC(10, 2) NOT NULL,
      volume INTEGER NOT NULL,
      ticker VARCHAR(10),
      vw NUMERIC(10, 4),
      open NUMERIC(10, 4),
      close NUMERIC(10, 4),
      high NUMERIC(10, 4),
      low NUMERIC(10, 4),
      num_trades INTEGER,
      timestamp BIGINT,
      formatted_timestamp VARCHAR(25),
      trading_hours VARCHAR(20),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`Created table ${tableName}`);
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

// daily Massive stock history table
const createDailyMassiveStockHistoryTable = async (pool) => {
  const tableName = 'daily_massive_stock_history';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id UUID PRIMARY KEY,
      stock_id UUID,
      trade_date DATE NOT NULL,
      price_bucket NUMERIC(10, 2) NOT NULL,
      volume INTEGER NOT NULL,
      ticker VARCHAR(10),
      vw NUMERIC(10, 4),
      open NUMERIC(10, 4),
      close NUMERIC(10, 4),
      high NUMERIC(10, 4),
      low NUMERIC(10, 4),
      num_trades INTEGER,
      timestamp BIGINT,
      formatted_timestamp VARCHAR(25),
      trading_hours VARCHAR(20),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`Created table ${tableName}`);
    
    // Phase 3.1: Create indexes for performance optimization
    try {
      // Index on trade_date for MAX(trade_date) queries
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_daily_massive_trade_date 
        ON ${tableName}(trade_date)
      `);
      console.log(`Created index: idx_daily_massive_trade_date`);
      
      // Index on stock_id for JOIN and EXISTS queries
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_daily_massive_stock_id 
        ON ${tableName}(stock_id)
      `);
      console.log(`Created index: idx_daily_massive_stock_id`);
      
      // Composite index for stock_id + trade_date lookups
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_daily_massive_stock_date 
        ON ${tableName}(stock_id, trade_date)
      `);
      console.log(`Created index: idx_daily_massive_stock_date`);
    } catch (indexError) {
      console.error(`Error creating indexes for ${tableName}:`, indexError);
    }
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

// Phase 0: Multi-Timeframe Data Ingestion - Create tables for 1m, 5m, 15m, 1h bars
// 5-minute bars table (HIGHEST PRIORITY)
const createMin5MassiveStockHistoryTable = async (pool) => {
  const tableName = 'min5_massive_stock_history';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      stock_id UUID NOT NULL,
      trade_date TIMESTAMP WITH TIME ZONE NOT NULL,
      price_bucket NUMERIC(10, 4) NOT NULL,
      volume BIGINT NOT NULL,
      ticker VARCHAR(10),
      vw NUMERIC(10, 4),
      open NUMERIC(10, 4),
      close NUMERIC(10, 4),
      high NUMERIC(10, 4),
      low NUMERIC(10, 4),
      num_trades INTEGER,
      timestamp BIGINT,
      formatted_timestamp VARCHAR(25),
      trading_hours VARCHAR(20),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    
    // Create indexes for performance
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_min5_stock_id ON ${tableName}(stock_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_min5_trade_date ON ${tableName}(trade_date)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_min5_timestamp ON ${tableName}(timestamp)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_min5_stock_date ON ${tableName}(stock_id, trade_date)`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
  }
};

// 15-minute bars table (HIGH PRIORITY)
const createMin15MassiveStockHistoryTable = async (pool) => {
  const tableName = 'min15_massive_stock_history';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      stock_id UUID NOT NULL,
      trade_date TIMESTAMP WITH TIME ZONE NOT NULL,
      price_bucket NUMERIC(10, 4) NOT NULL,
      volume BIGINT NOT NULL,
      ticker VARCHAR(10),
      vw NUMERIC(10, 4),
      open NUMERIC(10, 4),
      close NUMERIC(10, 4),
      high NUMERIC(10, 4),
      low NUMERIC(10, 4),
      num_trades INTEGER,
      timestamp BIGINT,
      formatted_timestamp VARCHAR(25),
      trading_hours VARCHAR(20),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    
    // Create indexes for performance
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_min15_stock_id ON ${tableName}(stock_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_min15_trade_date ON ${tableName}(trade_date)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_min15_timestamp ON ${tableName}(timestamp)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_min15_stock_date ON ${tableName}(stock_id, trade_date)`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
  }
};

// 1-hour bars table
const createHour1MassiveStockHistoryTable = async (pool) => {
  const tableName = 'hour1_massive_stock_history';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      stock_id UUID NOT NULL,
      trade_date TIMESTAMP WITH TIME ZONE NOT NULL,
      price_bucket NUMERIC(10, 4) NOT NULL,
      volume BIGINT NOT NULL,
      ticker VARCHAR(10),
      vw NUMERIC(10, 4),
      open NUMERIC(10, 4),
      close NUMERIC(10, 4),
      high NUMERIC(10, 4),
      low NUMERIC(10, 4),
      num_trades INTEGER,
      timestamp BIGINT,
      formatted_timestamp VARCHAR(25),
      trading_hours VARCHAR(20),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    
    // Create indexes for performance
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_hour1_stock_id ON ${tableName}(stock_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_hour1_trade_date ON ${tableName}(trade_date)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_hour1_timestamp ON ${tableName}(timestamp)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_hour1_stock_date ON ${tableName}(stock_id, trade_date)`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
  }
};

// 1-minute bars table (Lower priority - high volume)
const createMin1MassiveStockHistoryTable = async (pool) => {
  const tableName = 'min1_massive_stock_history';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      stock_id UUID NOT NULL,
      trade_date TIMESTAMP WITH TIME ZONE NOT NULL,
      price_bucket NUMERIC(10, 4) NOT NULL,
      volume BIGINT NOT NULL,
      ticker VARCHAR(10),
      vw NUMERIC(10, 4),
      open NUMERIC(10, 4),
      close NUMERIC(10, 4),
      high NUMERIC(10, 4),
      low NUMERIC(10, 4),
      num_trades INTEGER,
      timestamp BIGINT,
      formatted_timestamp VARCHAR(25),
      trading_hours VARCHAR(20),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    
    // Create indexes for performance
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_min1_stock_id ON ${tableName}(stock_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_min1_trade_date ON ${tableName}(trade_date)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_min1_timestamp ON ${tableName}(timestamp)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_min1_stock_date ON ${tableName}(stock_id, trade_date)`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
  }
};

// Phase 0: Create min5_massive_future_history table for Run Engine futures support
const createMin5MassiveFutureHistoryTable = async (pool) => {
  const tableName = 'min5_massive_future_history';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      future_id UUID NOT NULL,
      trade_date TIMESTAMP WITH TIME ZONE NOT NULL,
      price_bucket NUMERIC(10, 4) NOT NULL,
      volume BIGINT NOT NULL,
      ticker VARCHAR(10),
      vw NUMERIC(10, 4),
      open NUMERIC(10, 4),
      close NUMERIC(10, 4),
      high NUMERIC(10, 4),
      low NUMERIC(10, 4),
      num_trades INTEGER,
      timestamp BIGINT,
      formatted_timestamp VARCHAR(25),
      trading_hours VARCHAR(20),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    
    // Create indexes for performance
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_min5_future_id ON ${tableName}(future_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_min5_future_trade_date ON ${tableName}(trade_date)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_min5_future_timestamp ON ${tableName}(timestamp)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_min5_future_future_date ON ${tableName}(future_id, trade_date)`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
  }
};

// Phase 0: Create US Index Futures table
const createUsIndexFuturesTable = async (pool) => {
  const tableName = 'us_index_futures';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      ticker VARCHAR(10) NOT NULL UNIQUE,
      name VARCHAR(255),
      symbol VARCHAR(10) NOT NULL, -- e.g., ES, NQ, YM, RTY
      contract_type VARCHAR(50), -- e.g., E-mini S&P 500, E-mini Nasdaq-100
      exchange VARCHAR(50), -- e.g., CME
      active BOOLEAN DEFAULT true,
      polygon_ticker VARCHAR(20), -- Polygon.io continuous contract ticker (e.g., ES1:COM, NQ1:COM)
      currency_name VARCHAR(50) DEFAULT 'USD',
      last_updated_utc TIMESTAMP,
      -- Processing flags (same pattern as stock_data)
      backfill_processed BOOLEAN DEFAULT false,
      daily_processed BOOLEAN DEFAULT false,
      min20_processed BOOLEAN DEFAULT false,
      min1_processed BOOLEAN DEFAULT false,
      min5_processed BOOLEAN DEFAULT false,
      min15_processed BOOLEAN DEFAULT false,
      hour1_processed BOOLEAN DEFAULT false,
      option_ohlc_processed BOOLEAN DEFAULT false,
      -- Date tracking
      daily_last_date DATE,
      min20_last_date DATE,
      min1_last_date TIMESTAMP WITH TIME ZONE,
      min5_last_date TIMESTAMP WITH TIME ZONE,
      min15_last_date TIMESTAMP WITH TIME ZONE,
      hour1_last_date TIMESTAMP WITH TIME ZONE,
      -- Priority flag (similar to top_50 for stocks)
      high_priority BOOLEAN DEFAULT true, -- All futures are high priority by default
      exclude BOOLEAN DEFAULT false,
      favorite BOOLEAN DEFAULT false,
      create_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    
    // Create indexes
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_us_index_futures_ticker ON ${tableName}(ticker)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_us_index_futures_symbol ON ${tableName}(symbol)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_us_index_futures_high_priority ON ${tableName}(high_priority) WHERE high_priority = true`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
  }
};

// Phase 0: Create Futures table
const createFuturesTable = async (pool) => {
  const tableName = 'futures';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      ticker VARCHAR(10) NOT NULL UNIQUE,
      name VARCHAR(255),
      symbol VARCHAR(10) NOT NULL, -- e.g., ES, NQ, RTY
      contract_type VARCHAR(50), -- e.g., E-mini S&P 500, E-mini Nasdaq-100
      exchange VARCHAR(50), -- e.g., CME
      active BOOLEAN DEFAULT true,
      polygon_ticker VARCHAR(20), -- Polygon.io continuous contract ticker (e.g., CL1:COM, GC1:COM)
      currency_name VARCHAR(50) DEFAULT 'USD',
      last_updated_utc TIMESTAMP,
      -- Processing flags (same pattern as stock_data)
      backfill_processed BOOLEAN DEFAULT false,
      daily_processed BOOLEAN DEFAULT false,
      min20_processed BOOLEAN DEFAULT false,
      min1_processed BOOLEAN DEFAULT false,
      min5_processed BOOLEAN DEFAULT false,
      min15_processed BOOLEAN DEFAULT false,
      hour1_processed BOOLEAN DEFAULT false,
      option_ohlc_processed BOOLEAN DEFAULT false,
      -- Date tracking
      daily_last_date DATE,
      min20_last_date DATE,
      min1_last_date TIMESTAMP WITH TIME ZONE,
      min5_last_date TIMESTAMP WITH TIME ZONE,
      min15_last_date TIMESTAMP WITH TIME ZONE,
      hour1_last_date TIMESTAMP WITH TIME ZONE,
      -- Priority flag
      high_priority BOOLEAN DEFAULT true, -- All futures are high priority by default
      exclude BOOLEAN DEFAULT false,
      favorite BOOLEAN DEFAULT false,
      create_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    
    // Create indexes
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_futures_ticker ON ${tableName}(ticker)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_futures_symbol ON ${tableName}(symbol)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_futures_high_priority ON ${tableName}(high_priority) WHERE high_priority = true`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
  }
};

// Phase 2.3: Create Symbol Processing State table (for Alpha Miner data ingestion resume support)
const createSymbolProcessingStateTable = async (pool) => {
  const tableName = 'symbol_processing_state';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      symbol VARCHAR(20) NOT NULL,
      timeframe VARCHAR(20) NOT NULL,
      last_successful_timestamp TIMESTAMPTZ NOT NULL,
      last_updated TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(symbol, timeframe)
    );
  `;
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    
    // Create index for fast lookups
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_symbol_processing_state_lookup ON ${tableName}(symbol, timeframe)`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
  }
};

// Phase 0: Create Major ETFs table
const createMajorEtfsTable = async (pool) => {
  const tableName = 'major_etfs';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      ticker VARCHAR(10) NOT NULL UNIQUE,
      name VARCHAR(255),
      symbol VARCHAR(10) NOT NULL, -- e.g., SPY, QQQ, IWM
      etf_type VARCHAR(50), -- e.g., S&P 500 ETF, Nasdaq-100 ETF
      exchange VARCHAR(50), -- e.g., NYSE, NASDAQ
      active BOOLEAN DEFAULT true,
      currency_name VARCHAR(50) DEFAULT 'USD',
      last_updated_utc TIMESTAMP,
      -- Processing flags (same pattern as stock_data)
      backfill_processed BOOLEAN DEFAULT false,
      daily_processed BOOLEAN DEFAULT false,
      min20_processed BOOLEAN DEFAULT false,
      min1_processed BOOLEAN DEFAULT false,
      min5_processed BOOLEAN DEFAULT false,
      min15_processed BOOLEAN DEFAULT false,
      hour1_processed BOOLEAN DEFAULT false,
      option_ohlc_processed BOOLEAN DEFAULT false,
      -- Date tracking
      daily_last_date DATE,
      min20_last_date DATE,
      min1_last_date TIMESTAMP WITH TIME ZONE,
      min5_last_date TIMESTAMP WITH TIME ZONE,
      min15_last_date TIMESTAMP WITH TIME ZONE,
      hour1_last_date TIMESTAMP WITH TIME ZONE,
      -- Priority flag (similar to top_50 for stocks)
      high_priority BOOLEAN DEFAULT true, -- All major ETFs are high priority by default
      exclude BOOLEAN DEFAULT false,
      favorite BOOLEAN DEFAULT false,
      create_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    
    // Create indexes
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_major_etfs_ticker ON ${tableName}(ticker)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_major_etfs_symbol ON ${tableName}(symbol)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_major_etfs_high_priority ON ${tableName}(high_priority) WHERE high_priority = true`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
  }
};

// Phase 0: Create history tables for US Index Futures (same structure as stock history tables)
const createUsIndexFuturesHistoryTables = async (pool) => {
  const timeframes = [
    { name: 'min1', priority: 4 },
    { name: 'min5', priority: 1 },
    { name: 'min15', priority: 2 },
    { name: 'hour1', priority: 3 },
    { name: 'min20', priority: 0 }, // Existing
    { name: 'daily', priority: 0 }  // Existing
  ];

  for (const timeframe of timeframes) {
    const tableName = `${timeframe.name}_us_index_futures_history`;
    
    if (await tableExists(pool, tableName)) {
      console.log(`Table ${tableName} already exists, skipping creation.`);
      continue;
    }

    // Use TIMESTAMP WITH TIME ZONE for intraday, DATE for daily
    const dateType = timeframe.name === 'daily' ? 'DATE' : 'TIMESTAMP WITH TIME ZONE';
    
    const query = `
      CREATE TABLE ${tableName} (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        future_id UUID NOT NULL,
        trade_date ${dateType} NOT NULL,
        price_bucket NUMERIC(10, 4) NOT NULL,
        volume BIGINT NOT NULL,
        ticker VARCHAR(10),
        vw NUMERIC(10, 4),
        open NUMERIC(10, 4),
        close NUMERIC(10, 4),
        high NUMERIC(10, 4),
        low NUMERIC(10, 4),
        num_trades INTEGER,
        timestamp BIGINT,
        formatted_timestamp VARCHAR(25),
        trading_hours VARCHAR(20),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `;
    
    try {
      await pool.query(query);
      console.log(`✅ Created table ${tableName}`);
      
      // Create indexes
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_${timeframe.name}_futures_future_id ON ${tableName}(future_id)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_${timeframe.name}_futures_trade_date ON ${tableName}(trade_date)`);
      if (timeframe.name !== 'daily') {
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_${timeframe.name}_futures_timestamp ON ${tableName}(timestamp)`);
      }
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_${timeframe.name}_futures_future_date ON ${tableName}(future_id, trade_date)`);
      console.log(`✅ Created indexes for ${tableName}`);
    } catch (error) {
      console.error(`❌ Error creating table ${tableName}:`, error);
    }
  }
};

// Phase 0: Create history tables for Futures (same structure as stock history tables)
const createFuturesHistoryTables = async (pool) => {
  const timeframes = [
    { name: 'min1', priority: 4 },
    { name: 'min5', priority: 1 },
    { name: 'min15', priority: 2 },
    { name: 'hour1', priority: 3 },
    { name: 'min20', priority: 0 }, // Existing
    { name: 'daily', priority: 0 }  // Existing
  ];

  for (const timeframe of timeframes) {
    const tableName = `${timeframe.name}_futures_history`;
    
    if (await tableExists(pool, tableName)) {
      console.log(`Table ${tableName} already exists, skipping creation.`);
      continue;
    }

    // Use TIMESTAMP WITH TIME ZONE for intraday, DATE for daily
    const dateType = timeframe.name === 'daily' ? 'DATE' : 'TIMESTAMP WITH TIME ZONE';
    
    const query = `
      CREATE TABLE ${tableName} (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        future_id UUID NOT NULL,
        trade_date ${dateType} NOT NULL,
        price_bucket NUMERIC(10, 4) NOT NULL,
        volume BIGINT NOT NULL,
        ticker VARCHAR(10),
        vw NUMERIC(10, 4),
        open NUMERIC(10, 4),
        close NUMERIC(10, 4),
        high NUMERIC(10, 4),
        low NUMERIC(10, 4),
        num_trades INTEGER,
        timestamp BIGINT,
        formatted_timestamp VARCHAR(25),
        trading_hours VARCHAR(20),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `;
    
    try {
      await pool.query(query);
      console.log(`✅ Created table ${tableName}`);
      
      // Create indexes
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_${timeframe.name}_futures_future_id ON ${tableName}(future_id)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_${timeframe.name}_futures_trade_date ON ${tableName}(trade_date)`);
      if (timeframe.name !== 'daily') {
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_${timeframe.name}_futures_timestamp ON ${tableName}(timestamp)`);
      }
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_${timeframe.name}_futures_future_date ON ${tableName}(future_id, trade_date)`);
      console.log(`✅ Created indexes for ${tableName}`);
    } catch (error) {
      console.error(`❌ Error creating table ${tableName}:`, error);
    }
  }
};

// Phase 0: Create history tables for Major ETFs (same structure as stock history tables)
const createMajorEtfsHistoryTables = async (pool) => {
  const timeframes = [
    { name: 'min1', priority: 4 },
    { name: 'min5', priority: 1 },
    { name: 'min15', priority: 2 },
    { name: 'hour1', priority: 3 },
    { name: 'min20', priority: 0 }, // Existing
    { name: 'daily', priority: 0 }  // Existing
  ];

  for (const timeframe of timeframes) {
    const tableName = `${timeframe.name}_major_etfs_history`;
    
    if (await tableExists(pool, tableName)) {
      console.log(`Table ${tableName} already exists, skipping creation.`);
      continue;
    }

    // Use TIMESTAMP WITH TIME ZONE for intraday, DATE for daily
    const dateType = timeframe.name === 'daily' ? 'DATE' : 'TIMESTAMP WITH TIME ZONE';
    
    const query = `
      CREATE TABLE ${tableName} (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        etf_id UUID NOT NULL,
        trade_date ${dateType} NOT NULL,
        price_bucket NUMERIC(10, 4) NOT NULL,
        volume BIGINT NOT NULL,
        ticker VARCHAR(10),
        vw NUMERIC(10, 4),
        open NUMERIC(10, 4),
        close NUMERIC(10, 4),
        high NUMERIC(10, 4),
        low NUMERIC(10, 4),
        num_trades INTEGER,
        timestamp BIGINT,
        formatted_timestamp VARCHAR(25),
        trading_hours VARCHAR(20),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `;
    
    try {
      await pool.query(query);
      console.log(`✅ Created table ${tableName}`);
      
      // Create indexes
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_${timeframe.name}_etfs_etf_id ON ${tableName}(etf_id)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_${timeframe.name}_etfs_trade_date ON ${tableName}(trade_date)`);
      if (timeframe.name !== 'daily') {
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_${timeframe.name}_etfs_timestamp ON ${tableName}(timestamp)`);
      }
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_${timeframe.name}_etfs_etf_date ON ${tableName}(etf_id, trade_date)`);
      console.log(`✅ Created indexes for ${tableName}`);
    } catch (error) {
      console.error(`❌ Error creating table ${tableName}:`, error);
    }
  }
};

// Phase 2: Create risk_engine_decisions table
const createRiskEngineDecisionsTable = async (pool) => {
  const tableName = 'risk_engine_decisions';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      signal_id VARCHAR(255),
      strategy_id INTEGER,
      symbol VARCHAR(50),
      direction VARCHAR(10),
      requested_quantity INTEGER,
      adjusted_quantity INTEGER,
      decision VARCHAR(20),
      reason TEXT,
      max_risk_per_trade DECIMAL(10,2),
      portfolio_heat DECIMAL(10,4),
      daily_pnl DECIMAL(10,2),
      daily_loss_limit DECIMAL(10,2),
      atr_value DECIMAL(10,4),
      account_equity DECIMAL(10,2),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    
    // Create indexes
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_risk_engine_decisions_signal_id ON ${tableName}(signal_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_risk_engine_decisions_strategy_id ON ${tableName}(strategy_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_risk_engine_decisions_created_at ON ${tableName}(created_at)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_risk_engine_decisions_symbol ON ${tableName}(symbol)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_risk_engine_decisions_decision ON ${tableName}(decision)`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
  }
};

// Phase 2: Create emergency_flatten_logs table
const createEmergencyFlattenLogsTable = async (pool) => {
  const tableName = 'emergency_flatten_logs';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      trigger_reason VARCHAR(255),
      positions_flattened INTEGER,
      total_pnl DECIMAL(10,2),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    
    // Create indexes
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_emergency_flatten_logs_created_at ON ${tableName}(created_at)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_emergency_flatten_logs_trigger_reason ON ${tableName}(trigger_reason)`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
  }
};

// Phase 3: Create ibkr_orders table
const createIbkrOrdersTable = async (pool) => {
  const tableName = 'ibkr_orders';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      order_id VARCHAR(255) UNIQUE NOT NULL,
      strategy_id INTEGER,
      run_id INTEGER,
      signal_id VARCHAR(255),
      symbol VARCHAR(50),
      direction VARCHAR(10),
      quantity INTEGER,
      entry_price DECIMAL(10,4),
      stop_price DECIMAL(10,4),
      target_price DECIMAL(10,4),
      order_type VARCHAR(50),
      status VARCHAR(50),
      filled_quantity INTEGER DEFAULT 0,
      filled_price DECIMAL(10,4),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    
    // Create indexes
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_ibkr_orders_order_id ON ${tableName}(order_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_ibkr_orders_strategy_id ON ${tableName}(strategy_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_ibkr_orders_status ON ${tableName}(status)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_ibkr_orders_symbol ON ${tableName}(symbol)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_ibkr_orders_signal_id ON ${tableName}(signal_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_ibkr_orders_created_at ON ${tableName}(created_at)`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
  }
};

// Phase 3: Create ibkr_positions table
const createIbkrPositionsTable = async (pool) => {
  const tableName = 'ibkr_positions';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      symbol VARCHAR(50) UNIQUE NOT NULL,
      quantity INTEGER,
      average_price DECIMAL(10,4),
      current_price DECIMAL(10,4),
      market_value DECIMAL(10,2),
      unrealized_pnl DECIMAL(10,2),
      realized_pnl DECIMAL(10,2),
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    
    // Create indexes
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_ibkr_positions_symbol ON ${tableName}(symbol)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_ibkr_positions_updated_at ON ${tableName}(updated_at)`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
  }
};

// Phase 0: Update stock_data table with processing flags and top_50 field
const updateStockDataTableForMultiTimeframe = async (pool) => {
  const tableName = 'stock_data';
  
  // Check if stock_data table exists
  if (!(await tableExists(pool, tableName))) {
    console.log(`⚠️  Table ${tableName} does not exist, skipping Phase 0 updates.`);
    return;
  }

  try {
    console.log(`\n📊 Phase 0: Updating ${tableName} table with multi-timeframe processing flags...`);
    
    // Add processing flags and date tracking columns
    await pool.query(`
      ALTER TABLE ${tableName} 
      ADD COLUMN IF NOT EXISTS min1_processed BOOLEAN DEFAULT false,
      ADD COLUMN IF NOT EXISTS min5_processed BOOLEAN DEFAULT false,
      ADD COLUMN IF NOT EXISTS min15_processed BOOLEAN DEFAULT false,
      ADD COLUMN IF NOT EXISTS hour1_processed BOOLEAN DEFAULT false,
      ADD COLUMN IF NOT EXISTS min1_last_date TIMESTAMP WITH TIME ZONE,
      ADD COLUMN IF NOT EXISTS min5_last_date TIMESTAMP WITH TIME ZONE,
      ADD COLUMN IF NOT EXISTS min15_last_date TIMESTAMP WITH TIME ZONE,
      ADD COLUMN IF NOT EXISTS hour1_last_date TIMESTAMP WITH TIME ZONE,
      ADD COLUMN IF NOT EXISTS top_50 BOOLEAN DEFAULT false;
    `);
    console.log(`✅ Added processing flags and date tracking columns to ${tableName}`);
    
    // Add index for top_50 field for fast filtering
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_stock_data_top_50 
      ON ${tableName}(top_50) 
      WHERE top_50 = true;
    `);
    console.log(`✅ Created index idx_stock_data_top_50 on ${tableName}`);
    
  } catch (error) {
    console.error(`❌ Error updating ${tableName} table:`, error);
  }
};

// Phase 3.1: Create indexes for daily_massive_stock_history table (if they don't exist)
// This should be run even if table already exists
const createDailyMassiveStockHistoryIndexes = async (pool) => {
  const tableName = 'daily_massive_stock_history';
  try {
    // Index on trade_date for MAX(trade_date) queries
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_daily_massive_trade_date 
      ON ${tableName}(trade_date)
    `);
    
    // Index on stock_id for JOIN and EXISTS queries
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_daily_massive_stock_id 
      ON ${tableName}(stock_id)
    `);
    
    // Composite index for stock_id + trade_date lookups
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_daily_massive_stock_date 
      ON ${tableName}(stock_id, trade_date)
    `);
    
    console.log('✅ Phase 3.1: Created/verified indexes for daily_massive_stock_history');
  } catch (error) {
    console.error('Error creating Phase 3.1 indexes for daily_massive_stock_history:', error.message);
  }
};

// Phase 3.1: Create indexes for stock_data table (if they don't exist)
// This should be run after stock_data table is created
const createStockDataIndexes = async (pool) => {
  try {
    // Check if stock_data table exists first
    const tableExists = await pool.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public'
        AND table_name = 'stock_data'
      );
    `);
    
    if (!tableExists.rows[0].exists) {
      console.log('ℹ️  stock_data table does not exist yet, skipping indexes');
      return;
    }
    
    // Partial index on stock_data for high_priority stocks
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_stock_data_high_priority 
      ON stock_data(high_priority) 
      WHERE high_priority = true
    `);
    
    console.log('✅ Phase 3.1: Created/verified indexes for stock_data');
  } catch (error) {
    console.error('Error creating Phase 3.1 indexes for stock_data:', error.message);
  }
};

const createDataValidationMassiveTable = async (pool) => {
  const tableName = 'data_validation_massive';
  const exists = await tableExists(pool, tableName);

  if (!exists) {
    const query = `
      CREATE TABLE ${tableName} (
        id UUID PRIMARY KEY,
        stock_id UUID NOT NULL,
        validation_date DATE NOT NULL DEFAULT CURRENT_DATE,
        start_ingestion_date DATE NOT NULL,
        end_ingestion_date DATE NOT NULL,
        expected_trading_days INTEGER NOT NULL DEFAULT 0,
        days_with_data INTEGER NOT NULL DEFAULT 0,
        percentage NUMERIC(5, 2) NOT NULL DEFAULT 0,
        gap_days_count INTEGER NOT NULL DEFAULT 0,
        duplicate_rows BOOLEAN NOT NULL DEFAULT FALSE,
        duplicate_count INTEGER NOT NULL DEFAULT 0,
        recency_lag_days INTEGER NOT NULL DEFAULT 0,
        anomaly_count INTEGER NOT NULL DEFAULT 0,
        total_volume BIGINT NOT NULL DEFAULT 0,
        error_code VARCHAR(64),
        notes TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT fk_data_validation_massive_stock
          FOREIGN KEY (stock_id) REFERENCES stock_data(id),
        CONSTRAINT uq_data_validation_massive_stock UNIQUE (stock_id)
      );
    `;

    try {
      await pool.query(query);
      console.log(`Created table ${tableName}`);
    } catch (error) {
      console.error(`Error creating table ${tableName}:`, error.message);
      // Don't try to create indexes if table creation failed
      return;
    }
  } else {
    console.log(`Table ${tableName} already exists, ensuring indexes...`);
  }

  // Only create indexes if table exists
  const tableStillExists = await tableExists(pool, tableName);
  if (!tableStillExists) {
    console.error(`Cannot create indexes: table ${tableName} does not exist`);
    return;
  }

  try {
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_data_validation_massive_error_code
      ON ${tableName}(error_code)
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_data_validation_massive_validation_date
      ON ${tableName}(validation_date)
    `);
    console.log(`✅ Created/verified indexes for ${tableName}`);
  } catch (indexError) {
    console.error(`Error creating indexes for ${tableName}:`, indexError.message);
  }
};

const createMarketCalendarTable = async (pool) => {
  const tableName = 'market_calendar';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      trade_date DATE PRIMARY KEY,
      market VARCHAR(32) NOT NULL,
      is_open BOOLEAN NOT NULL,
      opens_at TIME,
      closes_at TIME,
      is_early_close BOOLEAN DEFAULT false,
      source VARCHAR(32),
      fetched_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;

  try {
    await pool.query(query);
    console.log(`Created table ${tableName}`);
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

// volume_price_buckets table
const createVolumePriceBucketsTable = async (pool) => {
  const tableName = 'stock_price_buckets';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id UUID PRIMARY KEY,
      stock_id UUID NOT NULL,
      bucket_number INTEGER NOT NULL,
      bucket_start NUMERIC NOT NULL,
      bucket_end NUMERIC NOT NULL,
      total_volume NUMERIC NOT NULL,
      vwap NUMERIC,
      calculated_price NUMERIC,
      bucket_date DATE NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`Created table ${tableName}`);
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

// Volume Levels
const createVolumeLevelsTable = async (pool) => {
  const tableName = 'volume_levels';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id UUID PRIMARY KEY,
      stock_id UUID NOT NULL,
      volume_price_bucket_id UUID NOT NULL,
      volume_level VARCHAR(20) NOT NULL, -- "Ignore", "Low Volume", "Moderate Volume", "High Volume"
      volume_quantity NUMERIC NOT NULL, -- Volume amount in the bucket
      price_range VARCHAR(50) NOT NULL, -- Format: "bucket_start - bucket_end"
      vwap NUMERIC, -- VWAP of the bucket
      volume_limits_id UUID NOT NULL, -- Foreign key to volume_limits table
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`Created table ${tableName}`);
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

// Volume Limits
const createVolumeLimitsTable = async (pool) => {
  const tableName = 'volume_limits';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id UUID PRIMARY KEY,
      stock_id UUID NOT NULL,
      ignore_limit NUMERIC NOT NULL,
      low_limit NUMERIC NOT NULL,
      moderate_limit NUMERIC NOT NULL,
      high_limit NUMERIC NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`Created table ${tableName}`);
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

const createStockQualityScoresTable = async (pool) => {
  const tableName = 'stock_quality_scores';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id UUID PRIMARY KEY,
      stock_id UUID NOT NULL,
      quality_score NUMERIC(5, 2) NOT NULL,
      date_created TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`Created table ${tableName}`);
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

// option_cycles table
const createOptionCycleDatesTable = async (pool) => {
  const tableName = 'option_cycle_dates';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
  CREATE TABLE option_cycle_dates (
    date_id CHAR(16) PRIMARY KEY,
    year INT NOT NULL,
    month INT NOT NULL,
    third_friday DATE NOT NULL,
    month_1_open DATE NOT NULL,
    month_2_open DATE NOT NULL,
    month_3_open DATE NOT NULL,
    month_4_open DATE NOT NULL,
    month_5_open DATE NOT NULL,
    month_6_open DATE NOT NULL,
    month_7_open DATE NOT NULL,
    month_8_open DATE NOT NULL,
    month_9_open DATE NOT NULL,
    month_10_open DATE NOT NULL,
    month_11_open DATE NOT NULL,
    month_12_open DATE NOT NULL,
    UNIQUE (year, month),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`;
  try {
    await pool.query(query);
    console.log(`Created table ${tableName}`);
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

// option_ohlc_data table
const createOptionOhlcDataTable = async (pool) => {
  const tableName = 'option_ohlc_data';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE option_ohlc_data (
      ohlc_id UUID PRIMARY KEY,
      stock_id UUID NOT NULL,
      date_recorded DATE NOT NULL,
      high_price NUMERIC(12, 4) NOT NULL,
      low_price NUMERIC(12, 4) NOT NULL,
      range_value NUMERIC(12, 4) GENERATED ALWAYS AS (high_price - low_price) STORED,
      avg_range_cycles_36 NUMERIC(12, 4),
      avg_range_cycles_24 NUMERIC(12, 4),
      avg_range_cycles_12 NUMERIC(12, 4),
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `;
  try {
    await pool.query(query);
    console.log(`Created table ${tableName}`);
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

// Job execution logs table - REMOVED (Bull/Redis cleanup)
const createJobExecutionsTable = async (pool) => {
  console.log('Job executions table creation skipped - Bull/Redis cleanup');
  return;
  const tableName = 'job_executions';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, checking for Bull/Redis compatibility...`);
    
    // Check if we need to update the table structure for Bull/Redis
    const checkColumns = `
      SELECT column_name 
      FROM information_schema.columns 
      WHERE table_name = 'job_executions' AND table_schema = 'public'
    `;
    const result = await pool.query(checkColumns);
    const existingColumns = result.rows.map(row => row.column_name);
    
    // If we don't have Bull/Redis structure, update the table
    if (!existingColumns.includes('queue_name') || !existingColumns.includes('job_id')) {
      console.log('⚠️ Updating job_executions table for Bull/Redis system...');
      await pool.query(`DROP TABLE IF EXISTS ${tableName} CASCADE`);
      console.log('🗑️ Dropped old job_executions table');
    } else {
      console.log('✅ Table already has Bull/Redis structure');
      return; // Table already has correct structure
    }
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      job_id VARCHAR(100) NOT NULL,
      queue_name VARCHAR(50) NOT NULL,
      job_name VARCHAR(100) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending', -- 'pending', 'running', 'completed', 'failed'
      
      -- Job data and context
      data JSONB,
      error_message TEXT,
      
      -- Timing information
      started_at TIMESTAMP,
      completed_at TIMESTAMP,
      duration_ms INTEGER,
      
      -- Retry information
      retry_count INTEGER DEFAULT 0,
      max_retries INTEGER DEFAULT 3,
      
      -- Additional tracking fields
      script_name VARCHAR(255), -- For backward compatibility
      schedule_id INTEGER REFERENCES script_schedules(id),
      process_id VARCHAR(100), -- For tracking the actual process
      
      -- Timestamps
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );

    -- Create indexes for performance
    CREATE INDEX IF NOT EXISTS idx_job_executions_job_id ON ${tableName}(job_id);
    CREATE INDEX IF NOT EXISTS idx_job_executions_queue_name ON ${tableName}(queue_name);
    CREATE INDEX IF NOT EXISTS idx_job_executions_status ON ${tableName}(status);
    CREATE INDEX IF NOT EXISTS idx_job_executions_started_at ON ${tableName}(started_at);
    CREATE INDEX IF NOT EXISTS idx_job_executions_completed_at ON ${tableName}(completed_at);
    CREATE INDEX IF NOT EXISTS idx_job_executions_script_name ON ${tableName}(script_name);
  `;
  
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName} with Bull/Redis structure`);
    
    // Create updated_at trigger
    const triggerQuery = `
      CREATE OR REPLACE FUNCTION update_job_executions_updated_at()
      RETURNS TRIGGER AS $$
      BEGIN
          NEW.updated_at = NOW();
          RETURN NEW;
      END;
      $$ language 'plpgsql';

      CREATE TRIGGER update_job_executions_updated_at
          BEFORE UPDATE ON ${tableName}
          FOR EACH ROW
          EXECUTE FUNCTION update_job_executions_updated_at();
    `;
    
    await pool.query(triggerQuery);
    console.log(`✅ Created updated_at trigger for ${tableName}`);
    
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

// Stock processing status tracking table
const createStockProcessingStatusTable = async (pool) => {
  const tableName = 'stock_processing_status';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      stock_symbol VARCHAR(10) NOT NULL,
      date DATE NOT NULL,
      data_ingestion_status VARCHAR(20) DEFAULT 'pending', -- 'pending', 'completed', 'failed', 'partial'
      quality_score_status VARCHAR(20) DEFAULT 'pending',
      strategy_execution_status VARCHAR(20) DEFAULT 'pending',
      data_quality_score INTEGER, -- 0-100, how complete/accurate the data is
      missing_data_points TEXT[], -- Array of what's missing
      error_messages TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(stock_symbol, date)
    );
  `;
  try {
    await pool.query(query);
    console.log(`Created table ${tableName}`);
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

// Job dependencies tracking table - REMOVED (Bull/Redis cleanup)
const createJobDependenciesTable = async (pool) => {
  console.log('Job dependencies table creation skipped - Bull/Redis cleanup');
  return;
  const tableName = 'job_dependencies';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      dependent_job_id VARCHAR(100) NOT NULL,
      prerequisite_job_id VARCHAR(100) NOT NULL,
      status VARCHAR(20) DEFAULT 'waiting', -- 'waiting', 'completed', 'failed'
      created_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(dependent_job_id, prerequisite_job_id)
    );
  `;
  try {
    await pool.query(query);
    console.log(`Created table ${tableName}`);
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

// Job processes tracking table - REMOVED (Bull/Redis cleanup)
const createJobProcessesTable = async (pool) => {
  console.log('Job processes table creation skipped - Bull/Redis cleanup');
  return;
  const tableName = 'job_processes';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      process_name VARCHAR(100) NOT NULL,
      script_name VARCHAR(100) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'stopped', -- 'running', 'paused', 'stopped'
      total_jobs INTEGER DEFAULT 0,
      completed_jobs INTEGER DEFAULT 0,
      failed_jobs INTEGER DEFAULT 0,
      running_jobs INTEGER DEFAULT 0,
      started_at TIMESTAMP,
      paused_at TIMESTAMP,
      completed_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(process_name, script_name)
    );
  `;
  try {
    await pool.query(query);
    console.log(`Created table ${tableName}`);
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

const createScriptSchedulesTable = async (pool) => {
  const tableName = 'script_schedules';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, checking for missing columns...`);
    
    // Check if last_error column exists, add it if missing
    try {
      const checkColumnQuery = `
        SELECT column_name 
        FROM information_schema.columns 
        WHERE table_name = 'script_schedules' 
        AND column_name = 'last_error'
      `;
      const columnResult = await pool.query(checkColumnQuery);
      
      if (columnResult.rows.length === 0) {
        console.log('Adding missing last_error column to script_schedules table...');
        await pool.query('ALTER TABLE script_schedules ADD COLUMN last_error TEXT');
        console.log('✅ Added last_error column to script_schedules table');
      }
    } catch (error) {
      console.error('Error checking/adding last_error column:', error);
    }
    
    // Check if next_scheduled column exists, add it if missing
    try {
      const checkNextScheduledQuery = `
        SELECT column_name 
        FROM information_schema.columns 
        WHERE table_name = 'script_schedules' 
        AND column_name = 'next_scheduled'
      `;
      const nextScheduledResult = await pool.query(checkNextScheduledQuery);
      
      if (nextScheduledResult.rows.length === 0) {
        console.log('Adding missing next_scheduled column to script_schedules table...');
        await pool.query('ALTER TABLE script_schedules ADD COLUMN next_scheduled TIMESTAMP');
        console.log('✅ Added next_scheduled column to script_schedules table');
      }
    } catch (error) {
      console.error('Error checking/adding next_scheduled column:', error);
    }
    
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      script_name VARCHAR(100) NOT NULL UNIQUE,
      is_active BOOLEAN DEFAULT true,
      repeat_pattern VARCHAR(100),
      frequency VARCHAR(20), -- hourly, daily, weekly, monthly, quarterly, yearly
      time_of_day TIME DEFAULT '17:30:00', -- Default to 5:30 PM EST
      days_of_week INTEGER[], -- [0,1,2,3,4,5,6] where 0=Sunday
      execution_mode VARCHAR(20) DEFAULT 'independent', -- independent, sequential
      next_run TIMESTAMP,
      next_scheduled TIMESTAMP,
      last_run TIMESTAMP,
      last_error TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `;
  try {
    await pool.query(query);
    console.log(`Created table ${tableName}`);
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

const createStockDataTable = async (pool) => {
  const tableName = 'stock_data';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
  CREATE TABLE ${tableName} (
    id UUID PRIMARY KEY,
    ticker VARCHAR(10) NOT NULL,
    name VARCHAR(255),
    market VARCHAR(50),
    locale VARCHAR(50),
    primary_exchange VARCHAR(50),
    type VARCHAR(50),
    active BOOLEAN,
    currency_name VARCHAR(50),
    central_index_key VARCHAR(50),
    composite_figi VARCHAR(50),
    share_class_figi VARCHAR(50),
    last_updated_utc TIMESTAMP,
    backfill_processed BOOLEAN DEFAULT false,
    daily_processed BOOLEAN DEFAULT false,
    min20_processed BOOLEAN DEFAULT false,
    option_ohlc_processed BOOLEAN DEFAULT false,
    daily_last_date DATE,
    min20_last_date DATE,
    sp_500_index BOOLEAN,
    dow_jones_index BOOLEAN,
    nasdaq_index BOOLEAN,
    russell_3000_index BOOLEAN,
    market_cap BIGINT,
    avg_volume BIGINT, 
    avg_price DECIMAL(20, 2),
    mar_cap_rank INTEGER CHECK (mar_cap_rank IS NULL OR mar_cap_rank >= 1), 
    volume_rank INTEGER CHECK (volume_rank IS NULL OR volume_rank >= 1), 
    price_rank INTEGER CHECK (price_rank IS NULL OR price_rank >= 1),
    high_priority BOOLEAN,
    exclude BOOLEAN DEFAULT false,
    favorite BOOLEAN DEFAULT false,
    create_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  );
  `;
  try {
    await pool.query(query);
    console.log(`Created table ${tableName}`);
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

const createStockPatterns = async (pool) => {
  const tableName = 'stock_patterns';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
  CREATE TABLE ${tableName} (
      pattern_id SERIAL PRIMARY KEY,
      stock_id UUID NOT NULL,
      pattern_type VARCHAR(50) NOT NULL,
      start_date DATE NOT NULL,  -- Format: YYYY-MM-DD
      end_date DATE NOT NULL,    -- Format: YYYY-MM-DD
      breakout_date DATE,        -- Format: YYYY-MM-DD (Optional)
      direction VARCHAR(10),
      pattern_strength NUMERIC(5, 2),
      volume_trend VARCHAR(50),
      confirmed BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_DATE, -- Format: YYYY-MM-DD
      updated_at TIMESTAMP DEFAULT CURRENT_DATE  -- Format: YYYY-MM-DD
  );
  `;
  try {
    await pool.query(query);
    console.log(`Created table ${tableName}`);
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

const createStockPriceLevelScoresTable = async (pool) => {
  const tableName = 'stock_price_level_scores';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
  CREATE TABLE ${tableName} (
    price_level_id UUID PRIMARY KEY,
    stock_id UUID NOT NULL,
    price_bucket_id UUID NOT NULL,
    price_peak NUMERIC(6, 2) DEFAULT 0 CHECK (price_peak BETWEEN 0 AND 100),
    price_trough NUMERIC(6, 2) DEFAULT 0 CHECK (price_trough BETWEEN 0 AND 100),
    volume_score NUMERIC(6, 2) DEFAULT 0 CHECK (volume_score BETWEEN 0 AND 100),
    volume_naked BOOLEAN,  -- Binary: True if naked, False if not
    shift_in_bias NUMERIC(6, 2) DEFAULT 0 CHECK (shift_in_bias BETWEEN 0 AND 100),
    moving_averages NUMERIC(6, 2) DEFAULT 0 CHECK (moving_averages BETWEEN 0 AND 100),
    relative_strength_index NUMERIC(6, 2) DEFAULT 0 CHECK (relative_strength_index BETWEEN 0 AND 100),
    candlestick_patterns NUMERIC(6, 2) DEFAULT 0 CHECK (candlestick_patterns BETWEEN 0 AND 100),
    gap_score NUMERIC(6, 2) DEFAULT 0 CHECK (gap_score BETWEEN 0 AND 100),
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_DATE
  );
  `;
  try {
    await pool.query(query);
    console.log(`Created table ${tableName}`);
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

// Queue health monitoring table - REMOVED (Bull/Redis cleanup)
const createQueueHealthTable = async (pool) => {
  console.log('Queue health table creation skipped - Bull/Redis cleanup');
  return;
  const tableName = 'queue_health';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      queue_name VARCHAR(50) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      waiting_count INTEGER DEFAULT 0,
      active_count INTEGER DEFAULT 0,
      completed_count INTEGER DEFAULT 0,
      failed_count INTEGER DEFAULT 0,
      processing_rate_per_minute NUMERIC(10, 2) DEFAULT 0,
      average_job_duration_ms INTEGER DEFAULT 0,
      memory_usage_mb NUMERIC(10, 2) DEFAULT 0,
      last_updated TIMESTAMP DEFAULT NOW(),
      created_at TIMESTAMP DEFAULT NOW()
    );

    -- Create indexes for performance
    CREATE INDEX IF NOT EXISTS idx_queue_health_queue_name ON ${tableName}(queue_name);
    CREATE INDEX IF NOT EXISTS idx_queue_health_status ON ${tableName}(status);
    CREATE INDEX IF NOT EXISTS idx_queue_health_last_updated ON ${tableName}(last_updated);
  `;
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName} for Bull/Redis queue monitoring`);
  } catch (error) {
    console.error(`Error creating table ${tableName}:`, error);
  }
};

// Main function to create all necessary tables
/**
 * Create script_categories table (Phase 2)
 */
const createScriptCategoriesTable = async (pool) => {
  const tableName = 'script_categories';
  if (await tableExists(pool, tableName)) {
    console.log(`✅ Table ${tableName} already exists`);
    
    // PHASE 1: Add scripts column if it doesn't exist (for complete database-only approach)
    try {
      const alterQuery = `
        ALTER TABLE ${tableName} 
        ADD COLUMN IF NOT EXISTS scripts JSONB DEFAULT '{}'::jsonb;
      `;
      await pool.query(alterQuery);
      console.log(`✅ Added scripts column to ${tableName} (if not already present)`);
    } catch (error) {
      console.error(`❌ Error adding scripts column to ${tableName}:`, error);
    }
    
    // PHASE 2: Add validation constraints if they don't exist
    try {
      // Check if constraints already exist before adding them
      const constraintCheckQuery = `
        SELECT constraint_name 
        FROM information_schema.table_constraints 
        WHERE table_name = '${tableName}' 
        AND constraint_type = 'CHECK'
        AND constraint_name IN ('chk_execution_time_required', 'chk_priority_range', 'chk_max_execution_time')
      `;
      
      const existingConstraints = await pool.query(constraintCheckQuery);
      const existingConstraintNames = existingConstraints.rows.map(row => row.constraint_name);
      
      const constraintsToAdd = [
        {
          name: 'chk_execution_time_required',
          sql: `ALTER TABLE ${tableName} ADD CONSTRAINT chk_execution_time_required 
                CHECK (NOT (is_enabled = true AND manual_only = false AND execution_time IS NULL));`
        },
        {
          name: 'chk_priority_range',
          sql: `ALTER TABLE ${tableName} ADD CONSTRAINT chk_priority_range 
                CHECK (priority >= 1 AND priority <= 10);`
        },
        {
          name: 'chk_max_execution_time',
          sql: `ALTER TABLE ${tableName} ADD CONSTRAINT chk_max_execution_time 
                CHECK (max_execution_time_minutes >= 5 AND max_execution_time_minutes <= 480);`
        }
      ];
      
      for (const constraint of constraintsToAdd) {
        if (!existingConstraintNames.includes(constraint.name)) {
          await pool.query(constraint.sql);
          console.log(`✅ Added constraint ${constraint.name} to ${tableName}`);
        } else {
          console.log(`✅ Constraint ${constraint.name} already exists on ${tableName}`);
        }
      }
      
      console.log(`✅ Validation constraints verified/added for ${tableName}`);
    } catch (error) {
      console.error(`❌ Error adding constraints to ${tableName}:`, error);
    }
    
    return;
  }
  
  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      category_name VARCHAR(50) UNIQUE NOT NULL,
      display_name VARCHAR(100) NOT NULL,
      description TEXT,
      execution_time TIME DEFAULT '00:00:00',
      timezone VARCHAR(50) DEFAULT 'America/New_York',
      depends_on TEXT[],
      is_enabled BOOLEAN DEFAULT true,
      manual_only BOOLEAN DEFAULT false,
      priority INTEGER DEFAULT 5,
      max_execution_time_minutes INTEGER DEFAULT 60,
      scripts JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
    
    CREATE INDEX idx_script_categories_name ON ${tableName}(category_name);
    CREATE INDEX idx_script_categories_enabled ON ${tableName}(is_enabled);
    CREATE INDEX idx_script_categories_priority ON ${tableName}(priority);
    CREATE INDEX idx_script_categories_scripts ON ${tableName} USING GIN (scripts);
    
    -- PHASE 2: Add validation constraints
    ALTER TABLE ${tableName} ADD CONSTRAINT chk_execution_time_required 
      CHECK (NOT (is_enabled = true AND manual_only = false AND execution_time IS NULL));
    
    ALTER TABLE ${tableName} ADD CONSTRAINT chk_priority_range 
      CHECK (priority >= 1 AND priority <= 10);
    
    ALTER TABLE ${tableName} ADD CONSTRAINT chk_max_execution_time 
      CHECK (max_execution_time_minutes >= 5 AND max_execution_time_minutes <= 480);
  `;
  
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
  }
};

/**
 * Create category_executions table (Phase 2)
 */
const createCategoryExecutionsTable = async (pool) => {
  const tableName = 'category_executions';
  if (await tableExists(pool, tableName)) {
    console.log(`✅ Table ${tableName} already exists`);
    return;
  }
  
  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      category_name VARCHAR(50) NOT NULL,
      execution_date DATE NOT NULL,
      status VARCHAR(20) DEFAULT 'pending',
      started_at TIMESTAMP,
      completed_at TIMESTAMP,
      total_scripts INTEGER DEFAULT 0,
      completed_scripts INTEGER DEFAULT 0,
      failed_scripts INTEGER DEFAULT 0,
      dependency_wait_time INTEGER DEFAULT 0,
      error_message TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW(),
      
      UNIQUE(category_name, execution_date)
    );
    
    CREATE INDEX idx_category_executions_date ON ${tableName}(execution_date);
    CREATE INDEX idx_category_executions_status ON ${tableName}(category_name, status);
    CREATE INDEX idx_category_executions_category ON ${tableName}(category_name);
  `;
  
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
  }
};

// Phase 5: Error Handling & Recovery Tables
const createPhase5Tables = async (pool) => {
  console.log('🔄 Creating Phase 5: Error Handling & Recovery tables...');
  
  // Error logs table
  const createErrorLogsTable = async (pool) => {
    const tableName = 'error_logs';
    if (await tableExists(pool, tableName)) {
      console.log(`Table ${tableName} already exists, skipping creation.`);
      return;
    }

    const query = `
      CREATE TABLE ${tableName} (
        id SERIAL PRIMARY KEY,
        error_type VARCHAR(50) NOT NULL,
        error_message TEXT NOT NULL,
        error_stack TEXT,
        context_data JSONB,
        correlation_id VARCHAR(100),
        severity VARCHAR(20) NOT NULL DEFAULT 'error',
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
      
      CREATE INDEX idx_error_logs_error_type ON ${tableName}(error_type);
      CREATE INDEX idx_error_logs_severity ON ${tableName}(severity);
      CREATE INDEX idx_error_logs_created_at ON ${tableName}(created_at);
      CREATE INDEX idx_error_logs_correlation_id ON ${tableName}(correlation_id);
    `;
    
    await pool.query(query);
    console.log(`✅ Table ${tableName} created successfully.`);
  };

  // Recovery attempts table
  const createRecoveryAttemptsTable = async (pool) => {
    const tableName = 'recovery_attempts';
    if (await tableExists(pool, tableName)) {
      console.log(`Table ${tableName} already exists, skipping creation.`);
      return;
    }

    const query = `
      CREATE TABLE ${tableName} (
        id SERIAL PRIMARY KEY,
        component VARCHAR(100) NOT NULL,
        strategy_name VARCHAR(100) NOT NULL,
        success BOOLEAN NOT NULL,
        message TEXT,
        attempts INTEGER DEFAULT 1,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
      
      CREATE INDEX idx_recovery_attempts_component ON ${tableName}(component);
      CREATE INDEX idx_recovery_attempts_success ON ${tableName}(success);
      CREATE INDEX idx_recovery_attempts_created_at ON ${tableName}(created_at);
    `;
    
    await pool.query(query);
    console.log(`✅ Table ${tableName} created successfully.`);
  };

  // System events table (for correlation tracking)
  const createSystemEventsTable = async (pool) => {
    const tableName = 'system_events';
    if (await tableExists(pool, tableName)) {
      console.log(`Table ${tableName} already exists, skipping creation.`);
      return;
    }

    const query = `
      CREATE TABLE ${tableName} (
        id SERIAL PRIMARY KEY,
        event_type VARCHAR(100) NOT NULL,
        event_data JSONB,
        correlation_id VARCHAR(100),
        severity VARCHAR(20) NOT NULL DEFAULT 'info',
        source VARCHAR(100) NOT NULL DEFAULT 'system',
        timestamp TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
      
      CREATE INDEX idx_system_events_event_type ON ${tableName}(event_type);
      CREATE INDEX idx_system_events_correlation_id ON ${tableName}(correlation_id);
      CREATE INDEX idx_system_events_severity ON ${tableName}(severity);
      CREATE INDEX idx_system_events_timestamp ON ${tableName}(timestamp);
    `;
    
    await pool.query(query);
    console.log(`✅ Table ${tableName} created successfully.`);
  };


  const createAlertsTable = async (pool) => {
    const tableName = 'alerts';
    
    // Check if table exists
    if (await tableExists(pool, tableName)) {
      console.log(`Table ${tableName} exists, checking for Phase 2.5 enhancements...`);
      
      // Add new columns if they don't exist (migration for existing installations)
      const alterQueries = [
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS category VARCHAR(50)`,
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS title VARCHAR(255)`,
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS source VARCHAR(100)`,
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS correlation_id VARCHAR(100)`,
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS acknowledged BOOLEAN DEFAULT FALSE`,
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS acknowledged_by VARCHAR(50)`,
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMP WITH TIME ZONE`,
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS resolved_by VARCHAR(50)`,
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS resolution_notes TEXT`
      ];
      
      for (const query of alterQueries) {
        try {
          await pool.query(query);
        } catch (error) {
          // PostgreSQL IF NOT EXISTS may not work on older versions
          // If column exists, error will be caught and ignored
          if (!error.message.includes('already exists') && !error.message.includes('duplicate')) {
            console.warn(`Warning: Could not add column: ${error.message}`);
          }
        }
      }
      
      // Backfill title from message if title is NULL (for existing records)
      try {
        await pool.query(`
          UPDATE ${tableName} 
          SET title = SUBSTRING(message, 1, 255)
          WHERE title IS NULL OR title = ''
        `);
      } catch (error) {
        console.warn(`Warning: Could not backfill title: ${error.message}`);
      }
      
      // Create new indexes (safe to run multiple times)
      const indexQueries = [
        `CREATE INDEX IF NOT EXISTS idx_alerts_category ON ${tableName}(category)`,
        `CREATE INDEX IF NOT EXISTS idx_alerts_source ON ${tableName}(source)`,
        `CREATE INDEX IF NOT EXISTS idx_alerts_correlation_id ON ${tableName}(correlation_id)`,
        `CREATE INDEX IF NOT EXISTS idx_alerts_acknowledged ON ${tableName}(acknowledged)`
      ];
      
      for (const query of indexQueries) {
        try {
          await pool.query(query);
        } catch (error) {
          console.warn(`Warning: Could not create index (may already exist): ${error.message}`);
        }
      }
      
      console.log(`✅ Updated ${tableName} for Phase 2.5 enhancements`);
      return;
    }

    // Create new table with full enhanced schema (for new installations)
    const query = `
      CREATE TABLE ${tableName} (
        id SERIAL PRIMARY KEY,
        type VARCHAR(100) NOT NULL,
        category VARCHAR(50),
        severity VARCHAR(20) NOT NULL,
        title VARCHAR(255) NOT NULL,
        message TEXT NOT NULL,
        context_data JSONB,
        source VARCHAR(100),
        correlation_id VARCHAR(100),
        acknowledged BOOLEAN DEFAULT FALSE,
        acknowledged_by VARCHAR(50),
        acknowledged_at TIMESTAMP WITH TIME ZONE,
        resolved BOOLEAN DEFAULT FALSE,
        resolved_at TIMESTAMP WITH TIME ZONE,
        resolved_by VARCHAR(50),
        resolution_notes TEXT,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
      
      CREATE INDEX idx_alerts_type ON ${tableName}(type);
      CREATE INDEX idx_alerts_severity ON ${tableName}(severity);
      CREATE INDEX idx_alerts_category ON ${tableName}(category);
      CREATE INDEX idx_alerts_source ON ${tableName}(source);
      CREATE INDEX idx_alerts_correlation_id ON ${tableName}(correlation_id);
      CREATE INDEX idx_alerts_acknowledged ON ${tableName}(acknowledged);
      CREATE INDEX idx_alerts_resolved ON ${tableName}(resolved);
      CREATE INDEX idx_alerts_created_at ON ${tableName}(created_at);
    `;
    
    await pool.query(query);
    console.log(`✅ Created ${tableName} with Phase 2.5 enhancements`);
  };

  try {
    await createErrorLogsTable(pool);
    await createRecoveryAttemptsTable(pool);
    await createSystemEventsTable(pool);
    await createAlertsTable(pool);
    
    console.log('✅ Phase 5 tables created successfully.');
  } catch (error) {
    console.error('❌ Error creating Phase 5 tables:', error);
    throw error;
  }
};

// Flow metadata table for tracking flow information
const createFlowMetadataTable = async (pool) => {
  const tableName = 'flow_metadata';
  
  // Check if table exists and update if needed for Phase 1
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, checking for Phase 1 updates...`);
    
    // Add missing columns for Phase 1 compatibility
    try {
      const alterQueries = [
        // Add id column if missing (for compatibility)
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS id SERIAL`,
        // Ensure all required columns exist with correct types
        `ALTER TABLE ${tableName} ALTER COLUMN flow_id TYPE VARCHAR(255)`,
        `ALTER TABLE ${tableName} ALTER COLUMN flow_name TYPE VARCHAR(255)`,
        `ALTER TABLE ${tableName} ALTER COLUMN flow_type TYPE VARCHAR(100)`,
        `ALTER TABLE ${tableName} ALTER COLUMN parent_job_id TYPE VARCHAR(255)`,
        `ALTER TABLE ${tableName} ALTER COLUMN status TYPE VARCHAR(50)`,
        // Ensure default values
        `ALTER TABLE ${tableName} ALTER COLUMN status SET DEFAULT 'created'`,
        `ALTER TABLE ${tableName} ALTER COLUMN total_jobs SET DEFAULT 0`,
        `ALTER TABLE ${tableName} ALTER COLUMN completed_jobs SET DEFAULT 0`,
        `ALTER TABLE ${tableName} ALTER COLUMN failed_jobs SET DEFAULT 0`,
        // Add flow_data column if missing
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS flow_data JSONB`,
        // Add performance_metrics column if missing
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS performance_metrics JSONB`,
        // Add scheduling fields for Phase 1 timecode buckets
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS next_run_time TIMESTAMP`,
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS cron_pattern VARCHAR(100)`,
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS schedule_time VARCHAR(10)`,
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS timezone VARCHAR(50) DEFAULT 'America/New_York'`,
        // Add Flow → Provider architecture columns
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS execution_interval VARCHAR(50) DEFAULT 'daily'`,
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS interval_cron VARCHAR(100)`,
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS total_providers INTEGER DEFAULT 0`,
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS completed_providers INTEGER DEFAULT 0`,
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS failed_providers INTEGER DEFAULT 0`,
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS dependency_flow_id VARCHAR(255)`,
        `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS dependency_type VARCHAR(50) DEFAULT 'none'`
      ];
      
      for (const alterQuery of alterQueries) {
        await pool.query(alterQuery);
      }
      
      // Add indexes for scheduling fields
      const indexQueries = [
        `CREATE INDEX IF NOT EXISTS idx_flow_metadata_next_run_time ON ${tableName}(next_run_time)`,
        `CREATE INDEX IF NOT EXISTS idx_flow_metadata_schedule_time ON ${tableName}(schedule_time)`
      ];
      
      for (const indexQuery of indexQueries) {
        await pool.query(indexQuery);
      }
      
      console.log(`✅ Updated ${tableName} for Phase 1 compatibility with scheduling fields and indexes`);
    } catch (error) {
      console.error(`❌ Error updating ${tableName}:`, error);
      // Don't throw - allow to continue
    }
    
    return;
  }

  const query = `
    CREATE TABLE IF NOT EXISTS flow_metadata (
      id SERIAL PRIMARY KEY,
      flow_id VARCHAR(255) UNIQUE NOT NULL,
      flow_name VARCHAR(255) NOT NULL,
      flow_type VARCHAR(100) NOT NULL,
      parent_job_id VARCHAR(255),
      status VARCHAR(50) DEFAULT 'created',
      total_jobs INTEGER DEFAULT 0,
      completed_jobs INTEGER DEFAULT 0,
      failed_jobs INTEGER DEFAULT 0,
      flow_data JSONB,
      performance_metrics JSONB,
      next_run_time TIMESTAMP,
      cron_pattern VARCHAR(100),
      schedule_time VARCHAR(10),
      timezone VARCHAR(50) DEFAULT 'America/New_York',
      execution_interval VARCHAR(50) DEFAULT 'daily',
      interval_cron VARCHAR(100),
      total_providers INTEGER DEFAULT 0,
      completed_providers INTEGER DEFAULT 0,
      failed_providers INTEGER DEFAULT 0,
      dependency_flow_id VARCHAR(255),
      dependency_type VARCHAR(50) DEFAULT 'none',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      completed_at TIMESTAMP NULL,
      failed_at TIMESTAMP NULL
    );

    CREATE INDEX IF NOT EXISTS idx_flow_metadata_flow_id ON flow_metadata(flow_id);
    CREATE INDEX IF NOT EXISTS idx_flow_metadata_status ON flow_metadata(status);
    CREATE INDEX IF NOT EXISTS idx_flow_metadata_flow_type ON flow_metadata(flow_type);
    CREATE INDEX IF NOT EXISTS idx_flow_metadata_created_at ON flow_metadata(created_at);
    CREATE INDEX IF NOT EXISTS idx_flow_metadata_next_run_time ON flow_metadata(next_run_time);
    CREATE INDEX IF NOT EXISTS idx_flow_metadata_schedule_time ON flow_metadata(schedule_time);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Table ${tableName} created successfully.`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Flow dependencies table for tracking large-scale flow dependencies
const createFlowDependenciesTable = async (pool) => {
  const tableName = 'flow_dependencies';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE IF NOT EXISTS flow_dependencies (
      id SERIAL PRIMARY KEY,
      flow_id VARCHAR(255) REFERENCES flow_metadata(flow_id) ON DELETE CASCADE,
      parent_job_id VARCHAR(255) NOT NULL,
      total_children INTEGER NOT NULL,
      completed_children INTEGER DEFAULT 0,
      failed_children INTEGER DEFAULT 0,
      pending_children INTEGER NOT NULL,
      last_updated TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_flow_dependencies_flow_id ON flow_dependencies(flow_id);
    CREATE INDEX IF NOT EXISTS idx_flow_dependencies_parent_job_id ON flow_dependencies(parent_job_id);
    CREATE INDEX IF NOT EXISTS idx_flow_dependencies_last_updated ON flow_dependencies(last_updated);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Table ${tableName} created successfully.`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Flow relationships table for tracking parent-child relationships
const createFlowRelationshipsTable = async (pool) => {
  const tableName = 'flow_relationships';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE IF NOT EXISTS flow_relationships (
      id SERIAL PRIMARY KEY,
      parent_flow_id VARCHAR(255) REFERENCES flow_metadata(flow_id) ON DELETE CASCADE,
      child_flow_id VARCHAR(255) REFERENCES flow_metadata(flow_id) ON DELETE CASCADE,
      relationship_type VARCHAR(50) DEFAULT 'dependency',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_flow_relationships_parent ON flow_relationships(parent_flow_id);
    CREATE INDEX IF NOT EXISTS idx_flow_relationships_child ON flow_relationships(child_flow_id);
    CREATE INDEX IF NOT EXISTS idx_flow_relationships_type ON flow_relationships(relationship_type);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Table ${tableName} created successfully.`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Flow providers table for tracking Provider scripts associated with Flows
const createFlowProvidersTable = async (pool) => {
  const tableName = 'flow_providers';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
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
    );

    CREATE INDEX IF NOT EXISTS idx_flow_providers_flow_id ON flow_providers(flow_id);
    CREATE INDEX IF NOT EXISTS idx_flow_providers_status ON flow_providers(execution_status);
    CREATE INDEX IF NOT EXISTS idx_flow_providers_order ON flow_providers(flow_id, execution_order);
    CREATE INDEX IF NOT EXISTS idx_flow_providers_queue ON flow_providers(provider_queue);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Table ${tableName} created successfully.`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Flow cross dependencies table for tracking cross-flow dependencies
const createFlowCrossDependenciesTable = async (pool) => {
  const tableName = 'flow_cross_dependencies';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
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
    );

    CREATE INDEX IF NOT EXISTS idx_flow_cross_dependencies_dependent ON flow_cross_dependencies(dependent_flow_id);
    CREATE INDEX IF NOT EXISTS idx_flow_cross_dependencies_dependency ON flow_cross_dependencies(dependency_flow_id);
    CREATE INDEX IF NOT EXISTS idx_flow_cross_dependencies_status ON flow_cross_dependencies(dependency_status);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Table ${tableName} created successfully.`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Enhanced Flow Management Tables for Phase 1

// Flow templates table for provider metadata
const createFlowTemplatesTable = async (pool) => {
  const tableName = 'flow_templates';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE IF NOT EXISTS flow_templates (
      id SERIAL PRIMARY KEY,
      template_id VARCHAR(255) UNIQUE NOT NULL,
      name VARCHAR(255) NOT NULL,
      description TEXT,
      provider_path VARCHAR(500) NOT NULL,
      parameters JSONB,
      dependencies JSONB,
      estimated_execution_time INTEGER,
      queue_name VARCHAR(100),
      cron_pattern VARCHAR(100),
      metadata JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_flow_templates_template_id ON flow_templates(template_id);
    CREATE INDEX IF NOT EXISTS idx_flow_templates_queue_name ON flow_templates(queue_name);
    CREATE INDEX IF NOT EXISTS idx_flow_templates_created_at ON flow_templates(created_at);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Table ${tableName} created successfully.`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Flow dependencies table for parent-child relationships
const createFlowDependenciesEnhancedTable = async (pool) => {
  const tableName = 'flow_dependencies_enhanced';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE IF NOT EXISTS flow_dependencies_enhanced (
      id SERIAL PRIMARY KEY,
      parent_flow_id VARCHAR(255) NOT NULL,
      child_flow_id VARCHAR(255) NOT NULL,
      relationship_type VARCHAR(50) DEFAULT 'sequential',
      status VARCHAR(50) DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (parent_flow_id) REFERENCES flow_metadata(flow_id),
      FOREIGN KEY (child_flow_id) REFERENCES flow_metadata(flow_id)
    );

    CREATE INDEX IF NOT EXISTS idx_flow_dependencies_enhanced_parent ON flow_dependencies_enhanced(parent_flow_id);
    CREATE INDEX IF NOT EXISTS idx_flow_dependencies_enhanced_child ON flow_dependencies_enhanced(child_flow_id);
    CREATE INDEX IF NOT EXISTS idx_flow_dependencies_enhanced_status ON flow_dependencies_enhanced(status);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Table ${tableName} created successfully.`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

/**
 * Helper function to check if a column exists in a table
 */
const columnExists = async (pool, tableName, columnName) => {
  const query = `
    SELECT EXISTS (
      SELECT FROM information_schema.columns 
      WHERE table_schema = 'public'
      AND table_name = $1
      AND column_name = $2
    );
  `;
  try {
    const result = await pool.query(query, [tableName, columnName]);
    return result.rows[0].exists;
  } catch (error) {
    console.error(`Error checking if column ${columnName} exists in ${tableName}:`, error);
    return false;
  }
};

/**
 * Helper function to add columns to existing table
 */
const addColumnsIfNotExist = async (pool, tableName) => {
  const columns = [
    { name: 'flow_name', type: 'VARCHAR(255)' },
    { name: 'flow_start_time', type: 'TIMESTAMP' },
    { name: 'flow_end_time', type: 'TIMESTAMP' },
    { name: 'last_job_run_time', type: 'TIMESTAMP' },
    { name: 'execution_duration_ms', type: 'INTEGER' },
    { name: 'providers_completed', type: 'INTEGER DEFAULT 0' },
    { name: 'providers_failed', type: 'INTEGER DEFAULT 0' },
    { name: 'providers_total', type: 'INTEGER DEFAULT 0' },
    { name: 'total_jobs_created', type: 'INTEGER DEFAULT 0' },
    { name: 'total_jobs_completed', type: 'INTEGER DEFAULT 0' },
    { name: 'total_jobs_failed', type: 'INTEGER DEFAULT 0' },
    { name: 'execution_status', type: 'VARCHAR(50) DEFAULT \'running\'' },
    { name: 'execution_result', type: 'JSONB' },
    { name: 'created_by', type: 'VARCHAR(100)' },
    { name: 'updated_at', type: 'TIMESTAMP DEFAULT CURRENT_TIMESTAMP' }
  ];
  
  console.log(`   Checking/adding columns to ${tableName}...`);
  
  for (const column of columns) {
    const exists = await columnExists(pool, tableName, column.name);
    if (!exists) {
      try {
        const alterQuery = `ALTER TABLE ${tableName} ADD COLUMN ${column.name} ${column.type}`;
        await pool.query(alterQuery);
        console.log(`   ✅ Added column ${column.name}`);
      } catch (error) {
        console.error(`   ❌ Error adding column ${column.name}:`, error);
      }
    } else {
      console.log(`   ✅ Column ${column.name} already exists`);
    }
  }
  
  // Add indexes for new columns
  const indexes = [
    { name: 'idx_flow_exec_history_flow_name', table: tableName, column: 'flow_name' },
    { name: 'idx_flow_exec_history_exec_status', table: tableName, column: 'execution_status' },
    { name: 'idx_flow_exec_history_created_at', table: tableName, column: 'created_at' },
    // Phase 2 Step 6: Add index on flow_start_time for daily summary email query optimization
    { name: 'idx_flow_exec_history_flow_start_time', table: tableName, column: 'flow_start_time' }
  ];
  
  for (const idx of indexes) {
    try {
      const indexQuery = `CREATE INDEX IF NOT EXISTS ${idx.name} ON ${idx.table}(${idx.column})`;
      await pool.query(indexQuery);
      console.log(`   ✅ Created index ${idx.name}`);
    } catch (error) {
      console.error(`   ❌ Error creating index ${idx.name}:`, error);
    }
  }
};

/**
 * Create flow_execution_history table (Phase 2 - Enhanced)
 */
const createFlowExecutionHistoryTable = async (pool) => {
  const tableName = 'flow_execution_history';
  
  if (await tableExists(pool, tableName)) {
    console.log(`✅ Table ${tableName} already exists`);
    
    // Add new columns if they don't exist (for existing databases)
    await addColumnsIfNotExist(pool, tableName);
    
    // Phase 1: Ensure unique constraint exists on flow_id for UPSERT pattern
    try {
      // Check if unique constraint already exists
      const constraintCheck = await pool.query(`
        SELECT constraint_name 
        FROM information_schema.table_constraints 
        WHERE table_name = $1 
        AND constraint_type = 'UNIQUE' 
        AND constraint_name LIKE '%flow_id%'
      `, [tableName]);
      
      if (constraintCheck.rows.length === 0) {
        // Add unique constraint if it doesn't exist
        await pool.query(`
          ALTER TABLE ${tableName} 
          ADD CONSTRAINT flow_execution_history_flow_id_unique UNIQUE (flow_id)
        `);
        console.log(`✅ Added unique constraint on flow_id for ${tableName}`);
      } else {
        console.log(`✅ Unique constraint on flow_id already exists for ${tableName}`);
      }
    } catch (error) {
      // If constraint already exists with different name, that's fine
      if (error.message.includes('already exists') || error.message.includes('duplicate')) {
        console.log(`✅ Unique constraint on flow_id already exists for ${tableName}`);
      } else {
        console.error(`⚠️  Error adding unique constraint to ${tableName}:`, error.message);
      }
    }
    
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      
      -- Flow identification
      flow_id VARCHAR(255) NOT NULL UNIQUE,
      flow_name VARCHAR(255),
      execution_id VARCHAR(255) NOT NULL,
      
      -- Execution timing
      start_time TIMESTAMPTZ,
      flow_start_time TIMESTAMPTZ NOT NULL,
      flow_end_time TIMESTAMPTZ,
      last_job_run_time TIMESTAMPTZ,
      end_time TIMESTAMPTZ,
      duration INTEGER,
      execution_duration_ms INTEGER,
      
      -- Provider execution results
      providers_completed INTEGER DEFAULT 0,
      providers_failed INTEGER DEFAULT 0,
      providers_total INTEGER DEFAULT 0,
      
      -- Job execution results
      total_jobs_created INTEGER DEFAULT 0,
      total_jobs_completed INTEGER DEFAULT 0,
      total_jobs_failed INTEGER DEFAULT 0,
      
      -- Execution metadata
      status VARCHAR(50) NOT NULL,
      execution_status VARCHAR(50) DEFAULT 'running',
      error_message TEXT,
      job_results JSONB,
      execution_result JSONB,
      created_by VARCHAR(100),
      
      -- Tracking
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );
    
    -- Indexes for efficient querying
    CREATE INDEX idx_flow_exec_history_flow_name ON ${tableName}(flow_name);
    CREATE INDEX idx_flow_exec_history_status ON ${tableName}(status);
    CREATE INDEX idx_flow_exec_history_start_time ON ${tableName}(start_time);
    CREATE INDEX idx_flow_exec_history_flow_start_time ON ${tableName}(flow_start_time);
    CREATE INDEX idx_flow_exec_history_exec_status ON ${tableName}(execution_status);
    CREATE INDEX idx_flow_exec_history_created_at ON ${tableName}(created_at);
  `;
  
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
  }
};

// Flow audit table for compliance tracking
const createFlowAuditTable = async (pool) => {
  const tableName = 'flow_audit';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE IF NOT EXISTS flow_audit (
      id SERIAL PRIMARY KEY,
      user_id VARCHAR(255) NOT NULL,
      action VARCHAR(100) NOT NULL,
      flow_id VARCHAR(255),
      template_id VARCHAR(255),
      parameters JSONB,
      ip_address INET,
      user_agent TEXT,
      timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_flow_audit_user_id ON flow_audit(user_id);
    CREATE INDEX IF NOT EXISTS idx_flow_audit_timestamp ON flow_audit(timestamp);
    CREATE INDEX IF NOT EXISTS idx_flow_audit_action ON flow_audit(action);
    CREATE INDEX IF NOT EXISTS idx_flow_audit_flow_id ON flow_audit(flow_id);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Table ${tableName} created successfully.`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Flow analytics table for performance tracking
const createFlowAnalyticsTable = async (pool) => {
  const tableName = 'flow_analytics';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE IF NOT EXISTS flow_analytics (
      id SERIAL PRIMARY KEY,
      flow_id VARCHAR(255) NOT NULL,
      metric_type VARCHAR(100) NOT NULL,
      metric_value NUMERIC,
      metric_data JSONB,
      recorded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (flow_id) REFERENCES flow_metadata(flow_id)
    );

    CREATE INDEX IF NOT EXISTS idx_flow_analytics_flow_id ON flow_analytics(flow_id);
    CREATE INDEX IF NOT EXISTS idx_flow_analytics_metric_type ON flow_analytics(metric_type);
    CREATE INDEX IF NOT EXISTS idx_flow_analytics_recorded_at ON flow_analytics(recorded_at);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Table ${tableName} created successfully.`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// ============================================================================
// Foundation - Strategy Registry Tables (Phase 1.2)
// ============================================================================

// Phase 1.2.1: Strategy Registry Table
const createStrategiesTable = async (pool) => {
  const tableName = 'strategies';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, checking for Phase 6 updates...`);
    
    // Phase 6: Add OOS enforcement columns if they don't exist
    const alterQueries = [
      `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS oos_sharpe DECIMAL(10,4)`,
      `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS oos_trades INTEGER`,
      `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS oos_start_date DATE DEFAULT '2021-01-01'`,
      `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS wfo_passes BOOLEAN DEFAULT FALSE`
    ];
    
    for (const query of alterQueries) {
      try {
        await pool.query(query);
      } catch (error) {
        // PostgreSQL IF NOT EXISTS may not work on older versions
        // If column exists, error will be caught and ignored
        if (!error.message.includes('already exists') && !error.message.includes('duplicate')) {
          console.warn(`Warning: Could not add column: ${error.message}`);
        }
      }
    }
    
    // Phase 2.5: Add R-Multiple columns if they don't exist
    const rMultipleAlterQueries = [
      `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS avg_r_multiple DECIMAL(8,4)`,
      `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS r_multiple_distribution JSONB`
    ];
    
    for (const query of rMultipleAlterQueries) {
      try {
        await pool.query(query);
      } catch (error) {
        // PostgreSQL IF NOT EXISTS may not work on older versions
        // If column exists, error will be caught and ignored
        if (!error.message.includes('already exists') && !error.message.includes('duplicate')) {
          console.warn(`Warning: Could not add R-Multiple column: ${error.message}`);
        }
      }
    }
    
    // Create indexes for Phase 6 columns
    const indexQueries = [
      `CREATE INDEX IF NOT EXISTS idx_strategies_oos_sharpe ON ${tableName}(oos_sharpe DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_strategies_oos_trades ON ${tableName}(oos_trades DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_strategies_wfo_passes ON ${tableName}(wfo_passes)`,
      `CREATE INDEX IF NOT EXISTS idx_strategies_oos_metrics ON ${tableName}(wfo_passes, oos_sharpe DESC, oos_trades DESC)`
    ];
    
    for (const query of indexQueries) {
      try {
        await pool.query(query);
      } catch (error) {
        console.warn(`Warning: Could not create index (may already exist): ${error.message}`);
      }
    }
    
    // Create indexes for Phase 2.5 R-Multiple columns
    const rMultipleIndexQueries = [
      `CREATE INDEX IF NOT EXISTS idx_strategies_avg_r_multiple ON ${tableName}(avg_r_multiple DESC)`
    ];
    
    for (const query of rMultipleIndexQueries) {
      try {
        await pool.query(query);
      } catch (error) {
        console.warn(`Warning: Could not create R-Multiple index (may already exist): ${error.message}`);
      }
    }
    
    console.log(`✅ Updated ${tableName} for Phase 6 OOS enforcement columns and Phase 2.5 R-Multiple columns`);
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
      
      -- Phase 6: Brutal OOS Enforcement
      oos_sharpe DECIMAL(10, 4), -- Out-of-sample Sharpe ratio (must be ≥1.65)
      oos_trades INTEGER, -- Out-of-sample trade count (must be ≥140)
      oos_start_date DATE DEFAULT '2021-01-01', -- Fixed OOS period start (sacred, untouchable)
      wfo_passes BOOLEAN DEFAULT FALSE, -- Walk-Forward Optimization pass flag
      
      -- Phase 2.5: R-Multiple Metrics
      avg_r_multiple DECIMAL(8,4), -- Average R-Multiple (Reward-to-Risk ratio)
      r_multiple_distribution JSONB, -- R-Multiple distribution: { "R0_1": 12, "R1_2": 45, "R2_3": 78, "R3plus": 34 }
      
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
    
    -- Phase 6: OOS enforcement indexes
    CREATE INDEX IF NOT EXISTS idx_strategies_oos_sharpe ON ${tableName}(oos_sharpe DESC);
    CREATE INDEX IF NOT EXISTS idx_strategies_oos_trades ON ${tableName}(oos_trades DESC);
    CREATE INDEX IF NOT EXISTS idx_strategies_wfo_passes ON ${tableName}(wfo_passes);
    CREATE INDEX IF NOT EXISTS idx_strategies_oos_metrics ON ${tableName}(wfo_passes, oos_sharpe DESC, oos_trades DESC);
    
    -- Phase 2.5: R-Multiple indexes
    CREATE INDEX IF NOT EXISTS idx_strategies_avg_r_multiple ON ${tableName}(avg_r_multiple DESC);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Phase 1.2.2: Strategy Deployments Table (Foundation version)
const createStrategyDeploymentsFoundationTable = async (pool) => {
  const tableName = 'strategy_deployments';
  
  // Check if the old version exists (from Phase 4)
  const oldTableExists = await tableExists(pool, tableName);
  if (oldTableExists) {
    // Check if it has the new columns we need
    const checkColumnQuery = `
      SELECT column_name 
      FROM information_schema.columns 
      WHERE table_name = $1 AND column_name = 'tsn_overrides';
    `;
    const columnCheck = await pool.query(checkColumnQuery, [tableName]);
    
    if (columnCheck.rows.length > 0) {
      console.log(`Table ${tableName} already exists with Foundation schema, skipping creation.`);
      return;
    } else {
      console.log(`⚠️  Table ${tableName} exists but with old schema. Consider migrating to Foundation schema.`);
      console.log(`   Skipping creation to avoid conflicts.`);
      return;
    }
  }

  // Check if strategies table exists (required for foreign key)
  if (!(await tableExists(pool, 'strategies'))) {
    throw new Error('strategies table must exist before creating strategy_deployments table. Run createStrategiesTable first.');
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      strategy_id INTEGER REFERENCES strategies(id) ON DELETE CASCADE, -- NULL for ensemble deployments
      symbol VARCHAR(50) NOT NULL,
      timeframe VARCHAR(20), -- e.g., '5min', '15min'
      active BOOLEAN DEFAULT TRUE,
      
      -- Strategy parameters and ensemble configuration
      parameters JSONB DEFAULT '{}', -- Strategy params or { ensemble: true, votingRule: 'MAJORITY', strategyIds: [1,2,3] }
      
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
    console.log(`✅ Created table ${tableName}`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Phase 1.2.3: Positions Table
const createPositionsFoundationTable = async (pool) => {
  const tableName = 'positions';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  // Check if strategies table exists (for foreign key reference)
  // Note: strategy_id can be NULL, so this is optional but recommended
  const strategiesExists = await tableExists(pool, 'strategies');
  let foreignKeyConstraint = '';
  if (strategiesExists) {
    foreignKeyConstraint = 'strategy_id INTEGER REFERENCES strategies(id) ON DELETE SET NULL,';
  } else {
    console.warn('⚠️  Warning: strategies table does not exist. Foreign key constraint will be skipped.');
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
    console.log(`✅ Created table ${tableName}`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Phase 3.1: Backtest Runs Table (Signal Gen Backtester)
const createBacktestRunsTable = async (pool) => {
  const tableName = 'backtest_runs';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, checking for Phase 3 columns...`);
    
    // Add Phase 3 columns if they don't exist
    const alterQueries = [
      `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS fingerprint VARCHAR(64)`,
      `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP WITH TIME ZONE`,
      `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS status VARCHAR(20) DEFAULT 'ACTIVE'`
    ];
    
    for (const query of alterQueries) {
      try {
        await pool.query(query);
      } catch (error) {
        if (!error.message.includes('already exists') && !error.message.includes('duplicate')) {
          console.warn(`Warning: Could not add Phase 3 column: ${error.message}`);
        }
      }
    }
    
    console.log(`✅ Updated ${tableName} for Phase 3 columns`);
    return;
  }

  // Check if strategies table exists (required for foreign key)
  const strategiesExists = await tableExists(pool, 'strategies');
  if (!strategiesExists) {
    throw new Error('strategies table must exist before creating backtest_runs table. Run createStrategiesTable first.');
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      strategy_id INTEGER NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
      deployment_id INTEGER REFERENCES strategy_deployments(id) ON DELETE SET NULL,
      
      -- Backtest metadata
      symbol VARCHAR(50) NOT NULL,
      timeframe VARCHAR(20) NOT NULL,
      from_date DATE NOT NULL,
      to_date DATE NOT NULL,
      
      -- Results
      sharpe_ratio DECIMAL(10, 4),
      max_drawdown DECIMAL(10, 4),
      total_pnl DECIMAL(15, 2),
      total_trades INTEGER DEFAULT 0,
      win_rate DECIMAL(5, 4),
      profit_factor DECIMAL(10, 4),
      avg_r_multiple DECIMAL(8, 4),
      
      -- Phase 3: Trust Layer
      fingerprint VARCHAR(64), -- 32-byte hash of parameters, filters, bar construction
      expires_at TIMESTAMP WITH TIME ZONE, -- 90-day expiry (Feature 5.11)
      status VARCHAR(20) DEFAULT 'ACTIVE', -- 'ACTIVE' | 'EXPIRED'
      
      -- Metadata
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      completed_at TIMESTAMP WITH TIME ZONE,
      created_by VARCHAR(100)
    );
    
    -- Create indexes
    CREATE INDEX IF NOT EXISTS idx_backtest_runs_strategy_id ON ${tableName}(strategy_id);
    CREATE INDEX IF NOT EXISTS idx_backtest_runs_deployment_id ON ${tableName}(deployment_id);
    CREATE INDEX IF NOT EXISTS idx_backtest_runs_status ON ${tableName}(status);
    CREATE INDEX IF NOT EXISTS idx_backtest_runs_expires_at ON ${tableName}(expires_at);
    CREATE INDEX IF NOT EXISTS idx_backtest_runs_fingerprint ON ${tableName}(fingerprint);
    CREATE INDEX IF NOT EXISTS idx_backtest_runs_strategy_status ON ${tableName}(strategy_id, status);
    CREATE INDEX IF NOT EXISTS idx_backtest_runs_created_at ON ${tableName}(created_at DESC);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Phase 3.1: Backtest Shadow Mode Table
const createBacktestShadowModeTable = async (pool) => {
  const tableName = 'backtest_shadow_mode';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  // Check if required tables exist
  const strategiesExists = await tableExists(pool, 'strategies');
  const backtestRunsExists = await tableExists(pool, 'backtest_runs');
  
  if (!strategiesExists) {
    throw new Error('strategies table must exist before creating backtest_shadow_mode table.');
  }
  if (!backtestRunsExists) {
    throw new Error('backtest_runs table must exist before creating backtest_shadow_mode table.');
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      strategy_id INTEGER NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
      backtest_run_id INTEGER NOT NULL REFERENCES backtest_runs(id) ON DELETE CASCADE,
      deployment_id INTEGER REFERENCES strategy_deployments(id) ON DELETE SET NULL,
      
      -- Comparison period
      comparison_start_date DATE NOT NULL,
      comparison_end_date DATE NOT NULL,
      days_tracked INTEGER NOT NULL DEFAULT 0,
      
      -- P&L Comparison
      live_total_pnl DECIMAL(15, 2) NOT NULL DEFAULT 0,
      backtest_total_pnl DECIMAL(15, 2) NOT NULL DEFAULT 0,
      pnl_deviation DECIMAL(15, 2) NOT NULL DEFAULT 0, -- live - backtest
      pnl_deviation_percent DECIMAL(8, 4) NOT NULL DEFAULT 0, -- (deviation / backtest) * 100
      
      -- Trade Comparison
      live_trades INTEGER DEFAULT 0,
      backtest_trades INTEGER DEFAULT 0,
      trade_count_deviation INTEGER DEFAULT 0,
      
      -- Status
      status VARCHAR(20) DEFAULT 'TRACKING', -- 'TRACKING' | 'ALERTED' | 'PASSED' | 'FAILED'
      last_alert_at TIMESTAMP WITH TIME ZONE,
      alert_threshold_percent DECIMAL(5, 2) DEFAULT 3.0, -- 3% default threshold
      
      -- Metadata
      last_updated TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );
    
    -- Create indexes
    CREATE INDEX IF NOT EXISTS idx_backtest_shadow_strategy_id ON ${tableName}(strategy_id);
    CREATE INDEX IF NOT EXISTS idx_backtest_shadow_backtest_run_id ON ${tableName}(backtest_run_id);
    CREATE INDEX IF NOT EXISTS idx_backtest_shadow_deployment_id ON ${tableName}(deployment_id);
    CREATE INDEX IF NOT EXISTS idx_backtest_shadow_status ON ${tableName}(status);
    CREATE INDEX IF NOT EXISTS idx_backtest_shadow_last_updated ON ${tableName}(last_updated DESC);
    CREATE INDEX IF NOT EXISTS idx_backtest_shadow_strategy_status ON ${tableName}(strategy_id, status);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Phase 3.1: Backtest Metrics Table
const createBacktestMetricsTable = async (pool) => {
  const tableName = 'backtest_metrics';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  // Check if backtest_runs table exists
  const backtestRunsExists = await tableExists(pool, 'backtest_runs');
  if (!backtestRunsExists) {
    throw new Error('backtest_runs table must exist before creating backtest_metrics table.');
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      backtest_run_id INTEGER NOT NULL REFERENCES backtest_runs(id) ON DELETE CASCADE,
      
      -- Performance Metrics
      cagr DECIMAL(10, 4),
      sharpe_ratio DECIMAL(10, 4),
      sortino_ratio DECIMAL(10, 4),
      max_drawdown DECIMAL(10, 4),
      max_drawdown_duration INTEGER, -- days
      win_rate DECIMAL(5, 4),
      profit_factor DECIMAL(10, 4),
      sqn DECIMAL(10, 4), -- System Quality Number
      avg_r_multiple DECIMAL(8, 4),
      
      -- Equity Curve Summary (stored as JSONB for flexibility)
      equity_curve_summary JSONB, -- {peak, trough, final, dates, etc.}
      
      -- Regime Breakdown (stored as JSONB)
      regime_breakdown JSONB, -- {STRONG_BULL: {pnl, trades, win_rate}, ...}
      
      -- Dark Forest Metrics
      toxicity DECIMAL(5, 4),
      half_life_months DECIMAL(8, 2),
      predator_score DECIMAL(5, 4),
      darkforest_score DECIMAL(5, 2),
      
      -- Metadata
      calculated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );
    
    -- Create indexes
    CREATE INDEX IF NOT EXISTS idx_backtest_metrics_run_id ON ${tableName}(backtest_run_id);
    CREATE INDEX IF NOT EXISTS idx_backtest_metrics_sharpe ON ${tableName}(sharpe_ratio DESC);
    CREATE INDEX IF NOT EXISTS idx_backtest_metrics_cagr ON ${tableName}(cagr DESC);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Phase 1.2.4: Strategy Live P&L Table
const createStrategyLivePnLTable = async (pool) => {
  const tableName = 'strategy_live_pnl';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, checking for Phase 2.5 R-Multiple columns...`);
    
    // Phase 2.5: Add R-Multiple columns if they don't exist
    const rMultipleAlterQueries = [
      `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS initial_risk DECIMAL(12,4)`,
      `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS r_multiple DECIMAL(12,4)`,
      `ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS r_category VARCHAR(10)`
    ];
    
    for (const query of rMultipleAlterQueries) {
      try {
        await pool.query(query);
      } catch (error) {
        // PostgreSQL IF NOT EXISTS may not work on older versions
        // If column exists, error will be caught and ignored
        if (!error.message.includes('already exists') && !error.message.includes('duplicate')) {
          console.warn(`Warning: Could not add R-Multiple column: ${error.message}`);
        }
      }
    }
    
    // Create indexes for Phase 2.5 R-Multiple columns
    const rMultipleIndexQueries = [
      `CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_r_multiple ON ${tableName}(r_multiple DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_r_category ON ${tableName}(r_category)`
    ];
    
    for (const query of rMultipleIndexQueries) {
      try {
        await pool.query(query);
      } catch (error) {
        console.warn(`Warning: Could not create R-Multiple index (may already exist): ${error.message}`);
      }
    }
    
    console.log(`✅ Updated ${tableName} for Phase 2.5 R-Multiple columns`);
    return;
  }

  // Check if strategies table exists (required for foreign key)
  const strategiesExists = await tableExists(pool, 'strategies');
  if (!strategiesExists) {
    throw new Error('strategies table must exist before creating strategy_live_pnl table. Run createStrategiesTable first.');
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
      
      -- Phase 2.5: R-Multiple Metrics
      initial_risk DECIMAL(12,4), -- Initial risk (entryPrice - stopPrice or ATR-based)
      r_multiple DECIMAL(12,4), -- R-Multiple (profit / initial_risk)
      r_category VARCHAR(10), -- R-Multiple category: 'R3+', 'R2+', 'R1+', 'R<1'
      
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );
    
    -- Create indexes for performance
    CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_strategy_id ON ${tableName}(strategy_id);
    CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_exit_time ON ${tableName}(exit_time DESC);
    CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_symbol ON ${tableName}(symbol);
    CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_strategy_exit_time ON ${tableName}(strategy_id, exit_time DESC);
    CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_exit_reason ON ${tableName}(exit_reason);
    
    -- Phase 2.5: R-Multiple indexes
    CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_r_multiple ON ${tableName}(r_multiple DESC);
    CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_r_category ON ${tableName}(r_category);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Phase 4.4: Create trade_signals table
const createTradeSignalsTable = async (pool) => {
  const tableName = 'trade_signals';
  if (await tableExists(pool, tableName)) {
    console.log(`✅ Table ${tableName} already exists`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      signal_id VARCHAR(255) UNIQUE NOT NULL,
      deployment_id INTEGER NOT NULL,
      strategy_id VARCHAR(255) NOT NULL,
      symbol VARCHAR(50) NOT NULL,
      signal_type VARCHAR(50) NOT NULL,
      direction VARCHAR(10) NOT NULL,
      entry_price DECIMAL(10,4),
      stop_price DECIMAL(10,4) NOT NULL,
      target_price DECIMAL(10,4),
      quantity INTEGER,
      confidence INTEGER, -- 0-100 (TIER-2 #5)
      reason TEXT NOT NULL,
      bars_used INTEGER, -- Number of bars used for signal
      blocked_by_tsn BOOLEAN DEFAULT FALSE, -- TIER-2 #8: TSN filter blocking flag
      tsn_filter_name VARCHAR(100), -- Which TSN filter blocked (if blocked_by_tsn = true)
      position_state VARCHAR(20), -- 'long', 'short', 'flat' (TIER-1 FIX #3)
      bars_since_entry INTEGER, -- For max holding time tracking (TIER-1 FIX #4)
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      processed_at TIMESTAMP WITH TIME ZONE, -- When signal was processed by worker
      status VARCHAR(50) DEFAULT 'PENDING' -- 'PENDING', 'PROCESSED', 'REJECTED', 'FILLED', 'BLOCKED_BY_TSN'
    );
  `;

  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    
    // Create indexes
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_trade_signals_deployment_id ON ${tableName}(deployment_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_trade_signals_strategy_id ON ${tableName}(strategy_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_trade_signals_status ON ${tableName}(status)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_trade_signals_blocked_by_tsn ON ${tableName}(blocked_by_tsn)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_trade_signals_created_at ON ${tableName}(created_at)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_trade_signals_signal_id ON ${tableName}(signal_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_trade_signals_symbol ON ${tableName}(symbol)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_trade_signals_direction ON ${tableName}(direction)`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Phase 10.2: Create signal_quality_metrics table
const createSignalQualityMetricsTable = async (pool) => {
  const tableName = 'signal_quality_metrics';
  if (await tableExists(pool, tableName)) {
    console.log(`✅ Table ${tableName} already exists`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      deployment_id INTEGER NOT NULL,
      time_window VARCHAR(50) NOT NULL, -- '1h', '24h', '7d'
      signals_generated INTEGER DEFAULT 0,
      signals_filled INTEGER DEFAULT 0,
      fill_rate DECIMAL(5,4), -- 0-1
      avg_confidence DECIMAL(5,2),
      win_rate DECIMAL(5,4), -- 0-1
      anomaly_flags JSONB,
      calculated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `;

  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    
    // Create indexes
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_signal_quality_deployment_id ON ${tableName}(deployment_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_signal_quality_calculated_at ON ${tableName}(calculated_at)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_signal_quality_deployment_time ON ${tableName}(deployment_id, calculated_at DESC)`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Phase 4.4: Add Signal Generator columns to strategy_deployments table
const addSignalGenColumnsToDeployments = async (pool) => {
  const tableName = 'strategy_deployments';
  
  // Check if table exists
  if (!(await tableExists(pool, tableName))) {
    console.log(`⚠️  Table ${tableName} does not exist. Skipping column additions.`);
    return;
  }

  console.log(`Adding Signal Generator columns to ${tableName}...`);

  try {
    // Helper function to check if column exists
    const columnExists = async (columnName) => {
      const result = await pool.query(
        `SELECT column_name 
         FROM information_schema.columns 
         WHERE table_name = $1 AND column_name = $2`,
        [tableName, columnName]
      );
      return result.rows.length > 0;
    };

    // Add snapshot_id (TIER-1 FIX #2)
    // NOTE: data_snapshots.id is UUID, not INTEGER
    if (!(await columnExists('snapshot_id'))) {
      // Check if data_snapshots table exists for foreign key
      const dataSnapshotsExists = await tableExists(pool, 'data_snapshots');
      if (dataSnapshotsExists) {
        await pool.query(
          `ALTER TABLE ${tableName} 
           ADD COLUMN snapshot_id UUID REFERENCES data_snapshots(id)`
        );
        console.log('✅ Added snapshot_id column (UUID)');
      } else {
        await pool.query(
          `ALTER TABLE ${tableName} 
           ADD COLUMN snapshot_id UUID`
        );
        console.log('✅ Added snapshot_id column (UUID, no foreign key - data_snapshots table not found)');
      }
    } else {
      console.log('✅ snapshot_id column already exists');
    }

    // Add current_position (TIER-1 FIX #3)
    if (!(await columnExists('current_position'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN current_position VARCHAR(20) DEFAULT 'flat'`
      );
      console.log('✅ Added current_position column');
    } else {
      console.log('✅ current_position column already exists');
    }

    // Add entry_bar_index (TIER-1 FIX #3)
    if (!(await columnExists('entry_bar_index'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN entry_bar_index INTEGER`
      );
      console.log('✅ Added entry_bar_index column');
    } else {
      console.log('✅ entry_bar_index column already exists');
    }

    // Add bars_since_entry (TIER-1 FIX #4)
    if (!(await columnExists('bars_since_entry'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN bars_since_entry INTEGER DEFAULT 0`
      );
      console.log('✅ Added bars_since_entry column');
    } else {
      console.log('✅ bars_since_entry column already exists');
    }

    // Add bullmq_job_id (Phase 4.3)
    if (!(await columnExists('bullmq_job_id'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN bullmq_job_id VARCHAR(255)`
      );
      console.log('✅ Added bullmq_job_id column');
    } else {
      console.log('✅ bullmq_job_id column already exists');
    }

    // Add consecutive_losses (CRITICAL FIX: Per-deployment consecutive loss tracking)
    if (!(await columnExists('consecutive_losses'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN consecutive_losses INTEGER DEFAULT 0`
      );
      console.log('✅ Added consecutive_losses column');
    } else {
      console.log('✅ consecutive_losses column already exists');
    }

    // Add last_loss_time (CRITICAL FIX: Timestamp of last loss)
    if (!(await columnExists('last_loss_time'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN last_loss_time TIMESTAMP WITH TIME ZONE`
      );
      console.log('✅ Added last_loss_time column');
    } else {
      console.log('✅ last_loss_time column already exists');
    }

    // Add paused_until (Timestamp when pause expires)
    if (!(await columnExists('paused_until'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN paused_until TIMESTAMP WITH TIME ZONE`
      );
      console.log('✅ Added paused_until column');
    } else {
      console.log('✅ paused_until column already exists');
    }

    // Add parameters (Strategy parameters and ensemble configuration)
    if (!(await columnExists('parameters'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN parameters JSONB DEFAULT '{}'::jsonb`
      );
      console.log('✅ Added parameters column');
    } else {
      console.log('✅ parameters column already exists');
    }

    // Add tsn_overrides (Per-deployment TSN filter overrides)
    if (!(await columnExists('tsn_overrides'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN tsn_overrides JSONB DEFAULT '{}'::jsonb`
      );
      console.log('✅ Added tsn_overrides column');
    } else {
      console.log('✅ tsn_overrides column already exists');
    }

    // Add timeframe column (required for Signal Generator)
    if (!(await columnExists('timeframe'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN timeframe VARCHAR(20) DEFAULT '5m'`
      );
      console.log('✅ Added timeframe column');
    } else {
      console.log('✅ timeframe column already exists');
    }

    // Phase 5.6: Add warmup_until column (63-day warm-up rule)
    if (!(await columnExists('warmup_until'))) {
      await pool.query(
        `ALTER TABLE ${tableName} 
         ADD COLUMN warmup_until DATE`
      );
      console.log('✅ Added warmup_until column (Phase 5.6: 63-Day Warm-up Rule)');
    } else {
      console.log('✅ warmup_until column already exists');
    }

    // Phase 5.4: Add backtest_run_id column (links deployment to backtest)
    if (!(await columnExists('backtest_run_id'))) {
      // Check if backtest_runs table exists for foreign key
      const backtestRunsExists = await tableExists(pool, 'backtest_runs');
      if (backtestRunsExists) {
        await pool.query(
          `ALTER TABLE ${tableName} 
           ADD COLUMN backtest_run_id INTEGER REFERENCES backtest_runs(id) ON DELETE SET NULL`
        );
        console.log('✅ Added backtest_run_id column (with foreign key)');
      } else {
        await pool.query(
          `ALTER TABLE ${tableName} 
           ADD COLUMN backtest_run_id INTEGER`
        );
        console.log('✅ Added backtest_run_id column (no foreign key - backtest_runs table not found)');
      }
    } else {
      console.log('✅ backtest_run_id column already exists');
    }

    // Add other deployment columns that may be missing
    const additionalColumns = [
      { name: 'run_id', type: 'INTEGER' },
      { name: 'result_id', type: 'INTEGER' },
      { name: 'strategy_name', type: 'VARCHAR(255)' },
      { name: 'sharpe_ratio', type: 'DECIMAL(10,4)' },
      { name: 'pnl', type: 'DECIMAL(15,2)' },
      { name: 'max_drawdown', type: 'DECIMAL(10,4)' },
      { name: 'win_rate', type: 'DECIMAL(5,2)' },
      { name: 'trades', type: 'INTEGER' },
      { name: 'status', type: 'VARCHAR(50)' },
      { name: 'created_by', type: 'VARCHAR(255)' }
    ];

    for (const col of additionalColumns) {
      if (!(await columnExists(col.name))) {
        try {
          await pool.query(
            `ALTER TABLE ${tableName} 
             ADD COLUMN ${col.name} ${col.type}`
          );
          console.log(`✅ Added ${col.name} column`);
        } catch (error) {
          console.log(`⚠️  Could not add ${col.name} column: ${error.message}`);
        }
      }
    }

    // Create indexes for Signal Generator columns
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_strategy_deployments_snapshot_id ON ${tableName}(snapshot_id)`
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_strategy_deployments_current_position ON ${tableName}(current_position)`
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_strategy_deployments_bullmq_job_id ON ${tableName}(bullmq_job_id)`
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_strategy_deployments_consecutive_losses ON ${tableName}(consecutive_losses)`
    );
    console.log('✅ Created indexes for Signal Generator columns');

  } catch (error) {
    console.error(`❌ Error adding Signal Generator columns to ${tableName}:`, error);
    throw error;
  }
};

// Phase 5.8: TSN Filter Database Tables
/**
 * Create tsn_filter_results table
 * Logs all TSN filter check results for auditing and analysis
 */
const createTsnFilterResultsTable = async (pool) => {
  const tableName = 'tsn_filter_results';
  
  if (await tableExists(pool, tableName)) {
    console.log(`✅ Table ${tableName} already exists`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      deployment_id INTEGER NOT NULL REFERENCES strategy_deployments(id) ON DELETE CASCADE,
      signal_id VARCHAR(255),
      filter_name VARCHAR(100) NOT NULL, -- 'ADX', 'SESSION', 'VIX', 'CONSECUTIVE_LOSS', 'ATR_SPIKE'
      blocked BOOLEAN NOT NULL,
      reason TEXT,
      filter_value DECIMAL(10,4), -- ADX value, VIX value, ATR ratio, etc.
      threshold_value DECIMAL(10,4), -- Threshold that triggered block
      action_taken VARCHAR(50), -- 'BLOCKED', 'PAUSED', 'HALVED_SIZE'
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
    
    CREATE INDEX IF NOT EXISTS idx_tsn_filter_results_deployment_id ON ${tableName}(deployment_id);
    CREATE INDEX IF NOT EXISTS idx_tsn_filter_results_created_at ON ${tableName}(created_at);
    CREATE INDEX IF NOT EXISTS idx_tsn_filter_results_filter_name ON ${tableName}(filter_name);
    CREATE INDEX IF NOT EXISTS idx_tsn_filter_results_blocked ON ${tableName}(blocked);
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
 * Create tsn_filter_state table
 * Tracks TSN filter state per deployment (redundant with strategy_deployments but useful for separate tracking)
 */
const createTsnFilterStateTable = async (pool) => {
  const tableName = 'tsn_filter_state';
  
  if (await tableExists(pool, tableName)) {
    console.log(`✅ Table ${tableName} already exists`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      deployment_id INTEGER NOT NULL UNIQUE REFERENCES strategy_deployments(id) ON DELETE CASCADE,
      consecutive_losses INTEGER DEFAULT 0,
      paused_until TIMESTAMP WITH TIME ZONE,
      pause_reason VARCHAR(255),
      last_reset_at TIMESTAMP WITH TIME ZONE,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
    
    CREATE INDEX IF NOT EXISTS idx_tsn_filter_state_deployment_id ON ${tableName}(deployment_id);
    CREATE INDEX IF NOT EXISTS idx_tsn_filter_state_paused_until ON ${tableName}(paused_until);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName} with indexes`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// ============================================================================
// Forecast Engine Database Tables (Phase 1.5)
// ============================================================================

// Phase 1.5.1: Forecast Instruments Table
const createForecastInstrumentsTable = async (pool) => {
  const tableName = 'forecast_instruments';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      root VARCHAR(10) NOT NULL,
      symbol VARCHAR(50) NOT NULL,
      enabled BOOLEAN DEFAULT TRUE,
      priority INTEGER DEFAULT 0,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      UNIQUE(root, symbol)
    );
    
    CREATE INDEX IF NOT EXISTS idx_forecast_instruments_enabled ON ${tableName}(enabled);
    CREATE INDEX IF NOT EXISTS idx_forecast_instruments_priority ON ${tableName}(priority);
    
    -- Insert default instruments
    INSERT INTO ${tableName} (root, symbol, enabled, priority) VALUES
      ('ES', 'ES', TRUE, 100),
      ('NQ', 'NQ', TRUE, 90),
      ('RTY', 'RTY', TRUE, 80),
      ('CL', 'CL', TRUE, 70),
      ('GC', 'GC', TRUE, 60)
    ON CONFLICT (root, symbol) DO NOTHING;
  `;

  try {
    await pool.query(query);
    console.log(`✅ Created table: ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error.message);
    throw error;
  }
};

// Phase 1.5.2: Forecast History Table
const createForecastHistoryTable = async (pool) => {
  const tableName = 'forecast_history';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      symbol VARCHAR(50) NOT NULL,
      timeframe VARCHAR(20) NOT NULL,
      regime VARCHAR(50) NOT NULL,
      adx DECIMAL(10, 4),
      plus_di DECIMAL(10, 4),
      minus_di DECIMAL(10, 4),
      atr_ratio DECIMAL(10, 4),
      vix DECIMAL(10, 4),
      hurst_exponent DECIMAL(10, 6),
      adf_p_value DECIMAL(10, 6),
      adf_test_statistic DECIMAL(10, 4),
      confidence INTEGER,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );
    
    CREATE INDEX IF NOT EXISTS idx_forecast_history_symbol_timeframe ON ${tableName}(symbol, timeframe);
    CREATE INDEX IF NOT EXISTS idx_forecast_history_created_at ON ${tableName}(created_at);
    CREATE INDEX IF NOT EXISTS idx_forecast_history_regime ON ${tableName}(regime);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Created table: ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error.message);
    throw error;
  }
};

// Phase 1.5.3: Forecast Regime Changes Table (Tier-2 Enhancement #5)
const createForecastRegimeChangesTable = async (pool) => {
  const tableName = 'forecast_regime_changes';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      symbol VARCHAR(50) NOT NULL,
      timeframe VARCHAR(20) NOT NULL,
      previous_regime VARCHAR(50) NOT NULL,
      new_regime VARCHAR(50) NOT NULL,
      confidence INTEGER,
      adx DECIMAL(10, 4),
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );
    
    CREATE INDEX IF NOT EXISTS idx_regime_changes_symbol_timeframe ON ${tableName}(symbol, timeframe);
    CREATE INDEX IF NOT EXISTS idx_regime_changes_created_at ON ${tableName}(created_at);
    CREATE INDEX IF NOT EXISTS idx_regime_changes_new_regime ON ${tableName}(new_regime);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Created table: ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error.message);
    throw error;
  }
};

// Phase 5.5: Create alpha_research_logs table for tracking weekly research history
const createAlphaResearchLogsTable = async (pool) => {
  const tableName = 'alpha_research_logs';
  
  // Check if table exists
  if (await tableExists(pool, tableName)) {
    console.log(`✅ Table ${tableName} already exists`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      research_type VARCHAR(50) NOT NULL DEFAULT 'weekly',
      triggered_at TIMESTAMPTZ NOT NULL,
      data_freshness_status VARCHAR(20) NOT NULL, -- 'fresh' or 'stale'
      data_last_update TIMESTAMPTZ,
      days_since_last_update INTEGER,
      total_data_rows BIGINT,
      status VARCHAR(50) NOT NULL DEFAULT 'triggered', -- 'triggered', 'running', 'completed', 'failed'
      research_job_id VARCHAR(255), -- BullMQ job ID
      report_job_id VARCHAR(255), -- Report generation job ID
      strategies_tested INTEGER DEFAULT 0,
      strategies_survived INTEGER DEFAULT 0,
      oos_survivors INTEGER DEFAULT 0,
      rejection_reasons JSONB, -- Store rejection statistics
      error_message TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    
    CREATE INDEX idx_alpha_research_logs_triggered_at ON ${tableName}(triggered_at DESC);
    CREATE INDEX idx_alpha_research_logs_status ON ${tableName}(status);
    CREATE INDEX idx_alpha_research_logs_research_type ON ${tableName}(research_type);
    CREATE INDEX idx_alpha_research_logs_research_job_id ON ${tableName}(research_job_id);
    
    CREATE OR REPLACE FUNCTION update_alpha_research_logs_updated_at()
    RETURNS TRIGGER AS $$
    BEGIN
      NEW.updated_at = NOW();
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    
    CREATE TRIGGER alpha_research_logs_updated_at
    BEFORE UPDATE ON ${tableName}
    FOR EACH ROW
    EXECUTE FUNCTION update_alpha_research_logs_updated_at();
  `;

  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName} with indexes and trigger`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// ============================================================================
// Phase 4.1: Backtester Database Tables
// Note: Some tables already exist from Phase 3.1, adding missing ones here
// ============================================================================

/**
 * Create backtest_trades table - Store individual trades from backtest
 */
const createBacktestTradesTable = async (pool) => {
  const tableName = 'backtest_trades';
  if (await tableExists(pool, tableName)) {
    console.log(`✅ Table ${tableName} already exists`);
    return;
  }

  // Check if backtest_runs table exists (required for foreign key)
  const backtestRunsExists = await tableExists(pool, 'backtest_runs');
  if (!backtestRunsExists) {
    throw new Error('backtest_runs table must exist before creating backtest_trades table.');
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      backtest_run_id INTEGER NOT NULL REFERENCES backtest_runs(id) ON DELETE CASCADE,
      trade_id VARCHAR(255) NOT NULL, -- Unique trade identifier within backtest
      
      -- Trade details
      symbol VARCHAR(50) NOT NULL,
      direction VARCHAR(10) NOT NULL, -- 'LONG' or 'SHORT'
      entry_date TIMESTAMP WITH TIME ZONE NOT NULL,
      exit_date TIMESTAMP WITH TIME ZONE,
      entry_price DECIMAL(12, 4) NOT NULL,
      exit_price DECIMAL(12, 4),
      quantity INTEGER NOT NULL,
      
      -- P&L
      pnl DECIMAL(15, 2),
      pnl_percent DECIMAL(10, 4),
      commission DECIMAL(10, 2) DEFAULT 0,
      slippage DECIMAL(10, 4) DEFAULT 0,
      total_cost DECIMAL(10, 2) DEFAULT 0,
      
      -- R-Multiple (Phase 2.5)
      initial_risk DECIMAL(12, 4),
      r_multiple DECIMAL(12, 4),
      r_category VARCHAR(10), -- 'R<1', 'R1+', 'R2+', 'R3+'
      
      -- Context
      regime VARCHAR(50), -- Forecast Engine regime at entry
      entry_bar_index INTEGER, -- Bar index in backtest sequence
      exit_bar_index INTEGER,
      holding_period_bars INTEGER,
      
      -- Metadata
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      UNIQUE(backtest_run_id, trade_id)
    );
    
    CREATE INDEX IF NOT EXISTS idx_backtest_trades_run_id ON ${tableName}(backtest_run_id);
    CREATE INDEX IF NOT EXISTS idx_backtest_trades_entry_date ON ${tableName}(entry_date);
    CREATE INDEX IF NOT EXISTS idx_backtest_trades_symbol ON ${tableName}(symbol);
    CREATE INDEX IF NOT EXISTS idx_backtest_trades_r_category ON ${tableName}(r_category);
    CREATE INDEX IF NOT EXISTS idx_backtest_trades_regime ON ${tableName}(regime);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName} with indexes`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Note: createBacktestMetricsTable already exists from Phase 3.1
// It stores summary metrics (one row per backtest run).
// For time-series metrics (equity curve, drawdown, etc.), we may need to:
// 1. Add columns to the existing table, or
// 2. Create a separate backtest_metrics_time_series table
// This will be addressed in Phase 4.2 when implementing visualizations.

/**
 * Create backtest_validations table - Store validation results
 */
const createBacktestValidationsTable = async (pool) => {
  const tableName = 'backtest_validations';
  if (await tableExists(pool, tableName)) {
    console.log(`✅ Table ${tableName} already exists`);
    return;
  }

  // Check if backtest_runs table exists (required for foreign key)
  const backtestRunsExists = await tableExists(pool, 'backtest_runs');
  if (!backtestRunsExists) {
    throw new Error('backtest_runs table must exist before creating backtest_validations table.');
  }

  const query = `
    CREATE TABLE ${tableName} (
      id SERIAL PRIMARY KEY,
      backtest_run_id INTEGER NOT NULL REFERENCES backtest_runs(id) ON DELETE CASCADE,
      
      -- Validation type
      validation_type VARCHAR(50) NOT NULL, -- 'monte_carlo', 'walk_forward', 'parameter_stability', 'dark_forest', 'regime_analysis'
      status VARCHAR(50) NOT NULL, -- 'passed', 'failed', 'warning'
      
      -- Results
      results JSONB NOT NULL, -- Validation-specific results
      pass_criteria JSONB, -- Criteria used for validation
      
      -- Metadata
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      UNIQUE(backtest_run_id, validation_type)
    );
    
    CREATE INDEX IF NOT EXISTS idx_backtest_validations_run_id ON ${tableName}(backtest_run_id);
    CREATE INDEX IF NOT EXISTS idx_backtest_validations_type ON ${tableName}(validation_type);
    CREATE INDEX IF NOT EXISTS idx_backtest_validations_status ON ${tableName}(status);
  `;

  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName} with indexes`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Phase 2.1.1: Create data_bars table (Lean Bar Data - Fast Queries)
const createDataBarsTable = async (pool) => {
  const tableName = 'data_bars';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      symbol VARCHAR(20) NOT NULL,
      timeframe VARCHAR(20) NOT NULL,
      ts TIMESTAMPTZ NOT NULL,
      o NUMERIC(20,8) NOT NULL,
      h NUMERIC(20,8) NOT NULL,
      l NUMERIC(20,8) NOT NULL,
      c NUMERIC(20,8) NOT NULL,
      volume BIGINT NOT NULL,
      future_id UUID REFERENCES futures(id),
      PRIMARY KEY (symbol, timeframe, ts)
    );
  `;
  
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    
    // Create indexes
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_data_bars_lookup ON ${tableName}(symbol, timeframe, ts DESC)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_data_bars_future_id ON ${tableName}(future_id)`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Phase 2.1.1: Create new data_snapshots table (Metadata - One Row Per Ingestion Run)
const createDataSnapshotsTablePhase21 = async (pool) => {
  const tableName = 'data_snapshots';
  
  // Check if the new structure columns exist
  const checkColumn = async (columnName) => {
    const result = await pool.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.columns 
        WHERE table_name = $1 AND column_name = $2
      )`,
      [tableName, columnName]
    );
    return result.rows[0].exists;
  };

  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists. Checking if Phase 2.1.1 structure is applied...`);
    
    // Check if it has the new structure (future_id, source_file, etc.)
    const hasFutureId = await checkColumn('future_id');
    const hasSourceFile = await checkColumn('source_file');
    
    if (hasFutureId && hasSourceFile) {
      console.log(`✅ Table ${tableName} already has Phase 2.1.1 structure.`);
      // Ensure indexes exist
      try {
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_data_snapshots_future ON ${tableName}(future_id, timeframe)`);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_data_snapshots_symbol_timeframe ON ${tableName}(symbol, timeframe)`);
        console.log(`✅ Verified indexes for ${tableName}`);
      } catch (error) {
        // Indexes might already exist, continue
        console.log(`ℹ️  Indexes check completed for ${tableName}`);
      }
      return;
    } else {
      console.log(`⚠️  Table ${tableName} exists but doesn't have Phase 2.1.1 structure.`);
      console.log(`⚠️  Note: This migration assumes you're keeping the old structure for backward compatibility.`);
      console.log(`⚠️  The new structure will be created alongside if needed.`);
      
      // Try to add new columns if table exists but doesn't have them
      if (!hasFutureId) {
        try {
          await pool.query(`ALTER TABLE ${tableName} ADD COLUMN future_id UUID REFERENCES futures(id)`);
          console.log(`✅ Added future_id column to ${tableName}`);
        } catch (error) {
          console.log(`ℹ️  Could not add future_id: ${error.message}`);
        }
      }
      
      if (!hasSourceFile) {
        try {
          await pool.query(`ALTER TABLE ${tableName} ADD COLUMN source_file VARCHAR(500)`);
          console.log(`✅ Added source_file column to ${tableName}`);
        } catch (error) {
          console.log(`ℹ️  Could not add source_file: ${error.message}`);
        }
      }
      
      // Create indexes
      try {
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_data_snapshots_future ON ${tableName}(future_id, timeframe) WHERE future_id IS NOT NULL`);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_data_snapshots_symbol_timeframe ON ${tableName}(symbol, timeframe)`);
      } catch (error) {
        console.log(`ℹ️  Index creation note: ${error.message}`);
      }
      return;
    }
  }

  // Create new table with Phase 2.1.1 structure
  const query = `
    CREATE TABLE ${tableName} (
      id BIGSERIAL PRIMARY KEY,
      future_id UUID REFERENCES futures(id),
      symbol VARCHAR(20) NOT NULL,
      timeframe VARCHAR(20) NOT NULL,
      source_file VARCHAR(500) NOT NULL,
      from_date TIMESTAMPTZ NOT NULL,
      to_date TIMESTAMPTZ NOT NULL,
      bar_count INTEGER NOT NULL,
      data_hash CHAR(64),
      redis_key VARCHAR(255),
      parquet_file_path VARCHAR(500),
      is_native BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(symbol, timeframe, source_file, from_date, to_date)
    );
  `;
  
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName} with Phase 2.1.1 structure`);
    
    // Create indexes
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_data_snapshots_future ON ${tableName}(future_id, timeframe)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_data_snapshots_symbol_timeframe ON ${tableName}(symbol, timeframe)`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Phase 2.1.1: Create ingestion_runs table (Audit Trail & Retry Tracking)
const createIngestionRunsTable = async (pool) => {
  const tableName = 'ingestion_runs';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    // Ensure indexes exist
    try {
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_ingestion_runs_status ON ${tableName}(status, started_at)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_ingestion_runs_job_id ON ${tableName}(job_id)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_ingestion_runs_future ON ${tableName}(future_id, timeframe) WHERE future_id IS NOT NULL`);
      console.log(`✅ Verified indexes for ${tableName}`);
    } catch (error) {
      console.log(`ℹ️  Index verification for ${tableName}: ${error.message}`);
    }
    return;
  }

  const query = `
    CREATE TABLE ${tableName} (
      id BIGSERIAL PRIMARY KEY,
      job_id VARCHAR(100) UNIQUE,
      future_id UUID REFERENCES futures(id),
      symbol VARCHAR(20) NOT NULL,
      timeframe VARCHAR(20) NOT NULL,
      file_path TEXT NOT NULL,
      status VARCHAR(20) DEFAULT 'running',
      rows_processed BIGINT DEFAULT 0,
      rows_skipped BIGINT DEFAULT 0,
      started_at TIMESTAMPTZ DEFAULT NOW(),
      completed_at TIMESTAMPTZ,
      error_text TEXT,
      snapshot_id BIGINT REFERENCES data_snapshots(id)
    );
  `;
  
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName}`);
    
    // Create indexes
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_ingestion_runs_status ON ${tableName}(status, started_at)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_ingestion_runs_job_id ON ${tableName}(job_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_ingestion_runs_future ON ${tableName}(future_id, timeframe)`);
    console.log(`✅ Created indexes for ${tableName}`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

// Phase 2.1.1: Update futures table with additional columns
const updateFuturesTablePhase21 = async (pool) => {
  const tableName = 'futures';
  
  if (!(await tableExists(pool, tableName))) {
    console.log(`⚠️  Table ${tableName} does not exist. Skipping Phase 2.1.1 updates.`);
    return;
  }

  // Helper function to check if column exists
  const columnExists = async (columnName) => {
    const result = await pool.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.columns 
        WHERE table_name = $1 AND column_name = $2
      )`,
      [tableName, columnName]
    );
    return result.rows[0].exists;
  };

  console.log(`📊 Updating ${tableName} table for Phase 2.1.1...`);

  // Add uuid column (if doesn't exist - note: id is already UUID, so this might be redundant)
  // The spec says to add uuid UUID, but id is already UUID. We'll check if a separate uuid column is needed.
  // Actually, looking at the spec more carefully, it seems like they want a uuid column separate from id.
  // But since id is already UUID and unique, we'll add uuid only if it doesn't exist.
  if (!(await columnExists('uuid'))) {
    try {
      await pool.query(`ALTER TABLE ${tableName} ADD COLUMN uuid UUID DEFAULT gen_random_uuid() UNIQUE`);
      console.log(`✅ Added uuid column to ${tableName}`);
    } catch (error) {
      // If unique constraint fails, try without it (in case of existing nulls)
      try {
        await pool.query(`ALTER TABLE ${tableName} ADD COLUMN uuid UUID`);
        await pool.query(`UPDATE ${tableName} SET uuid = gen_random_uuid() WHERE uuid IS NULL`);
        await pool.query(`ALTER TABLE ${tableName} ADD CONSTRAINT ${tableName}_uuid_unique UNIQUE (uuid)`);
        console.log(`✅ Added uuid column to ${tableName} (with constraint)`);
      } catch (error2) {
        console.log(`ℹ️  Could not add uuid column: ${error2.message}`);
      }
    }
  } else {
    console.log(`✅ uuid column already exists in ${tableName}`);
  }

  // Add root_symbol column
  if (!(await columnExists('root_symbol'))) {
    await pool.query(`ALTER TABLE ${tableName} ADD COLUMN root_symbol VARCHAR(10)`);
    // Update root_symbol from ticker if null
    await pool.query(`UPDATE ${tableName} SET root_symbol = ticker WHERE root_symbol IS NULL`);
    console.log(`✅ Added root_symbol column to ${tableName}`);
  } else {
    console.log(`✅ root_symbol column already exists in ${tableName}`);
  }

  // Add min30_processed column
  if (!(await columnExists('min30_processed'))) {
    await pool.query(`ALTER TABLE ${tableName} ADD COLUMN min30_processed BOOLEAN DEFAULT FALSE`);
    console.log(`✅ Added min30_processed column to ${tableName}`);
  } else {
    console.log(`✅ min30_processed column already exists in ${tableName}`);
  }

  // Add min30_last_date column
  if (!(await columnExists('min30_last_date'))) {
    await pool.query(`ALTER TABLE ${tableName} ADD COLUMN min30_last_date TIMESTAMPTZ`);
    console.log(`✅ Added min30_last_date column to ${tableName}`);
  } else {
    console.log(`✅ min30_last_date column already exists in ${tableName}`);
  }

  // Add updated_at column
  if (!(await columnExists('updated_at'))) {
    await pool.query(`ALTER TABLE ${tableName} ADD COLUMN updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP`);
    console.log(`✅ Added updated_at column to ${tableName}`);
  } else {
    console.log(`✅ updated_at column already exists in ${tableName}`);
  }

  // Add first_rate_symbol column
  if (!(await columnExists('first_rate_symbol'))) {
    await pool.query(`ALTER TABLE ${tableName} ADD COLUMN first_rate_symbol VARCHAR(50)`);
    console.log(`✅ Added first_rate_symbol column to ${tableName}`);
  } else {
    console.log(`✅ first_rate_symbol column already exists in ${tableName}`);
  }

  console.log(`✅ Completed Phase 2.1.1 updates to ${tableName} table`);
};

const main = async () => {
  try {
    // Setup EST timezone first
    await setupESTTimezone(pool);
    
    // Create all tables
    // Note: Order matters - create stock_data before tables that reference it
    await createUsersTable(pool);
    await createOptionCycleDatesTable(pool);
    await createOptionOhlcDataTable(pool);
    await create20minMassiveStockHistoryTable(pool);
    await createDailyMassiveStockHistoryTable(pool);
    // Phase 3.1: Create indexes for daily_massive_stock_history (works even if table already exists)
    await createDailyMassiveStockHistoryIndexes(pool);
    
    // Phase 0: Create multi-timeframe tables (1m, 5m, 15m, 1h)
    console.log('\n📊 Phase 0: Creating multi-timeframe data ingestion tables...');
    await createMin5MassiveStockHistoryTable(pool);  // HIGHEST PRIORITY
    await createMin15MassiveStockHistoryTable(pool); // HIGH PRIORITY
    await createHour1MassiveStockHistoryTable(pool);
    await createMin1MassiveStockHistoryTable(pool);  // Lower priority - high volume
    
    // Phase 0: Create futures history table for Run Engine
    console.log('\n📊 Phase 0: Creating futures history table for Run Engine...');
    await createMin5MassiveFutureHistoryTable(pool);
    
    // Create stock_data early since other tables depend on it
    await createStockDataTable(pool);
    // Phase 3.1: Create indexes for stock_data now that it exists
    await createStockDataIndexes(pool);
    // Phase 0: Update stock_data with multi-timeframe processing flags
    await updateStockDataTableForMultiTimeframe(pool);
    
    // Phase 0: Create US Index Futures, Futures, and Major ETFs tables
    console.log('\n📊 Phase 0: Creating US Index Futures, Futures, and Major ETFs tables...');
    await createUsIndexFuturesTable(pool);
    await createFuturesTable(pool);
    await createMajorEtfsTable(pool);
    await createUsIndexFuturesHistoryTables(pool);
    await createFuturesHistoryTables(pool);
    await createMajorEtfsHistoryTables(pool);
    
    // Phase 2.3: Create Symbol Processing State table (for Alpha Miner data ingestion resume support)
    console.log('\n📊 Phase 2.3: Creating Symbol Processing State table...');
    await createSymbolProcessingStateTable(pool);
    
    // Now create tables that reference stock_data
    await createDataValidationMassiveTable(pool);
    await createMarketCalendarTable(pool);
    await createVolumePriceBucketsTable(pool);
    await createVolumeLevelsTable(pool);
    await createVolumeLimitsTable(pool);
    await createStockQualityScoresTable(pool);
    await createJobExecutionsTable(pool);
    await createStockProcessingStatusTable(pool);
    await createJobDependenciesTable(pool);
    await createJobProcessesTable(pool);
    await createScriptSchedulesTable(pool);
    await createQueueHealthTable(pool);
    await createStockPatterns(pool);
    await createStockPriceLevelScoresTable(pool);
    
    // Phase 2: Category-based scheduling tables
    console.log('\n📊 Creating category-based scheduling tables...');
    await createScriptCategoriesTable(pool);
    await createCategoryExecutionsTable(pool);
    
    // Phase 5: Error Handling & Recovery tables
    console.log('\n🔄 Creating Phase 5: Error Handling & Recovery tables...');
    await createPhase5Tables(pool);
    
    // Flow Management tables
    console.log('\n🔄 Creating Flow Management tables...');
    await createFlowMetadataTable(pool);
    await createFlowDependenciesTable(pool);
    await createFlowRelationshipsTable(pool);
    await createFlowProvidersTable(pool);
    await createFlowCrossDependenciesTable(pool);
    
    // Enhanced Flow Management tables for Phase 1
    console.log('\n📊 Creating Enhanced Flow Management tables for Phase 1...');
    await createFlowTemplatesTable(pool);
    await createFlowDependenciesEnhancedTable(pool);
    await createFlowAuditTable(pool);
    await createFlowAnalyticsTable(pool);
    
    // Phase 2: Flow Execution History table (enhanced)
    console.log('\n📊 Creating/Enhancing Flow Execution History table (Phase 2)...');
    await createFlowExecutionHistoryTable(pool);
    
    // Phase 2: Trade Hub - Risk Engine tables
    console.log('\n📊 Phase 2: Creating Trade Hub Risk Engine tables...');
    await createRiskEngineDecisionsTable(pool);
    await createEmergencyFlattenLogsTable(pool);
    
    // Phase 3: Trade Hub - Order & Position tables
    console.log('\n📊 Phase 3: Creating Trade Hub Order & Position tables...');
    await createIbkrOrdersTable(pool);
    await createIbkrPositionsTable(pool);
    
    // Foundation - Strategy Registry Tables (Phase 1.2)
    console.log('\n📊 Foundation: Creating Strategy Registry tables (Phase 1.2)...');
    await createStrategiesTable(pool);
    await createStrategyDeploymentsFoundationTable(pool);
    await createPositionsFoundationTable(pool);
    await createStrategyLivePnLTable(pool);
    
    // Phase 4.4: Signal Generator Tables
    console.log('\n📊 Phase 4.4: Creating Signal Generator tables...');
    await createTradeSignalsTable(pool);
    await addSignalGenColumnsToDeployments(pool);
    
    // Phase 10.2: Signal Quality Metrics Table
    console.log('\n📊 Phase 10.2: Creating Signal Quality Metrics table...');
    await createSignalQualityMetricsTable(pool);
    
    // Phase 5.8: TSN Filter Database Tables
    console.log('\n📊 Phase 5.8: Creating TSN Filter database tables...');
    await createTsnFilterResultsTable(pool);
    await createTsnFilterStateTable(pool);
    
    // Phase 6: Brutal OOS Enforcement - Update strategies table
    console.log('\n📊 Phase 6: Updating strategies table for OOS enforcement...');
    await createStrategiesTable(pool); // This will add Phase 6 columns if table exists
    
    // Phase 2.5: R-Multiple Calculation & Reporting - Update tables
    console.log('\n📊 Phase 2.5: Updating tables for R-Multiple columns...');
    await createStrategiesTable(pool); // This will add Phase 2.5 R-Multiple columns if table exists
    await createStrategyLivePnLTable(pool); // This will add Phase 2.5 R-Multiple columns if table exists
    
    // Phase 5.5: Alpha Research Logs table for tracking weekly research history
    console.log('\n📊 Phase 5.5: Creating Alpha Research Logs table...');
    await createAlphaResearchLogsTable(pool);
    
    // Phase 1.5: Forecast Engine Database Tables
    console.log('\n📊 Phase 1.5: Creating Forecast Engine database tables...');
    await createForecastInstrumentsTable(pool);
    await createForecastHistoryTable(pool);
    await createForecastRegimeChangesTable(pool);
    
    // Phase 4.1: Backtester Database Tables
    // Note: backtest_runs and backtest_shadow_mode already exist from Phase 3.1
    console.log('\n📊 Phase 4.1: Creating Backtester database tables...');
    await createBacktestRunsTable(pool); // Phase 3.1 function (already exists)
    await createBacktestTradesTable(pool); // Phase 4.1: New table
    await createBacktestMetricsTable(pool); // Phase 4.1: New table
    await createBacktestValidationsTable(pool); // Phase 4.1: New table
    await createBacktestShadowModeTable(pool); // Phase 3.1 function (already exists)
    
    // Phase 2.1.1: First Rate Data Ingestion Pipeline - Database Schema Migration
    console.log('\n📊 Phase 2.1.1: Creating First Rate Data Ingestion tables...');
    await createDataBarsTable(pool);
    await createDataSnapshotsTablePhase21(pool);
    await createIngestionRunsTable(pool);
    await updateFuturesTablePhase21(pool);
    
    console.log('✅ All tables created with EST timezone configuration');
  } catch (error) {
    console.error('Error:', error);
  } finally {
    pool.end();
  }
};

main();