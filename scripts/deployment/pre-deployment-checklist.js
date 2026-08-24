#!/usr/bin/env node

/**
 * Pre-Deployment Checklist Script
 * Phase 5: Production Deployment
 * 
 * Validates all prerequisites before production deployment
 */

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const redis = require('../../config/redisConfig');
const pool = require('../../config/dbConfig');
const { logger } = require('../../utils/logger');

// Check results
const checks = {
  total: 0,
  passed: 0,
  failed: 0,
  warnings: 0,
  errors: []
};

/**
 * Log check result
 */
function logCheck(category, name, passed, warning = false, error = null) {
  checks.total++;
  if (passed) {
    checks.passed++;
    console.log(`✅ [${category}] ${name}`);
  } else if (warning) {
    checks.warnings++;
    console.log(`⚠️  [${category}] ${name} - ${error || 'Warning'}`);
  } else {
    checks.failed++;
    checks.errors.push({ category, name, error: error?.message || 'Failed' });
    console.log(`❌ [${category}] ${name} - ${error?.message || 'Failed'}`);
  }
}

/**
 * Check Foundation: Shared Module
 */
async function checkSharedModule() {
  console.log('\n📦 Checking Foundation: Shared Module...\n');
  
  try {
    // Check directory exists
    const sharedDir = path.join(__dirname, '../../shared');
    const exists = fs.existsSync(sharedDir);
    logCheck('Foundation', 'Shared module directory exists', exists);
    
    if (exists) {
      // Check types directory
      const typesDir = path.join(sharedDir, 'types');
      const typesExists = fs.existsSync(typesDir);
      logCheck('Foundation', 'Types directory exists', typesExists);
      
      // Check key files
      const keyFiles = [
        'types/Signal.ts',
        'types/Strategy.ts',
        'types/OrderIntent.ts',
        'constants/redisKeys.ts',
        'constants/riskLimits.ts',
        'risk/positionSizing.ts'
      ];
      
      for (const file of keyFiles) {
        const filePath = path.join(sharedDir, file);
        const fileExists = fs.existsSync(filePath);
        logCheck('Foundation', `File exists: ${file}`, fileExists);
      }
    }
  } catch (error) {
    logCheck('Foundation', 'Shared module check', false, false, error);
  }
}

/**
 * Check Foundation: Database Schema
 */
async function checkDatabaseSchema() {
  console.log('\n📊 Checking Foundation: Database Schema...\n');
  
  try {
    // Check required tables
    const requiredTables = [
      'strategies',
      'strategy_deployments',
      'positions',
      'strategy_live_pnl'
    ];
    
    for (const table of requiredTables) {
      try {
        const result = await pool.query(`
          SELECT EXISTS (
            SELECT FROM information_schema.tables 
            WHERE table_schema = 'public' 
            AND table_name = $1
          )
        `, [table]);
        
        const exists = result.rows[0].exists;
        logCheck('Database', `Table exists: ${table}`, exists);
      } catch (error) {
        logCheck('Database', `Table check: ${table}`, false, false, error);
      }
    }
    
    // Check indexes
    try {
      const indexesResult = await pool.query(`
        SELECT indexname FROM pg_indexes 
        WHERE tablename IN ('strategies', 'strategy_deployments', 'positions', 'strategy_live_pnl')
        AND indexname LIKE 'idx_%'
      `);
      
      logCheck('Database', `Indexes exist (${indexesResult.rows.length} found)`, indexesResult.rows.length > 0);
    } catch (error) {
      logCheck('Database', 'Indexes check', false, true, error);
    }
  } catch (error) {
    logCheck('Database', 'Database schema check', false, false, error);
  }
}

/**
 * Check Foundation: Redis Configuration
 */
