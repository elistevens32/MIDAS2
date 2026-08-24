#!/usr/bin/env node
/**
 * Redis Configuration Verification Script
 * Phase 1, Step 5: Verify Redis Configuration for Worker Reliability
 * 
 * This script verifies that Redis is configured correctly for BullMQ workers,
 * checking persistence, memory policy, memory usage, and high availability settings.
 * 
 * Usage:
 *   node scripts/verification/verify-redis-config.js
 */

const redis = require('../../config/redisConfig');
const { logger } = require('../../utils/logger');
const moment = require('moment-timezone');

// Phase 5: EST Timezone Standardization
const EST_TZ = 'America/New_York';
if (process.env.TZ && process.env.TZ !== EST_TZ) {
  console.warn(`⚠️  TZ environment variable is ${process.env.TZ}, expected ${EST_TZ}`);
}
console.log(`🕐 Current EST Time: ${moment.tz(EST_TZ).format('YYYY-MM-DD HH:mm:ss z')}`);

async function verifyRedisConfig() {
  try {
    console.log('🔍 Starting Redis configuration verification...\n');
    
    // Test connection
    await redis.ping();
    console.log('✅ Redis connection successful');
    
    // Get Redis configuration
    console.log('\n📋 Checking Redis Configuration:');
    
    try {
      const appendonly = await redis.config('GET', 'appendonly');
      console.log(`✅ AOF persistence: ${appendonly[1]}`);
      
      if (appendonly[1] !== 'yes') {
        console.warn('⚠️  WARNING: AOF persistence is disabled');
        console.warn('   Enable AOF with: CONFIG SET appendonly yes');
        console.warn('   This ensures job data survives Redis restarts');
      }
    } catch (error) {
      console.warn('⚠️  Could not check AOF persistence:', error.message);
    }
    
    try {
      const appendfsync = await redis.config('GET', 'appendfsync');
      console.log(`✅ AOF sync: ${appendfsync[1]}`);
      
      if (appendfsync[1] === 'no') {
        console.warn('⚠️  WARNING: AOF sync is disabled');
        console.warn('   Consider setting to "everysec" for better persistence');
      }
    } catch (error) {
      console.warn('⚠️  Could not check AOF sync:', error.message);
    }
    
    try {
      const maxmemoryPolicy = await redis.config('GET', 'maxmemory-policy');
      console.log(`✅ Memory policy: ${maxmemoryPolicy[1]}`);
      
      if (maxmemoryPolicy[1] !== 'noeviction') {
        console.warn('⚠️  WARNING: maxmemory-policy is not "noeviction"');
        console.warn('   This could cause job loss if Redis runs out of memory');
        console.warn('   Set with: CONFIG SET maxmemory-policy noeviction');
      }
    } catch (error) {
      console.warn('⚠️  Could not check memory policy:', error.message);
    }
    
    try {
      const maxmemory = await redis.config('GET', 'maxmemory');
      const maxmemoryValue = maxmemory[1];
      const maxmemoryMB = maxmemoryValue === '0' ? 0 : parseInt(maxmemoryValue) / 1024 / 1024;
      
      if (maxmemoryValue === '0') {
        console.log(`✅ Max memory: ${maxmemoryValue} (unlimited)`);
      } else {
        console.log(`✅ Max memory: ${maxmemoryValue} (${maxmemoryMB.toFixed(0)}MB)`);
      }
      
      if (maxmemoryMB > 0 && maxmemoryMB < 512) {
        console.warn('⚠️  WARNING: Max memory is less than 512MB');
        console.warn('   Consider increasing for production workloads');
        console.warn('   Set with: CONFIG SET maxmemory 512mb');
      }
    } catch (error) {
      console.warn('⚠️  Could not check max memory:', error.message);
    }
    
    // Check memory usage (2025 best practice: warn if >75%)
    console.log('\n💾 Checking Memory Usage:');
    try {
      const memoryInfo = await redis.info('memory');
      const usedMemoryMatch = memoryInfo.match(/used_memory:(\d+)/);
      const maxmemoryMatch = memoryInfo.match(/maxmemory:(\d+)/);
      
      if (usedMemoryMatch) {
        const usedMemory = parseInt(usedMemoryMatch[1]);
        const usedMemoryMB = usedMemory / 1024 / 1024;
        console.log(`✅ Used memory: ${usedMemoryMB.toFixed(2)}MB`);
        
        if (maxmemoryMatch && maxmemoryMatch[1] !== '0') {
          const maxmemory = parseInt(maxmemoryMatch[1]);
          const maxmemoryMB = maxmemory / 1024 / 1024;
          const usagePercentage = (usedMemoryMB / maxmemoryMB) * 100;
          
          console.log(`✅ Memory usage: ${usagePercentage.toFixed(1)}%`);
          
          if (usagePercentage > 80) {
            console.warn(`⚠️  CRITICAL: Redis memory usage is ${usagePercentage.toFixed(1)}%`);
            console.warn('   Set up alerts for memory usage > 80%');
            console.warn('   Consider increasing maxmemory or optimizing job data');
          } else if (usagePercentage > 75) {
            console.warn(`⚠️  WARNING: Redis memory usage is ${usagePercentage.toFixed(1)}%`);
            console.warn('   Set up alerts for memory usage > 75%');
            console.warn('   Consider increasing maxmemory or optimizing job data');
          } else {
            console.log(`✅ Memory usage is healthy (${usagePercentage.toFixed(1)}%)`);
          }
        } else {
          console.log('ℹ️  Max memory not set (unlimited)');
        }
      }
    } catch (error) {
      console.warn('⚠️  Could not check memory usage:', error.message);
    }
    
    // Check for replication (high availability)
    console.log('\n🔄 Checking Replication Status:');
    try {
      const replicationInfo = await redis.info('replication');
      const roleMatch = replicationInfo.match(/role:(master|slave)/);
      
      if (roleMatch) {
        const role = roleMatch[1];
        console.log(`✅ Redis role: ${role}`);
        
        if (role === 'slave') {
          const masterHostMatch = replicationInfo.match(/master_host:([^\s]+)/);
          const masterPortMatch = replicationInfo.match(/master_port:(\d+)/);
          
          if (masterHostMatch && masterPortMatch) {
            console.log(`   ✅ Running as replica (master: ${masterHostMatch[1]}:${masterPortMatch[1]})`);
            console.log('   ✅ Good for high availability');
          }
        } else {
          console.warn('   ⚠️  Running as single master - consider replication for failover');
          console.warn('   Single-node Redis is a single point of failure (SPOF)');
        }
      } else {
        console.warn('⚠️  Could not determine Redis role');
      }
    } catch (error) {
      console.warn('⚠️  Could not check replication status:', error.message);
    }
    
    // Check for Sentinel mode (automatic failover - 2025 best practice)
    console.log('\n🛡️  Checking Sentinel Mode:');
    try {
      const sentinelInfo = await redis.info('sentinel');
      if (sentinelInfo && sentinelInfo.includes('sentinel_masters')) {
        const mastersMatch = sentinelInfo.match(/sentinel_masters:(\d+)/);
        if (mastersMatch) {
          console.log(`✅ Redis Sentinel mode detected - ${mastersMatch[1]} master(s) monitored`);
          console.log('   ✅ Automatic failover enabled');
        } else {
          console.log('✅ Redis Sentinel mode detected - automatic failover enabled');
        }
      } else {
        console.warn('⚠️  Redis Sentinel not detected - consider enabling for automatic failover');
        console.warn('   Single-node Redis is a single point of failure');
        console.warn('   See docs/REDIS_REQUIREMENTS.md for setup instructions');
      }
    } catch (error) {
      // Sentinel check may fail if not in sentinel mode - this is OK
      console.warn('⚠️  Sentinel mode check not available (expected if not using Sentinel)');
      console.warn('   Consider enabling Redis Sentinel for production high availability');
    }
    
    // Test for excessive requests (optimize stalledInterval if needed)
    console.log('\n📊 Checking Redis Statistics:');
    try {
      const statsInfo = await redis.info('stats');
      const totalCommandsMatch = statsInfo.match(/total_commands_processed:(\d+)/);
      const instantaneousOpsMatch = statsInfo.match(/instantaneous_ops_per_sec:(\d+)/);
      
      if (totalCommandsMatch) {
        const totalCommands = parseInt(totalCommandsMatch[1]);
        console.log(`✅ Total commands processed: ${totalCommands.toLocaleString()}`);
      }
      
      if (instantaneousOpsMatch) {
        const opsPerSec = parseInt(instantaneousOpsMatch[1]);
        console.log(`✅ Current operations per second: ${opsPerSec}`);
        
        if (opsPerSec > 1000) {
          console.warn('⚠️  WARNING: High operations per second detected');
          console.warn('   Consider optimizing worker stalledInterval if seeing excessive requests');
        }
      }
    } catch (error) {
      console.warn('⚠️  Could not check Redis statistics:', error.message);
    }
    
    // Check Redis version
    console.log('\n📦 Checking Redis Version:');
    try {
      const serverInfo = await redis.info('server');
      const versionMatch = serverInfo.match(/redis_version:([^\s]+)/);
      if (versionMatch) {
        const version = versionMatch[1];
        console.log(`✅ Redis version: ${version}`);
        
        const majorVersion = parseInt(version.split('.')[0]);
        if (majorVersion < 6) {
          console.warn('⚠️  WARNING: Redis version is older than 6.0');
          console.warn('   Consider upgrading to Redis 6.0+ for better BullMQ compatibility');
        }
      }
    } catch (error) {
      console.warn('⚠️  Could not check Redis version:', error.message);
    }
    
    console.log('\n✅ Redis configuration verification completed');
    console.log('📚 See docs/REDIS_REQUIREMENTS.md for detailed requirements and recommendations');
    
    logger.info('Redis configuration verification completed', {
      type: 'redis_config_verification',
      timestamp: new Date().toISOString(),
      estTime: moment.tz(EST_TZ).format('YYYY-MM-DD HH:mm:ss z') // Phase 5: Add EST time
    });
    
  } catch (error) {
    console.error('❌ Redis configuration verification failed:', error.message);
    logger.error('Redis configuration verification failed', {
      type: 'redis_config_verification_error',
      error: error.message,
      stack: error.stack,
      timestamp: new Date().toISOString(),
      estTime: moment.tz(EST_TZ).format('YYYY-MM-DD HH:mm:ss z') // Phase 5: Add EST time
    });
    process.exit(1);
  } finally {
    await redis.quit();
  }
}

// Run verification
verifyRedisConfig();








