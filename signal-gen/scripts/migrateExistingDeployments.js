#!/usr/bin/env node

/**
 * Migration Script for Existing Deployments
 * 
 * Phase 11.3: Migrates existing deployments to use Signal Gen engine
 * 
 * This script:
 * 1. Finds all active deployments without Signal Gen initialization
 * 2. Initializes them with Signal Gen (snapshot assignment, cache warm-up, BullMQ jobs)
 * 3. Verifies signal generation works
 * 
 * Usage:
 *   node signal-gen/scripts/migrateExistingDeployments.js [--dry-run] [--deployment-id=ID]
 */

require('dotenv').config();

const pool = require('../../config/dbConfig');
const { logger } = require('../../utils/logger');
const { initializeDeploymentForSignalGen } = require('../utils/deploymentIntegration');
const { processDeployment } = require('../engine');

let dryRun = false;
let specificDeploymentId = null;

// Parse command line arguments
process.argv.forEach(arg => {
  if (arg === '--dry-run') {
    dryRun = true;
  } else if (arg.startsWith('--deployment-id=')) {
    specificDeploymentId = parseInt(arg.split('=')[1], 10);
  }
});

/**
 * Find deployments that need migration
 * 
 * @returns {Promise<Array<Object>>} Deployments needing migration
 */
async function findDeploymentsNeedingMigration() {
  try {
    let query;
    let params;

    if (specificDeploymentId) {
      // Get specific deployment
      query = `
        SELECT * FROM strategy_deployments 
        WHERE id = $1
        ORDER BY id
      `;
      params = [specificDeploymentId];
    } else {
      // Find all active deployments without Signal Gen initialization
      // A deployment needs migration if:
      // 1. It's active
      // 2. It doesn't have a snapshot_id OR doesn't have a bullmq_job_id
      query = `
        SELECT * FROM strategy_deployments 
        WHERE active = true
          AND (snapshot_id IS NULL OR bullmq_job_id IS NULL)
        ORDER BY id
      `;
      params = [];
    }

    const result = await pool.query(query, params);
    return result.rows;
  } catch (error) {
    logger.error('Error finding deployments needing migration', {
      error: error.message
    });
    throw error;
  }
}

/**
 * Migrate a single deployment
 * 
 * @param {Object} deployment - Deployment object
 * @returns {Promise<Object>} Migration result
 */
async function migrateDeployment(deployment) {
  const result = {
    deploymentId: deployment.id,
    success: false,
    errors: [],
    warnings: []
  };

  try {
    logger.info('Migrating deployment', {
      deploymentId: deployment.id,
      symbol: deployment.symbol,
      timeframe: deployment.timeframe,
      dryRun
    });

    if (dryRun) {
      logger.info('DRY RUN: Would initialize deployment', {
        deploymentId: deployment.id
      });
      result.success = true;
      result.dryRun = true;
      return result;
    }

    // Initialize deployment for Signal Gen
    const initResult = await initializeDeploymentForSignalGen(deployment);

    result.success = true;
    result.snapshotId = initResult.snapshotId;
    result.jobId = initResult.jobId;
    result.warmupBars = initResult.warmupResult.barsLoaded;

    // Verify signal generation works
    try {
      const updatedDeploymentResult = await pool.query(
        `SELECT * FROM strategy_deployments WHERE id = $1`,
        [deployment.id]
      );
      const updatedDeployment = updatedDeploymentResult.rows[0];

      // Parse parameters if needed
      if (updatedDeployment.parameters && typeof updatedDeployment.parameters === 'string') {
        try {
          updatedDeployment.parameters = JSON.parse(updatedDeployment.parameters);
        } catch (error) {
          logger.warn('Failed to parse deployment parameters', {
            deploymentId: deployment.id,
            error: error.message
          });
          updatedDeployment.parameters = {};
        }
      }

      const testSignal = await processDeployment(updatedDeployment);
      if (testSignal) {
        result.testSignalGenerated = true;
        logger.info('Test signal generated successfully', {
          deploymentId: deployment.id,
          signalType: testSignal.direction
        });
      } else {
        result.warnings.push('No test signal generated (may be normal if conditions not met)');
      }
    } catch (testError) {
      result.warnings.push(`Test signal generation failed: ${testError.message}`);
      logger.warn('Test signal generation failed (non-critical)', {
        deploymentId: deployment.id,
        error: testError.message
      });
    }

    logger.info('Deployment migrated successfully', {
      deploymentId: deployment.id,
      snapshotId: result.snapshotId,
      jobId: result.jobId
    });

  } catch (error) {
    result.success = false;
    result.errors.push(error.message);
    logger.error('Error migrating deployment', {
      deploymentId: deployment.id,
      error: error.message,
      stack: error.stack
    });
  }

  return result;
}