async function checkRedisConfiguration() {
  console.log('\n🔴 Checking Foundation: Redis Configuration...\n');
  
  try {
    // Test Redis connection
    await redis.ping();
    logCheck('Redis', 'Redis connection successful', true);
    
    // Check Redis keys constants file
    const redisKeysPath = path.join(__dirname, '../../shared/constants/redisKeys.ts');
    const redisKeysExists = fs.existsSync(redisKeysPath);
    logCheck('Redis', 'Redis keys constants file exists', redisKeysExists);
    
    // Verify key patterns are documented
    if (redisKeysExists) {
      const content = fs.readFileSync(redisKeysPath, 'utf8');
      const hasSignalStream = content.includes('signal-stream') || content.includes('SIGNAL_STREAM');
      const hasPnLStream = content.includes('realized-pnl-stream') || content.includes('REALIZED_PNL_STREAM');
      const hasHealthChannel = content.includes('strategy-health') || content.includes('STRATEGY_HEALTH_CHANNEL');
      
      logCheck('Redis', 'Signal stream key documented', hasSignalStream);
      logCheck('Redis', 'P&L stream key documented', hasPnLStream);
      logCheck('Redis', 'Health channel documented', hasHealthChannel);
    }
  } catch (error) {
    logCheck('Redis', 'Redis configuration check', false, false, error);
  }
}

/**
 * Check Module: Alpha Miner - REMOVED (Phase 3: Alpha Miner Removal)
 * Alpha Miner has been removed from the codebase
 */
async function checkAlphaMiner() {
  console.log('\n🔬 Checking Alpha Miner...\n');
  logCheck('Alpha Miner', 'Module removed', true, true);
  console.log('ℹ️  Alpha Miner has been removed as part of Phase 3 refactoring.\n');
}

/**
 * Check Module: Signal Generator
 */
async function checkSignalGenerator() {
  console.log('\n📡 Checking Signal Generator...\n');
  
  try {
    const signalGenPath = path.join(__dirname, '../../signal-gen');
    const exists = fs.existsSync(signalGenPath);
    logCheck('Signal Generator', 'Directory exists', exists);
    
    if (exists) {
      // Check engine.js has Redis Stream emission (Phase 3)
      const enginePath = path.join(signalGenPath, 'engine.js');
      if (fs.existsSync(enginePath)) {
        const content = fs.readFileSync(enginePath, 'utf8');
        const hasStreamEmission = content.includes('signal-stream') || content.includes('SIGNAL_STREAM');
        const hasStopPrice = content.includes('stopPrice') && content.includes('MANDATORY');
        
        logCheck('Signal Generator', 'Redis Stream emission implemented', hasStreamEmission);
        logCheck('Signal Generator', 'stopPrice validation present', hasStopPrice);
      }
      
      const keyFiles = [
        'engine.js',
        'strategies/strategyFactory.js',
        'jobs/signalGenerationJob.js'
      ];
      
      for (const file of keyFiles) {
        const filePath = path.join(signalGenPath, file);
        const fileExists = fs.existsSync(filePath);
        logCheck('Signal Generator', `File exists: ${file}`, fileExists);
      }
    }
  } catch (error) {
    logCheck('Signal Generator', 'Signal Generator check', false, false, error);
  }
}

/**
 * Check Module: Trade Manager
 */
