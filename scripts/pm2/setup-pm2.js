#!/usr/bin/env node
/**
 * PM2 Setup Script for MIDAS
 * 
 * This script initializes PM2 by loading processes from ecosystem.config.js
 * and saving them so that `pm2 start all` will work in the future.
 * 
 * Run this once after cloning the repository or when PM2 processes are cleared.
 * 
 * Usage:
 *   node scripts/pm2/setup-pm2.js [--env development|production]
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

// Get environment from command line args or default to development
const env = process.argv.includes('--env') 
  ? process.argv[process.argv.indexOf('--env') + 1] 
  : process.env.NODE_ENV || 'development';

const ecosystemPath = path.join(__dirname, 'ecosystem.config.js');
const projectRoot = path.join(__dirname, '../..');

function runCommand(command, description) {
  try {
    console.log(`\n📋 ${description}...`);
    execSync(command, { 
      encoding: 'utf8',
      stdio: 'inherit',
      cwd: projectRoot
    });
    return true;
  } catch (error) {
    console.error(`❌ Error: ${description} failed`);
    console.error(error.message);
    return false;
  }
}

function checkPm2Processes() {
  try {
    const output = execSync('pm2 jlist', { encoding: 'utf8', cwd: projectRoot });
    const processes = JSON.parse(output);
    // Filter out modules (like pm2-logrotate) and only count actual apps
    const apps = processes.filter(p => p.name && !p.name.startsWith('pm2-'));
    return apps.length > 0;
  } catch (error) {
    return false;
  }
}

async function main() {
  console.log('🔧 MIDAS PM2 Setup Script');
  console.log(`📦 Environment: ${env}`);
  console.log(`📁 Ecosystem config: ${ecosystemPath}`);

  // Check if ecosystem config exists
  if (!fs.existsSync(ecosystemPath)) {
    console.error(`❌ Ecosystem config not found at: ${ecosystemPath}`);
    process.exit(1);
  }

  // Check if PM2 already has processes
  const hasProcesses = checkPm2Processes();

  if (hasProcesses) {
    console.log('\n✅ PM2 processes already exist.');
    console.log('💡 To reload from ecosystem.config.js, run:');
    console.log(`   pm2 delete all && node scripts/pm2/setup-pm2.js --env ${env}`);
    return;
  }

  console.log('\n📝 Setting up PM2 processes from ecosystem.config.js...');
  
  // Delete any existing processes first (clean slate)
  console.log('\n🧹 Cleaning up any existing PM2 processes...');
  try {
    execSync('pm2 delete all', { stdio: 'ignore', cwd: projectRoot });
  } catch (error) {
    // Ignore errors if no processes exist
  }

  // Start from ecosystem config
  const started = runCommand(
    `pm2 start ${ecosystemPath} --env ${env}`,
    'Starting processes from ecosystem.config.js'
  );

  if (!started) {
    console.error('❌ Failed to start processes from ecosystem.config.js');
    process.exit(1);
  }

  // Wait a moment for processes to initialize
  console.log('\n⏳ Waiting for processes to initialize...');
  await new Promise(resolve => setTimeout(resolve, 3000));

  // Save the process list so `pm2 start all` will work in the future
  console.log('\n💾 Saving PM2 process list...');
  const saved = runCommand('pm2 save', 'Saving PM2 process list');

  if (!saved) {
    console.error('❌ Failed to save PM2 process list');
    process.exit(1);
  }

  // Show final status
  console.log('\n📊 PM2 Status:');
  runCommand('pm2 list', 'Displaying PM2 process list');

  console.log('\n✅ Setup complete!');
  console.log('\n💡 You can now use:');
  console.log('   - `pm2 start all` to start all processes');
  console.log('   - `pm2 stop all` to stop all processes');
  console.log('   - `pm2 restart all` to restart all processes');
  console.log('   - `pm2 list` to view all processes');
  console.log('   - `pm2 logs` to view logs');
}

main().catch(error => {
  console.error('❌ Fatal error:', error);
  process.exit(1);
});
