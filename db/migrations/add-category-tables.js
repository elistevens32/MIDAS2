#!/usr/bin/env node

/**
 * Database Migration: Add Category Tables
 * 
 * This migration adds the category-based scheduling tables for Phase 2
 * of the scheduling consolidation plan.
 */

require('dotenv').config();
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
  const result = await pool.query(query, [tableName]);
  return result.rows[0].exists;
};

// Function to check if a column exists
const columnExists = async (pool, tableName, columnName) => {
  const query = `
    SELECT EXISTS (
      SELECT FROM information_schema.columns 
      WHERE table_schema = 'public'
      AND table_name = $1
      AND column_name = $2
    );
  `;
  const result = await pool.query(query, [tableName, columnName]);
  return result.rows[0].exists;
};

/**
 * Create script_categories table
 */
const createScriptCategoriesTable = async (pool) => {
  const tableName = 'script_categories';
  
  if (await tableExists(pool, tableName)) {
    console.log(`✅ Table ${tableName} already exists`);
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
      depends_on TEXT[], -- Array of category names this depends on
      is_enabled BOOLEAN DEFAULT true,
      manual_only BOOLEAN DEFAULT false,
      priority INTEGER DEFAULT 5,
      max_execution_time_minutes INTEGER DEFAULT 60,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
    
    -- Create indexes for performance
    CREATE INDEX idx_script_categories_name ON ${tableName}(category_name);
    CREATE INDEX idx_script_categories_enabled ON ${tableName}(is_enabled);
    CREATE INDEX idx_script_categories_priority ON ${tableName}(priority);
    
    -- Create trigger for updated_at
    CREATE OR REPLACE FUNCTION update_script_categories_updated_at()
    RETURNS TRIGGER AS $$
    BEGIN
        NEW.updated_at = NOW();
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    
    CREATE TRIGGER update_script_categories_updated_at
        BEFORE UPDATE ON ${tableName}
        FOR EACH ROW
        EXECUTE FUNCTION update_script_categories_updated_at();
  `;
  
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName} with indexes and triggers`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

/**
 * Enhance script_schedules table
 */
const enhanceScriptSchedulesTable = async (pool) => {
  const tableName = 'script_schedules';
  
  if (!(await tableExists(pool, tableName))) {
    console.log(`❌ Table ${tableName} does not exist - run 1-create-db-tables.js first`);
    throw new Error(`Table ${tableName} is required but does not exist`);
  }
  
  console.log(`🔧 Enhancing ${tableName} table...`);
  
  // Add category column
  if (!(await columnExists(pool, tableName, 'category'))) {
    console.log('➕ Adding category column...');
    await pool.query(`ALTER TABLE ${tableName} ADD COLUMN category VARCHAR(50)`);
  }
  
  // Add is_enabled column
  if (!(await columnExists(pool, tableName, 'is_enabled'))) {
    console.log('➕ Adding is_enabled column...');
    await pool.query(`ALTER TABLE ${tableName} ADD COLUMN is_enabled BOOLEAN DEFAULT true`);
  }
  
  // Add script_path column
  if (!(await columnExists(pool, tableName, 'script_path'))) {
    console.log('➕ Adding script_path column...');
    await pool.query(`ALTER TABLE ${tableName} ADD COLUMN script_path VARCHAR(255)`);
  }
  
  // Add last_dependency_check column
  if (!(await columnExists(pool, tableName, 'last_dependency_check'))) {
    console.log('➕ Adding last_dependency_check column...');
    await pool.query(`ALTER TABLE ${tableName} ADD COLUMN last_dependency_check TIMESTAMP`);
  }
  
  // Add dependency_status column
  if (!(await columnExists(pool, tableName, 'dependency_status'))) {
    console.log('➕ Adding dependency_status column...');
    await pool.query(`ALTER TABLE ${tableName} ADD COLUMN dependency_status VARCHAR(20) DEFAULT 'pending'`);
  }
  
  // Create indexes for new columns
  try {
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_script_schedules_category ON ${tableName}(category)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_script_schedules_enabled ON ${tableName}(is_enabled)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_script_schedules_dependency ON ${tableName}(dependency_status)`);
    console.log('✅ Created indexes for new columns');
  } catch (error) {
    console.log('⚠️ Some indexes may already exist:', error.message);
  }
  
  console.log(`✅ Enhanced ${tableName} table with category support`);
};

/**
 * Create category_executions table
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
      status VARCHAR(20) DEFAULT 'pending', -- pending, running, completed, failed
      started_at TIMESTAMP,
      completed_at TIMESTAMP,
      total_scripts INTEGER DEFAULT 0,
      completed_scripts INTEGER DEFAULT 0,
      failed_scripts INTEGER DEFAULT 0,
      dependency_wait_time INTEGER DEFAULT 0, -- seconds waited for dependencies
      error_message TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW(),
      
      UNIQUE(category_name, execution_date)
    );
    
    -- Create indexes for performance
    CREATE INDEX idx_category_executions_date ON ${tableName}(execution_date);
    CREATE INDEX idx_category_executions_status ON ${tableName}(category_name, status);
    CREATE INDEX idx_category_executions_category ON ${tableName}(category_name);
    
    -- Create trigger for updated_at
    CREATE OR REPLACE FUNCTION update_category_executions_updated_at()
    RETURNS TRIGGER AS $$
    BEGIN
        NEW.updated_at = NOW();
        RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    
    CREATE TRIGGER update_category_executions_updated_at
        BEFORE UPDATE ON ${tableName}
        FOR EACH ROW
        EXECUTE FUNCTION update_category_executions_updated_at();
  `;
  
  try {
    await pool.query(query);
    console.log(`✅ Created table ${tableName} with indexes and triggers`);
  } catch (error) {
    console.error(`❌ Error creating table ${tableName}:`, error);
    throw error;
  }
};

/**
 * Populate initial category data
 */
const populateInitialCategoryData = async (pool) => {
  console.log('📋 Populating initial category data...');
  
  const CategoryConfig = require('../../config/categoryConfig');
  const categoryConfig = new CategoryConfig();
  const categories = categoryConfig.getCategories();
  
  for (const [categoryName, config] of Object.entries(categories)) {
    try {
      const query = `
        INSERT INTO script_categories (
          category_name, display_name, description, execution_time, 
          timezone, depends_on, is_enabled, manual_only, priority, 
          max_execution_time_minutes
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (category_name) 
        DO UPDATE SET 
          display_name = EXCLUDED.display_name,
          description = EXCLUDED.description,
          execution_time = EXCLUDED.execution_time,
          timezone = EXCLUDED.timezone,
          depends_on = EXCLUDED.depends_on,
          is_enabled = EXCLUDED.is_enabled,
          manual_only = EXCLUDED.manual_only,
          priority = EXCLUDED.priority,
          max_execution_time_minutes = EXCLUDED.max_execution_time_minutes,
          updated_at = NOW()
      `;
      
      await pool.query(query, [
        categoryName,
        config.name,
        config.description,
        config.execution_time,
        config.timezone,
        config.depends_on || [],
        config.enabled,
        config.manual_only,
        config.priority,
        config.max_execution_time_minutes
      ]);
      
      console.log(`✅ Inserted/updated category: ${categoryName}`);
      
    } catch (error) {
      console.error(`❌ Error inserting category ${categoryName}:`, error);
      throw error;
    }
  }
  
  console.log('✅ Initial category data populated');
};

/**
 * Main migration function
 */
const runMigration = async () => {
  console.log('🚀 Starting Category Tables Migration...');
  console.log('=' .repeat(60));
  
  try {
    // Step 1: Create script_categories table
    console.log('\n📊 Step 1: Creating script_categories table...');
    await createScriptCategoriesTable(pool);
    
    // Step 2: Enhance script_schedules table
    console.log('\n📊 Step 2: Enhancing script_schedules table...');
    await enhanceScriptSchedulesTable(pool);
    
    // Step 3: Create category_executions table
    console.log('\n📊 Step 3: Creating category_executions table...');
    await createCategoryExecutionsTable(pool);
    
    // Step 4: Populate initial category data
    console.log('\n📊 Step 4: Populating initial category data...');
    await populateInitialCategoryData(pool);
    
    // Step 5: Validation
    console.log('\n📊 Step 5: Validating migration...');
    const categoriesCount = await pool.query('SELECT COUNT(*) FROM script_categories');
    const schedulesColumns = await pool.query(`
      SELECT column_name FROM information_schema.columns 
      WHERE table_name = 'script_schedules' AND column_name IN ('category', 'is_enabled', 'script_path')
    `);
    
    console.log(`✅ Migration completed successfully!`);
    console.log(`📊 Categories created: ${categoriesCount.rows[0].count}`);
    console.log(`📊 New columns added: ${schedulesColumns.rows.length}`);
    
  } catch (error) {
    console.error('❌ Migration failed:', error);
    throw error;
  } finally {
    await pool.end();
  }
};

// Run the migration
if (require.main === module) {
  runMigration().then(() => {
    console.log('🎉 Category tables migration completed successfully!');
    process.exit(0);
  }).catch(error => {
    console.error('❌ Migration failed:', error);
    process.exit(1);
  });
}

module.exports = { runMigration };