async function checkTradeManager() {
  console.log('\n💼 Checking Trade Manager...\n');
  
  try {
    const tradeManagerPath = path.join(__dirname, '../../midas-trade-manager');
    const exists = fs.existsSync(tradeManagerPath);
    logCheck('Trade Manager', 'Directory exists', exists);
    
    if (exists) {
      // Check signal subscriber has Redis Stream consumption
      const subscriberPath = path.join(tradeManagerPath, 'signal/signalSubscriber.js');
      if (fs.existsSync(subscriberPath)) {
        const content = fs.readFileSync(subscriberPath, 'utf8');
        const hasStreamConsumption = content.includes('signal-stream') || content.includes('SIGNAL_STREAM');
        logCheck('Trade Manager', 'Signal stream consumption implemented', hasStreamConsumption);
      }
      
      // Check OrderIntent emitter
      const emitterPath = path.join(tradeManagerPath, 'signal/orderIntentEmitter.js');
      if (fs.existsSync(emitterPath)) {
        const content = fs.readFileSync(emitterPath, 'utf8');
        const hasQueueEmission = content.includes('order-intent-queue') || content.includes('ORDER_INTENT_QUEUE');
        logCheck('Trade Manager', 'OrderIntent queue emission implemented', hasQueueEmission);
      }
      
      // Check position tracker has P&L stream emission (Phase 3)
      const trackerPath = path.join(tradeManagerPath, 'portfolio/positionTracker.js');
      if (fs.existsSync(trackerPath)) {
        const content = fs.readFileSync(trackerPath, 'utf8');
        const hasPnLEmission = content.includes('realized-pnl-stream') || content.includes('REALIZED_PNL_STREAM');
        logCheck('Trade Manager', 'P&L stream emission implemented', hasPnLEmission);
      }
      
      const keyFiles = [
        'signal/signalSubscriber.js',
        'signal/signalProcessor.js',
        'signal/orderIntentEmitter.js',
        'portfolio/positionTracker.js',
        'monitoring/darkForestIntegration.js'
      ];
      
      for (const file of keyFiles) {
        const filePath = path.join(tradeManagerPath, file);
        const fileExists = fs.existsSync(filePath);
        logCheck('Trade Manager', `File exists: ${file}`, fileExists);
      }
    }
  } catch (error) {
    logCheck('Trade Manager', 'Trade Manager check', false, false, error);
  }
}

/**
 * Check Module: Execution Service
 */
async function checkExecutionService() {
  console.log('\n⚡ Checking Execution Service...\n');
  
  try {
    const executionPath = path.join(__dirname, '../../midas-execution');
    const exists = fs.existsSync(executionPath);
    logCheck('Execution Service', 'Directory exists', exists);
    
    if (exists) {
      const keyFiles = [
        'execution/orderPlacer.js',
        'execution/fillTracker.js',
        'jobs/orderProcessor.js'
      ];
      
      for (const file of keyFiles) {
        const filePath = path.join(executionPath, file);
        const fileExists = fs.existsSync(filePath);
        logCheck('Execution Service', `File exists: ${file}`, fileExists);
      }
    }
  } catch (error) {
    logCheck('Execution Service', 'Execution Service check', false, false, error);
  }
}

/**
 * Check Module: Dark Forest Monitor
 */
async function checkDarkForestMonitor() {
  console.log('\n🌲 Checking Dark Forest Monitor...\n');
  
  try {
    const monitorPath = path.join(__dirname, '../../midas-alpha-miner/darkforest/monitor.js');
    const exists = fs.existsSync(monitorPath);
    logCheck('Dark Forest Monitor', 'Monitor file exists', exists);
    
    if (exists) {
      const content = fs.readFileSync(monitorPath, 'utf8');
      const hasHealthPublishing = content.includes('strategy-health') || content.includes('STRATEGY_HEALTH_CHANNEL');
      const hasHealthKey = content.includes('strategy:health:') || content.includes('getStrategyHealthKey');
      
      logCheck('Dark Forest Monitor', 'Health pub/sub publishing implemented', hasHealthPublishing);
      logCheck('Dark Forest Monitor', 'Health Redis key updates implemented', hasHealthKey);
    }
  } catch (error) {
    logCheck('Dark Forest Monitor', 'Dark Forest Monitor check', false, false, error);
  }
}

/**
 * Check Environment Variables
 */
async function checkEnvironmentVariables() {
  console.log('\n🔐 Checking Environment Variables...\n');
  
  const requiredVars = {
    production: [
      'DB_HOST_AWS',
      'DB_USER_AWS',
      'DB_NAME_AWS',
      'DB_PASSWORD_AWS',
      'REDIS_HOST_AWS',
      'REDIS_PORT_AWS',
      'SESSION_SECRET',
      'INTERNAL_API_KEY'
    ],
    development: [
      'DB_HOST_LOCAL',
      'DB_USER_LOCAL',
      'DB_NAME_LOCAL',
      'DB_PASSWORD_LOCAL',
      'REDIS_HOST_LOCAL',
      'REDIS_PORT_LOCAL'
    ]
  };
  
  const environment = process.env.NODE_ENV || 'development';
  const vars = requiredVars[environment] || requiredVars.development;
  
  for (const varName of vars) {
    const value = process.env[varName];
    const isSet = value !== undefined && value !== null && value !== '';
    logCheck('Environment', `Variable set: ${varName}`, isSet);
  }
}

