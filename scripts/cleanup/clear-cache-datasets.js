#!/usr/bin/env node
/**
 * Clear cached bar datasets from Redis (development utility).
 *
 * This targets only the bar cache keys and leaves all other Redis data intact.
 * Key pattern: bars:{symbol}:{timeframe}:full
 *
 * Usage:
 *   node scripts/clear-cache-datasets.js
 */

const { redis, isRedisReady } = require('../../utils/redisHelper');

async function clearBarCaches() {
  if (!isRedisReady()) {
    console.error(`❌ Redis is not ready (status: ${redis.status || 'unknown'})`);
    process.exit(1);
  }

  try {
    const keys = await redis.keys('bars:*:*:full');
    if (!keys.length) {
      console.log('✅ No bar cache keys found (bars:*:*:full)');
      return;
    }

    const deleted = await redis.del(keys);
    console.log(`🧹 Cleared bar caches: deleted ${deleted} key(s)`);
    keys.forEach(k => console.log(`   - ${k}`));
  } catch (err) {
    console.error(`❌ Failed to clear bar caches: ${err.message}`);
    process.exit(1);
  }
}

clearBarCaches().then(() => process.exit(0));
