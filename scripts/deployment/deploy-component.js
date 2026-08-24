#!/usr/bin/env node

/**
 * Component Deployment Script
 * Phase 5: Production Deployment
 * 
 * Deploys a single MIDAS component with verification
 */

require('dotenv').config();

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const COMPONENTS = {
  'foundation': {
    name: 'Foundation',
    description: 'Shared module, database schema, Redis configuration',
    steps: [
      'Verify shared module',
      'Run database migrations',
      'Verify Redis connection'
    ]
  },
  'alpha-miner': {
    name: 'Alpha Miner',
    description: 'Strategy research and discovery',
    script: 'midas-alpha-miner/jobs/scheduler.js',
    pm2Name: 'midas-alpha-miner',
    dependsOn: ['foundation']
  },
  'forecast-engine': {
    name: 'Forecast Engine',
    description: 'Market regime detection (optional)',
    script: 'forecast/jobs/regimeCalculator.js',
    pm2Name: 'midas-forecast-engine',
    dependsOn: ['foundation']
  },
  'signal-generator': {
    name: 'Signal Generator',
    description: 'Real-time signal generation',
    script: 'jobs/start-workers.js',
    pm2Name: 'midas-signalgens',
    dependsOn: ['foundation', 'alpha-miner']
  },
  'trade-manager': {
    name: 'Trade Manager',
    description: 'Portfolio risk management',
    script: 'midas-trade-manager/index.js',
    pm2Name: 'midas-trade-manager',
    dependsOn: ['foundation', 'signal-generator']
  },
  'execution': {
    name: 'Execution Service',
    description: 'Order execution via IBKR',
    script: 'jobs/start-workers.js',
    pm2Name: 'midas-execution',
    dependsOn: ['foundation', 'trade-manager']
  },
  'position-tracker': {
    name: 'Position Tracker',
    description: 'P&L tracking and feedback (part of Trade Manager)',
    note: 'Already deployed with Trade Manager',
    dependsOn: ['trade-manager']
  },
  'dark-forest-monitor': {
    name: 'Dark Forest Monitor',
    description: 'Strategy health monitoring',
    script: 'midas-alpha-miner/darkforest/monitor.js',
    pm2Name: 'midas-darkforest-monitor',
    cron: '0 3 * * *', // Daily at 3 AM
    dependsOn: ['foundation', 'alpha-miner', 'position-tracker']
  }
};

/**
 * Deploy a component
 */
async function deployComponent(componentName, options = {}) {
  const { dryRun = false, usePm2 = true } = options;
  
  const component = COMPONENTS[componentName];
  if (!component) {
    throw new Error(`Unknown component: ${componentName}`);
  }
  
  console.log(`\n🚀 Deploying ${component.name}...`);
  console.log(`   Description: ${component.description}`);
  
  if (component.note) {
    console.log(`   Note: ${component.note}`);
  }
  
  // Check dependencies
  if (component.dependsOn && component.dependsOn.length > 0) {
    console.log(`\n   Dependencies: ${component.dependsOn.join(', ')}`);
    // In a real implementation, would check if dependencies are deployed
  }
  
  if (dryRun) {
    console.log(`\n   [DRY RUN] Would deploy ${component.name}`);
    console.log(`   Steps: ${component.steps?.join(', ') || 'Start service'}`);
    return { success: true, dryRun: true };
  }
  
  // Deploy component
  if (componentName === 'foundation') {
    return await deployFoundation();
  } else if (componentName === 'position-tracker') {
    console.log('   ✅ Position Tracker is part of Trade Manager (already deployed)');
    return { success: true, skipped: true };
  } else {
    return await deployService(component, usePm2);
  }
}

/**
 * Deploy Foundation
 */
async function deployFoundation() {
  console.log('\n   Step 1: Verifying shared module...');
  const sharedPath = path.join(__dirname, '../../shared');
  if (!fs.existsSync(sharedPath)) {
    throw new Error('Shared module not found');
  }
  console.log('   ✅ Shared module verified');
  
  console.log('\n   Step 2: Running database migrations...');
  // Run database table creation
  const { spawn } = require('child_process');
  await new Promise((resolve, reject) => {
    const proc = spawn('node', ['seed-app/1-create-db-tables.js'], {
      cwd: path.join(__dirname, '../..'),
      stdio: 'inherit'
    });
    
    proc.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Database migration failed with code ${code}`));
      }
    });
  });
  console.log('   ✅ Database migrations completed');
  
  console.log('\n   Step 3: Verifying Redis connection...');
  const redis = require('../../config/redisConfig');
  await redis.ping();
  console.log('   ✅ Redis connection verified');
  
  return { success: true };
}

/**
 * Deploy a service component
 */
async function deployService(component, usePm2) {
  if (!component.script && !component.pm2Name) {
    throw new Error(`Component ${component.name} has no deployment script`);
  }
  
  if (usePm2 && component.pm2Name) {
    console.log(`\n   Starting ${component.name} with PM2...`);
    
    // Check if already running
    const { exec } = require('child_process');
    await new Promise((resolve, reject) => {
      exec(`pm2 list | grep ${component.pm2Name}`, (error, stdout) => {
        if (stdout && stdout.includes(component.pm2Name)) {
          console.log(`   ⚠️  ${component.name} already running, restarting...`);
          exec(`pm2 restart ${component.pm2Name}`, (restartError) => {
            if (restartError) {
              reject(restartError);
            } else {
              resolve();
            }
          });
        } else {
          // Start new
          exec(`pm2 start ecosystem.config.js --only ${component.pm2Name}`, (startError) => {
            if (startError) {
              reject(startError);
            } else {
              resolve();
            }
          });
        }
      });
    });
    
    console.log(`   ✅ ${component.name} started with PM2`);
    
    // Wait a moment and check status
    await new Promise(resolve => setTimeout(resolve, 2000));
    await new Promise((resolve, reject) => {
      exec(`pm2 status ${component.pm2Name}`, (error, stdout) => {
        if (error) {
          reject(error);
        } else {
          const isOnline = stdout.includes('online');
          if (isOnline) {
            console.log(`   ✅ ${component.name} is online`);
            resolve();
          } else {
            reject(new Error(`${component.name} is not online`));
          }
        }
      });
    });
    
    return { success: true };
  } else {
    console.log(`\n   [Manual] Start ${component.name} manually:`);
    console.log(`   node ${component.script}`);
    return { success: true, manual: true };
  }
}

/**
 * Main function
 */
async function main() {
  const componentName = process.argv[2];
  const dryRun = process.argv.includes('--dry-run');
  const usePm2 = !process.argv.includes('--no-pm2');
  
  if (!componentName) {
    console.error('Usage: node deploy-component.js <component-name> [--dry-run] [--no-pm2]');
    console.error('\nAvailable components:');
    Object.keys(COMPONENTS).forEach(name => {
      console.error(`  - ${name}: ${COMPONENTS[name].description}`);
    });
    process.exit(1);
  }
  
  try {
    const result = await deployComponent(componentName, { dryRun, usePm2 });
    
    if (result.success) {
      console.log(`\n✅ ${COMPONENTS[componentName].name} deployment completed successfully!`);
      process.exit(0);
    } else {
      console.log(`\n❌ ${COMPONENTS[componentName].name} deployment failed!`);
      process.exit(1);
    }
  } catch (error) {
    console.error(`\n❌ Error deploying ${componentName}:`, error.message);
    console.error(error.stack);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  deployComponent,
  COMPONENTS
};

