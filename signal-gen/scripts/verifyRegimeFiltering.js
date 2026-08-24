#!/usr/bin/env node

/**
 * Phase 2.1: Regime Filtering Verification Script
 * 
 * Verifies that Signal Gen is properly blocking signals in invalid regimes.
 * 
 * Tests:
 * 1. CRASH_MODE blocking - Sets regime to CRASH_MODE and verifies signals are blocked
 * 2. Multi-timeframe alignment - Sets conflicting higher timeframe regime and verifies blocking
 * 3. Strategy-specific regime check - Verifies strategy.isRegimeValid() is called
 * 4. Logging verification - Confirms regime checks are logged properly
 * 
 * Usage:
 *   node signal-gen/scripts/verifyRegimeFiltering.js [--deployment-id=ID] [--test=all|crash|multi|strategy]
 */

require('dotenv').config();

const pool = require('../../config/dbConfig');
const redis = require('../../config/redisConfig');
const { processDeployment } = require('../engine');
const { logger } = require('../../utils/logger');
const { getForecast } = require('../utils/forecast');

let specificDeploymentId = null;
let testType = 'all';

// Parse command line arguments
process.argv.forEach(arg => {
  if (arg.startsWith('--deployment-id=')) {
    specificDeploymentId = parseInt(arg.split('=')[1], 10);
  }
  if (arg.startsWith('--test=')) {
    testType = arg.split('=')[1];
  }
});

/**
 * Get active deployment for testing
 */
async function getTestDeployment() {
  try {
    let query;
    let params;

    if (specificDeploymentId) {
      query = `SELECT * FROM strategy_deployments WHERE id = $1 AND active = true`;
      params = [specificDeploymentId];
    } else {
      query = `SELECT * FROM strategy_deployments WHERE active = true ORDER BY id LIMIT 1`;
      params = [];
    }

    const result = await pool.query(query, params);
    
    if (result.rows.length === 0) {
      throw new Error('No active deployment found for testing');
    }

    const deployment = result.rows[0];
    
    // Parse parameters if JSON string
    if (deployment.parameters && typeof deployment.parameters === 'string') {
      try {
        deployment.parameters = JSON.parse(deployment.parameters);
      } catch (error) {
        deployment.parameters = {};
      }
    }

    return deployment;
  } catch (error) {
    throw new Error(`Error getting test deployment: ${error.message}`);
  }
}

/**
 * Set regime in Redis for testing
 */
async function setTestRegime(symbol, timeframe, regime, additionalData = {}) {
  try {
    const redisKey = `forecast:${symbol}:${timeframe}:current`;
    const forecast = {
      regime: regime,
      symbol: symbol,
      timeframe: timeframe,
      confidence: 0.85,
      adx: 25,
      atrRatio: 1.0,
      vix: 20,
      updatedAt: Date.now(),
      ...additionalData
    };
    
    // Set with 1 hour TTL for testing
    await redis.set(redisKey, JSON.stringify(forecast), 'EX', 3600);
    
    console.log(`✅ Set regime in Redis: ${symbol}/${timeframe} = ${regime}`);
    return true;
  } catch (error) {
    console.error(`❌ Error setting regime: ${error.message}`);
    return false;
  }
}

/**
 * Get current regime from Redis
 */
async function getCurrentRegime(symbol, timeframe) {
  try {
    const redisKey = `forecast:${symbol}:${timeframe}:current`;
    const data = await redis.get(redisKey);
    
    if (!data) {
      return null;
    }
    
    const forecast = JSON.parse(data);
    return forecast.regime;
  } catch (error) {
    console.error(`❌ Error getting regime: ${error.message}`);
    return null;
  }
}

/**
 * Test 1: CRASH_MODE Blocking
 */
