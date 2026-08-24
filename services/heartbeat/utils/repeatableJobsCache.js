/**
 * Repeatable Jobs Query Cache Utility
 * Phase 5.2: Cache repeatable jobs queries to reduce Redis load
 * 
 * This module provides caching for getRepeatableJobs() calls to improve performance
 * and reduce load on Redis when checking scheduled jobs frequently.
 */

// Phase 5.2: Cache configuration
const CACHE_TTL_MS = Number(process.env.REPEATABLE_JOBS_CACHE_TTL_MS || 120000); // Default: 2 minutes

// Per-queue cache storage
// Map<queueName, { jobs: Array, timestamp: number }>
const cache = new Map();

/**
 * Get cached repeatable jobs for a queue
 * Phase 5.2: Returns cached results if available and not expired
 * @param {Object} queue - BullMQ queue instance
 * @param {string} queueName - Queue name (for cache key)
 * @returns {Promise<Array>} Array of repeatable jobs
 */
async function getCachedRepeatableJobs(queue, queueName = 'default') {
  const now = Date.now();
  const cached = cache.get(queueName);
  
  // Check if cache is valid
  if (cached && cached.timestamp && (now - cached.timestamp) < CACHE_TTL_MS) {
    return cached.jobs;
  }
  
  // Cache miss or expired - fetch fresh data
  try {
    const jobs = await queue.getRepeatableJobs();
    
    // Update cache
    cache.set(queueName, {
      jobs,
      timestamp: now
    });
    
    return jobs;
  } catch (error) {
    // If fetch fails and we have stale cache, return it
    if (cached && cached.jobs) {
      return cached.jobs;
    }
    throw error;
  }
}

/**
 * Invalidate cache for a specific queue
 * Phase 5.2: Clear cache when schedules are modified
 * @param {string} queueName - Queue name to invalidate (optional, clears all if not provided)
 */
function invalidateCache(queueName = null) {
  if (queueName) {
    cache.delete(queueName);
  } else {
    cache.clear();
  }
}

/**
 * Get cache statistics (for debugging/monitoring)
 * @returns {Object} Cache statistics
 */
function getCacheStats() {
  const stats = {
    totalCaches: cache.size,
    caches: {}
  };
  
  const now = Date.now();
  for (const [queueName, cached] of cache.entries()) {
    const age = now - cached.timestamp;
    const isExpired = age >= CACHE_TTL_MS;
    
    stats.caches[queueName] = {
      age: age,
      ageSeconds: Math.floor(age / 1000),
      isExpired,
      jobCount: cached.jobs ? cached.jobs.length : 0
    };
  }
  
  return stats;
}

module.exports = {
  getCachedRepeatableJobs,
  invalidateCache,
  getCacheStats,
  CACHE_TTL_MS
};

