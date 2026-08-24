#!/usr/bin/env node
/**
 * PM2 Start All Script for MIDAS
 * 
 * This script ensures that `pm2 start all` works by:
 * 1. Checking if PM2 has any saved processes
 * 2. If not, loading processes from ecosystem.config.js
 * 3. Saving the process list so `pm2 start all` will work in the future
 * 4. Starting all processes
 * 
 * Usage:
 *   node scripts/pm2/start-all.js [--env development|production]
 * 
 * Or as a PM2 command:
 *   pm2 start scripts/pm2/start-all.js --interpreter node
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

// Get environment from command line args or default to development
const env = process.argv.includes('--env') 
  ? process.argv[process.argv.indexOf('--env') + 1] 
  : process.env.NODE_ENV || 'development';

const ecosystemPath = path.join(__dirname, 'ecosystem.config.js');

function runCommand(command, description) {
  try {
    console.log(`\n📋 ${description}...`);
    const output = execSync(command, { 
      encoding: 'utf8',
      stdio: 'inherit',
      cwd: path.join(__dirname, '../..')
    });
    return { success: true, output };
  } catch (error) {
    console.error(`❌ Error: ${description} failed`);
    console.error(error.message);
    return { success: false, error };
  }
}

function checkPm2Processes() {
  try {
    const output = execSync('pm2 jlist', { encoding: 'utf8', stdio: 'pipe' });
    const processes = JSON.parse(output);
    // Filter out modules (like pm2-logrotate) and only count actual apps
    const apps = processes.filter(p => p.name && !p.name.startsWith('pm2-'));
    return apps.length > 0;
  } catch (error) {
    // If pm2 jlist fails, assume no processes
    return false;
  }
}

function checkPm2SavedProcesses() {
  try {
    // Check if PM2 has a saved process list by checking the dump file
    const homedir = os.homedir();
    const dumpFile = `${homedir}/.pm2/dump.pm2`;
    
    if (fs.existsSync(dumpFile)) {
      const dump = JSON.parse(fs.readFileSync(dumpFile, 'utf8'));
      // Check if dump has any apps (not just modules)
      const apps = dump.filter(p => p.name && !p.name.startsWith('pm2-'));
      return apps.length > 0;
    }
    return false;
  } catch (error) {
    // If check fails, assume no saved processes
    return false;
  }
}

function startFromEcosystem(env) {
  return runCommand(
    `pm2 start ${ecosystemPath} --env ${env}`,
    'Starting processes from ecosystem.config.js'
  );
}

function resurrectSavedProcesses() {
  return runCommand('pm2 resurrect', 'Resurrecting PM2 saved processes');
}

async function main() {
  console.log('🚀 MIDAS PM2 Startup Script');
  console.log(`📦 Environment: ${env}`);
  console.log(`📁 Ecosystem config: ${ecosystemPath}`);

  // Check if ecosystem config exists
  if (!fs.existsSync(ecosystemPath)) {
    console.error(`❌ Ecosystem config not found at: ${ecosystemPath}`);
    process.exit(1);
  }

  // Check if PM2 has any running processes
  const hasRunningProcesses = checkPm2Processes();
  
  // Check if PM2 has saved processes (for `pm2 start all` to work)
  const hasSavedProcesses = checkPm2SavedProcesses();

  if (!hasRunningProcesses && !hasSavedProcesses) {
    console.log('\n📝 No PM2 processes found. Loading from ecosystem.config.js...');
    
    // Start from ecosystem config
    const result = startFromEcosystem(env);

    if (!result.success) {
      console.error('❌ Failed to start processes from ecosystem.config.js');
      process.exit(1);
    }

    // Wait a moment for processes to initialize
    console.log('\n⏳ Waiting for processes to initialize...');
    await new Promise(resolve => setTimeout(resolve, 2000));

    // Save the process list so `pm2 start all` will work in the future
    console.log('\n💾 Saving PM2 process list...');
    runCommand('pm2 save', 'Saving PM2 process list');
    
    console.log('\n✅ Processes loaded and saved. `pm2 start all` will now work.');
  } else if (!hasRunningProcesses && hasSavedProcesses) {
    console.log('\n✅ PM2 has saved processes. Starting all processes...');
    
    // Start all saved processes; if none found, fall back to resurrect then ecosystem start
    let result = runCommand('pm2 start all', 'Starting all PM2 processes');

    if (!result.success) {
      console.warn('⚠️  pm2 start all failed; attempting resurrect then ecosystem start...');
      const resurrect = resurrectSavedProcesses();
      if (!resurrect.success) {
        console.error('❌ Failed to resurrect PM2 processes. Try running: node scripts/pm2/setup-pm2.js');
        process.exit(1);
      }
      result = runCommand('pm2 start all', 'Starting all PM2 processes after resurrect');
      if (!result.success) {
        console.warn('⚠️  pm2 start all still reported no processes. Bootstrapping from ecosystem.config.js...');
        const ecos = startFromEcosystem(env);
        if (!ecos.success) {
          console.error('❌ Failed to start processes from ecosystem.config.js after fallback.');
          process.exit(1);
        }
        runCommand('pm2 save', 'Saving PM2 process list after fallback');
      }
    }
  } else {
    console.log('\n✅ PM2 processes are already running.');
    console.log('💡 Use `pm2 restart all` to restart processes');
    console.log('💡 Use `pm2 stop all` to stop processes');
  }

  // Show final status
  console.log('\n📊 Current PM2 Status:');
  runCommand('pm2 list', 'Displaying PM2 process list');

  console.log('\n✅ Startup complete!');
  console.log('\n💡 Tips:');
  console.log('   - Use `pm2 list` to view all processes');
  console.log('   - Use `pm2 logs` to view logs');
  console.log('   - Use `pm2 stop all` to stop all processes');
  console.log('   - Use `pm2 restart all` to restart all processes');
  console.log('   - Use `pm2 delete all` to remove all processes');
}

main().catch(error => {
  console.error('❌ Fatal error:', error);
  process.exit(1);
});