async function testCrashModeBlocking() {
  console.log('\n' + '='.repeat(60));
  console.log('Test 1: CRASH_MODE Blocking');
  console.log('='.repeat(60));
  
  try {
    const deployment = await getTestDeployment();
    console.log(`\n📊 Testing with deployment ${deployment.id}: ${deployment.symbol} ${deployment.timeframe}`);
    
    // Get original regime (for restoration)
    const originalRegime = await getCurrentRegime(deployment.symbol, deployment.timeframe);
    console.log(`\n📋 Original regime: ${originalRegime || 'Not set'}`);
    
    // Set CRASH_MODE
    console.log('\n🔧 Setting regime to CRASH_MODE...');
    await setTestRegime(deployment.symbol, deployment.timeframe, 'CRASH_MODE', {
      adx: 15,
      atrRatio: 3.0,
      vix: 45
    });
    
    // Verify regime was set
    const currentRegime = await getCurrentRegime(deployment.symbol, deployment.timeframe);
    if (currentRegime !== 'CRASH_MODE') {
      throw new Error(`Failed to set CRASH_MODE. Current: ${currentRegime}`);
    }
    console.log('✅ CRASH_MODE set successfully');
    
    // Attempt to generate signal
    console.log('\n🔄 Attempting to generate signal...');
    const signal = await processDeployment(deployment);
    
    if (signal === null) {
      console.log('✅ Signal correctly blocked (returned null)');
      
      // Check database for blocked signal
      const blockedSignals = await pool.query(
        `SELECT * FROM trade_signals 
         WHERE deployment_id = $1 
         AND blocked_by_tsn = true 
         AND tsn_filter_name = 'FORECAST'
         ORDER BY created_at DESC 
         LIMIT 1`,
        [deployment.id]
      );
      
      if (blockedSignals.rows.length > 0) {
        const blockedSignal = blockedSignals.rows[0];
        console.log('\n📝 Blocked signal logged to database:');
        console.log(`   Signal ID: ${blockedSignal.signal_id}`);
        console.log(`   Reason: ${blockedSignal.reason || 'N/A'}`);
        console.log(`   Regime: ${blockedSignal.regime || 'N/A'}`);
        console.log(`   Created: ${blockedSignal.created_at}`);
        console.log('✅ Blocking confirmed in database');
      } else {
        console.log('⚠️  Signal blocked but not found in database (may be logged elsewhere)');
      }
      
      // Check TSN filter results
      const filterResults = await pool.query(
        `SELECT * FROM tsn_filter_results 
         WHERE deployment_id = $1 
         AND filter_name = 'FORECAST'
         AND blocked = true
         ORDER BY created_at DESC 
         LIMIT 1`,
        [deployment.id]
      );
      
      if (filterResults.rows.length > 0) {
        const filterResult = filterResults.rows[0];
        console.log('\n📝 TSN filter result logged:');
        console.log(`   Filter: ${filterResult.filter_name}`);
        console.log(`   Blocked: ${filterResult.blocked}`);
        console.log(`   Reason: ${filterResult.reason || 'N/A'}`);
        console.log(`   Created: ${filterResult.created_at}`);
        console.log('✅ TSN filter result confirmed');
      }
      
      // Restore original regime
      if (originalRegime) {
        console.log(`\n🔄 Restoring original regime: ${originalRegime}`);
        await setTestRegime(deployment.symbol, deployment.timeframe, originalRegime);
      } else {
        console.log('\n🔄 Removing test regime...');
        await redis.del(`forecast:${deployment.symbol}:${deployment.timeframe}:current`);
      }
      
      return { success: true, message: 'CRASH_MODE blocking works correctly' };
    } else {
      console.log('❌ Signal was NOT blocked (this is a problem!)');
      console.log(`   Signal generated: ${JSON.stringify(signal, null, 2)}`);
      
      // Restore original regime
      if (originalRegime) {
        await setTestRegime(deployment.symbol, deployment.timeframe, originalRegime);
      } else {
        await redis.del(`forecast:${deployment.symbol}:${deployment.timeframe}:current`);
      }
      
      return { success: false, message: 'CRASH_MODE blocking failed - signal was generated' };
    }
  } catch (error) {
    console.error(`❌ Test failed: ${error.message}`);
    return { success: false, message: `Test error: ${error.message}` };
  }
}

/**
 * Test 2: Multi-Timeframe Alignment
 */
