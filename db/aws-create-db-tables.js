const { Pool } = require('pg');
const dotenv = require('dotenv');

// Load environment variables
dotenv.config();

console.log('Started - Create Tables');

const environment = 'production';

const config = {
  production: {
    user: process.env.DB_USER_AWS,
    host: process.env.DB_HOST_AWS,
    database: process.env.DB_NAME_AWS,
    password: process.env.DB_PASSWORD_AWS,
    port: process.env.DB_PORT_AWS,
    ssl: false // Ensure SSL is disabled if not used
  },
  development: {
    user: process.env.DB_USER_LOCAL,
    host: process.env.DB_HOST_LOCAL,
    database: process.env.DB_NAME_LOCAL,
    password: process.env.DB_PASSWORD_LOCAL,
    port: process.env.DB_PORT_LOCAL,
    ssl: false // Ensure SSL is disabled if not used
  }
};

const dbConfig = config[environment];

const pool = new Pool({
  ...dbConfig,
  // Set timezone to EST for consistent scheduling
  options: `-c timezone=America/New_York`
});

// Function to setup EST timezone
const setupESTTimezone = async (pool) => {
  try {
    console.log('🕐 Setting up EST timezone...');
    
    // Set timezone for the current session
    await pool.query("SET timezone TO 'America/New_York';");
    
    // Set timezone for the database (persistent)
    await pool.query("ALTER DATABASE " + dbConfig.database + " SET timezone TO 'America/New_York';");
    
    // Verify timezone is set correctly
    const timezoneResult = await pool.query("SHOW timezone;");
    console.log(`✅ Database timezone set to: ${timezoneResult.rows[0].TimeZone}`);
    
  } catch (error) {
    console.error('❌ Error setting up EST timezone:', error);
    // Don't exit, just log the error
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

// option_cycle_calculations table
const createOptionCycleCalculationsTable = async (pool) => {
  const tableName = 'option_cycle_calculations';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, skipping creation.`);
    return;
  }

  const query = `
    CREATE TABLE option_cycle_calculations (
      id UUID PRIMARY KEY,
      option_cycle_id UUID NOT NULL,
      current_range NUMERIC NOT NULL,
      t20_mo_range NUMERIC NOT NULL,
      remaining_range NUMERIC NOT NULL,
      percent_fulfilled NUMERIC NOT NULL,
      calculation_date TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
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
    console.log(`Table ${tableName} already exists, ensuring indexes.`);
  } else {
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
  }
  try {
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_daily_massive_stock_history_trade_date_stock_id
      ON ${tableName}(trade_date, stock_id)
    `);
    console.log(`Ensured index idx_daily_massive_stock_history_trade_date_stock_id on ${tableName}`);
  } catch (indexError) {
    console.error(`Error creating index for ${tableName}:`, indexError);
  }
};

const createDataValidationMassiveTable = async (pool) => {
  const tableName = 'data_validation_massive';
  if (await tableExists(pool, tableName)) {
    console.log(`Table ${tableName} already exists, ensuring indexes.`);
  } else {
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
      console.error(`Error creating table ${tableName}:`, error);
    }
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
  } catch (indexError) {
    console.error(`Error creating indexes for ${tableName}:`, indexError);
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
  const tableName = 'volume_price_buckets';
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
      daily_last_date DATE,
      min20_last_date DATE,
      exclude BOOLEAN DEFAULT false,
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

// Main function to create all necessary tables
const main = async () => {
  console.log('Inside Main Const');
  try {
    // Setup EST timezone first
    await setupESTTimezone(pool);
    
    // Create all tables
    await createUsersTable(pool);
    await createOptionCycleCalculationsTable(pool);
    await create20minMassiveStockHistoryTable(pool);
    await createDailyMassiveStockHistoryTable(pool);
    await createDataValidationMassiveTable(pool);
    await createMarketCalendarTable(pool);
    await createVolumePriceBucketsTable(pool);
    await createVolumeLevelsTable(pool);
    await createVolumeLimitsTable(pool);
    await createStockQualityScoresTable(pool);
    await createStockDataTable(pool);
    
    console.log('✅ All tables created with EST timezone configuration');
  } catch (error) {
    console.error('Error:', error);
  } finally {
    pool.end();
  }
};

main();