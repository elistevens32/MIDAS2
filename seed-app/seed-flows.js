/**
 * MIDAS Seed Flows Script - JSON-Driven Flow Creation
 * 
 * Creates Flows from seed-flow-values.json configuration file.
 * Supports individual provider flows and grouped cleanup flows.
 * Phase 3: JSON-driven configuration system
 */

const { flowManager } = require('../jobs/flows');
const { providerRegistry } = require('../jobs/providerRegistry');
const { getPool } = require('../config/dbConfig');
const fs = require('fs');
const path = require('path');

/**
 * Load Flow configurations from JSON file
 */
function loadFlowConfigurations() {
  const configPath = path.join(__dirname, 'JSON', 'seed-flow-values.json');
  
  try {
    const configData = fs.readFileSync(configPath, 'utf8');
    const configurations = JSON.parse(configData);
    
    console.log(`📋 Loaded ${configurations.length} flow configurations from JSON`);
    return configurations;
    
  } catch (error) {
    console.error('❌ Failed to load flow configurations:', error);
    throw error;
  }
}

function isFeatureFlagEnabled(flagName) {
  if (!flagName) {
    return true;
  }

  const forceAll = process.env.ENABLE_ALL_FLOW_FEATURES;
  if (forceAll && /^(1|true|yes|on)$/i.test(forceAll)) {
    return true;
  }

  const flagValue = process.env[flagName];
  return Boolean(flagValue && /^(1|true|yes|on)$/i.test(flagValue));
}

/**
 * Create individual provider flow
 */
async function createIndividualProviderFlow(config) {
  const flowConfig = {
    name: `${config.providerName}-flow`,
    description: config.description || `Flow for ${config.providerName}`,
    executionInterval: config.interval,
    scheduleTime: config.runTime,
    timezone: 'America/New_York',
    providers: [
      {
        name: config.providerName,
        dependsOn: null
      }
    ]
  };

  // Create the flow
  const result = await flowManager.createFlowWithProviders(flowConfig);

  // Create cross-flow dependency if specified (Phase 3.3)
  if (config.hasDependency && config.dependencyJobComplete) {
    console.log(`   🔗 Setting up cross-flow dependency: ${config.dependencyJobComplete}`);
    try {
      await flowManager.createCrossFlowDependency(result.flowId, config.dependencyJobComplete);
    } catch (error) {
      console.error(`   ⚠️  Failed to create cross-flow dependency:`, error.message);
    }
  }

  return result;
}

/**
 * Create cleanup flow with multiple providers
 */
async function createCleanupFlow(config) {
  const flowConfig = {
    name: 'evening-cleanup-flow',
    description: config.description || 'Evening cleanup operations',
    executionInterval: config.interval,
    scheduleTime: config.runTime,
    timezone: 'America/New_York',
    providers: config.providers.map((providerName, index) => ({
      name: providerName,
      dependsOn: null // All cleanup providers can run in parallel for now
    }))
  };

  return await flowManager.createFlowWithProviders(flowConfig);
}

/**
 * Main function to seed flows from JSON
 */