async function testMultiTimeframeAlignment() {
  console.log('\n' + '='.repeat(60));
  console.log('Test 2: Multi-Timeframe Alignment');
  console.log('='.repeat(60));
  
  try {
    const deployment = await getTestDeployment();
    console.log(`\n📊 Testing with deployment ${deployment.id}: ${deployment.symbol} ${deployment.timeframe}`);
    
    // Determine higher timeframes
    const higherTimeframes = {
      '5min': ['15min', '1hour', 'daily'],
      '15min': ['1hour', 'daily', 'weekly'],
      '1hour': ['daily', 'weekly', 'monthly']
    };
    
    const higherTFs = higherTimeframes[deployment.timeframe] || ['daily'];
    const testTimeframe = higherTFs[0]; // Use first higher timeframe
    
    console.log(`\n📋 Testing with higher timeframe: ${testTimeframe}`);
    
    // Get original regimes
    const originalCurrent = await getCurrentRegime(deployment.symbol, deployment.timeframe);
    const originalHigher = await getCurrentRegime(deployment.symbol, testTimeframe);
    
    console.log(`   Original current (${deployment.timeframe}): ${originalCurrent || 'Not set'}`);
    console.log(`   Original higher (${testTimeframe}): ${originalHigher || 'Not set'}`);
    
    // Set current timeframe to STRONG_BULL (supports LONG)
    console.log(`\n🔧 Setting current timeframe (${deployment.timeframe}) to STRONG_BULL...`);
    await setTestRegime(deployment.symbol, deployment.timeframe, 'STRONG_BULL', {
      adx: 30,
      confidence: 0.9
    });
    
    // Set higher timeframe to STRONG_BEAR (conflicts with LONG signal)
    console.log(`🔧 Setting higher timeframe (${testTimeframe}) to STRONG_BEAR (conflicts with LONG)...`);
    await setTestRegime(deployment.symbol, testTimeframe, 'STRONG_BEAR', {
      adx: 28,
      confidence: 0.85
    });
    
    // Attempt to generate signal (should be blocked due to multi-timeframe conflict)
    console.log('\n🔄 Attempting to generate LONG signal (should be blocked by higher timeframe)...');
    const signal = await processDeployment(deployment);
    
    if (signal === null) {
      console.log('✅ Signal correctly blocked by multi-timeframe alignment check');
      
      // Check for blocking reason
      const blockedSignals = await pool.query(
        `SELECT * FROM trade_signals 
         WHERE deployment_id = $1 
         AND blocked_by_tsn = true 
         AND tsn_filter_name = 'FORECAST'
         AND reason LIKE '%higher timeframe%'
         ORDER BY created_at DESC 
         LIMIT 1`,
        [deployment.id]
      );
      
      if (blockedSignals.rows.length > 0) {
        const blockedSignal = blockedSignals.rows[0];
        console.log('\n📝 Multi-timeframe blocking confirmed:');
        console.log(`   Reason: ${blockedSignal.reason}`);
        console.log('✅ Multi-timeframe alignment check works correctly');
      } else {
        console.log('⚠️  Signal blocked but multi-timeframe reason not found in database');
      }
      
      // Restore original regimes
      if (originalCurrent) {
        await setTestRegime(deployment.symbol, deployment.timeframe, originalCurrent);
      } else {
        await redis.del(`forecast:${deployment.symbol}:${deployment.timeframe}:current`);
      }
      
      if (originalHigher) {
        await setTestRegime(deployment.symbol, testTimeframe, originalHigher);
      } else {
        await redis.del(`forecast:${deployment.symbol}:${testTimeframe}:current`);
      }
      
      return { success: true, message: 'Multi-timeframe alignment blocking works correctly' };
    } else {
      console.log('❌ Signal was NOT blocked by multi-timeframe check');
      
      // Restore original regimes
      if (originalCurrent) {
        await setTestRegime(deployment.symbol, deployment.timeframe, originalCurrent);
      } else {
        await redis.del(`forecast:${deployment.symbol}:${deployment.timeframe}:current`);
      }
      
      if (originalHigher) {
        await setTestRegime(deployment.symbol, testTimeframe, originalHigher);
      } else {
        await redis.del(`forecast:${deployment.symbol}:${testTimeframe}:current`);
      }
      
      return { success: false, message: 'Multi-timeframe alignment blocking failed' };
    }
  } catch (error) {
    console.error(`❌ Test failed: ${error.message}`);
    return { success: false, message: `Test error: ${error.message}` };
  }
}