/**
 * Check Integration Tests
 */
async function checkIntegrationTests() {
  console.log('\n🧪 Checking Integration Tests...\n');
  
  try {
    const testPath = path.join(__dirname, '../../tests/integration/phase4-end-to-end-test.js');
    const exists = fs.existsSync(testPath);
    logCheck('Tests', 'Phase 4 end-to-end tests exist', exists);
    
    if (exists) {
      const content = fs.readFileSync(testPath, 'utf8');
      const hasScenario1 = content.includes('testScenario1_CompleteTradingPipeline');
      const hasScenario2 = content.includes('testScenario2_EmergencyFlatten');
      const hasScenario3 = content.includes('testScenario3_StrategyDecayDetection');
      const hasScenario4 = content.includes('testScenario4_OCADeduplication');
      const hasScenario5 = content.includes('testScenario5_BracketOrderRaceCondition');
      
      logCheck('Tests', 'Test Scenario 1 exists', hasScenario1);
      logCheck('Tests', 'Test Scenario 2 exists', hasScenario2);
      logCheck('Tests', 'Test Scenario 3 exists', hasScenario3);
      logCheck('Tests', 'Test Scenario 4 exists', hasScenario4);
      logCheck('Tests', 'Test Scenario 5 exists', hasScenario5);
    }
  } catch (error) {
    logCheck('Tests', 'Integration tests check', false, false, error);
  }
}

/**
 * Main function
 */
async function runPreDeploymentChecklist() {
  console.log('\n' + '='.repeat(80));
  console.log('Phase 5: Pre-Deployment Checklist');
  console.log('='.repeat(80));
  
  try {
    // Foundation checks
    await checkSharedModule();
    await checkDatabaseSchema();
    await checkRedisConfiguration();
    
    // Module checks
    await checkAlphaMiner();
    await checkSignalGenerator();
    await checkTradeManager();
    await checkExecutionService();
    await checkDarkForestMonitor();
    
    // Configuration checks
    await checkEnvironmentVariables();
    await checkIntegrationTests();
    
    // Print summary
    console.log('\n' + '='.repeat(80));
    console.log('Pre-Deployment Checklist Summary');
    console.log('='.repeat(80));
    console.log(`Total Checks: ${checks.total}`);
    console.log(`✅ Passed: ${checks.passed}`);
    console.log(`⚠️  Warnings: ${checks.warnings}`);
    console.log(`❌ Failed: ${checks.failed}`);
    
    if (checks.errors.length > 0) {
      console.log('\n❌ Failed Checks:');
      checks.errors.forEach(err => {
        console.log(`   - [${err.category}] ${err.name}: ${err.error}`);
      });
    }
    
    console.log('\n' + '='.repeat(80));
    
    if (checks.failed > 0) {
      console.log('❌ Pre-deployment checks FAILED. Please fix issues before deploying.');
      process.exit(1);
    } else if (checks.warnings > 0) {
      console.log('⚠️  Pre-deployment checks passed with warnings. Review warnings before deploying.');
      process.exit(0);
    } else {
      console.log('✅ All pre-deployment checks passed! Ready for deployment.');
      process.exit(0);
    }
    
  } catch (error) {
    console.error('\n❌ Fatal error running pre-deployment checklist:', error);
    console.error(error.stack);
    process.exit(1);
  } finally {
    // Close connections
    try {
      await redis.quit();
      await pool.end();
    } catch (error) {
      // Ignore cleanup errors
    }
  }
}

// Run if called directly
if (require.main === module) {
  runPreDeploymentChecklist().catch(error => {
    console.error('Unhandled error:', error);
    process.exit(1);
  });
}

module.exports = {
  runPreDeploymentChecklist,
  checks
};