async function seedFlows() {
  console.log('🌱 Starting seed-flows script (JSON-Driven)...');
  console.log('═'.repeat(80));
  
  let connection;
  let successCount = 0;
  let failureCount = 0;
  let skipCount = 0;
  const results = [];

  try {
    // NEW: Clear all existing flows before seeding
    try {
      console.log('\n🗑️  Clearing existing flows before seeding...');
      const clearResult = await flowManager.clearAllFlows();
      
      if (clearResult.success && clearResult.results.totalFlows > 0) {
        console.log(`✅ Cleared ${clearResult.results.cancelledFlows} existing flow(s)`);
        console.log(`   Database updates: ${clearResult.results.databaseUpdates}`);
        console.log(`   Redis cleanup: ${clearResult.results.redisCleanup} keys`);
      } else if (clearResult.results.totalFlows === 0) {
        console.log('✅ No existing flows to clear');
      }
    } catch (error) {
      console.warn('⚠️  Error during flow cleanup (continuing anyway):', error.message);
      // Continue with seeding even if clear fails
    }

    // Test database connection using getPool() to ensure pool is valid
    console.log('\n🔍 Testing database connection...');
    const pool = getPool(); // Use getPool() to ensure pool is valid (recreates if ended)
    connection = await pool.connect();
    console.log('✅ Database connection successful');
    connection.release(); // Release connection - pool stays open

    // Initialize FlowManager
    console.log('🔍 Checking FlowManager initialization...');
    if (flowManager.initializationPromise) {
      await flowManager.initializationPromise;
    }
    console.log('✅ FlowManager initialized');

    // Clear existing registry to force re-scan for new providers
    if (providerRegistry.initialized) {
      console.log('🔄 Clearing existing Provider Registry to re-scan for new providers...');
      providerRegistry.clear();
    }

    // Initialize Provider Registry
    console.log('🔍 Initializing Provider Registry...');
    await providerRegistry.initialize();
    console.log(`✅ Provider Registry initialized: ${providerRegistry.getProviderCount()} providers`);

    // Load configurations from JSON
    console.log('\n📋 Loading flow configurations from JSON...');
    const configurations = loadFlowConfigurations();

    // Create flows from configurations
    console.log('\n🚀 Creating flows from JSON configuration...');
    console.log('═'.repeat(80));

    for (const config of configurations) {
      if (!isFeatureFlagEnabled(config.featureFlag)) {
        console.log(`\n⏭️  Skipping flow: ${config.providerName}`);
        console.log(`   Reason: Feature flag ${config.featureFlag} is disabled`);
        skipCount++;
        results.push({
          providerName: config.providerName,
          success: false,
          skipped: true,
          featureFlag: config.featureFlag
        });
        continue;
      }

      try {
        // Ensure pool is valid before each flow creation (recreates if ended)
        const currentPool = getPool();
        
        console.log(`\n📝 Processing flow: ${config.providerName}`);
        console.log(`   Description: ${config.description}`);
        console.log(`   Schedule: ${config.runTime} (${config.interval})`);

        let result;

        // Handle cleanup flow (multiple providers) vs individual flows
        if (config.providerName === 'cleanup-flow' && config.providers) {
          console.log(`   Type: Grouped Flow (${config.providers.length} providers)`);
          
          // Validate all cleanup providers exist
          for (const providerName of config.providers) {
            const provider = providerRegistry.getProvider(providerName);
            if (!provider) {
              console.warn(`   ⚠️  Provider not found: ${providerName}`);
            } else {
              console.log(`   ✓ Provider validated: ${providerName}`);
            }
          }
          
          result = await createCleanupFlow(config);
        } else {
          console.log('   Type: Individual Provider Flow');
          
          // Validate provider exists
          const provider = providerRegistry.getProvider(config.providerName);
          if (!provider) {
            throw new Error(`Provider not found: ${config.providerName}`);
          }
          console.log(`   ✓ Provider validated: ${config.providerName}`);
          
          result = await createIndividualProviderFlow(config);
        }

        console.log(`✅ Flow created successfully!`);
        console.log(`   Flow ID: ${result.flowId}`);
        console.log(`   Providers: ${result.providers}`);
        console.log(`   Next Run: ${result.nextRunTime}`);
        
        successCount++;
        results.push({
          providerName: config.providerName,
          success: true,
          flowId: result.flowId,
          providers: result.providers,
          nextRunTime: result.nextRunTime
        });

      } catch (error) {
        console.error(`❌ Failed to create flow: ${config.providerName}`);
        console.error(`   Error: ${error.message}`);
        
        // If pool error, try to recreate pool for next iteration
        if (error.message.includes('pool') || error.message.includes('Cannot use a pool')) {
          console.warn(`   ⚠️  Pool error detected - will attempt to recreate pool for next flow`);
          // getPool() will recreate if needed on next call
        }
        
        failureCount++;
        results.push({
          providerName: config.providerName,
          success: false,
          error: error.message
        });
      }
    }

    // Summary
    console.log('\n' + '═'.repeat(80));
    console.log('📊 SEED FLOWS SUMMARY (JSON-Driven)');
    console.log('═'.repeat(80));
    console.log(`✅ Successfully created: ${successCount} flow(s)`);
    console.log(`❌ Failed to create: ${failureCount} flow(s)`);
    console.log(`⏭️  Skipped (feature flag): ${skipCount} flow(s)`);
    console.log(`📋 Total configured: ${configurations.length} flow(s)`);
    
    if (successCount > 0) {
      console.log('\n✨ Successfully created flows:');
      results.filter(r => r.success).forEach(r => {
        console.log(`   • ${r.providerName} (${r.flowId})`);
      });
    }
    
    if (failureCount > 0) {
      console.log('\n⚠️  Failed flows:');
      results.filter(r => !r.success && !r.skipped).forEach(r => {
        console.log(`   • ${r.providerName}: ${r.error}`);
      });
    }

    if (skipCount > 0) {
      console.log('\nℹ️  Skipped flows (feature flag disabled):');
      results.filter(r => r.skipped).forEach(r => {
        console.log(`   • ${r.providerName} — requires ${r.featureFlag}`);
      });
    }

    console.log('\n' + '═'.repeat(80));
    console.log('🎉 JSON-driven seed-flows script completed!');
    console.log('═'.repeat(80));

    // Release connection if we acquired one
    if (connection) {
      connection.release();
    }

    return {
      success: successCount > 0,
      successCount,
      failureCount,
      skipCount,
      total: configurations.length,
      results
    };

  } catch (error) {
    console.error('\n' + '═'.repeat(80));
    console.error('❌ FATAL ERROR IN SEED-FLOWS SCRIPT');
    console.error('═'.repeat(80));
    console.error('Error:', error.message);
    console.error('Stack:', error.stack);
    console.error('═'.repeat(80));
    
    // Release connection if we acquired one (even on error)
    if (connection) {
      connection.release();
    }
    
    return {
      success: false,
      successCount: 0,
      failureCount: 0,
      skipCount: 0,
      total: 0,
      error: error.message,
      results
    };
  }
}

// Execute script
if (require.main === module) {
  seedFlows()
    .then((result) => {
      if (result.success) {
        console.log('\n✅ Script completed successfully');
        process.exit(0);
      } else {
        console.error('\n❌ Script completed with errors');
        process.exit(1);
      }
    })
    .catch((error) => {
      console.error('\n❌ Unhandled error:', error);
      process.exit(1);
    });
} else {
  module.exports = { seedFlows };
}
