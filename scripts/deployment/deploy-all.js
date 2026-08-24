#!/usr/bin/env node

/**
 * Complete Deployment Script
 * Phase 5: Production Deployment
 * 
 * Deploys all MIDAS components in the correct order
 */

require('dotenv').config();

const { deployComponent, COMPONENTS } = require('./deploy-component');
const { runPreDeploymentChecklist } = require('./pre-deployment-checklist');
const { runPostDeploymentVerification } = require('./post-deployment-verification');

// Deployment order (mandatory sequence)
const DEPLOYMENT_ORDER = [
  'foundation',
  'alpha-miner',
  'forecast-engine', // Optional, can be skipped
  'signal-generator',
  'trade-manager',
  'execution',
  'position-tracker', // Part of trade-manager
  'dark-forest-monitor'
];

/**
 * Deploy all components
 */
async function deployAll(options = {}) {
  const {
    dryRun = false,
    skipPreCheck = false,
    skipPostVerification = false,
    skipForecastEngine = true, // Optional component
    usePm2 = true
  } = options;
  
  console.log('\n' + '='.repeat(80));
  console.log('Phase 5: Complete MIDAS Deployment');
  console.log('='.repeat(80));
  
  if (dryRun) {
    console.log('\n⚠️  DRY RUN MODE - No actual deployment will occur\n');
  }
  
  // Step 1: Pre-deployment checklist
  if (!skipPreCheck) {
    console.log('\n📋 Step 1: Running Pre-Deployment Checklist...\n');
    try {
      await runPreDeploymentChecklist();
      console.log('\n✅ Pre-deployment checklist passed!\n');
    } catch (error) {
      console.error('\n❌ Pre-deployment checklist failed!');
      console.error('Please fix issues before deploying.');
      process.exit(1);
    }
  } else {
    console.log('\n⚠️  Skipping pre-deployment checklist (--skip-pre-check)\n');
  }
  
  // Step 2: Deploy components in order
  console.log('\n🚀 Step 2: Deploying Components...\n');
  const deploymentResults = [];
  
  for (let i = 0; i < DEPLOYMENT_ORDER.length; i++) {
    const componentName = DEPLOYMENT_ORDER[i];
    
    // Skip forecast-engine if requested
    if (componentName === 'forecast-engine' && skipForecastEngine) {
      console.log(`\n⏭️  Skipping ${COMPONENTS[componentName].name} (optional component)\n`);
      continue;
    }
    
    // Skip position-tracker (part of trade-manager)
    if (componentName === 'position-tracker') {
      console.log(`\n⏭️  Skipping ${COMPONENTS[componentName].name} (already deployed with Trade Manager)\n`);
      continue;
    }
    
    console.log(`\n[${i + 1}/${DEPLOYMENT_ORDER.length}] Deploying ${COMPONENTS[componentName].name}...`);
    console.log('─'.repeat(60));
    
    try {
      const result = await deployComponent(componentName, { dryRun, usePm2 });
      deploymentResults.push({ component: componentName, success: result.success });
      
      if (result.success) {
        console.log(`✅ ${COMPONENTS[componentName].name} deployed successfully`);
      } else {
        console.log(`❌ ${COMPONENTS[componentName].name} deployment failed`);
        if (!dryRun) {
          console.log('\n⚠️  Deployment stopped due to failure. Please fix and retry.');
          process.exit(1);
        }
      }
      
      // Small delay between deployments
      if (!dryRun) {
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
      
    } catch (error) {
      console.error(`❌ Error deploying ${componentName}:`, error.message);
      deploymentResults.push({ component: componentName, success: false, error: error.message });
      
      if (!dryRun) {
        console.log('\n⚠️  Deployment stopped due to error. Please fix and retry.');
        process.exit(1);
      }
    }
  }
  
  // Step 3: Post-deployment verification
  if (!skipPostVerification && !dryRun) {
    console.log('\n\n📋 Step 3: Running Post-Deployment Verification...\n');
    try {
      await runPostDeploymentVerification();
      console.log('\n✅ Post-deployment verification passed!\n');
    } catch (error) {
      console.error('\n⚠️  Post-deployment verification failed!');
      console.error('Please review errors and verify deployment manually.');
      // Don't exit - deployment may still be functional
    }
  } else if (dryRun) {
    console.log('\n⏭️  Skipping post-deployment verification (dry run mode)\n');
  } else {
    console.log('\n⚠️  Skipping post-deployment verification (--skip-post-verification)\n');
  }
  
  // Print summary
  console.log('\n' + '='.repeat(80));
  console.log('Deployment Summary');
  console.log('='.repeat(80));
  
  const successful = deploymentResults.filter(r => r.success).length;
  const failed = deploymentResults.filter(r => !r.success).length;
  
  console.log(`Total Components: ${deploymentResults.length}`);
  console.log(`✅ Successful: ${successful}`);
  console.log(`❌ Failed: ${failed}`);
  
  if (failed > 0) {
    console.log('\n❌ Failed Components:');
    deploymentResults.filter(r => !r.success).forEach(r => {
      console.log(`   - ${COMPONENTS[r.component].name}: ${r.error || 'Unknown error'}`);
    });
  }
  
  console.log('\n' + '='.repeat(80));
  
  if (dryRun) {
    console.log('✅ Dry run completed. Review above and run without --dry-run to deploy.');
  } else if (failed === 0) {
    console.log('✅ All components deployed successfully!');
    console.log('\n📝 Next Steps:');
    console.log('   1. Monitor logs: pm2 logs');
    console.log('   2. Check service status: pm2 status');
    console.log('   3. Run smoke tests: npm run test:phase4-e2e');
    console.log('   4. Monitor dashboards and metrics');
  } else {
    console.log('❌ Deployment completed with errors. Please review and fix.');
    process.exit(1);
  }
}

/**
 * Main function
 */
async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const skipPreCheck = process.argv.includes('--skip-pre-check');
  const skipPostVerification = process.argv.includes('--skip-post-verification');
  const skipForecastEngine = !process.argv.includes('--include-forecast');
  const usePm2 = !process.argv.includes('--no-pm2');
  
  try {
    await deployAll({
      dryRun,
      skipPreCheck,
      skipPostVerification,
      skipForecastEngine,
      usePm2
    });
  } catch (error) {
    console.error('\n❌ Fatal error during deployment:', error);
    console.error(error.stack);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  deployAll,
  DEPLOYMENT_ORDER
};

