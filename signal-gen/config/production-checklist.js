#!/usr/bin/env node

/**
 * Production Configuration Checklist
 * 
 * Validates production configuration and checks all required settings
 */

require('dotenv').config();

const configLoader = require('./configLoader');
const pool = require('../../config/dbConfig');
const redis = require('../../config/redisConfig');

let checksPassed = 0;
let checksFailed = 0;
const failures = [];

function check(name, condition, message) {
  if (condition) {
    checksPassed++;
    console.log(`✅ ${name}`);
  } else {
    checksFailed++;
    failures.push({ name, message });
    console.error(`❌ ${name}: ${message}`);
  }
}

async function validateConfiguration() {
  console.log('🔍 Validating Production Configuration\n');

  try {
    const config = configLoader.loadConfig();

    // Check TSN Filters
    console.log('\n📊 Checking TSN Filter Configuration\n');
    check('TSN Filters: ADX threshold set', 
      config.tsnFilters?.adx?.defaultThreshold >= 20, 
      'ADX threshold should be >= 20');
    
    check('TSN Filters: Session skip minutes set', 
      config.tsnFilters?.session?.skipFirstMins >= 10, 
      'Session skip minutes should be >= 10');
    
    check('TSN Filters: VIX threshold set', 
      config.tsnFilters?.vix?.maxVix > 0, 
      'VIX threshold must be set');
    
    check('TSN Filters: Consecutive loss max set', 
      config.tsnFilters?.consecutiveLoss?.maxLosses >= 1, 
      'Max consecutive losses must be >= 1');
    
    check('TSN Filters: ATR spike action set', 
      ['BLOCK', 'HALVE_SIZE', 'PAUSE'].includes(config.tsnFilters?.atrSpike?.action), 
      'ATR spike action must be BLOCK, HALVE_SIZE, or PAUSE');

    // Check Cache Settings
    console.log('\n📊 Checking Cache Configuration\n');
    check('Cache: TTL set', 
      config.cache?.ttlMinutes >= 1, 
      'Cache TTL must be >= 1 minute');
    
    check('Cache: Default lookback set', 
      config.cache?.defaultLookback >= 100, 
      'Default lookback must be >= 100 bars');
    
    check('Cache: Warmup bars set', 
      config.cache?.warmupBars >= config.cache?.defaultLookback, 
      'Warmup bars should be >= default lookback');

    // Check Strategy Settings
    console.log('\n📊 Checking Strategy Configuration\n');
    check('Strategy: Min bars required set', 
      config.strategy?.minBarsRequired >= 100, 
      'Minimum bars required must be >= 100');
    
    check('Strategy: Min bars reasonable', 
      config.strategy?.minBarsRequired <= 1000, 
      'Minimum bars required should be <= 1000');

    // Check Position Settings
    console.log('\n📊 Checking Position Configuration\n');
    check('Position: Default max bars set', 
      config.position?.defaultMaxBars >= 10, 
      'Default max bars must be >= 10');
    
    check('Position: Watchdog buffer set', 
      config.position?.watchdogBuffer >= 1, 
      'Watchdog buffer must be >= 1');

    // Check Monitoring Settings
    console.log('\n📊 Checking Monitoring Configuration\n');
    check('Monitoring: Quality metrics windows set', 
      Array.isArray(config.monitoring?.qualityMetricsWindows) && config.monitoring.qualityMetricsWindows.length > 0, 
      'Quality metrics windows must be an array');
    
    check('Monitoring: Refresh interval set', 
      config.monitoring?.refreshIntervalSeconds >= 5, 
      'Refresh interval must be >= 5 seconds');

    // Check Deployment Settings
    console.log('\n📊 Checking Deployment Configuration\n');
    check('Deployment: Schedules defined', 
      config.deployment?.schedules && Object.keys(config.deployment.schedules).length > 0, 
      'Deployment schedules must be defined');
    
    check('Deployment: Timezone set', 
      config.deployment?.timezone, 
      'Deployment timezone must be set');

  } catch (error) {
    console.error('❌ Error loading configuration:', error.message);
    checksFailed++;
  }
}

async function validateConnections() {
  console.log('\n🔍 Validating Connections\n');

  // Database Connection
  try {
    await pool.query('SELECT 1');
    check('Database: Connection works', true, '');
  } catch (error) {
    check('Database: Connection works', false, error.message);
  }

  // Redis Connection
  try {
    await redis.ping();
    check('Redis: Connection works', true, '');
  } catch (error) {
    check('Redis: Connection works', false, error.message);
  }

  // Check Required Tables
  try {
    const tables = ['strategy_deployments', 'trade_signals', 'tsn_filter_results', 'tsn_filter_state', 'data_snapshots'];
    for (const table of tables) {
      const result = await pool.query(
        `SELECT EXISTS (
          SELECT FROM information_schema.tables 
          WHERE table_schema = 'public' 
          AND table_name = $1
        )`,
        [table]
      );
      check(`Database: Table ${table} exists`, result.rows[0].exists, `Table ${table} not found`);
    }
  } catch (error) {
    check('Database: Tables check', false, error.message);
  }
}

async function validatePerformance() {
  console.log('\n🔍 Validating Performance Settings\n');

  const config = configLoader.loadConfig();

  // Check cache TTL is reasonable
  check('Performance: Cache TTL reasonable', 
    config.cache?.ttlMinutes >= 1 && config.cache?.ttlMinutes <= 60, 
    'Cache TTL should be between 1 and 60 minutes');

  // Check lookback is reasonable
  check('Performance: Lookback reasonable', 
    config.cache?.defaultLookback >= 100 && config.cache?.defaultLookback <= 1000, 
    'Default lookback should be between 100 and 1000 bars');

  // Check refresh interval is reasonable
  check('Performance: Refresh interval reasonable', 
    config.monitoring?.refreshIntervalSeconds >= 5 && config.monitoring?.refreshIntervalSeconds <= 300, 
    'Refresh interval should be between 5 and 300 seconds');
}

async function runAllChecks() {
  console.log('='.repeat(60));
  console.log('Signal Gen Production Configuration Checklist');
  console.log('='.repeat(60));
  console.log('');

  await validateConfiguration();
  await validateConnections();
  await validatePerformance();

  // Print summary
  console.log('\n' + '='.repeat(60));
  console.log('📊 Checklist Summary');
  console.log('='.repeat(60));
  console.log(`✅ Passed: ${checksPassed}`);
  console.log(`❌ Failed: ${checksFailed}`);
  console.log(`📈 Total:  ${checksPassed + checksFailed}`);

  if (failures.length > 0) {
    console.log('\n❌ Failed Checks:');
    failures.forEach(({ name, message }) => {
      console.log(`   - ${name}: ${message}`);
    });
  }

  console.log('\n' + '='.repeat(60));

  // Exit with appropriate code
  process.exit(checksFailed > 0 ? 1 : 0);
}

// Run checks
runAllChecks().catch(error => {
  console.error('Fatal error running checks:', error);
  process.exit(1);
});