/**
 * Main migration function
 */
async function migrate() {
  console.log('='.repeat(60));
  console.log('Signal Gen Deployment Migration');
  console.log('='.repeat(60));
  console.log('');

  if (dryRun) {
    console.log('⚠️  DRY RUN MODE - No changes will be made');
    console.log('');
  }

  try {
    // Find deployments needing migration
    console.log('🔍 Finding deployments needing migration...');
    const deployments = await findDeploymentsNeedingMigration();

    if (deployments.length === 0) {
      console.log('✅ No deployments need migration');
      console.log('   All active deployments are already initialized with Signal Gen');
      return;
    }

    console.log(`📊 Found ${deployments.length} deployment(s) needing migration`);
    console.log('');

    // Migrate each deployment
    const results = [];
    for (const deployment of deployments) {
      console.log(`🔄 Migrating deployment ${deployment.id} (${deployment.symbol} ${deployment.timeframe})...`);
      const result = await migrateDeployment(deployment);
      results.push(result);

      if (result.success) {
        console.log(`   ✅ Migration successful`);
        if (result.snapshotId) {
          console.log(`   📸 Snapshot ID: ${result.snapshotId}`);
        }
        if (result.jobId) {
          console.log(`   🔄 BullMQ Job ID: ${result.jobId}`);
        }
        if (result.warmupBars) {
          console.log(`   🔥 Cache warm-up: ${result.warmupBars} bars`);
        }
        if (result.testSignalGenerated) {
          console.log(`   ✅ Test signal generated`);
        }
        if (result.warnings.length > 0) {
          result.warnings.forEach(warning => {
            console.log(`   ⚠️  ${warning}`);
          });
        }
      } else {
        console.log(`   ❌ Migration failed`);
        result.errors.forEach(error => {
          console.log(`   ❌ Error: ${error}`);
        });
      }
      console.log('');
    }

    // Print summary
    console.log('='.repeat(60));
    console.log('📊 Migration Summary');
    console.log('='.repeat(60));
    const successful = results.filter(r => r.success).length;
    const failed = results.filter(r => !r.success).length;
    console.log(`✅ Successful: ${successful}`);
    console.log(`❌ Failed: ${failed}`);
    console.log(`📈 Total: ${results.length}`);
    console.log('');

    if (failed > 0) {
      console.log('❌ Failed Deployments:');
      results.filter(r => !r.success).forEach(result => {
        console.log(`   - Deployment ${result.deploymentId}: ${result.errors.join(', ')}`);
      });
      console.log('');
    }

    if (dryRun) {
      console.log('⚠️  This was a DRY RUN - no changes were made');
      console.log('   Run without --dry-run to perform actual migration');
    } else {
      console.log('✅ Migration complete!');
      console.log('   Deployments are now using Signal Gen engine');
      console.log('   Signal generation will run via BullMQ workers');
    }

  } catch (error) {
    logger.error('Migration failed', {
      error: error.message,
      stack: error.stack
    });
    console.error('❌ Migration failed:', error.message);
    process.exit(1);
  }
}

// Run migration
migrate()
  .then(() => {
    process.exit(0);
  })
  .catch(error => {
    console.error('Fatal error:', error);
    process.exit(1);
  });