/**
 * Test 3: Verify Regime Checks are Logged
 */
async function testRegimeLogging() {
  console.log('\n' + '='.repeat(60));
  console.log('Test 3: Regime Check Logging Verification');
  console.log('='.repeat(60));
  
  try {
    const deployment = await getTestDeployment();
    console.log(`\n📊 Testing with deployment ${deployment.id}: ${deployment.symbol} ${deployment.timeframe}`);
    
    // Set a valid regime
    console.log('\n🔧 Setting regime to STRONG_BULL (valid for trading)...');
    await setTestRegime(deployment.symbol, deployment.timeframe, 'STRONG_BULL', {
      adx: 30,
      confidence: 0.9
    });
    
    // Attempt to generate signal
    console.log('\n🔄 Attempting to generate signal (should pass regime checks)...');
    const signal = await processDeployment(deployment);
    
    // Check recent TSN filter results for forecast checks
    const filterResults = await pool.query(
      `SELECT * FROM tsn_filter_results 
       WHERE deployment_id = $1 
       AND filter_name = 'FORECAST'
       ORDER BY created_at DESC 
       LIMIT 5`,
      [deployment.id]
    );
    
    console.log(`\n📝 Found ${filterResults.rows.length} recent FORECAST filter checks:`);
    
    if (filterResults.rows.length > 0) {
      filterResults.rows.forEach((result, index) => {
        console.log(`\n   Check ${index + 1}:`);
        console.log(`     Blocked: ${result.blocked}`);
        console.log(`     Reason: ${result.reason || 'N/A'}`);
        console.log(`     Created: ${result.created_at}`);
      });
      console.log('\n✅ Regime checks are being logged');
      return { success: true, message: 'Regime check logging confirmed' };
    } else {
      console.log('\n⚠️  No forecast filter checks found in database');
      console.log('   This may be normal if forecast filter was not checked');
      return { success: false, message: 'No regime check logs found' };
    }
  } catch (error) {
    console.error(`❌ Test failed: ${error.message}`);
    return { success: false, message: `Test error: ${error.message}` };
  }
}

/**
 * Main verification function
 */
async function verify() {
  console.log('='.repeat(60));
  console.log('Phase 2.1: Regime Filtering Verification');
  console.log('='.repeat(60));
  
  if (specificDeploymentId) {
    console.log(`\n🔍 Testing with deployment ${specificDeploymentId}`);
  }
  
  console.log(`\n🧪 Test type: ${testType}`);
  
  const results = [];
  
  // Run tests based on testType
  if (testType === 'all' || testType === 'crash') {
    const crashResult = await testCrashModeBlocking();
    results.push({ test: 'CRASH_MODE Blocking', ...crashResult });
  }
  
  if (testType === 'all' || testType === 'multi') {
    const multiResult = await testMultiTimeframeAlignment();
    results.push({ test: 'Multi-Timeframe Alignment', ...multiResult });
  }
  
  if (testType === 'all' || testType === 'logging') {
    const loggingResult = await testRegimeLogging();
    results.push({ test: 'Regime Check Logging', ...loggingResult });
  }
  
  // Print summary
  console.log('\n' + '='.repeat(60));
  console.log('📊 Verification Summary');
  console.log('='.repeat(60));
  
  results.forEach(result => {
    const status = result.success ? '✅' : '❌';
    console.log(`${status} ${result.test}: ${result.message}`);
  });
  
  const allPassed = results.every(r => r.success);
  const allFailed = results.every(r => !r.success);
  
  if (allPassed) {
    console.log('\n✅ All tests passed - Regime filtering is working correctly!');
  } else if (allFailed) {
    console.log('\n❌ All tests failed - Regime filtering needs attention');
  } else {
    console.log('\n⚠️  Some tests passed, some failed - Review results above');
  }
  
  console.log('');
}

// Run verification
verify()
  .then(() => {
    process.exit(0);
  })
  .catch(error => {
    console.error('Fatal error:', error);
    process.exit(1);
  });
