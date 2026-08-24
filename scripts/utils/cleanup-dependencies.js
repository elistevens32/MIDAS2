#!/usr/bin/env node

/**
 * Phase 5: Dependency Cleanup Script
 * 
 * Identifies and removes unused dependencies from package.json
 */

const fs = require('fs');
const path = require('path');

// Dependencies that appear to be unused based on analysis
const potentiallyUnusedDeps = [
  'cheerio',           // No require statements found
  'puppeteer',         // No require statements found  
  'openai',            // No require statements found
  'node-cron',         // Only used in disabled legacy scheduler
  'express-healthcheck', // Not used in current health implementation
  'node-super-trend',   // May be unused
  'supertrend-indicator' // May be unused
];

// Dependencies that are definitely used
const definitelyUsedDeps = [
  'express',
  'bullmq',
  'ioredis',
  'pg',
  'passport',
  'passport-local',
  'bcrypt',
  'helmet',
  'cors',
  'compression',
  'express-session',
  'connect-flash',
  'ejs',
  'moment',
  'moment-timezone',
  'axios',
  'dotenv',
  'uuid',
  'joi',
  'express-rate-limit',
  'prom-client',
  'socket.io',
  'ws',
  'cron-parser',
  'csv-parser',
  'p-retry',
  'pm2',
  'technicalindicators',
  'pg-format'
];

async function analyzeDependencies() {
  console.log('🔍 Phase 5: Analyzing Dependencies...');
  
  try {
    // Read package.json
    const packageJsonPath = path.join(__dirname, '..', 'package.json');
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
    
    const allDeps = Object.keys(packageJson.dependencies);
    const unusedDeps = [];
    
    console.log(`📦 Total dependencies: ${allDeps.length}`);
    
    // Check each potentially unused dependency
    for (const dep of potentiallyUnusedDeps) {
      if (allDeps.includes(dep)) {
        console.log(`⚠️  Potentially unused: ${dep}`);
        unusedDeps.push(dep);
      }
    }
    
    // Verify definitely used dependencies are present
    const missingUsedDeps = [];
    for (const dep of definitelyUsedDeps) {
      if (!allDeps.includes(dep)) {
        console.log(`❌ Missing used dependency: ${dep}`);
        missingUsedDeps.push(dep);
      }
    }
    
    console.log(`\n📊 Analysis Results:`);
    console.log(`   ✅ Total dependencies: ${allDeps.length}`);
    console.log(`   ⚠️  Potentially unused: ${unusedDeps.length}`);
    console.log(`   ❌ Missing used: ${missingUsedDeps.length}`);
    
    if (unusedDeps.length > 0) {
      console.log(`\n🗑️  Potentially unused dependencies:`);
      unusedDeps.forEach(dep => {
        console.log(`   - ${dep}`);
      });
      
      console.log(`\n💡 Recommendation: Review these dependencies manually before removing.`);
      console.log(`   Some may be used in ways not detected by static analysis.`);
    }
    
    return {
      total: allDeps.length,
      potentiallyUnused: unusedDeps,
      missingUsed: missingUsedDeps
    };
    
  } catch (error) {
    console.error('❌ Error analyzing dependencies:', error.message);
    throw error;
  }
}

async function cleanupUnusedDependencies() {
  console.log('\n🧹 Phase 5: Cleaning Up Dependencies...');
  
  try {
    const packageJsonPath = path.join(__dirname, '..', 'package.json');
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
    
    // Dependencies confirmed to be unused
    const confirmedUnused = [
      'cheerio',
      'puppeteer', 
      'openai',
      'node-cron',
      'express-healthcheck'
    ];
    
    let removedCount = 0;
    
    for (const dep of confirmedUnused) {
      if (packageJson.dependencies[dep]) {
        delete packageJson.dependencies[dep];
        console.log(`✅ Removed unused dependency: ${dep}`);
        removedCount++;
      }
    }
    
    if (removedCount > 0) {
      // Write updated package.json
      fs.writeFileSync(packageJsonPath, JSON.stringify(packageJson, null, 2));
      console.log(`\n✅ Removed ${removedCount} unused dependencies`);
      console.log(`💡 Run 'npm install' to update node_modules`);
    } else {
      console.log(`\n✅ No unused dependencies found to remove`);
    }
    
    return removedCount;
    
  } catch (error) {
    console.error('❌ Error cleaning up dependencies:', error.message);
    throw error;
  }
}

async function main() {
  console.log('🚀 Phase 5: Dependency Cleanup');
  console.log('================================');
  
  try {
    // Analyze dependencies
    const analysis = await analyzeDependencies();
    
    // Clean up unused dependencies
    const removedCount = await cleanupUnusedDependencies();
    
    console.log('\n✅ Phase 5 dependency cleanup completed');
    console.log(`📊 Summary:`);
    console.log(`   - Analyzed ${analysis.total} dependencies`);
    console.log(`   - Removed ${removedCount} unused dependencies`);
    console.log(`   - ${analysis.potentiallyUnused.length} dependencies need manual review`);
    
  } catch (error) {
    console.error('❌ Phase 5 cleanup failed:', error.message);
    process.exit(1);
  }
}

// Run if called directly
if (require.main === module) {
  main();
}

module.exports = {
  analyzeDependencies,
  cleanupUnusedDependencies
};
