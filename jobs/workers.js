const { Worker } = require('bullmq');
const { logger } = require('../utils/logger');
const redis = require('../config/redisConfig');
const { dataIngestionQueue, calculationQueue, emailQueue, emailFailedQueue, healthCheckQueue, tradeQueue, tradeSignalQueue, signalGenerationQueue, signalQualityMonitoringQueue, orderIntentQueue, bulkIngestQueue, parquetLoadQueue } = require('./queues'); // researchQueue removed (Phase 3: Alpha Miner Removal)
const { errorHandler } = require('./errorHandling');
const { getJobOptions } = require('./jobOptions');
// Optional event loop monitoring (enable via ENABLE_EVENT_LOOP_MONITORING=true)
if (process.env.ENABLE_EVENT_LOOP_MONITORING === 'true') {
  try {
    require('../utils/eventLoopMonitor');
    logger.info('Event loop monitoring enabled', { type: 'event_loop_monitoring_enabled' });
  } catch (err) {
    logger.warn('Event loop monitoring could not be enabled (missing deps?)', { error: err.message });
  }
}
const axios = require('axios');
const pool = require('../config/dbConfig');
const moment = require('moment-timezone');
const path = require('path');
const { performanceMonitor } = require('../utils/performanceMonitor');
const { executeWithRetry } = require('../utils/retryHelper');
// Phase 6.2: Import centralized worker configuration
const {
  DATA_INGESTION_CONCURRENCY,
  FLOW_SCHEDULER_CONCURRENCY,
  CALCULATION_CONCURRENCY,
  EMAIL_CONCURRENCY,
  HEALTH_CHECK_CONCURRENCY,
  DATA_VALIDATION_CONCURRENCY,
  // RESEARCH_CONCURRENCY removed (Phase 3: Alpha Miner Removal)
  TRADE_CONCURRENCY,
  TRADE_SIGNAL_CONCURRENCY,
  ORDER_INTENT_CONCURRENCY // Phase 5.3: OrderIntent worker concurrency
} = require('../config/workerConfig');

// Timeout defaults (can be overridden via env)
const FORECAST_JOB_TIMEOUT_MS = parseInt(process.env.FORECAST_JOB_TIMEOUT_MS || '300000', 10); // 5 minutes default
const WORKER_THREADS_ENABLED = process.env.WORKER_THREADS_ENABLED === 'true';

// Helper to enforce timeouts on long-running jobs
async function runWithTimeout(fn, timeoutMs, job) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Job timed out after ${timeoutMs}ms${job ? ` (jobId: ${job.id})` : ''}`));
    }, timeoutMs);

    Promise.resolve()
      .then(fn)
      .then(result => {
        clearTimeout(timer);
        resolve(result);
      })
      .catch(err => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

// ============================================================================
// SINGLETON PATTERN & WORKER INSTANCE GUARD - PREVENT DUPLICATE WORKERS
// ============================================================================
// Phase: Worker Process Spawn Fix - Prevent duplicate Worker instances
// This prevents the issue where requiring this module multiple times creates
// duplicate Worker instances, leading to hundreds of BullMQ child processes.

// Global worker instance tracking
// Phase: Worker Process Spawn Fix - Track worker instances to prevent duplicates
if (!global.__MIDAS_WORKERS_INSTANCES) {
  global.__MIDAS_WORKERS_INSTANCES = new Map();
  global.__MIDAS_WORKERS_INSTANCE_ID = `workers-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}

// Check if workers have already been created in this process
if (global.__MIDAS_WORKERS_CREATED) {
  console.error('🚨 CRITICAL: Worker instances already created in this process!');
  console.error('💡 This indicates workers.js is being required multiple times.');
  console.error('💡 Instance ID:', global.__MIDAS_WORKERS_INSTANCE_ID);
  console.error('💡 This will cause duplicate Worker instances and process spawn issues.');
  console.error('💡 Existing worker instances:', Array.from(global.__MIDAS_WORKERS_INSTANCES.keys()));
  // Don't exit - allow the module to export existing workers, but log the warning
  logger.error('Workers module required multiple times', {
    type: 'worker_duplicate_require',
    instanceId: global.__MIDAS_WORKERS_INSTANCE_ID,
    pid: process.pid,
    existingInstances: Array.from(global.__MIDAS_WORKERS_INSTANCES.keys())
  });
}

// Mark that workers are being created
global.__MIDAS_WORKERS_CREATED = true;

/**
 * Register a worker instance for tracking
 * @param {string} workerName - Name of the worker
 * @param {Worker} workerInstance - The Worker instance
 */
function registerWorkerInstance(workerName, workerInstance) {
  if (global.__MIDAS_WORKERS_INSTANCES.has(workerName)) {
    const existing = global.__MIDAS_WORKERS_INSTANCES.get(workerName);
    logger.warn('Worker instance already registered', {
      type: 'worker_duplicate_instance',
      workerName,
      existingPid: existing.pid,
      newPid: process.pid,
      instanceId: global.__MIDAS_WORKERS_INSTANCE_ID
    });
    // Close the duplicate instance to prevent process accumulation
    if (workerInstance && typeof workerInstance.close === 'function') {
      workerInstance.close().catch(err => {
        logger.error('Error closing duplicate worker instance', {
          type: 'worker_duplicate_close_error',
          workerName,
          error: err.message
        });
      });
    }
    return existing.worker;
  }
  
  global.__MIDAS_WORKERS_INSTANCES.set(workerName, {
    worker: workerInstance,
    pid: process.pid,
    instanceId: global.__MIDAS_WORKERS_INSTANCE_ID,
    createdAt: new Date().toISOString()
  });
  
  return workerInstance;
}

// ========================================================================
// PHASE 0.4: OOM Prevention Kill-Switch
// ========================================================================
// Monitor memory and exit gracefully before OOM
// Default threshold: 7.5GB (kill before hitting 8GB limit)
const OOM_KILL_THRESHOLD = parseInt(process.env.OOM_KILL_THRESHOLD_MB || '7680', 10) * 1024 * 1024; // 7.5GB default

setInterval(() => {
  const mem = process.memoryUsage();
  if (mem.heapUsed > OOM_KILL_THRESHOLD) {
    console.error(`❌ OOM imminent - heap used: ${(mem.heapUsed / 1024 / 1024).toFixed(2)} MB (threshold: ${(OOM_KILL_THRESHOLD / 1024 / 1024).toFixed(2)} MB)`);
    console.error('   Exiting worker to prevent crash...');
    // Give time for current job to complete (if possible)
    setTimeout(() => {
      process.exit(1);
    }, 5000); // 5 second grace period
  }
}, 10000); // Check every 10 seconds

// Phase 1: Email processors
const DailySummaryProcessor = require('./providers/email/processors/daily-summary-processor');
const EmailNotificationProcessor = require('./providers/email/processors/email-notification-processor');
// Phase 4.3: Daily Regime Summary processor
const DailyRegimeSummaryProcessor = require('./providers/email/processors/daily-regime-summary-processor');

function trackWorkerPerformance(queueName, worker) {
  if (!worker || typeof worker.on !== 'function') {
    return;
  }

  worker.on('completed', (job) => {
    const duration = job?.finishedOn && job?.processedOn
      ? job.finishedOn - job.processedOn
      : 0;
    performanceMonitor.recordQueueJob(queueName, duration, true);
  });

  worker.on('failed', (job) => {
    const finished = job?.finishedOn || job?.failedOn || Date.now();
    const duration = job?.processedOn ? finished - job.processedOn : 0;
    performanceMonitor.recordQueueJob(queueName, duration, false);
  });
}

/**
 * Phase 1.1: Retry configuration for Massive API calls
 * Determines if an error should be retried based on error type
 * 
 * @param {Error} error - The error to evaluate
 * @returns {boolean} True if error should be retried, false otherwise
 */
function shouldRetryMassiveApiError(error) {
  // Retryable connection errors
  const retryableCodes = ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'ECONNRESET'];
  if (error.code && retryableCodes.includes(error.code)) {
    return true;
  }
  
  // Retry on timeout errors (axios timeout)
  if (error.code === 'ECONNABORTED' || error.message?.includes('timeout')) {
    return true;
  }
  
  // Don't retry authentication errors (401, 403)
  if (error.response) {
    const status = error.response.status;
    if (status === 401 || status === 403) {
      return false;
    }
    // Don't retry validation errors (400)
    if (status === 400) {
      return false;
    }
    // Don't retry rate limit errors (429) - handled separately
    if (status === 429) {
      return false;
    }
  }
  
  // Don't retry other non-retryable errors
  return false;
}

/**
 * Phase 1.1: Create axios instance with timeout configuration for Massive API
 */
const massiveApiClient = axios.create({
  timeout: 30000, // 30 second timeout
  headers: {
    'User-Agent': 'MIDAS-DataIngestion/1.0'
  }
});

/**
 * Phase 1 Step 3: Error categorization utility
 * Categorizes errors for better error handling and alerting
 * 
 * @param {Error} error - The error to categorize
 * @returns {string} Error category: 'network', 'validation', 'processing', 'database', 'unknown'
 */
function categorizeError(error) {
  // Network errors
  if (error.code === 'ECONNREFUSED' || error.code === 'ETIMEDOUT' || error.code === 'ENOTFOUND' || error.code === 'ECONNRESET') {
    return 'network';
  }
  
  // HTTP errors
  if (error.response) {
    const status = error.response.status;
    if (status >= 500) {
      return 'network'; // Server errors are network-related
    } else if (status === 404 || status === 403) {
      return 'validation'; // Client errors are validation-related
    }
  }
  
  // Validation errors
  if (error.name === 'ValidationError' || error.name === 'SyntaxError' || error.message.includes('invalid') || error.message.includes('missing')) {
    return 'validation';
  }
  
  // Database errors
  if (error.code && error.code.startsWith('23') || error.message.includes('database') || error.message.includes('SQL')) {
    return 'database';
  }
  
  // Processing errors
  if (error.message.includes('processing') || error.message.includes('timeout') || error.message.includes('failed to process')) {
    return 'processing';
  }
  
  return 'unknown';
}

/**
 * Phase 1 Step 3: External alert integration
 * Sends alerts for critical failures (placeholder for future integration)
 * 
 * @param {Object} alertData - Alert data to send
 */
async function sendExternalAlert(alertData) {
  // TODO: Integrate with Slack webhook, PagerDuty, etc.
  // Example: await fetch(process.env.SLACK_WEBHOOK_URL, { method: 'POST', body: JSON.stringify(alertData) });
  logger.warn('External alert (not yet configured):', {
    type: 'external_alert_placeholder',
    alertData
  });
}

/**
 * Phase 1 Step 3: Idempotency check utility
 * Checks if a job has already been processed to prevent duplicate processing
 * 
 * @param {Object} job - BullMQ job instance
 * @param {Object} redis - Redis connection instance
 * @returns {Promise<boolean>} True if already processed, false otherwise
 */
async function checkIdempotency(job, redis) {
  try {
    const jobKey = `job:processed:${job.id}`;
    const alreadyProcessed = await redis.get(jobKey);
    
    if (alreadyProcessed) {
      logger.info(`Job ${job.id} already processed, skipping`, {
        type: 'job_idempotent_skip',
        jobId: job.id,
        queue: job.queueName || 'unknown'
      });
      return true;
    }
    
    // Mark as processing (use Redis SETEX for atomic operation with TTL)
    await redis.setex(jobKey, 86400, '1'); // 24 hour TTL
    return false;
  } catch (error) {
    // If idempotency check fails, log but continue processing
    logger.warn(`Idempotency check failed for job ${job.id}:`, {
      type: 'idempotency_check_error',
      jobId: job.id,
      error: error.message
    });
    return false; // Continue processing if check fails
  }
}

// Import job processors from providers
// NOTE: Standardized providers now use flows system, not direct worker processing
// const { processJob: processPolygonJob } = require('./providers/data-ingestion/polygon-fetch-daily-historical-data');
// const { processJob: processQualityScoresJob, additionalCalculationProcessing: additionalQualityScoresProcessing } = require('./providers/calculation/daily-quality-scores');
const { processJob: processQualityScoreCalculationsJob, createJobsForAllStocks } = require('./providers/calculation/quality-score-calculations');
// const { processJob: processEmailNotificationJob } = require('./providers/email/email-notification');
// const { processJob: processSystemHealthCheckJob } = require('./providers/health-check/system-health-check');
const { processJob: processMassiveValidationJob } = require('./providers/data-validation/validate-massive-daily-data');
// Phase 5.2: Forecast Engine job processor
const { processForecastUpdateJob } = require('../forecast/jobs/forecastUpdateJob');

const EMAIL_FAILURE_TRACKER_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const emailFailureTracker = new Map();

function markEmailFinalFailure(jobId) {
  if (emailFailureTracker.has(jobId)) {
    return false;
  }
  const timeout = setTimeout(() => {
    emailFailureTracker.delete(jobId);
  }, EMAIL_FAILURE_TRACKER_TTL_MS);
  emailFailureTracker.set(jobId, timeout);
  return true;
}

function clearEmailFinalFailure(jobId) {
  const timeout = emailFailureTracker.get(jobId);
  if (timeout) {
    clearTimeout(timeout);
    emailFailureTracker.delete(jobId);
  }
}

/**
 * Process Massive daily historical data job
 * 
 * This function fetches daily historical stock data from the Massive API and stores it
 * in the daily_massive_stock_history table. It implements idempotent processing by
 * checking for existing records before inserting new ones.
 * 
 * **Phase 3 Implementation**: Optimized worker processing with batch operations
 * **Phase 2.1**: Added automatic stock demotion when no data is available
 * 
 * **Processing Flow**:
 * 1. Validates Massive API key
 * 2. Fetches data from Massive API for the specified date range
 *    - Splits large ranges (>365 days) into yearly chunks to avoid API limits
 * 3. Batch queries existing records (single query instead of per-date checks)
 * 4. Filters API results in-memory using Set for fast duplicate detection
 * 5. Batch inserts new records (100 records per batch)
 * 6. Updates stock_data table with processing status
 * 
 * **Error Handling**:
 * - Throws error if API key is missing
 * - Logs detailed error information for API failures
 * - Continues processing other records if one fails
 * - Updates stock_data only after successful processing
 * - Phase 2.1: Sets high_priority = false when no data is returned
 * 
 * @async
 * @function processMassiveJob
 * @param {Object} data - Job data object containing:
 *   - {string} stockId - Stock UUID from stock_data table
 *   - {string} ticker - Stock ticker symbol (e.g., 'AAPL')
 *   - {string} startDate - Start date in YYYY-MM-DD format
 *   - {string} endDate - End date in YYYY-MM-DD format
 *   - {string} type - Job type (must be 'daily' for routing)
 *   - {string} [flowId] - Flow ID for tracking (optional)
 * @returns {Promise<Object>} Processing result with the following structure:
 *   - {boolean} processed - Whether processing succeeded
 *   - {string} ticker - Stock ticker symbol
 *   - {string} stockId - Stock UUID
 *   - {string} dateRange - Date range formatted as "startDate to endDate"
 *   - {number} recordsStored - Number of new records stored in database
 *   - {number} recordsSkipped - Number of duplicate records skipped
 *   - {number} totalRecords - Total number of records from API
 *   - {string} timestamp - ISO timestamp of processing
 *   - {string} worker - Worker identifier ('data-ingestion-worker')
 * @throws {Error} If API key is missing or API call fails
 * 
 * @example
 * ```javascript
 * const result = await processMassiveJob({
 *   stockId: 'abc-123',
 *   ticker: 'AAPL',
 *   startDate: '2019-09-01',
 *   endDate: '2025-10-29',
 *   type: 'daily'
 * });
 * console.log(`Stored ${result.recordsStored} new records`);
 * ```
 */
const processMassiveJob = async (data) => {
  logger.info(`🔄 [MASSIVE PROVIDER] Processing Massive daily data for ${data.ticker} (${data.startDate} to ${data.endDate})`, {
    type: 'massive_job_start',
    ticker: data.ticker,
    stockId: data.stockId,
    dateRange: `${data.startDate} to ${data.endDate}`
  });
  
  const MASSIVE_API_KEY = process.env.MASSIVE_API_KEY;
  if (!MASSIVE_API_KEY) {
    const error = new Error('MASSIVE_API_KEY environment variable is not set');
    logger.error('❌ [MASSIVE PROVIDER] Missing API key', { type: 'massive_job_error', ticker: data.ticker, error: error.message });
    throw error;
  }
  
  try {
    // Phase 3: Optimize for large backfill ranges - split if > 365 days
    const rangeDays = moment(data.endDate).diff(moment(data.startDate), 'days');
    const shouldSplit = rangeDays > 365;
    
    let results = [];
    
    if (shouldSplit) {
      logger.info(`📊 [MASSIVE PROVIDER] Splitting large range (${rangeDays} days) for ${data.ticker} into yearly fetches.`, {
        type: 'massive_range_split',
        ticker: data.ticker,
        rangeDays: rangeDays
      });
      
      // Phase 6.4: Optimize API calls - collect all year chunks first, then fetch in parallel batches
      const yearChunks = [];
      let currentStart = moment(data.startDate);
      const endDate = moment(data.endDate);
      
      while (currentStart.isBefore(endDate) || currentStart.isSame(endDate)) {
        const yearEnd = moment.min(currentStart.clone().add(1, 'year').subtract(1, 'day'), endDate);
        yearChunks.push({
          start: currentStart.format('YYYY-MM-DD'),
          end: yearEnd.format('YYYY-MM-DD')
        });
        currentStart.add(1, 'year');
      }
      
      logger.info(`📊 [MASSIVE PROVIDER] Prepared ${yearChunks.length} year chunks for parallel fetching`, {
        type: 'massive_chunks_prepared',
        ticker: data.ticker,
        chunkCount: yearChunks.length
      });
      
      // Phase 6.4: Fetch chunks in parallel batches (with rate limiting)
      const MAX_CONCURRENT_REQUESTS = 3; // Limit concurrent API calls to avoid rate limits
      const allResults = [];
      let rateLimitRemaining = null; // Track rate limit from API headers
      
      for (let i = 0; i < yearChunks.length; i += MAX_CONCURRENT_REQUESTS) {
        const chunkBatch = yearChunks.slice(i, i + MAX_CONCURRENT_REQUESTS);
        
        logger.info(`📡 [MASSIVE PROVIDER] Fetching batch ${Math.floor(i / MAX_CONCURRENT_REQUESTS) + 1} of ${Math.ceil(yearChunks.length / MAX_CONCURRENT_REQUESTS)} (${chunkBatch.length} chunks)`, {
          type: 'massive_api_batch_request',
          ticker: data.ticker,
          batchNumber: Math.floor(i / MAX_CONCURRENT_REQUESTS) + 1,
          totalBatches: Math.ceil(yearChunks.length / MAX_CONCURRENT_REQUESTS),
          chunksInBatch: chunkBatch.length
        });
        
        // Phase 6.4: Fetch all chunks in this batch in parallel
        const batchPromises = chunkBatch.map(async (chunk) => {
          const yearUrl = `https://api.polygon.io/v2/aggs/ticker/${data.ticker}/range/1/day/${chunk.start}/${chunk.end}?adjusted=true&sort=asc&limit=50000&apiKey=${MASSIVE_API_KEY}`;
          
          try {
            // Phase 1.1: Wrap API call with retry logic for connection errors
            const yearResponse = await executeWithRetry(
              async () => {
                return await massiveApiClient.get(yearUrl);
              },
              {
                maxRetries: 3,
                initialDelay: 2000, // 2 seconds
                multiplier: 2, // Exponential backoff: 2s, 4s, 8s
                shouldRetry: shouldRetryMassiveApiError,
                operationName: 'massive_api_yearly_chunk',
                context: {
                  ticker: data.ticker,
                  chunkStart: chunk.start,
                  chunkEnd: chunk.end
                }
              }
            );
            
            // Phase 6.4: Extract rate limit headers for dynamic rate limiting
            if (yearResponse.headers) {
              const remaining = yearResponse.headers['x-ratelimit-remaining'] || 
                               yearResponse.headers['X-RateLimit-Remaining'];
              if (remaining !== undefined && remaining !== null) {
                rateLimitRemaining = parseInt(remaining, 10);
                logger.debug(`📊 [MASSIVE PROVIDER] Rate limit remaining: ${rateLimitRemaining}`, {
                  type: 'massive_rate_limit_header',
                  ticker: data.ticker,
                  remaining: rateLimitRemaining
                });
              }
            }
            
            // Phase 2.1: Check if response has data
            if (yearResponse.data && yearResponse.data.results && yearResponse.data.results.length > 0) {
              return {
                success: true,
                results: yearResponse.data.results,
                chunk: chunk
              };
            } else {
              // Phase 2.1: No data in this chunk - log but continue
              logger.warn(`⚠️  [MASSIVE PROVIDER] No data returned for chunk ${chunk.start} to ${chunk.end} for ${data.ticker}`, {
                type: 'massive_chunk_no_data',
                ticker: data.ticker,
                chunkStart: chunk.start,
                chunkEnd: chunk.end
              });
              return {
                success: true,
                results: [],
                chunk: chunk
              };
            }
          } catch (chunkError) {
            // Phase 1.1: Enhanced error logging with error code and category
            const errorCategory = categorizeError(chunkError);
            
            // Phase 2: Handle 403 errors gracefully (plan limit exceeded for historical data)
            if (chunkError.response && chunkError.response.status === 403) {
              const errorMessage = chunkError.response.data?.message || chunkError.message;
              if (errorMessage.includes('plan doesn\'t include') || errorMessage.includes('plan')) {
                logger.warn(`⚠️  [MASSIVE PROVIDER] Skipping inaccessible chunk for ${data.ticker} (${chunk.start} to ${chunk.end}): Plan limit exceeded`, {
                  type: 'massive_chunk_skipped',
                  ticker: data.ticker,
                  chunkStart: chunk.start,
                  chunkEnd: chunk.end,
                  reason: 'plan_limit_exceeded',
                  message: errorMessage
                });
                return {
                  success: true,
                  results: [],
                  chunk: chunk,
                  skipped: true
                };
              }
            }
            
            logger.error(`❌ [MASSIVE PROVIDER] Error fetching yearly chunk for ${data.ticker} (${chunk.start} to ${chunk.end})`, {
              type: 'massive_chunk_error',
              ticker: data.ticker,
              chunkStart: chunk.start,
              chunkEnd: chunk.end,
              error: chunkError.message,
              errorCode: chunkError.code,
              errorCategory: errorCategory,
              status: chunkError.response?.status,
              retryable: shouldRetryMassiveApiError(chunkError)
            });
            
            // Return error result instead of throwing to allow other chunks to complete
            return {
              success: false,
              results: [],
              chunk: chunk,
              error: chunkError.message
            };
          }
        });
        
        // Phase 6.4: Wait for all chunks in batch to complete
        const batchResults = await Promise.all(batchPromises);
        
        // Collect successful results
        for (const result of batchResults) {
          if (result.success && result.results && result.results.length > 0) {
            allResults.push(...result.results);
          }
        }
        
        // Phase 6.4: Dynamic rate limiting - adjust delay based on remaining requests
        if (i + MAX_CONCURRENT_REQUESTS < yearChunks.length) {
          let batchDelay = 500; // Default 500ms delay between batches
          
          if (rateLimitRemaining !== null) {
            // Phase 6.4: Adjust delay based on rate limit remaining
            if (rateLimitRemaining < 10) {
              // Slow down if running low on rate limit
              batchDelay = 2000; // 2 seconds
              logger.warn(`⚠️  [MASSIVE PROVIDER] Rate limit low (${rateLimitRemaining} remaining), increasing delay to ${batchDelay}ms`, {
                type: 'massive_rate_limit_low',
                ticker: data.ticker,
                remaining: rateLimitRemaining,
                delay: batchDelay
              });
            } else if (rateLimitRemaining > 100) {
              // Speed up if plenty available
              batchDelay = 200; // 200ms
            } else {
              // Moderate delay for normal usage
              batchDelay = 500; // 500ms
            }
          }
          
          await new Promise(resolve => setTimeout(resolve, batchDelay));
        }
      }
      
      results = allResults;
      
      if (!results || results.length === 0) {
        logger.warn(`⚠️  [MASSIVE PROVIDER] No data returned for ${data.ticker} across all yearly chunks`, {
          type: 'massive_no_data_returned',
          ticker: data.ticker,
          stockId: data.stockId
        });
      }
      
      // Phase 6.4: Log results with parallel batch optimization info
      logger.info(`📊 [MASSIVE PROVIDER] Received ${results.length} total records from ${yearChunks.length} yearly chunks (parallel batches) for ${data.ticker}`, {
        type: 'massive_api_response',
        ticker: data.ticker,
        recordCount: results.length,
        chunks: yearChunks.length,
        optimization: 'parallel_batches',
        batchesProcessed: Math.ceil(yearChunks.length / MAX_CONCURRENT_REQUESTS)
      });
    } else {
      // Normal single API call for smaller ranges
      const url = `https://api.polygon.io/v2/aggs/ticker/${data.ticker}/range/1/day/${data.startDate}/${data.endDate}?adjusted=true&sort=asc&limit=50000&apiKey=${MASSIVE_API_KEY}`;
      
      logger.info(`📡 [MASSIVE PROVIDER] Fetching data from Massive API for ${data.ticker}...`, {
        type: 'massive_api_request',
        ticker: data.ticker,
        url: url.replace(MASSIVE_API_KEY, '***REDACTED***')
      });
      
      // Phase 1.1: Wrap API call with retry logic for connection errors
      const response = await executeWithRetry(
        async () => {
          return await massiveApiClient.get(url);
        },
        {
          maxRetries: 3,
          initialDelay: 2000, // 2 seconds
          multiplier: 2, // Exponential backoff: 2s, 4s, 8s
          shouldRetry: shouldRetryMassiveApiError,
          operationName: 'massive_api_request',
          context: {
            ticker: data.ticker,
            startDate: data.startDate,
            endDate: data.endDate
          }
        }
      );
      
      // Phase 6.4: Extract rate limit headers for logging (single request case)
      if (response.headers) {
        const remaining = response.headers['x-ratelimit-remaining'] || 
                         response.headers['X-RateLimit-Remaining'];
        if (remaining !== undefined && remaining !== null) {
          logger.debug(`📊 [MASSIVE PROVIDER] Rate limit remaining: ${remaining}`, {
            type: 'massive_rate_limit_header',
            ticker: data.ticker,
            remaining: parseInt(remaining, 10)
          });
        }
      }
      
      if (!response.data || !response.data.results || response.data.results.length === 0) {
        throw new Error(`No data returned from Massive API for ${data.ticker}`);
      }
      
      results = response.data.results;
      logger.info(`📊 [MASSIVE PROVIDER] Received ${results.length} daily records for ${data.ticker}`, {
        type: 'massive_api_response',
        ticker: data.ticker,
        recordCount: results.length
      });
    }
    
    // Phase 3: Batch query existing dates (single query instead of per-date checks)
    logger.info(`🔍 [MASSIVE PROVIDER] Checking for existing records in batch for ${data.ticker}...`, {
      type: 'massive_batch_duplicate_check',
      ticker: data.ticker,
      dateRange: `${data.startDate} to ${data.endDate}`
    });
    
    const existingDates = await pool.query(`
      SELECT trade_date 
      FROM daily_massive_stock_history 
      WHERE stock_id = $1 
        AND trade_date BETWEEN $2::date AND $3::date
    `, [data.stockId, data.startDate, data.endDate]);
    
    // Create Set of existing dates for fast in-memory lookup
    const existingSet = new Set(
      existingDates.rows.map(r => r.trade_date.toISOString().split('T')[0])
    );
    
    logger.info(`🔍 [MASSIVE PROVIDER] Found ${existingSet.size} existing records in date range for ${data.ticker}`, {
      type: 'massive_duplicate_check_complete',
      ticker: data.ticker,
      existingCount: existingSet.size
    });
    
    // Phase 3.3: Log memory usage for large jobs (>10,000 records)
    const isLargeJob = results.length > 10000;
    if (isLargeJob) {
      const memUsage = process.memoryUsage();
      logger.info(`📊 [MASSIVE PROVIDER] Large job detected (${results.length} records) - Memory usage before processing`, {
        type: 'massive_large_job_memory',
        ticker: data.ticker,
        recordCount: results.length,
        memory: {
          rss: `${Math.round(memUsage.rss / 1024 / 1024)}MB`,
          heapTotal: `${Math.round(memUsage.heapTotal / 1024 / 1024)}MB`,
          heapUsed: `${Math.round(memUsage.heapUsed / 1024 / 1024)}MB`,
          external: `${Math.round(memUsage.external / 1024 / 1024)}MB`
        }
      });
    }
    
    // Phase 3: Filter API results in-memory using Set
    // Phase 3.3: Use chunked processing for large result sets to prevent event loop blocking
    const toInsert = [];
    const PROCESSING_CHUNK_SIZE = 1000; // Process 1000 records at a time
    const shouldChunk = results.length > 10000; // Chunk if > 10,000 records
    
    if (shouldChunk) {
      logger.info(`🔄 [MASSIVE PROVIDER] Using chunked processing for large result set (${results.length} records)`, {
        type: 'massive_chunked_processing_start',
        ticker: data.ticker,
        totalRecords: results.length,
        chunkSize: PROCESSING_CHUNK_SIZE,
        totalChunks: Math.ceil(results.length / PROCESSING_CHUNK_SIZE)
      });
      
      // Process results in chunks with event loop yielding
      for (let chunkStart = 0; chunkStart < results.length; chunkStart += PROCESSING_CHUNK_SIZE) {
        const chunkEnd = Math.min(chunkStart + PROCESSING_CHUNK_SIZE, results.length);
        const chunk = results.slice(chunkStart, chunkEnd);
        const chunkNumber = Math.floor(chunkStart / PROCESSING_CHUNK_SIZE) + 1;
        const totalChunks = Math.ceil(results.length / PROCESSING_CHUNK_SIZE);
        
        // Process current chunk
        for (const record of chunk) {
          try {
            // Convert timestamp to EST date
            const tradeDate = moment(record.t).tz('America/New_York').format('YYYY-MM-DD');
            
            // Skip if already exists (in-memory check)
            if (existingSet.has(tradeDate)) {
              continue;
            }
            
            // Prepare record for batch insert
            toInsert.push({
              stockId: data.stockId,
              tradeDate: tradeDate,
              priceBucket: record.c, // price_bucket (using close price)
              volume: record.v, // volume
              ticker: data.ticker,
              vw: record.vw, // volume weighted average price
              open: record.o, // open
              close: record.c, // close
              high: record.h, // high
              low: record.l, // low
              numTrades: record.n || 0, // number of transactions
              timestamp: record.t, // timestamp
              formattedTimestamp: moment(record.t).tz('America/New_York').format('YYYY-MM-DD HH:mm:ss'),
              tradingHours: 'regular-market'
            });
            
          } catch (recordError) {
            logger.error(`❌ [MASSIVE PROVIDER] Error processing record for ${data.ticker} on ${moment(record.t).tz('America/New_York').format('YYYY-MM-DD')}`, {
              type: 'massive_record_error',
              ticker: data.ticker,
              tradeDate: moment(record.t).tz('America/New_York').format('YYYY-MM-DD'),
              error: recordError.message
            });
            // Continue processing other records
          }
        }
        
        // Phase 3.3: Yield to event loop between chunks (except for last chunk)
        if (chunkEnd < results.length) {
          // Use setImmediate to allow event loop to process other tasks
          await new Promise(resolve => setImmediate(resolve));
          
          // Log progress for large jobs
          if (chunkNumber % 5 === 0 || chunkNumber === totalChunks) {
            logger.info(`📊 [MASSIVE PROVIDER] Processed chunk ${chunkNumber}/${totalChunks} for ${data.ticker}`, {
              type: 'massive_chunked_processing_progress',
              ticker: data.ticker,
              chunkNumber,
              totalChunks,
              recordsProcessed: chunkEnd,
              recordsToInsert: toInsert.length
            });
          }
        }
      }
      
      logger.info(`✅ [MASSIVE PROVIDER] Completed chunked processing for ${data.ticker}`, {
        type: 'massive_chunked_processing_complete',
        ticker: data.ticker,
        totalRecords: results.length,
        recordsToInsert: toInsert.length
      });
    } else {
      // Standard processing for smaller result sets
      for (const record of results) {
        try {
          // Convert timestamp to EST date
          const tradeDate = moment(record.t).tz('America/New_York').format('YYYY-MM-DD');
          
          // Skip if already exists (in-memory check)
          if (existingSet.has(tradeDate)) {
            continue;
          }
          
          // Prepare record for batch insert
          toInsert.push({
            stockId: data.stockId,
            tradeDate: tradeDate,
            priceBucket: record.c, // price_bucket (using close price)
            volume: record.v, // volume
            ticker: data.ticker,
            vw: record.vw, // volume weighted average price
            open: record.o, // open
            close: record.c, // close
            high: record.h, // high
            low: record.l, // low
            numTrades: record.n || 0, // number of transactions
            timestamp: record.t, // timestamp
            formattedTimestamp: moment(record.t).tz('America/New_York').format('YYYY-MM-DD HH:mm:ss'),
            tradingHours: 'regular-market'
          });
          
        } catch (recordError) {
          logger.error(`❌ [MASSIVE PROVIDER] Error processing record for ${data.ticker} on ${moment(record.t).tz('America/New_York').format('YYYY-MM-DD')}`, {
            type: 'massive_record_error',
            ticker: data.ticker,
            tradeDate: moment(record.t).tz('America/New_York').format('YYYY-MM-DD'),
            error: recordError.message
          });
          // Continue processing other records
        }
      }
    }
    
    // Phase 3.3: Log memory usage after processing for large jobs
    if (isLargeJob) {
      const memUsage = process.memoryUsage();
      logger.info(`📊 [MASSIVE PROVIDER] Memory usage after processing large job`, {
        type: 'massive_large_job_memory_after',
        ticker: data.ticker,
        recordCount: results.length,
        recordsToInsert: toInsert.length,
        memory: {
          rss: `${Math.round(memUsage.rss / 1024 / 1024)}MB`,
          heapTotal: `${Math.round(memUsage.heapTotal / 1024 / 1024)}MB`,
          heapUsed: `${Math.round(memUsage.heapUsed / 1024 / 1024)}MB`,
          external: `${Math.round(memUsage.external / 1024 / 1024)}MB`
        }
      });
    }
    
    // Phase 3: Batch insert new records
    let storedCount = 0;
    const skippedCount = results.length - toInsert.length;
    
    if (toInsert.length > 0) {
      logger.info(`💾 [MASSIVE PROVIDER] Inserting ${toInsert.length} new records for ${data.ticker}...`, {
        type: 'massive_batch_insert',
        ticker: data.ticker,
        recordCount: toInsert.length
      });
      
      // Insert records in batches to avoid query size limits
      const BATCH_SIZE = 100;
      for (let i = 0; i < toInsert.length; i += BATCH_SIZE) {
        const batch = toInsert.slice(i, i + BATCH_SIZE);
        const values = batch.map(record => [
          data.stockId,
          record.tradeDate,
          record.priceBucket,
          record.volume,
          record.ticker,
          record.vw,
          record.open,
          record.close,
          record.high,
          record.low,
          record.numTrades,
          record.timestamp,
          record.formattedTimestamp,
          record.tradingHours
        ]);
        
        // Use multi-value insert for efficiency
        // Generate placeholders: $1-$14 for first record, $15-$28 for second, etc.
        const placeholders = [];
        const flatValues = [];
        
        for (let i = 0; i < batch.length; i++) {
          const base = i * 14;
          placeholders.push(`(gen_random_uuid(), $${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}, $${base + 13}, $${base + 14}, CURRENT_TIMESTAMP)`);
          flatValues.push(...values[i]);
        }
        
        const insertQuery = `
          INSERT INTO daily_massive_stock_history (
            id, stock_id, trade_date, price_bucket, volume, ticker,
            vw, open, close, high, low, num_trades, timestamp,
            formatted_timestamp, trading_hours, created_at
          ) VALUES ${placeholders}
        `;
        
        try {
          await pool.query(insertQuery, flatValues);
          storedCount += batch.length;
        } catch (insertError) {
          // If batch insert fails, fall back to individual inserts for this batch
          logger.warn(`⚠️  [MASSIVE PROVIDER] Batch insert failed for ${data.ticker}, falling back to individual inserts`, {
            type: 'massive_batch_insert_fallback',
            ticker: data.ticker,
            batchSize: batch.length,
            error: insertError.message
          });
          
          for (const record of batch) {
            try {
              const singleInsertQuery = `
                INSERT INTO daily_massive_stock_history (
                  id, stock_id, trade_date, price_bucket, volume, ticker,
                  vw, open, close, high, low, num_trades, timestamp,
                  formatted_timestamp, trading_hours, created_at
                ) VALUES (
                  gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, CURRENT_TIMESTAMP
                )
              `;
              
              await pool.query(singleInsertQuery, [
                record.stockId,
                record.tradeDate,
                record.priceBucket,
                record.volume,
                record.ticker,
                record.vw,
                record.open,
                record.close,
                record.high,
                record.low,
                record.numTrades,
                record.timestamp,
                record.formattedTimestamp,
                record.tradingHours
              ]);
              
              storedCount++;
            } catch (singleError) {
              logger.error(`❌ [MASSIVE PROVIDER] Error inserting record for ${data.ticker} on ${record.tradeDate}`, {
                type: 'massive_record_insert_error',
                ticker: data.ticker,
                tradeDate: record.tradeDate,
                error: singleError.message
              });
            }
          }
        }
      }
    }
    
    // Phase 1.1.2: Enhanced logging for zero records stored
    if (storedCount === 0) {
      const reason = skippedCount === results.length 
        ? 'all_duplicates' 
        : results.length === 0 
          ? 'empty_api_response' 
          : 'unknown';
      
      logger.warn(`⚠️  [MASSIVE JOB] Job completed with 0 records stored for ${data.ticker}`, {
        type: 'massive_job_zero_records',
        ticker: data.ticker,
        stockId: data.stockId,
        dateRange: `${data.startDate} to ${data.endDate}`,
        totalRecords: results.length,
        recordsSkipped: skippedCount,
        reason,
        flowId: data.flowId
      });
      
      // Alert if not due to duplicates
      if (reason !== 'all_duplicates') {
        try {
          const alertManager = require('../services/alerting/alert-manager');
          await alertManager.createAlert({
            type: 'massive-job-zero-records',
            category: 'data-ingestion',
            severity: reason === 'empty_api_response' ? 'warning' : 'critical',
            title: `Massive Job - Zero Records Stored: ${data.ticker}`,
            message: `Job for ${data.ticker} completed but stored 0 records. Reason: ${reason}. Date range: ${data.startDate} to ${data.endDate}. Total records from API: ${results.length}, Skipped (duplicates): ${skippedCount}.`,
            context_data: {
              ticker: data.ticker,
              stockId: data.stockId,
              dateRange: `${data.startDate} to ${data.endDate}`,
              totalRecords: results.length,
              recordsSkipped: skippedCount,
              reason,
              flowId: data.flowId
            },
            source: 'massive-fetch-daily-historical-data'
          });
        } catch (alertError) {
          logger.warn(`⚠️  [MASSIVE JOB] Failed to create zero records alert: ${alertError.message}`, {
            type: 'massive_alert_creation_error',
            ticker: data.ticker,
            error: alertError.message
          });
        }
      }
    }
    
    // Update stock_data table to mark as processed
    const updateQuery = `
      UPDATE stock_data 
      SET daily_processed = true, daily_last_date = $1
      WHERE id = $2
    `;
    await pool.query(updateQuery, [data.endDate, data.stockId]);
    
    const result = {
      processed: true,
      ticker: data.ticker,
      stockId: data.stockId,
      dateRange: `${data.startDate} to ${data.endDate}`,
      recordsStored: storedCount,
      recordsSkipped: skippedCount,
      totalRecords: results.length,
      timestamp: new Date().toISOString(),
      worker: 'data-ingestion-worker'
    };
    
    logger.info(`✅ [MASSIVE PROVIDER] Successfully processed ${data.ticker}: ${storedCount} new records, ${skippedCount} skipped`, {
      type: 'massive_job_complete',
      ticker: data.ticker,
      recordsStored: storedCount,
      recordsSkipped: skippedCount,
      totalRecords: results.length
    });
    
    return result;
    
  } catch (error) {
    // Phase 1.1: Enhanced error logging with error code, category, and retry information
    const errorCategory = categorizeError(error);
    logger.error(`❌ [MASSIVE PROVIDER] Error processing Massive data for ${data.ticker}`, {
      type: 'massive_job_error',
      ticker: data.ticker,
      error: error.message,
      errorCode: error.code,
      errorCategory: errorCategory,
      stack: error.stack
    });
    
    // If it's an API error, provide more context
    if (error.response) {
      logger.error(`   API Response Status: ${error.response.status}`, {
        type: 'massive_api_error',
        ticker: data.ticker,
        status: error.response.status,
        data: error.response.data,
        errorCategory: errorCategory
      });
    }
    
    // Log connection error details for debugging
    if (error.code && ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'ECONNRESET'].includes(error.code)) {
      logger.error(`   Connection Error Details`, {
        type: 'massive_connection_error',
        ticker: data.ticker,
        errorCode: error.code,
        errorMessage: error.message,
        address: error.address,
        port: error.port
      });
    }
    
    throw error;
  }
};

/**
 * Phase 0: Process Massive multi-timeframe historical data job (1m, 5m, 15m, 1h)
 * 
 * This function fetches intraday historical stock data from the Massive API and stores it
 * in the appropriate timeframe table. It implements idempotent processing by
 * checking for existing records before inserting new ones.
 * 
 * **Phase 0 Implementation**: Unified processor for all intraday timeframes
 * 
 * **Processing Flow**:
 * 1. Validates Massive API key
 * 2. Fetches data from Massive API for the specified date range and timeframe
 *    - Splits large ranges (>90 days for intraday) into chunks to avoid API limits
 * 3. Batch queries existing records (single query instead of per-date checks)
 * 4. Filters API results in-memory using Set for fast duplicate detection
 * 5. Batch inserts new records (100 records per batch)
 * 6. Updates stock_data table with processing status
 * 
 * @async
 * @function processMassiveTimeframeJob
 * @param {Object} data - Job data object containing:
 *   - {string} stockId - Stock UUID from stock_data table
 *   - {string} ticker - Stock ticker symbol (e.g., 'AAPL')
 *   - {string} startDate - Start date in YYYY-MM-DD format
 *   - {string} endDate - End date in YYYY-MM-DD format
 *   - {string} type - Job type (must be 'min1', 'min5', 'min15', or 'hour1')
 *   - {string} [flowId] - Flow ID for tracking (optional)
 * @returns {Promise<Object>} Processing result
 * @throws {Error} If API key is missing or API call fails
 */
const processMassiveTimeframeJob = async (data) => {
  // Determine instrument type and base timeframe
  const instrumentType = data.instrumentType || 'stocks'; // stocks, futures, etfs
  const baseTimeframe = data.type.replace(/^(futures-|etfs-)/, ''); // Extract base timeframe (min5, min15, etc.)
  
  // Map timeframe types to API endpoints and table names based on instrument type
  const getTimeframeConfig = (instrumentType, baseTimeframe) => {
    const baseConfig = {
      'min1': { 
        apiPath: '1/minute', 
        processedField: 'min1_processed',
        lastDateField: 'min1_last_date',
        maxRangeDays: 30
      },
      'min5': { 
        apiPath: '5/minute', 
        processedField: 'min5_processed',
        lastDateField: 'min5_last_date',
        maxRangeDays: 90
      },
      'min15': { 
        apiPath: '15/minute', 
        processedField: 'min15_processed',
        lastDateField: 'min15_last_date',
        maxRangeDays: 180
      },
      'hour1': { 
        apiPath: '1/hour', 
        processedField: 'hour1_processed',
        lastDateField: 'hour1_last_date',
        maxRangeDays: 365
      }
    };
    
    const base = baseConfig[baseTimeframe];
    if (!base) {
      return null;
    }
    
    // Determine table name and ID field based on instrument type
    if (instrumentType === 'futures') {
      // Check if this is us_index_futures or futures table
      // us_index_futures uses 'us_index_futures' table, futures uses 'futures' table
      if (data.usIndexFutureId) {
        // This is us_index_futures table
        return {
          ...base,
          tableName: `${baseTimeframe}_us_index_futures_history`,
          idField: 'future_id',
          idValue: data.usIndexFutureId,
          updateTable: 'us_index_futures',
          updateIdField: 'id'
        };
      } else if (data.futureId) {
        // This is the 'futures' table (not us_index_futures)
        return {
          ...base,
          tableName: `${baseTimeframe}_futures_history`,
          idField: 'future_id',
          idValue: data.futureId,
          updateTable: 'futures',
          updateIdField: 'id'
        };
      } else {
        // Fallback - should not happen
        throw new Error('Missing futureId or usIndexFutureId for futures instrument type');
      }
    } else if (instrumentType === 'etfs') {
      return {
        ...base,
        tableName: `${baseTimeframe}_major_etfs_history`,
        idField: 'etf_id',
        idValue: data.etfId,
        updateTable: 'major_etfs',
        updateIdField: 'id'
      };
    } else {
      // Default to stocks
      return {
        ...base,
        tableName: `${baseTimeframe}_massive_stock_history`,
        idField: 'stock_id',
        idValue: data.stockId,
        updateTable: 'stock_data',
        updateIdField: 'id'
      };
    }
  };

  const config = getTimeframeConfig(instrumentType, baseTimeframe);
  if (!config) {
    throw new Error(`Invalid timeframe type: ${data.type}. Must be one of: min1, min5, min15, hour1 (with optional futures- or etfs- prefix)`);
  }
  
  // Get the ID value for this instrument
  const instrumentId = config.idValue;
  if (!instrumentId) {
    throw new Error(`Missing ID for ${instrumentType}: ${instrumentType === 'futures' ? 'futureId' : instrumentType === 'etfs' ? 'etfId' : 'stockId'}`);
  }

  logger.info(`🔄 [MASSIVE TIMEFRAME] Processing ${data.type} data for ${data.ticker} (${instrumentType}) (${data.startDate} to ${data.endDate})`, {
    type: 'massive_timeframe_job_start',
    timeframe: data.type,
    instrumentType: instrumentType,
    ticker: data.ticker,
    instrumentId: instrumentId,
    dateRange: `${data.startDate} to ${data.endDate}`
  });
  
  const MASSIVE_API_KEY = process.env.MASSIVE_API_KEY;
  if (!MASSIVE_API_KEY) {
    const error = new Error('MASSIVE_API_KEY environment variable is not set');
    logger.error('❌ [MASSIVE TIMEFRAME] Missing API key', { 
      type: 'massive_timeframe_job_error', 
      timeframe: data.type,
      ticker: data.ticker, 
      error: error.message 
    });
    throw error;
  }
  
  try {
    // Split large ranges into chunks to avoid API limits
    const rangeDays = moment(data.endDate).diff(moment(data.startDate), 'days');
    const shouldSplit = rangeDays > config.maxRangeDays;
    
    let results = [];
    
    if (shouldSplit) {
      logger.info(`📊 [MASSIVE TIMEFRAME] Splitting large range (${rangeDays} days) for ${data.ticker} into ${config.maxRangeDays}-day chunks.`, {
        type: 'massive_timeframe_range_split',
        timeframe: data.type,
        ticker: data.ticker,
        rangeDays: rangeDays,
        maxRangeDays: config.maxRangeDays
      });
      
      // Split into chunks
      const chunks = [];
      let currentStart = moment(data.startDate);
      const endDate = moment(data.endDate);
      
      while (currentStart.isBefore(endDate) || currentStart.isSame(endDate)) {
        const chunkEnd = moment.min(currentStart.clone().add(config.maxRangeDays, 'days').subtract(1, 'day'), endDate);
        chunks.push({
          start: currentStart.format('YYYY-MM-DD'),
          end: chunkEnd.format('YYYY-MM-DD')
        });
        currentStart.add(config.maxRangeDays, 'days');
      }
      
      // Fetch chunks sequentially (intraday data can be large, avoid overwhelming API)
      for (const chunk of chunks) {
        const url = `https://api.polygon.io/v2/aggs/ticker/${data.ticker}/range/${config.apiPath}/${chunk.start}/${chunk.end}?adjusted=true&sort=asc&limit=50000&apiKey=${MASSIVE_API_KEY}`;
        
        try {
          // Wrap API call with retry logic for connection errors
          const chunkResponse = await executeWithRetry(
            async () => {
              return await massiveApiClient.get(url);
            },
            {
              maxRetries: 3,
              initialDelay: 2000, // 2 seconds
              multiplier: 2, // Exponential backoff: 2s, 4s, 8s
              shouldRetry: shouldRetryMassiveApiError,
              operationName: 'massive_api_timeframe_chunk',
              context: {
                timeframe: data.type,
                ticker: data.ticker,
                chunkStart: chunk.start,
                chunkEnd: chunk.end
              }
            }
          );
          
          if (chunkResponse.data && chunkResponse.data.results && chunkResponse.data.results.length > 0) {
            results = results.concat(chunkResponse.data.results);
          }
          
          // Add delay between chunks to respect rate limits
          if (chunks.indexOf(chunk) < chunks.length - 1) {
            await new Promise(resolve => setTimeout(resolve, 1000)); // 1 second delay
          }
        } catch (chunkError) {
          // Handle 403 errors gracefully (plan limit exceeded)
          if (chunkError.response && chunkError.response.status === 403) {
            const errorMessage = chunkError.response.data?.message || chunkError.message;
            logger.warn(`⚠️  [MASSIVE TIMEFRAME] Skipping chunk for ${data.ticker} (${data.type}): Plan limit exceeded`, {
              type: 'massive_timeframe_chunk_skipped',
              timeframe: data.type,
              ticker: data.ticker,
              chunkStart: chunk.start,
              chunkEnd: chunk.end,
              reason: 'plan_limit_exceeded',
              message: errorMessage
            });
            // Continue with other chunks
            continue;
          }
          
          logger.error(`❌ [MASSIVE TIMEFRAME] Error fetching chunk ${chunk.start} to ${chunk.end} for ${data.ticker}:`, {
            type: 'massive_timeframe_chunk_error',
            timeframe: data.type,
            ticker: data.ticker,
            chunkStart: chunk.start,
            chunkEnd: chunk.end,
            error: chunkError.message
          });
          // Continue with other chunks
        }
      }
    } else {
      // Single API call for smaller ranges
      const url = `https://api.polygon.io/v2/aggs/ticker/${data.ticker}/range/${config.apiPath}/${data.startDate}/${data.endDate}?adjusted=true&sort=asc&limit=50000&apiKey=${MASSIVE_API_KEY}`;
      
      // Wrap API call with retry logic
      const response = await executeWithRetry(
        async () => {
          return await massiveApiClient.get(url);
        },
        {
          maxRetries: 3,
          initialDelay: 2000,
          multiplier: 2,
          shouldRetry: shouldRetryMassiveApiError,
          operationName: 'massive_api_timeframe_single',
          context: {
            timeframe: data.type,
            ticker: data.ticker,
            startDate: data.startDate,
            endDate: data.endDate
          }
        }
      );
      
      if (response.data && response.data.results) {
        results = response.data.results;
      }
    }
    
    if (!results || results.length === 0) {
      logger.warn(`⚠️  [MASSIVE TIMEFRAME] No data returned for ${data.ticker} (${data.type})`, {
        type: 'massive_timeframe_no_data',
        timeframe: data.type,
        ticker: data.ticker
      });
      
      // Update stock_data even if no data (mark as processed)
      await pool.query(`
        UPDATE stock_data 
        SET ${config.processedField} = true, ${config.lastDateField} = $1
        WHERE id = $2
      `, [data.endDate, data.stockId]);
      
      return {
        processed: true,
        ticker: data.ticker,
        stockId: data.stockId,
        dateRange: `${data.startDate} to ${data.endDate}`,
        recordsStored: 0,
        recordsSkipped: 0,
        totalRecords: 0,
        timestamp: new Date().toISOString(),
        worker: 'data-ingestion-worker'
      };
    }
    
    // Query existing records for duplicate detection
    const existingQuery = `
      SELECT trade_date 
      FROM ${config.tableName} 
      WHERE ${config.idField} = $1 
        AND trade_date >= $2::timestamp with time zone 
        AND trade_date <= $3::timestamp with time zone
    `;
    const existingResult = await pool.query(existingQuery, [
      instrumentId,
      moment(data.startDate).tz('America/New_York').startOf('day').toISOString(),
      moment(data.endDate).tz('America/New_York').endOf('day').toISOString()
    ]);
    
    // Create Set for fast duplicate detection (use timestamp as key for intraday)
    const existingSet = new Set(
      existingResult.rows.map(row => 
        moment(row.trade_date).tz('America/New_York').valueOf()
      )
    );
    
    // Process results and prepare for batch insert
    const toInsert = [];
    const BATCH_SIZE = 100;
    
    for (const record of results) {
      try {
        // Convert timestamp to EST timestamp (for intraday, we need full timestamp, not just date)
        const tradeDate = moment(record.t).tz('America/New_York');
        const tradeDateTimestamp = tradeDate.toISOString();
        const tradeDateKey = tradeDate.valueOf(); // Use timestamp value for duplicate check
        
        // Skip if already exists (in-memory check)
        if (existingSet.has(tradeDateKey)) {
          continue;
        }
        
        // Prepare record for batch insert
        toInsert.push({
          instrumentId: instrumentId,
          tradeDate: tradeDateTimestamp, // Full timestamp for intraday data
          priceBucket: record.c, // price_bucket (using close price)
          volume: record.v, // volume
          ticker: data.ticker,
          vw: record.vw, // volume weighted average price
          open: record.o, // open
          close: record.c, // close
          high: record.h, // high
          low: record.l, // low
          numTrades: record.n || 0, // number of transactions
          timestamp: record.t, // timestamp
          formattedTimestamp: tradeDate.format('YYYY-MM-DD HH:mm:ss'),
          tradingHours: 'regular-market'
        });
        
      } catch (recordError) {
        logger.error(`❌ [MASSIVE TIMEFRAME] Error processing record for ${data.ticker}`, {
          type: 'massive_timeframe_record_error',
          timeframe: data.type,
          ticker: data.ticker,
          error: recordError.message
        });
        // Continue processing other records
      }
    }
    
    // Batch insert new records
    let storedCount = 0;
    const skippedCount = results.length - toInsert.length;
    
    if (toInsert.length > 0) {
      logger.info(`💾 [MASSIVE TIMEFRAME] Inserting ${toInsert.length} new records for ${data.ticker} (${data.type})...`, {
        type: 'massive_timeframe_batch_insert',
        timeframe: data.type,
        ticker: data.ticker,
        recordCount: toInsert.length
      });
      
      // Insert records in batches
      for (let i = 0; i < toInsert.length; i += BATCH_SIZE) {
        const batch = toInsert.slice(i, i + BATCH_SIZE);
        const values = batch.map(record => [
          instrumentId,
          record.tradeDate,
          record.priceBucket,
          record.volume,
          record.ticker,
          record.vw,
          record.open,
          record.close,
          record.high,
          record.low,
          record.numTrades,
          record.timestamp,
          record.formattedTimestamp,
          record.tradingHours
        ]);
        
        // Use multi-value insert for efficiency
        const placeholders = [];
        const flatValues = [];
        
        for (let j = 0; j < batch.length; j++) {
          const base = j * 14;
          placeholders.push(`(gen_random_uuid(), $${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}, $${base + 13}, $${base + 14}, CURRENT_TIMESTAMP)`);
          flatValues.push(...values[j]);
        }
        
        const insertQuery = `
          INSERT INTO ${config.tableName} (
            id, ${config.idField}, trade_date, price_bucket, volume, ticker,
            vw, open, close, high, low, num_trades, timestamp,
            formatted_timestamp, trading_hours, created_at
          ) VALUES ${placeholders.join(', ')}
        `;
        
        try {
          await pool.query(insertQuery, flatValues);
          storedCount += batch.length;
        } catch (insertError) {
          logger.error(`❌ [MASSIVE TIMEFRAME] Error inserting batch for ${data.ticker} (${data.type}):`, {
            type: 'massive_timeframe_insert_error',
            timeframe: data.type,
            ticker: data.ticker,
            batchSize: batch.length,
            error: insertError.message
          });
          // Continue with next batch
        }
      }
    }
    
    // Update instrument table to mark as processed
    const updateQuery = `
      UPDATE ${config.updateTable} 
      SET ${config.processedField} = true, ${config.lastDateField} = $1::timestamp with time zone
      WHERE ${config.updateIdField} = $2
    `;
    await pool.query(updateQuery, [
      moment(data.endDate).tz('America/New_York').endOf('day').toISOString(),
      instrumentId
    ]);
    
    const result = {
      processed: true,
      ticker: data.ticker,
      instrumentId: instrumentId,
      instrumentType: instrumentType,
      dateRange: `${data.startDate} to ${data.endDate}`,
      recordsStored: storedCount,
      recordsSkipped: skippedCount,
      totalRecords: results.length,
      timestamp: new Date().toISOString(),
      worker: 'data-ingestion-worker',
      timeframe: data.type
    };
    
    logger.info(`✅ [MASSIVE TIMEFRAME] Successfully processed ${data.ticker} (${data.type}): ${storedCount} new records, ${skippedCount} skipped`, {
      type: 'massive_timeframe_job_complete',
      timeframe: data.type,
      ticker: data.ticker,
      recordsStored: storedCount,
      recordsSkipped: skippedCount,
      totalRecords: results.length
    });
    
    return result;
    
  } catch (error) {
    logger.error(`❌ [MASSIVE TIMEFRAME] Error processing ${data.type} data for ${data.ticker}`, {
      type: 'massive_timeframe_job_error',
      timeframe: data.type,
      ticker: data.ticker,
      error: error.message,
      stack: error.stack
    });
    
    throw error;
  }
};

const processQualityScoresJob = async (data) => {
  console.log('⚠️ processQualityScoresJob called but not implemented in standardized provider');
  return { processed: false, error: 'Using flows system' };
};
const additionalQualityScoresProcessing = async (data) => {
  console.log('⚠️ additionalQualityScoresProcessing called but not implemented');
  return data;
};
/**
 * Phase 1: Process email notification job
 * Routes to appropriate processor based on emailType
 * 
 * @param {Object} data - Job data containing emailType and other parameters
 * @returns {Promise<Object>} Processing result
 */
const processEmailNotificationJob = async (data) => {
  try {
    const { emailType, ...jobData } = data;

    if (!emailType) {
      throw new Error('emailType is required in job data');
    }

    logger.info('Processing email notification job', {
      type: 'email_notification_job_start',
      emailType,
      jobData: Object.keys(jobData)
    });

    // Phase 1: Processor map for routing
    const processorMap = {
      'daily-summary-email': new DailySummaryProcessor(),
      'email-notification': new EmailNotificationProcessor(),
      // Phase 4.3: Daily Regime Summary processor
      'daily-regime-summary': new DailyRegimeSummaryProcessor(),
      // Add more processors here as they are implemented
      // 'weekly-summary-report': new WeeklySummaryProcessor(),
    };

    // Get processor for email type
    const processor = processorMap[emailType];

    if (!processor) {
      throw new Error(`No processor found for emailType: ${emailType}`);
    }

    // Process the job
    const result = await processor.process({
      emailType,
      ...jobData
    });

    logger.info('Email notification job processed successfully', {
      type: 'email_notification_job_success',
      emailType,
      success: result.success
    });

    return result;

  } catch (error) {
    logger.error('Error processing email notification job', {
      type: 'email_notification_job_error',
      emailType: data?.emailType,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
};
const processSystemHealthCheckJob = async (data) => {
  console.log('⚠️ processSystemHealthCheckJob called but not implemented');
  return { processed: false, error: 'Using flows system' };
};

// Phase 2: Basic queue and worker removed

// Phase 6: Flow scheduler worker for executing scheduled provider-based flows
const { flowSchedulerQueue } = require('./queues');
const { flowManager: flowManagerInstance } = require('./flows');

// Phase: Worker Process Spawn Fix - Create worker (will be registered after creation)
const _flowSchedulerWorkerTemp = new Worker('flow-scheduler-queue', async (job) => {
  // Phase 2.5 Step 2.3: Log priority information for verification and monitoring
  const jobPriority = job.opts?.priority ?? 5; // Default to 5 (normal) if not set
  const priorityLabel = jobPriority === 1 ? 'Critical' : 
                       jobPriority === 3 ? 'High' : 
                       jobPriority === 5 ? 'Normal' : 
                       jobPriority === 7 ? 'Low' : 
                       jobPriority === 9 ? 'Background' : 
                       `Custom (${jobPriority})`;
  
  logger.info(`⏰ Executing scheduled flow: ${job.data.flowId}`, {
    priority: jobPriority,
    priorityLabel,
    jobId: job.id,
    jobName: job.name
  });
  
  // Phase 2.5 Step 2.3: Log priority for non-normal priorities to verify priority system
  if (jobPriority !== 5) {
    console.log(`   📊 Priority: ${jobPriority} (${priorityLabel})`);
  }
  
  // Solution 2: Defensive error handling - Validate executeFlow method exists
  if (!flowManagerInstance) {
    const error = new Error('FlowManager instance is not available. Flow execution is disabled.');
    logger.error('❌ FlowManager instance not found', {
      type: 'flow_execution_error',
      queue: 'flow-scheduler-queue',
      jobId: job.id,
      flowId: job.data?.flowId,
      error: error.message
    });
    throw error;
  }
  
  if (typeof flowManagerInstance.executeFlow !== 'function') {
    const error = new Error('FlowManager.executeFlow method is not available. Flow execution is disabled. This indicates a critical system configuration issue.');
    logger.error('❌ FlowManager.executeFlow method not found', {
      type: 'flow_execution_error',
      queue: 'flow-scheduler-queue',
      jobId: job.id,
      flowId: job.data?.flowId,
      error: error.message,
      availableMethods: flowManagerInstance ? Object.getOwnPropertyNames(Object.getPrototypeOf(flowManagerInstance)) : 'N/A'
    });
    throw error;
  }
  
  // Validate flowId is provided
  if (!job.data || !job.data.flowId) {
    const error = new Error('Flow ID is required but was not provided in job data.');
    logger.error('❌ Flow ID missing from job data', {
      type: 'flow_execution_error',
      queue: 'flow-scheduler-queue',
      jobId: job.id,
      jobData: job.data,
      error: error.message
    });
    throw error;
  }
  
  try {
    // Execute the flow
    const result = await flowManagerInstance.executeFlow(job.data.flowId);
    
    // Phase 2.5 Step 2.3: Include priority in execution logging
    logger.info(`✅ Scheduled flow executed: ${job.data.flowId}`, {
      type: 'flow_execution',
      priority: jobPriority,
      priorityLabel,
      completedProviders: result.completedProviders,
      failedProviders: result.failedProviders,
      totalProviders: result.totalProviders
    });
    
    // Phase 1 Step 3: Minimize return value - return only essential data
    return {
      completedProviders: result.completedProviders,
      failedProviders: result.failedProviders,
      totalProviders: result.totalProviders
    };
    
  } catch (error) {
    logger.error(`❌ Scheduled flow execution failed: ${job.data.flowId}`, { error: error.message });
    throw error;
  }
}, {
  connection: redis,
  // Phase 6.2: Use centralized configuration for concurrency
  // Phase 1.2: Increased concurrency from 1 to 15 for parallel flow execution
  // Provides 15x improvement in throughput (from sequential to 15 parallel)
  // Database pool of 30 can handle query load from 15 concurrent flows
  // Configurable via FLOW_SCHEDULER_CONCURRENCY environment variable (default: 15)
  concurrency: FLOW_SCHEDULER_CONCURRENCY,
  
  // Phase 2.5 Step 2.3: Priority Processing
  // BullMQ automatically processes jobs by priority when multiple jobs are waiting.
  // Lower priority numbers = higher priority (e.g., priority 1 executes before priority 5).
  // When concurrency is 15, up to 15 jobs can run simultaneously regardless of priority.
  // Priority ensures that when there are MORE than 15 jobs waiting, higher priority
  // jobs (lower numbers) are processed first.
  // No additional configuration needed - BullMQ handles this automatically.
  
  // Phase 1 Step 3: Enhanced sturdiness features
  lockDuration: 60000, // 60 seconds lock duration for flow execution
  maxStalledCount: 1, // Retry stalled jobs once
  stalledInterval: 30000, // Check for stalled jobs every 30s
  
  // Auto-job removal to prevent Redis bloat (BullMQ best practice)
  removeOnComplete: {
    count: 1000, // Keep last 1000 completed jobs
    age: 86400   // Remove completed jobs older than 24 hours
  },
  removeOnFail: {
    count: 5000  // Keep more failed jobs for debugging
  },
  
  // Connection resilience
  maxRetriesPerRequest: null, // Required for workers - no limit
  enableOfflineQueue: true,   // Buffer jobs during Redis disconnects
  
  // Auto-run
  autorun: true, // Ensure workers start automatically
});

// Phase: Worker Process Spawn Fix - Register worker instance for tracking
const flowSchedulerWorker = registerWorkerInstance('flowSchedulerWorker', _flowSchedulerWorkerTemp);
trackWorkerPerformance('flow-scheduler-queue', flowSchedulerWorker);

// Event listeners for flow scheduler worker
flowSchedulerWorker.on('completed', async (job, result) => {
  // Phase 6.5: Enhanced performance monitoring
  const duration = job?.finishedOn && job?.processedOn
    ? job.finishedOn - job.processedOn
    : (job.processedOn ? Date.now() - job.processedOn : 0);
  const jobPriority = job.opts?.priority ?? 5;
  const flowId = job.data?.flowId || null;
  
  // Phase 6.5: Log detailed performance metrics
  logger.info(`Flow scheduler job completed`, {
    type: 'job_performance',
    jobId: job.id,
    flowId,
    priority: jobPriority,
    duration,
    completedProviders: result?.completedProviders || 0,
    failedProviders: result?.failedProviders || 0,
    totalProviders: result?.totalProviders || 0,
    queue: 'flow-scheduler-queue',
    worker: 'flow-scheduler-worker',
    timestamp: new Date().toISOString()
  });
  
  // Phase 2.1: Verify repeatable job still exists
  // Best Practice: Retry verification for transient Redis errors
  if (flowId) {
    // Use existing flowManagerInstance to avoid circular dependency
    let attempts = 3;
    while (attempts > 0) {
      try {
        await flowManagerInstance.verifyAndRestoreFlowSchedule(flowId);
        break;
      } catch (error) {
        attempts--;
        if (attempts === 0) {
          logger.error(`⚠️ Failed to verify flow schedule for ${flowId} after 3 attempts:`, error);
        } else {
          await new Promise(resolve => setTimeout(resolve, 1000)); // 1s backoff
        }
      }
    }
  }
});

flowSchedulerWorker.on('failed', async (job, err) => {
  // Phase 1 Step 3: Enhanced error categorization
  const errorType = categorizeError(err);
  logger.error(`❌ Flow scheduler job ${job.id} failed: ${err.message}`, {
    type: 'job_failed',
    queue: 'flow-scheduler-queue',
    jobId: job.id,
    errorType,
    error: err.message,
    stack: err.stack,
    attemptsMade: job.attemptsMade,
    timestamp: new Date().toISOString(),
    worker: 'flow-scheduler-worker'
  });
  
  // Integrate with external alerts for proactive response (2025 best practice)
  if (errorType === 'network' || errorType === 'database' || job.attemptsMade >= 3) {
    await sendExternalAlert({
      type: 'job_failed_critical',
      queue: 'flow-scheduler-queue',
      jobId: job.id,
      errorType,
      error: err.message,
      attemptsMade: job.attemptsMade,
      flowId: job.data?.flowId
    });
  }
  
  // Phase 2.1: Verify repeatable job still exists even after failure
  // Best Practice: Retry verification for transient Redis errors
  const flowId = job.data.flowId;
  if (flowId) {
    // Use existing flowManagerInstance to avoid circular dependency
    let attempts = 3;
    while (attempts > 0) {
      try {
        await flowManagerInstance.verifyAndRestoreFlowSchedule(flowId);
        break;
      } catch (error) {
        attempts--;
        if (attempts === 0) {
          logger.error(`⚠️ Failed to verify flow schedule for ${flowId} after 3 attempts:`, error);
        } else {
          await new Promise(resolve => setTimeout(resolve, 1000)); // 1s backoff
        }
      }
    }
  }
});

flowSchedulerWorker.on('error', async (err) => {
  logger.error('❌ Flow scheduler worker error', { type: 'worker_event', worker: 'flow-scheduler-worker', error: err.message });
});

// Phase 1 Step 3: Add drained event listener for flow scheduler worker
flowSchedulerWorker.on('drained', () => {
  logger.info(`Queue drained: flow-scheduler-queue`, {
    type: 'queue_drained',
    queue: 'flow-scheduler-queue',
    timestamp: new Date().toISOString()
  });
});

// Data ingestion worker for MIDAS data ingestion
const dataIngestionWorker = new Worker('data-ingestion-queue', async (job) => {
  logger.info(`Processing data ingestion job ${job.id}`, { type: 'job_start', queue: 'data-ingestion-queue', dataType: job.data && job.data.type });
  
  try {
    // Update job progress
    await job.updateProgress(10);
    
    // Process data ingestion based on job type
    // Phase 2.1.2: Pass job object to First Rate Data provider for progress updates
    const result = await processDataIngestion(job.data, job);
    
    await job.updateProgress(50);
    
    // Additional data ingestion processing if needed
    const finalResult = await additionalDataIngestionProcessing(result);
    
    await job.updateProgress(100);
    
    // Phase 1 Step 3: Minimize return value - return only essential data
    // Discard large data objects to prevent Redis memory bloat
    if (finalResult?.data && typeof finalResult.data === 'object') {
      // Return minimal summary instead of full data object
      const minimizedResult = {
        processed: finalResult.processed,
        skipped: finalResult.skipped,
        recordsStored: finalResult.recordsStored,
        recordsSkipped: finalResult.recordsSkipped,
        timestamp: finalResult.timestamp,
        worker: finalResult.worker
      };
      return minimizedResult;
    }
    
    return finalResult;
  } catch (error) {
    // Enhanced error handling
    await errorHandler.handleJobFailure(job, error, {
      worker: 'data-ingestion-worker',
      step: 'data-ingestion-processing'
    });
    logger.error(`Data ingestion job ${job.id} failed`, { error: error.message });
    throw error; // Re-throw to trigger retry mechanism
  }
}, {
  connection: redis,
  // Phase 6.2: Use centralized configuration for concurrency
  // Configurable via DATA_INGESTION_CONCURRENCY environment variable (default: 10)
  concurrency: DATA_INGESTION_CONCURRENCY,
  limiter: {
    max: 10,
    duration: 1000, // 10 jobs per second
  },
  
  // Enhanced sturdiness features - Updated to prevent false stalls
  lockDuration: 300000, // 5 minutes lock duration (must exceed longest expected job processing time)
  maxStalledCount: 1, // Retry stalled jobs once
  stalledInterval: 120000, // 2 minutes - increased to align with queue settings and prevent false stalls
  
  // Auto-job removal to prevent Redis bloat (BullMQ best practice)
  removeOnComplete: {
    count: 1000, // Keep last 1000 completed jobs
    age: 86400   // Remove completed jobs older than 24 hours
  },
  removeOnFail: {
    count: 5000  // Keep more failed jobs for debugging
  },
  
  // Connection resilience
  maxRetriesPerRequest: null, // Required for workers - no limit
  enableOfflineQueue: true,   // Buffer jobs during Redis disconnects
  
  // Auto-run
  autorun: true, // Ensure workers start automatically
});

trackWorkerPerformance('data-ingestion-queue', dataIngestionWorker);

// Calculations worker for MIDAS calculations
const calculationWorker = new Worker('calculation-queue', async (job) => {
  logger.info(`Processing calculation job ${job.id}`, { type: 'job_start', queue: 'calculation-queue', dataType: job.data && job.data.type });
  
  try {
    // Update job progress
    await job.updateProgress(10);
    
    // Route to appropriate processor based on job type
    let result;
    switch (job.data.type) {
      case 'quality-scores':
        // Original daily quality scores job
        result = await processQualityScoresJob(job.data);
        await job.updateProgress(50);
        result = await additionalQualityScoresProcessing(result);
        break;
        
      case 'quality-score-calculations':
        // Orchestrator job for quality score calculations (from pipeline)
        // This job spawns individual calculation jobs for each high-priority stock
        console.log('🎯 [QUALITY SCORE ORCHESTRATOR] Starting job creation for all stocks');
        console.log('   Flow ID:', job.data.flowId);
        console.log('   Dependency:', job.data.dependsOn);
        console.log('   Idempotency Key:', job.data.idempotencyKey);
        
        await job.updateProgress(25);
        
        const missingCriticalFields = [];
        const missingOptionalFields = [];
        if (!job.data.flowId) {
          missingCriticalFields.push('flowId');
        }
        if (!job.data.step) {
          missingOptionalFields.push('step');
        }

        if (missingOptionalFields.length > 0) {
          logger.warn('Quality score orchestrator job missing optional metadata', {
            type: 'quality_score_orchestrator_missing_optional',
            jobId: job.id,
            missingOptionalFields,
            jobData: job.data
          });
        }

        if (missingCriticalFields.length > 0) {
          logger.warn('Skipping quality score orchestrator job due to missing metadata', {
            type: 'quality_score_orchestrator_skip',
            jobId: job.id,
            missingFields: missingCriticalFields,
            jobData: job.data
          });

          result = {
            orchestrator: true,
            skipped: true,
            missingFields: missingCriticalFields,
            flowId: job.data.flowId || null,
            step: job.data.step || null,
            dependsOn: job.data.dependsOn,
            timestamp: new Date().toISOString()
          };
          break;
        }

        if (typeof createJobsForAllStocks !== 'function') {
          throw new Error('createJobsForAllStocks helper is not available');
        }

        // Phase 2: Call createJobsForAllStocks with flowId and polygonRunId for tracking
        result = await createJobsForAllStocks(
          job.data.flowId,  // Flow ID for tracking
          job.data.polygonRunId  // Polygon run ID for dependency tracking
        );
        
        await job.updateProgress(75);
        
        console.log(`✅ [QUALITY SCORE ORCHESTRATOR] Created ${result.jobsCreated} jobs`);
        console.log(`   Run ID: ${result.runId}`);
        console.log(`   Duration: ${result.duration}ms`);
        
        // Return orchestrator result
        result = {
          ...result,
          orchestrator: true,
          skipped: false,
          flowId: job.data.flowId,
          step: job.data.step,
          dependsOn: job.data.dependsOn,
          timestamp: new Date().toISOString()
        };
        break;
        
      case 'quality-score-calculation':
        // Individual quality score calculation job (spawned by orchestrator)
        result = await processQualityScoreCalculationsJob(job.data);
        await job.updateProgress(50);
        break;
        
      case 'forecast-update':
        // Phase 5.2: Forecast Engine update job
        // CRITICAL FIX #1: Staggered calculations per timeframe
        // Only recalculates when new bar is complete
        // Phase 5.5: Worker concurrency recommendation - forecast jobs are CPU-intensive
        // Consider setting CALCULATION_CONCURRENCY=2 for forecast-heavy workloads
        result = await runWithTimeout(
          () => processForecastUpdateJob(job),
          FORECAST_JOB_TIMEOUT_MS,
          job
        );
        await job.updateProgress(50);
        break;
        
      default:
        console.warn(`Unknown calculation job type: ${job.data.type}, defaulting to quality-scores`);
        result = await processQualityScoresJob(job.data);
        await job.updateProgress(50);
        result = await additionalQualityScoresProcessing(result);
        break;
    }
    
    await job.updateProgress(100);
    
    return result;
  } catch (error) {
    // Enhanced error handling
    await errorHandler.handleJobFailure(job, error, {
      worker: 'calculation-worker',
      step: 'calculation-processing',
      jobType: job.data.type
    });
    logger.error(`Calculation job ${job.id} failed`, { error: error.message });
    throw error; // Re-throw to trigger retry mechanism
  }
}, {
  connection: redis,
  // Phase 6.2: Use centralized configuration for concurrency
  // Configurable via CALCULATION_CONCURRENCY environment variable (default: 5)
  concurrency: CALCULATION_CONCURRENCY,
  limiter: {
    max: 2,
    duration: 1000, // Throttle to prevent bursts (2 jobs/sec)
  },
  useWorkerThreads: WORKER_THREADS_ENABLED,
  
  // Phase 1 Step 3: Enhanced sturdiness features
  lockDuration: 60000, // 60 seconds lock duration (extend for long calculations)
  maxStalledCount: 1, // Retry stalled jobs once
  stalledInterval: 30000, // Check for stalled jobs every 30s
  
  // Auto-job removal to prevent Redis bloat (BullMQ best practice)
  removeOnComplete: {
    count: 1000, // Keep last 1000 completed jobs
    age: 86400   // Remove completed jobs older than 24 hours
  },
  removeOnFail: {
    count: 5000  // Keep more failed jobs for debugging
  },
  
  // Connection resilience
  maxRetriesPerRequest: null, // Required for workers - no limit
  enableOfflineQueue: true,   // Buffer jobs during Redis disconnects
  
  // Auto-run
  autorun: true, // Ensure workers start automatically
});

trackWorkerPerformance('calculation-queue', calculationWorker);

// Email worker for notifications
const emailWorker = new Worker('email-queue', async (job) => {
  logger.info(`Processing email job ${job.id}`, { 
    type: 'job_start', 
    queue: 'email-queue',
    jobName: job.name,
    emailType: job.data?.emailType || job.data?.type
  });
  
  try {
    // Phase 5.3: Handle weekly alpha research report - REMOVED (Phase 3: Alpha Miner Removal)

    // Phase 2.5.6: Weekly Decay Reporter
    if (job.data?.type === 'decay-report' || job.name === 'weekly-decay-reporter') {
      logger.info(`Processing weekly decay reporter job ${job.id}`, {
        type: 'weekly_decay_reporter_processing',
        jobId: job.id
      });
      
      const weeklyDecayReporter = require('./providers/weeklyDecayReporter');
      const result = await weeklyDecayReporter.processJob(job);
      
      logger.info(`Weekly decay reporter job ${job.id} completed`, {
        type: 'weekly_decay_reporter_complete',
        jobId: job.id,
        success: result.success,
        decayAlerts: result.decayAlerts || 0
      });
      
      return result;
    }
    
    // Default email notification processing
    const result = await processEmailNotificationJob(job.data);
    return result;
  } catch (error) {
    // Enhanced error handling
    await errorHandler.handleJobFailure(job, error, {
      worker: 'email-worker',
      step: 'email-processing'
    });
    logger.error(`Email job ${job.id} failed`, { 
      error: error.message,
      emailType: job.data?.emailType,
      attemptsMade: job.attemptsMade
    });
    throw error;
  }
}, {
  connection: redis,
  // Phase 6.2: Use centralized configuration for concurrency
  // Configurable via EMAIL_CONCURRENCY environment variable (default: 2)
  concurrency: EMAIL_CONCURRENCY,
  
  // Phase 1 Step 3: Enhanced sturdiness features
  lockDuration: 30000, // 30 seconds lock duration for emails
  maxStalledCount: 1, // Retry stalled jobs once
  stalledInterval: 30000, // Check for stalled jobs every 30s
  
  // Auto-job removal to prevent Redis bloat (BullMQ best practice)
  removeOnComplete: {
    count: 1000, // Keep last 1000 completed jobs
    age: 86400   // Remove completed jobs older than 24 hours
  },
  removeOnFail: {
    count: 5000  // Keep more failed jobs for debugging
  },
  
  // Connection resilience
  maxRetriesPerRequest: null, // Required for workers - no limit
  enableOfflineQueue: true,   // Buffer jobs during Redis disconnects
  
  // Auto-run
  autorun: true, // Ensure workers start automatically
});

trackWorkerPerformance('email-queue', emailWorker);

// Phase 1: Dead-Letter Queue (DLQ) - Move exhausted jobs to DLQ
emailWorker.on('failed', async (job, err) => {
  const attemptsMade = job.attemptsMade ?? 0;
  const maxAttempts = job.opts?.attempts ?? 1;
  const isFinalFailure = attemptsMade >= maxAttempts;

  const errorType = categorizeError(err);

  logger.error(`Email job ${job.id} failed`, {
    type: 'job_failed',
    queue: 'email-queue',
    jobId: job.id,
    errorType,
    error: err.message,
    stack: err.stack,
    attemptsMade,
    maxAttempts,
    timestamp: new Date().toISOString(),
    worker: 'email-worker'
  });

  if (!isFinalFailure) {
    return;
  }

  if (!markEmailFinalFailure(job.id)) {
    logger.debug('Final failure for email job already handled, skipping duplicate actions', {
      type: 'email_job_final_failure_deduped',
      jobId: job.id
    });
    return;
  }

  try {
    await emailFailedQueue.add(
      job.name || `email:${job.data?.emailType || 'unknown'}`,
      {
        ...job.data,
        originalJobId: job.id,
        originalQueue: 'email-queue',
        failedAt: new Date().toISOString(),
        error: err.message,
        attemptsMade
      },
      {
        jobId: `dlq-${job.id}`,
        removeOnComplete: false,
        removeOnFail: false
      }
    );

    logger.info('Email job moved to DLQ successfully', {
      type: 'email_job_dlq_success',
      jobId: job.id,
      emailType: job.data?.emailType
    });
  } catch (dlqError) {
    logger.error('Failed to move email job to DLQ', {
      type: 'email_job_dlq_error',
      jobId: job.id,
      error: dlqError.message,
      originalError: err.message
    });
  }

  try {
    await sendExternalAlert({
      type: 'job_failed_critical',
      queue: 'email-queue',
      jobId: job.id,
      errorType,
      error: err.message,
      attemptsMade
    });
  } catch (alertError) {
    logger.warn('Failed to send external alert for email job final failure', {
      type: 'email_job_external_alert_error',
      jobId: job.id,
      error: alertError.message
    });
  }
});

// Phase 1: Lifecycle hooks - Queue drained event
// Phase 1: Lifecycle hooks - Worker error event
emailWorker.on('error', (error) => {
  logger.error('Email worker error', {
    type: 'email_worker_error',
    error: error.message,
    stack: error.stack
  });
});

// Health check worker for system monitoring
const healthCheckWorker = new Worker('health-check-queue', async (job) => {
  logger.info(`Processing health check job ${job.id}`, {
    type: 'job_start',
    queue: 'health-check-queue',
    jobName: job.name
  });

  try {
    // Note: validate-massive-daily-data jobs are now handled by dataValidationWorker
    // This worker only handles system health check jobs
    return await processSystemHealthCheckJob(job.data);
  } catch (error) {
    // Enhanced error handling
    await errorHandler.handleJobFailure(job, error, {
      worker: 'health-check-worker',
      step: 'health-check-processing'
    });
    logger.error(`Health check job ${job.id} failed`, {
      error: error.message,
      jobName: job.name
    });
    throw error;
  }
}, {
  connection: redis,
  // Phase 6.2: Use centralized configuration for concurrency
  // Configurable via HEALTH_CHECK_CONCURRENCY environment variable (default: 1)
  concurrency: HEALTH_CHECK_CONCURRENCY,
  
  // Phase 1 Step 3: Enhanced sturdiness features
  lockDuration: 30000, // 30 seconds lock duration for health checks
  maxStalledCount: 1, // Retry stalled jobs once
  stalledInterval: 30000, // Check for stalled jobs every 30s
  
  // Auto-job removal to prevent Redis bloat (BullMQ best practice)
  removeOnComplete: {
    count: 1000, // Keep last 1000 completed jobs
    age: 86400   // Remove completed jobs older than 24 hours
  },
  removeOnFail: {
    count: 5000  // Keep more failed jobs for debugging
  },
  
  // Connection resilience
  maxRetriesPerRequest: null, // Required for workers - no limit
  enableOfflineQueue: true,   // Buffer jobs during Redis disconnects
  
  // Auto-run
  autorun: true, // Ensure workers start automatically
});

trackWorkerPerformance('health-check-queue', healthCheckWorker);

// Data validation worker for Massive data validation workloads
const dataValidationWorker = new Worker('data-validation-queue', async (job) => {
  logger.info(`Processing data validation job ${job.id}`, {
    type: 'job_start',
    queue: 'data-validation-queue',
    jobName: job.name
  });

  try {
    // Update job progress
    await job.updateProgress(10);
    
    // Route to appropriate processor based on job name
    let result;
    switch (job.name) {
      case 'validate-massive-daily-data':
        result = await processMassiveValidationJob(job.data);
        break;
      default:
        throw new Error(`Unknown data validation job name: ${job.name}`);
    }
    
    await job.updateProgress(100);
    
    return result;
  } catch (error) {
    // Enhanced error handling
    await errorHandler.handleJobFailure(job, error, {
      worker: 'data-validation-worker',
      step: 'data-validation-processing'
    });
    logger.error(`Data validation job ${job.id} failed`, {
      error: error.message,
      jobName: job.name,
      stack: error.stack
    });
    throw error; // Re-throw to trigger retry mechanism
  }
}, {
  connection: redis,
  // Phase 6.2: Use centralized configuration for concurrency
  // Configurable via DATA_VALIDATION_CONCURRENCY environment variable (default: 1)
  concurrency: DATA_VALIDATION_CONCURRENCY,
  
  // Enhanced sturdiness features
  lockDuration: 300000, // 5 minutes lock duration for validation jobs
  maxStalledCount: 1, // Retry stalled jobs once
  stalledInterval: 60000, // Check for stalled jobs every 60s
  
  // Auto-job removal to prevent Redis bloat (BullMQ best practice)
  removeOnComplete: {
    count: 100, // Keep last 100 completed jobs
    age: 86400   // Remove completed jobs older than 24 hours
  },
  removeOnFail: {
    count: 50  // Keep failed jobs for debugging
  },
  
  // Connection resilience
  maxRetriesPerRequest: null, // Required for workers - no limit
  enableOfflineQueue: true,   // Buffer jobs during Redis disconnects
  
  // Auto-run
  autorun: true, // Ensure workers start automatically
});

trackWorkerPerformance('data-validation-queue', dataValidationWorker);

// Event listeners for data validation worker
dataValidationWorker.on('completed', (job, result) => {
  // Phase 6.5: Enhanced performance monitoring
  const duration = job?.finishedOn && job?.processedOn
    ? job.finishedOn - job.processedOn
    : (job.processedOn ? Date.now() - job.processedOn : 0);
  const jobType = job.data?.type || 'unknown';
  const stockId = job.data?.stockId || null;
  
  // Phase 6.5: Log detailed performance metrics
  logger.info(`Data validation job completed`, {
    type: 'job_performance',
    jobId: job.id,
    jobType,
    stockId,
    duration,
    validationResult: result?.success || false,
    recordsValidated: result?.recordsValidated || 0,
    recordsInvalid: result?.recordsInvalid || 0,
    queue: 'data-validation-queue',
    worker: 'data-validation-worker',
    timestamp: new Date().toISOString()
  });
});

dataValidationWorker.on('failed', (job, err) => {
  const errorType = categorizeError(err);
  logger.error(`❌ Data validation job ${job.id} failed: ${err.message}`, {
    type: 'job_failed',
    queue: 'data-validation-queue',
    jobId: job.id,
    jobName: job.name,
    errorType,
    error: err.message,
    stack: err.stack,
    attemptsMade: job.attemptsMade,
    timestamp: new Date().toISOString(),
    worker: 'data-validation-worker'
  });
});

dataValidationWorker.on('error', (err) => {
  logger.error('❌ Data validation worker error', {
    type: 'worker_event',
    worker: 'data-validation-worker',
    error: err.message,
    stack: err.stack
  });
});

// Trade worker for trade-related operations
// Phase 3: Trade Queue Worker Implementation
const tradeWorker = new Worker('trade-queue', async (job) => {
  logger.info(`Processing trade job ${job.id}`, { 
    type: 'job_start', 
    queue: 'trade-queue',
    jobName: job.name,
    provider: job.data?.provider || 'unknown'
  });
  
  try {
    // Update job progress
    await job.updateProgress(10);
    
    // Route to appropriate processor based on job name
    let result;
    const jobName = job.name || '';
    const jobData = job.data || {};
    
    switch (jobName) {
      case 'test-job-start-trade-heartbeat':
        // Start trade heartbeat monitoring
        logger.info(`🚀 [TRADE WORKER] Starting trade heartbeat monitoring`, {
          flowId: jobData.flowId,
          provider: jobData.provider
        });
        // TODO: Implement actual trade heartbeat start logic
        result = {
          processed: true,
          action: 'start-trade-heartbeat',
          flowId: jobData.flowId,
          provider: jobData.provider,
          executedAt: jobData.executedAt || new Date().toISOString(),
          timestamp: new Date().toISOString(),
          worker: 'trade-worker'
        };
        break;
        
      case 'test-job-stop-trade-heartbeat':
        // Stop trade heartbeat monitoring
        logger.info(`🛑 [TRADE WORKER] Stopping trade heartbeat monitoring`, {
          flowId: jobData.flowId,
          provider: jobData.provider
        });
        // TODO: Implement actual trade heartbeat stop logic
        result = {
          processed: true,
          action: 'stop-trade-heartbeat',
          flowId: jobData.flowId,
          provider: jobData.provider,
          executedAt: jobData.executedAt || new Date().toISOString(),
          timestamp: new Date().toISOString(),
          worker: 'trade-worker'
        };
        break;
        
      case 'test-job-prepare-day-trade-strategy':
        // Prepare day trade strategy
        logger.info(`📊 [TRADE WORKER] Preparing day trade strategy`, {
          flowId: jobData.flowId,
          provider: jobData.provider
        });
        // TODO: Implement actual trade strategy preparation logic
        result = {
          processed: true,
          action: 'prepare-day-trade-strategy',
          flowId: jobData.flowId,
          provider: jobData.provider,
          executedAt: jobData.executedAt || new Date().toISOString(),
          timestamp: new Date().toISOString(),
          worker: 'trade-worker'
        };
        break;
        
      case 'test-job-top-stock-identify':
        // Identify top stocks
        logger.info(`🔍 [TRADE WORKER] Identifying top stocks`, {
          flowId: jobData.flowId,
          provider: jobData.provider
        });
        // TODO: Implement actual top stock identification logic
        result = {
          processed: true,
          action: 'top-stock-identify',
          flowId: jobData.flowId,
          provider: jobData.provider,
          executedAt: jobData.executedAt || new Date().toISOString(),
          timestamp: new Date().toISOString(),
          worker: 'trade-worker'
        };
        break;
        
      default:
        // Generic trade job processing
        logger.info(`⚙️  [TRADE WORKER] Processing generic trade job: ${jobName}`, {
          flowId: jobData.flowId,
          provider: jobData.provider
        });
        result = {
          processed: true,
          action: 'generic-trade-processing',
          jobName: jobName,
          flowId: jobData.flowId,
          provider: jobData.provider,
          executedAt: jobData.executedAt || new Date().toISOString(),
          timestamp: new Date().toISOString(),
          worker: 'trade-worker'
        };
    }
    
    await job.updateProgress(100);
    
    // Phase 1 Step 3: Minimize return value - return only essential data
    return {
      processed: result.processed,
      action: result.action,
      flowId: result.flowId,
      timestamp: result.timestamp,
      worker: result.worker
    };
    
  } catch (error) {
    // Enhanced error handling
    const errorType = categorizeError(error);
    await errorHandler.handleJobFailure(job, error, {
      worker: 'trade-worker',
      step: 'trade-processing',
      errorType
    });
    logger.error(`Trade job ${job.id} failed`, { 
      error: error.message,
      errorType,
      jobName: job.name,
      flowId: job.data?.flowId
    });
    throw error;
  }
}, {
  connection: redis,
  // Phase 6.2: Use centralized configuration for concurrency
  // Configurable via TRADE_CONCURRENCY environment variable (default: 2)
  concurrency: TRADE_CONCURRENCY,
  
  // Phase 1 Step 3: Enhanced sturdiness features
  lockDuration: 60000, // 60 seconds lock duration for trade operations
  maxStalledCount: 1, // Retry stalled jobs once
  stalledInterval: 30000, // Check for stalled jobs every 30s
  
  // Auto-job removal to prevent Redis bloat (BullMQ best practice)
  removeOnComplete: {
    count: 1000, // Keep last 1000 completed jobs
    age: 86400   // Remove completed jobs older than 24 hours
  },
  removeOnFail: {
    count: 5000  // Keep more failed jobs for debugging
  },
  
  // Connection resilience
  maxRetriesPerRequest: null, // Required for workers - no limit
  enableOfflineQueue: true,   // Buffer jobs during Redis disconnects
  
  // Auto-run
  autorun: true, // Ensure workers start automatically
});

trackWorkerPerformance('trade-queue', tradeWorker);

/**
 * Phase 3: Trade Signal Worker
 * 
 * Processes trade signals from Run Engine and executes them through Risk Engine
 * 
 * ⚠️ MUST-DO #1: Implements bracket order placement pattern
 * Parent order first, children orders only after parent fills
 */
const signalWorker = new Worker('trade-signal-queue', async (job) => {
  const startTime = Date.now();
  
  // Phase 4: Handle deployment initialization jobs
  // NOTE: This job type is deprecated - deployment initialization is now handled
  // by routes/runs.js which calls signal-gen/utils/deploymentIntegration.js
  // Keeping this for backward compatibility but it's no longer used
  if (job.name === 'deployment-init') {
    const deployment = job.data; // { deploymentId, resultId, runId, strategy, symbol, timeframe, parameters }
    
    try {
      logger.info('Deployment initialization job received (legacy)', {
        jobId: job.id,
        deploymentId: deployment.deploymentId,
        strategy: deployment.strategy,
        symbol: deployment.symbol
      });
      
      // Signal Generator is now initialized via routes/runs.js -> deploymentIntegration.js
      // The new Signal Generator uses BullMQ repeating jobs, not setInterval
      logger.info('Deployment initialization handled by Signal Generator (Phase 4)', {
        deploymentId: deployment.deploymentId,
        symbol: deployment.symbol
      });
      
      return { success: true, deploymentId: deployment.deploymentId };
      
    } catch (error) {
      logger.error('Deployment initialization failed', {
        jobId: job.id,
        deploymentId: deployment.deploymentId,
        error: error.message
      });
      throw error;
    }
  }
  
  // Phase 3: Handle trade signal jobs
  const signal = job.data; // { strategyId, symbol, entry, stop, target, direction, quantity, runId, signalId }
  
  try {
    logger.info('Processing trade signal', {
      jobId: job.id,
      signalId: signal.signalId,
      symbol: signal.symbol,
      direction: signal.direction,
      quantity: signal.quantity
    });
    
    // Import safe order placement module
    const { placeSafeBracketOrder } = require('../ibkr/safeOrder');
    
    // Place order through safe order placement (includes Risk Engine check)
    const result = await placeSafeBracketOrder(signal);
    
    // Phase 4.1: Track successful signal-to-trade conversion
    const prometheusMetrics = require('../signal-gen/monitoring/prometheusMetrics');
    prometheusMetrics.incrementSignalToTradeConversion('converted');
    
    logger.info('Trade signal processed successfully', {
      jobId: job.id,
      signalId: signal.signalId,
      orderId: result.parentOrder.orderId,
      duration: Date.now() - startTime
    });
    
    return result;
    
  } catch (error) {
    const errorType = categorizeError(error);
    
    logger.error('Trade signal job failed', {
      jobId: job.id,
      signalId: signal.signalId,
      symbol: signal.symbol,
      error: error.message,
      errorType
    });
    
    // Phase 4.1: Track rejected signal-to-trade conversion
    const prometheusMetrics = require('../signal-gen/monitoring/prometheusMetrics');
    if (error.message.includes('Order blocked by Risk Engine')) {
      prometheusMetrics.incrementSignalToTradeConversion('rejected');
      
      // Send alert for blocked orders (Risk Engine rejections)
      const { sendAlert } = require('../utils/alerting');
      await sendAlert({
        type: 'trade-signal-blocked',
        category: 'trading',
        severity: 'warning',
        title: 'Trade Signal Blocked',
        message: `Signal blocked: ${signal.symbol} ${signal.direction} - ${error.message}`,
        source: 'signal-worker',
        context_data: {
          signalId: signal.signalId,
          symbol: signal.symbol,
          direction: signal.direction,
          reason: error.message
        }
      });
    } else {
      prometheusMetrics.incrementSignalToTradeConversion('rejected');
    }
    
    throw error;
  }
}, {
  connection: redis,
  // Phase 3: Use centralized configuration for concurrency
  // Configurable via TRADE_SIGNAL_CONCURRENCY environment variable (default: 2)
  concurrency: TRADE_SIGNAL_CONCURRENCY,
  
  // Enhanced sturdiness features
  lockDuration: 120000, // 2 minutes lock duration (longer for order placement)
  maxStalledCount: 1,
  stalledInterval: 60000, // Check for stalled jobs every 60s
  
  // Auto-job removal
  removeOnComplete: {
    count: 500, // Keep last 500 completed signals
    age: 86400   // Remove completed jobs older than 24 hours
  },
  removeOnFail: {
    count: 1000  // Keep failed signals for debugging
  },
  
  // Connection resilience
  maxRetriesPerRequest: null,
  enableOfflineQueue: true,
  
  // Auto-run
  autorun: true
});

trackWorkerPerformance('trade-signal-queue', signalWorker);

signalWorker.on('completed', (job) => {
  logger.info(`Trade signal job ${job.id} completed`, {
    type: 'worker_event',
    worker: 'signal-worker',
    signalId: job.data.signalId
  });
});

signalWorker.on('failed', (job, error) => {
  logger.error(`Trade signal job ${job.id} failed`, {
    type: 'worker_event',
    worker: 'signal-worker',
    signalId: job.data?.signalId,
    error: error.message
  });
});

signalWorker.on('progress', (job, progress) => {
  logger.info(`Trade signal job ${job.id} progress ${progress}%`, {
    type: 'worker_event',
    worker: 'signal-worker'
  });
});

signalWorker.on('drained', () => {
  logger.info('Queue drained: trade-signal-queue', {
    type: 'queue_drained',
    queue: 'trade-signal-queue',
    timestamp: new Date().toISOString()
  });
});

/**
 * Phase 4.2: Signal Generation Worker
 * 
 * Processes signal generation jobs for Signal Generator.
 * Calls processDeployment() or processAllDeployments() to generate signals.
 */
const { createSignalGenerationWorker } = require('../signal-gen/jobs/signalGenerationJob');
const signalGenerationWorker = createSignalGenerationWorker();

trackWorkerPerformance('signal-generation-queue', signalGenerationWorker);

signalGenerationWorker.on('completed', (job) => {
  logger.info(`Signal generation job ${job.id} completed`, {
    type: 'worker_event',
    worker: 'signal-generation-worker',
    deploymentId: job.data?.deploymentId,
    signalsGenerated: job.returnvalue?.signalsGenerated
  });
});

signalGenerationWorker.on('failed', (job, error) => {
  logger.error(`Signal generation job ${job.id} failed`, {
    type: 'worker_event',
    worker: 'signal-generation-worker',
    deploymentId: job.data?.deploymentId,
    error: error.message
  });
});

signalGenerationWorker.on('drained', () => {
  logger.info('Queue drained: signal-generation-queue', {
    type: 'queue_drained',
    queue: 'signal-generation-queue',
    timestamp: new Date().toISOString()
  });
});

/**
 * Phase 4.2.1: Max Holding Time Watchdog Worker (CRITICAL FIX)
 * 
 * ⚠️ TIER-1 FIX #4: Standalone BullMQ worker for max holding time watchdog
 * 
 * **Why:** If Trade Hub crashes or restarts, watchdog dies → you hold losing trades for days
 * **Solution:** Independent BullMQ worker that runs every 30 seconds, independent of Trade Hub
 * 
 * This watchdog:
 * - Checks all active deployments with positions
 * - Calculates bars since entry
 * - Triggers emergency exit if max holding time exceeded (maxBars + watchdogBuffer)
 * - Runs independently (cannot be stopped by Trade Hub restart)
 */
const { createMaxHoldingTimeWorker } = require('../signal-gen/jobs/maxHoldingTimeWatchdog');
const maxHoldingTimeWatchdogWorker = createMaxHoldingTimeWorker();

trackWorkerPerformance('max-holding-time-watchdog', maxHoldingTimeWatchdogWorker);

maxHoldingTimeWatchdogWorker.on('completed', (job) => {
  const result = job.returnvalue;
  logger.info(`Max holding time watchdog job ${job.id} completed`, {
    type: 'worker_event',
    worker: 'max-holding-time-watchdog',
    checked: result?.checked || 0,
    exceeded: result?.exceeded || 0,
    exitsTriggered: result?.exitsTriggered || 0
  });
});

maxHoldingTimeWatchdogWorker.on('failed', (job, error) => {
  logger.error(`Max holding time watchdog job ${job.id} failed`, {
    type: 'worker_event',
    worker: 'max-holding-time-watchdog',
    error: error.message
  });
});

maxHoldingTimeWatchdogWorker.on('drained', () => {
  logger.info('Queue drained: max-holding-time-watchdog', {
    type: 'queue_drained',
    queue: 'max-holding-time-watchdog',
    timestamp: new Date().toISOString()
  });
});

/**
 * Phase 10.3: Signal Quality Monitoring Worker
 * 
 * Monitors signal generation quality for all active deployments.
 * Calculates quality metrics, detects anomalies, and sends alerts.
 * Runs hourly to monitor signal generation health.
 */
const { createMonitoringWorker } = require('../signal-gen/jobs/monitoringJob');
const signalQualityMonitoringWorker = createMonitoringWorker();

trackWorkerPerformance('signal-quality-monitoring', signalQualityMonitoringWorker);

signalQualityMonitoringWorker.on('completed', (job) => {
  const result = job.returnvalue;
  logger.info(`Signal quality monitoring job ${job.id} completed`, {
    type: 'worker_event',
    worker: 'signal-quality-monitoring',
    deploymentsProcessed: result?.deploymentsProcessed || 0,
    metricsStored: result?.metricsStored || 0,
    anomaliesDetected: result?.anomaliesDetected || 0
  });
});

signalQualityMonitoringWorker.on('failed', (job, error) => {
  logger.error(`Signal quality monitoring job ${job.id} failed`, {
    type: 'worker_event',
    worker: 'signal-quality-monitoring',
    error: error.message
  });
});

signalQualityMonitoringWorker.on('drained', () => {
  logger.info('Queue drained: signal-quality-monitoring', {
    type: 'queue_drained',
    queue: 'signal-quality-monitoring',
    timestamp: new Date().toISOString()
  });
});

/**
 * Phase 1.5: Warm data cache on worker startup
 * Phase 2.1: Enhanced cache pre-warming with date-range caches
 * Pre-loads most common symbol/timeframe datasets into Redis
 * Pre-warms both full datasets and date-range caches for optimal performance
 * Ensures first job gets cache hit
 */
async function warmDataCache() {
  try {
    // Allow opting out of cache warm (e.g., local/dev) to avoid startup spikes
    if (process.env.SKIP_CACHE_WARM === '1' || process.env.SKIP_CACHE_WARM === 'true') {
      console.log('⏭️  Skipping data cache warm (SKIP_CACHE_WARM enabled)');
      return;
    }

    const { warmDataCache: warmDataCacheFromModule, warmDateRangeCaches } = require('../shared/data/cacheWarmer');
    
    // Configure common contracts and timeframes
    const commonContracts = process.env.DATA_CACHE_SYMBOLS?.split(',') || ['ES', 'NQ'];
    const timeframes = process.env.DATA_CACHE_TIMEFRAMES?.split(',') || ['5m', '15m'];
    
    // Normalize timeframes (handle both '5m' and '5min' formats)
    const normalizedTimeframes = timeframes.map(tf => tf.replace('min', 'm'));
    
    // Build datasets for full cache pre-warming
    const datasetsToCache = [];
    for (const symbol of commonContracts) {
      for (const tf of normalizedTimeframes) {
        datasetsToCache.push({
          symbol: symbol.trim(),
          timeframe: tf.trim(),
          from: '2008-01-01',
          to: new Date().toISOString().split('T')[0] // Today
        });
      }
    }
    
    console.log(`🔥 Phase 2.1: Starting data cache pre-warming for ${datasetsToCache.length} datasets...`);
    const overallStartTime = Date.now();
    
    // Step 1: Pre-warm full datasets (fallback cache)
    const fullCacheResults = await warmDataCacheFromModule(datasetsToCache);
    const fullCacheDuration = Date.now() - overallStartTime;
    
    console.log(`✅ Full dataset cache pre-warming complete: ${fullCacheResults.successful} warmed, ${fullCacheResults.skipped} already cached, ${fullCacheResults.failed} failed (${(fullCacheDuration / 1000).toFixed(2)}s)`);
    
    // Step 2: Pre-warm date-range caches for common ranges
    // Get configurable date ranges from environment variable
    let COMMON_RANGES = [
      { from: '2015-01-01', to: '2025-12-31' },  // last 10 years (default)
      { from: '2020-01-01', to: '2025-12-31' },  // common OOS range (default)
      { from: '2008-01-01', to: '2015-01-01' },  // historical chunk (default)
      { from: '2015-01-01', to: '2020-01-01' },  // 5-year chunk (default)
    ];
    
    if (process.env.CACHE_WARMUP_RANGES) {
      try {
        COMMON_RANGES = JSON.parse(process.env.CACHE_WARMUP_RANGES);
        if (!Array.isArray(COMMON_RANGES)) {
          throw new Error('CACHE_WARMUP_RANGES must be a JSON array');
        }
        console.log(`📋 Using custom date ranges from CACHE_WARMUP_RANGES: ${COMMON_RANGES.length} range(s)`);
      } catch (parseError) {
        console.warn(`⚠️  Failed to parse CACHE_WARMUP_RANGES, using defaults: ${parseError.message}`);
        // COMMON_RANGES already set to defaults above
      }
    }
    
    // Pre-warm date-range caches for each symbol/timeframe combination
    const dateRangeStartTime = Date.now();
    let dateRangeSuccessful = 0;
    let dateRangeSkipped = 0;
    let dateRangeFailed = 0;
    
    for (const dataset of datasetsToCache) {
      try {
        const dateRangeResults = await warmDateRangeCaches(
          dataset.symbol,
          dataset.timeframe,
          COMMON_RANGES
        );
        
        dateRangeSuccessful += dateRangeResults.successful || 0;
        dateRangeSkipped += dateRangeResults.skipped || 0;
        dateRangeFailed += dateRangeResults.failed || 0;
        
        // Small delay between datasets to avoid overwhelming system
        await new Promise(resolve => setTimeout(resolve, 100));
      } catch (error) {
        dateRangeFailed += COMMON_RANGES.length;
        console.warn(`⚠️  Date-range cache pre-warming failed for ${dataset.symbol} ${dataset.timeframe}: ${error.message}`);
        // Continue with other datasets even if one fails
      }
    }
    
    const dateRangeDuration = Date.now() - dateRangeStartTime;
    const totalDuration = Date.now() - overallStartTime;
    
    console.log(`✅ Date-range cache pre-warming complete: ${dateRangeSuccessful} warmed, ${dateRangeSkipped} already cached, ${dateRangeFailed} failed (${(dateRangeDuration / 1000).toFixed(2)}s)`);
    console.log(`✅ Phase 2.1: Total cache pre-warming complete in ${(totalDuration / 1000).toFixed(2)}s`);
    
    // Log summary
    const totalCaches = fullCacheResults.successful + fullCacheResults.skipped + dateRangeSuccessful + dateRangeSkipped;
    console.log(`📊 Cache pre-warming summary: ${totalCaches} total caches ready (${fullCacheResults.successful + fullCacheResults.skipped} full datasets + ${dateRangeSuccessful + dateRangeSkipped} date-range caches)`);
    
  } catch (error) {
    console.error('❌ Error warming data cache:', error.message);
    // Don't fail worker startup if cache warming fails
  }
}

// Warm cache on worker startup (non-blocking)
// This runs asynchronously and doesn't block worker initialization
warmDataCache().catch(err => {
  console.error('Cache warming error (non-fatal):', err.message);
});

/**
 * Phase 3.2: Research Worker for Alpha Miner - REMOVED (Phase 3: Alpha Miner Removal)
 * 
 * Research worker code has been removed as part of Alpha Miner component removal.
 * The research-queue is no longer used.
 */

// Phase 2: Backtest worker event listeners
// Phase 2 Fix: Progress tracking - Use database as source of truth instead of in-memory map
let completedBacktestCount = 0;
const runProgressMap = new Map(); // Track progress per run (for batching updates)
const runProgressUpdateTimes = new Map(); // Track last update time per run

// Phase 2 Fix: Periodic progress sync to ensure consistency
// Sync progress for all active runs every 60 seconds
let progressSyncInterval = null;

async function syncAllActiveRunsProgress() {
  try {
    // Get all runs that are currently running
    const activeRunsResult = await pool.query(
      "SELECT id FROM runs WHERE status = 'running'"
    );
    
    const activeRunIds = activeRunsResult.rows.map(row => row.id);
    
    if (activeRunIds.length === 0) {
      return; // No active runs to sync
    }
    
    logger.debug(`🔄 [BACKTEST WORKER] Syncing progress, failed counts, and completion for ${activeRunIds.length} active runs`, {
      type: 'backtest_progress_periodic_sync_start',
      runCount: activeRunIds.length
    });
    
    for (const runId of activeRunIds) {
      try {
        // Phase 2 Fix: Sync progress from database
        await syncRunProgressFromDatabase(runId);
        
        // Phase 3 Fix: Sync failed count from queue
        await syncRunFailedCountFromQueue(runId);
        
        // Phase 4 Fix: Check and update run completion status
        // This ensures runs are automatically marked as completed/failed when all jobs are done
        const completionResult = await checkAndUpdateRunCompletion(runId);
        
        if (completionResult.updated) {
          logger.info(`✅ [BACKTEST WORKER] Run ${runId} completion status updated to ${completionResult.status}`, {
            type: 'backtest_run_completion_updated_periodic',
            runId,
            status: completionResult.status,
            total: completionResult.total,
            completed: completionResult.completed,
            failed: completionResult.failed
          });
        }
      } catch (error) {
        logger.error(`❌ [BACKTEST WORKER] Error syncing progress/failed count/completion for run ${runId}:`, {
          type: 'backtest_progress_periodic_sync_error',
          runId,
          error: error.message
        });
      }
    }
    
    logger.debug(`✅ [BACKTEST WORKER] Completed periodic progress, failed count, and completion sync`, {
      type: 'backtest_progress_periodic_sync_complete',
      runCount: activeRunIds.length
    });
  } catch (error) {
    logger.error(`❌ [BACKTEST WORKER] Error in periodic progress sync:`, {
      type: 'backtest_progress_periodic_sync_fatal_error',
      error: error.message
    });
  }
}

// Phase 2 Fix: Start periodic progress sync (every 60 seconds)
// This ensures progress stays accurate even if updates are missed
function startProgressSyncInterval() {
  if (progressSyncInterval) {
    clearInterval(progressSyncInterval);
  }
  
  // Sync immediately on startup
  syncAllActiveRunsProgress().catch(err => {
    logger.error(`❌ [BACKTEST WORKER] Error in initial progress sync:`, {
      type: 'backtest_progress_initial_sync_error',
      error: err.message
    });
  });
  
  // Then sync every 60 seconds
  progressSyncInterval = setInterval(() => {
    syncAllActiveRunsProgress();
  }, 60000); // 60 seconds
  
  logger.info(`🔄 [BACKTEST WORKER] Started periodic progress sync (every 60 seconds)`, {
    type: 'backtest_progress_sync_interval_started'
  });
}

// Phase 2 Fix: Start periodic progress sync when worker starts
// Use a small delay to ensure worker is fully initialized
setTimeout(() => {
  startProgressSyncInterval();
}, 5000); // Start after 5 seconds to allow worker to initialize

// Phase 3 Fix: Sync failed count from queue - use actual failed jobs count from queue
// DISABLED: backtestQueue no longer exists
async function syncRunFailedCountFromQueue(runId) {
  try {
    // Get all failed jobs from the queue (backtestQueue removed - backtest functionality no longer uses workers)
    // const failedJobs = await backtestQueue.getFailed(0, -1); // Get all failed jobs
    const failedJobs = []; // Empty array - backtest queue removed
    
    // Filter failed jobs for this run and count only final failures (max attempts reached)
    const failedForRun = failedJobs.filter(job => {
      if (job.data?.runId !== runId) return false;
      const attemptsMade = job.attemptsMade ?? 0;
      const maxAttempts = job.opts?.attempts ?? 3;
      return attemptsMade >= maxAttempts; // Only count final failures
    });
    
    const actualFailedCount = failedForRun.length;
    
    // Update database with actual failed count
    await pool.query(
      'UPDATE runs SET failed_combinations = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      [actualFailedCount, runId]
    );
    
    logger.info(`📊 [BACKTEST WORKER] Synced failed count from queue: ${actualFailedCount} failed for run ${runId}`, {
      type: 'backtest_failed_count_synced',
      runId,
      failed: actualFailedCount
    });
    
    return actualFailedCount;
  } catch (error) {
    logger.error(`❌ [BACKTEST WORKER] Error syncing failed count from queue:`, {
      type: 'backtest_failed_count_sync_error',
      runId,
      error: error.message
    });
    throw error;
  }
}

// Phase 4 Fix: Check and update run completion status
// Determines if a run should be marked as completed or failed based on job counts
// Phase 4.1 Fix: Also verify queue is empty before marking as complete
async function checkAndUpdateRunCompletion(runId) {
  try {
    // Get run details
    const runResult = await pool.query(
      'SELECT id, status, total_combinations, completed_combinations, failed_combinations, completed_at FROM runs WHERE id = $1',
      [runId]
    );
    
    if (runResult.rows.length === 0) {
      logger.warn(`⚠️  [BACKTEST WORKER] Run not found for completion check: ${runId}`, {
        type: 'backtest_completion_check_run_not_found',
        runId
      });
      return { updated: false, reason: 'run_not_found' };
    }
    
    const run = runResult.rows[0];
    
    // Only check runs that are currently running
    if (run.status !== 'running') {
      return { updated: false, reason: 'not_running', currentStatus: run.status };
    }
    
    // If already has completed_at, skip (already marked as complete)
    if (run.completed_at) {
      return { updated: false, reason: 'already_completed' };
    }
    
    const totalCombinations = parseInt(run.total_combinations || 0, 10);
    const completedCombinations = parseInt(run.completed_combinations || 0, 10);
    const failedCombinations = parseInt(run.failed_combinations || 0, 10);
    const totalProcessed = completedCombinations + failedCombinations;
    
    // Phase 4.1 Fix: Verify queue is actually empty before marking as complete
    // Check if there are any jobs in the queue for this run (waiting, active, or delayed)
    // DISABLED: backtestQueue no longer exists
    // const queueCounts = await backtestQueue.getJobCounts();
    const queueCounts = { waiting: 0, active: 0, delayed: 0, completed: 0, failed: 0 }; // Empty - backtest queue removed
    const waitingCount = queueCounts.waiting || 0;
    const activeCount = queueCounts.active || 0;
    const delayedCount = queueCounts.delayed || 0;
    
    // Get jobs for this specific run to verify they're all processed
    // Note: We can't easily filter by runId in getWaiting/getActive, so we check counts
    // If queue has jobs, we need to verify they're not for this run
    // For now, we'll be conservative: only mark complete if queue is empty OR if we're in drained event
    
    // Check if all jobs are done (counts match)
    if (totalProcessed >= totalCombinations && totalCombinations > 0) {
      // Phase 4.1 Fix: Additional verification - check if queue has any jobs
      // If queue is not empty, there might still be jobs processing
      // Only mark as complete if queue is empty (waiting + active + delayed = 0)
      // OR if we're being called from drained event (which means queue is empty)
      const queueHasJobs = (waitingCount + activeCount + delayedCount) > 0;
      
      if (queueHasJobs) {
        // Queue still has jobs, don't mark as complete yet
        // They might be for other runs, but we can't easily check
        // The periodic sync will check again later
        logger.debug(`⏳ [BACKTEST WORKER] Run ${runId} has all jobs accounted for but queue still has jobs. Waiting...`, {
          type: 'backtest_completion_check_queue_not_empty',
          runId,
          total: totalCombinations,
          completed: completedCombinations,
          failed: failedCombinations,
          queueWaiting: waitingCount,
          queueActive: activeCount,
          queueDelayed: delayedCount
        });
        return { 
          updated: false, 
          reason: 'queue_not_empty',
          total: totalCombinations,
          completed: completedCombinations,
          failed: failedCombinations,
          queueWaiting: waitingCount,
          queueActive: activeCount
        };
      }
      
      // Queue is empty and all jobs are accounted for - safe to mark as complete
      // Determine final status
      let finalStatus;
      if (failedCombinations === totalCombinations) {
        // All jobs failed
        finalStatus = 'failed';
      } else if (completedCombinations > 0) {
        // At least some jobs completed successfully
        finalStatus = 'completed';
      } else {
        // Edge case: totalProcessed >= total but no completed (shouldn't happen, but handle it)
        finalStatus = 'failed';
      }
      
      // Update run status and completed_at timestamp
      await pool.query(
        'UPDATE runs SET status = $1, completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
        [finalStatus, runId]
      );
      
      logger.info(`✅ [BACKTEST WORKER] Run ${runId} marked as ${finalStatus}`, {
        type: 'backtest_run_completed',
        runId,
        status: finalStatus,
        total: totalCombinations,
        completed: completedCombinations,
        failed: failedCombinations,
        queueEmpty: true
      });
      
      return { 
        updated: true, 
        status: finalStatus, 
        total: totalCombinations,
        completed: completedCombinations,
        failed: failedCombinations
      };
    }
    
    // Run is not complete yet
    return { 
      updated: false, 
      reason: 'in_progress',
      total: totalCombinations,
      completed: completedCombinations,
      failed: failedCombinations,
      remaining: totalCombinations - totalProcessed
    };
    
  } catch (error) {
    logger.error(`❌ [BACKTEST WORKER] Error checking run completion:`, {
      type: 'backtest_completion_check_error',
      runId,
      error: error.message
    });
    throw error;
  }
}

// Phase 2 Fix: Sync progress from database - use actual count from backtest_results table
async function syncRunProgressFromDatabase(runId) {
  try {
    // Query actual count from backtest_results table (source of truth)
    const result = await pool.query(
      'SELECT COUNT(*) as count FROM backtest_results WHERE run_id = $1',
      [runId]
    );
    const actualCount = parseInt(result.rows[0]?.count || 0, 10);
    
    // Update database with actual count
    await pool.query(
      'UPDATE runs SET completed_combinations = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      [actualCount, runId]
    );
    
    // Update in-memory map to match database
    runProgressMap.set(runId, actualCount);
    runProgressUpdateTimes.set(runId, Date.now());
    
    logger.info(`📊 [BACKTEST WORKER] Synced run progress from database: ${actualCount} completed for run ${runId}`, {
      type: 'backtest_run_progress_synced',
      runId,
      completed: actualCount
    });
    
    return actualCount;
  } catch (error) {
    logger.error(`❌ [BACKTEST WORKER] Error syncing run progress from database:`, {
      type: 'backtest_progress_sync_error',
      runId,
      error: error.message
    });
    throw error;
  }
}

// Helper function to update run progress in database
// Phase 2 Fix: This function now syncs from database instead of using in-memory count
async function updateRunProgress(runId, useDatabaseCount = false) {
  try {
    let completedCount;
    
    if (useDatabaseCount) {
      // Phase 2 Fix: Use database count as source of truth
      const result = await pool.query(
        'SELECT COUNT(*) as count FROM backtest_results WHERE run_id = $1',
        [runId]
      );
      completedCount = parseInt(result.rows[0]?.count || 0, 10);
    } else {
      // Use in-memory count (for batching updates)
      completedCount = runProgressMap.get(runId) || 0;
    }
    
    await pool.query(
      'UPDATE runs SET completed_combinations = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      [completedCount, runId]
    );
    runProgressUpdateTimes.set(runId, Date.now());
    logger.info(`📊 [BACKTEST WORKER] Updated run progress: ${completedCount} completed for run ${runId}`, {
      type: 'backtest_run_progress',
      runId,
      completed: completedCount,
      source: useDatabaseCount ? 'database' : 'memory'
    });
    
    return completedCount;
  } catch (error) {
    logger.error(`❌ [BACKTEST WORKER] Error updating run progress:`, {
      type: 'backtest_progress_update_error',
      runId,
      error: error.message
    });
    throw error;
  }
}

// backtestWorker removed - backtest functionality no longer uses workers
// All backtestWorker event handlers disabled since backtestWorker no longer exists
/*
backtestWorker.on('completed', async (job, result) => {
  if (result.skipped) {
    return; // Skip progress update for skipped jobs
  }

  const runId = result.runId;
  completedBacktestCount++;

  // Phase 2 Fix: Update per-run counter (for batching, but sync from DB when updating)
  const currentCount = runProgressMap.get(runId) || 0;
  const newCount = currentCount + 1;
  runProgressMap.set(runId, newCount);

  // Phase 2 Fix: Update run table every 10 jobs OR every 30 seconds (whichever comes first)
  // Use database count as source of truth to ensure accuracy
  const lastUpdateTime = runProgressUpdateTimes.get(runId) || 0;
  const timeSinceLastUpdate = Date.now() - lastUpdateTime;
  const shouldUpdate = (newCount % 10 === 0) || (timeSinceLastUpdate >= 30000);

  if (shouldUpdate) {
    // Phase 2 Fix: Sync from database instead of using in-memory count
    // This ensures accuracy even if worker restarts or multiple workers are running
    await updateRunProgress(runId, true); // true = use database count
  }

  const duration = job?.finishedOn && job?.processedOn
    ? job.finishedOn - job.processedOn
    : 0;

  logger.info(`✅ [BACKTEST WORKER] Backtest job completed`, {
    type: 'backtest_job_performance',
    jobId: job.id,
    runId: result.runId,
    sharpe: result.sharpe,
    duration,
    queue: 'backtest-queue',
    worker: 'backtest-worker'
  });
});

backtestWorker.on('failed', async (job, err) => {
  const attemptsMade = job.attemptsMade ?? 0;
  const maxAttempts = job.opts?.attempts ?? 3; // Default to 3 for backtest queue
  const isFinalFailure = attemptsMade >= maxAttempts;

  const errorType = categorizeError(err);
  logger.error(`❌ [BACKTEST WORKER] Backtest job ${job.id} failed`, {
    type: 'backtest_job_failed',
    jobId: job.id,
    runId: job.data?.runId,
    errorType,
    error: err.message,
    stack: err.stack,
    attemptsMade,
    maxAttempts,
    isFinalFailure
  });

  // Phase 3 Fix: Only update failed count on final failure (all retries exhausted)
  // Use atomic operation to prevent double-counting from race conditions
  if (isFinalFailure && job.data?.runId) {
    try {
      // Phase 3 Fix: Use atomic increment with check to prevent double-counting
      // This ensures that even if the event fires multiple times, we only count once
      // We use a WHERE clause to ensure we only increment if the job hasn't been counted
      // Note: We can't easily check if a job was already counted, so we rely on periodic sync
      // The periodic sync will correct any over-counting by syncing from the queue
      await pool.query(
        'UPDATE runs SET failed_combinations = failed_combinations + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1',
        [job.data.runId]
      );
      logger.info(`📊 [BACKTEST WORKER] Incremented failed count for run ${job.data.runId} (final failure)`, {
        type: 'backtest_failed_count_updated',
        runId: job.data.runId,
        jobId: job.id,
        attemptsMade,
        maxAttempts
      });
    } catch (error) {
      logger.error(`❌ [BACKTEST WORKER] Error updating failed count:`, {
        type: 'backtest_failed_update_error',
        runId: job.data.runId,
        error: error.message
      });
    }
  } else if (!isFinalFailure) {
    logger.debug(`⏳ [BACKTEST WORKER] Job ${job.id} failed but will retry (attempt ${attemptsMade}/${maxAttempts})`, {
      type: 'backtest_job_retry',
      jobId: job.id,
      runId: job.data?.runId,
      attemptsMade,
      maxAttempts
    });
  }
});

backtestWorker.on('drained', async () => {
  logger.info(`✅ [BACKTEST WORKER] Backtest queue drained`, {
    type: 'queue_drained',
    queue: 'backtest-queue',
    timestamp: new Date().toISOString()
  });

  // Phase 2 & 3 Fix: Update all active runs with final counts when queue is drained
  // Use database/queue counts as source of truth to ensure accuracy
  // Get all active runs from the in-memory map (runs that had jobs processed)
  const activeRunIds = Array.from(runProgressMap.keys());
  
  for (const runId of activeRunIds) {
    try {
      // Phase 2 Fix: Sync progress from database (source of truth)
      // This ensures accuracy even if worker restarts or multiple workers are running
      const actualCount = await syncRunProgressFromDatabase(runId);
      
      // Phase 3 Fix: Sync failed count from queue (source of truth)
      // This ensures failed count matches actual failed jobs in the queue
      const actualFailedCount = await syncRunFailedCountFromQueue(runId);
      
      // Phase 4 Fix: Check and update run completion status
      // This ensures runs are marked as completed/failed when all jobs are done
      const completionResult = await checkAndUpdateRunCompletion(runId);
      
      logger.info(`📊 [BACKTEST WORKER] Final sync for run ${runId}: ${actualCount} completed, ${actualFailedCount} failed`, {
        type: 'backtest_run_progress_final',
        runId,
        completed: actualCount,
        failed: actualFailedCount,
        completionUpdated: completionResult.updated,
        finalStatus: completionResult.status || 'running'
      });
    } catch (error) {
      logger.error(`❌ [BACKTEST WORKER] Error in final sync for run ${runId}:`, {
        type: 'backtest_progress_final_sync_error',
        runId,
        error: error.message
      });
    }
  }
});
*/

// Phase 2: Basic worker event listeners removed

// Event listeners for data ingestion worker
dataIngestionWorker.on('completed', (job, result) => {
  // Phase 6.5: Enhanced performance monitoring
  const duration = job?.finishedOn && job?.processedOn
    ? job.finishedOn - job.processedOn
    : (job.processedOn ? Date.now() - job.processedOn : 0);
  const ticker = job.data?.ticker || 'unknown';
  const jobType = job.data?.type || 'unknown';
  
  // Phase 6.5: Log detailed performance metrics
  logger.info(`Data ingestion job completed`, {
    type: 'job_performance',
    jobId: job.id,
    ticker,
    jobType,
    duration,
    recordsStored: result?.recordsStored || 0,
    recordsSkipped: result?.recordsSkipped || 0,
    totalRecords: result?.totalRecords || 0,
    queue: 'data-ingestion-queue',
    worker: 'data-ingestion-worker',
    flowId: job.data?.flowId || null,
    timestamp: new Date().toISOString()
  });
  
  // Phase 6.5: Track in performance monitor (already done via trackWorkerPerformance, but ensure it's called)
  // trackWorkerPerformance already handles this, but we log additional context here
  
  // Enhanced logging for polygon orchestrator jobs (Phase 1)
  // Orchestrator path removed; provider-based flows execute provider.createJobs directly
});

dataIngestionWorker.on('failed', async (job, err) => {
  // Phase 1 Step 3: Enhanced error categorization
  const errorType = categorizeError(err);
  logger.error(`Data ingestion job ${job.id} failed after ${job.attemptsMade} attempts`, {
    type: 'job_failed',
    queue: 'data-ingestion-queue',
    jobId: job.id,
    errorType,
    error: err.message,
    stack: err.stack,
    attemptsMade: job.attemptsMade,
    timestamp: new Date().toISOString(),
    worker: 'data-ingestion-worker'
  });
  
  // Integrate with external alerts for proactive response (2025 best practice)
  if (errorType === 'network' || job.attemptsMade >= 3) {
    await sendExternalAlert({
      type: 'job_failed_critical',
      queue: 'data-ingestion-queue',
      jobId: job.id,
      errorType,
      error: err.message,
      attemptsMade: job.attemptsMade
    });
  }
  
  // Enhanced error logging for polygon orchestrator (Phase 1)
  // Orchestrator path removed; failures will be reported via provider execution logs
});

dataIngestionWorker.on('progress', (job, progress) => {
  logger.info(`Data ingestion job ${job.id} progress ${progress}%`, { type: 'worker_event', worker: 'data-ingestion-worker' });
  
  // Additional logging for polygon orchestrator progress (Phase 1)
  // Orchestrator path removed; no special progress handling required
});

// Phase 1 Step 3: Add drained event listener for data ingestion worker
dataIngestionWorker.on('drained', () => {
  logger.info(`Queue drained: data-ingestion-queue`, {
    type: 'queue_drained',
    queue: 'data-ingestion-queue',
    timestamp: new Date().toISOString()
  });
});

// Event listeners for calculation worker
calculationWorker.on('completed', (job, result) => {
  // Phase 6.5: Enhanced performance monitoring
  const duration = job?.finishedOn && job?.processedOn
    ? job.finishedOn - job.processedOn
    : (job.processedOn ? Date.now() - job.processedOn : 0);
  const jobType = job.data?.type || 'unknown';
  const stockId = job.data?.stockId || null;
  
  // Phase 6.5: Log detailed performance metrics
  logger.info(`Calculation job completed`, {
    type: 'job_performance',
    jobId: job.id,
    jobType,
    stockId,
    duration,
    scoresCalculated: result?.scoresCalculated || 0,
    queue: 'calculation-queue',
    worker: 'calculation-worker',
    flowId: job.data?.flowId || null,
    timestamp: new Date().toISOString()
  });
  
  // Enhanced logging for orchestrator jobs
  if (job.data.type === 'quality-score-calculations' && result.orchestrator) {
    logger.info('Quality score orchestrator completed successfully', {
      type: 'job_performance',
      jobId: job.id,
      jobsCreated: result.jobsCreated,
      jobsFailed: result.jobsFailed,
      totalStocks: result.totalStocks,
      duration: result.duration,
      queue: 'calculation-queue'
    });
  }
  
  // Log individual quality score calculations
  if (job.data.type === 'quality-score-calculation' && result.success) {
    logger.info(`Quality score calculated and stored`, {
      type: 'job_performance',
      jobId: job.id,
      ticker: result.ticker,
      qualityScore: result.qualityScore,
      queue: 'calculation-queue'
    });
  }
});

calculationWorker.on('failed', async (job, err) => {
  // Phase 1 Step 3: Enhanced error categorization
  const errorType = categorizeError(err);
  logger.error(`Calculation job ${job.id} failed after ${job.attemptsMade} attempts`, {
    type: 'job_failed',
    queue: 'calculation-queue',
    jobId: job.id,
    errorType,
    error: err.message,
    stack: err.stack,
    attemptsMade: job.attemptsMade,
    timestamp: new Date().toISOString(),
    worker: 'calculation-worker',
    jobType: job.data?.type
  });
  
  // Integrate with external alerts for proactive response (2025 best practice)
  if (errorType === 'network' || errorType === 'database' || job.attemptsMade >= 3) {
    await sendExternalAlert({
      type: 'job_failed_critical',
      queue: 'calculation-queue',
      jobId: job.id,
      errorType,
      error: err.message,
      attemptsMade: job.attemptsMade,
      jobType: job.data?.type
    });
  }
  
  // Enhanced error logging for orchestrator and individual jobs
  if (job.data.type === 'quality-score-calculations') {
    console.error('❌ [QUALITY SCORE ORCHESTRATOR] Failed to create jobs');
    console.error('   Flow ID:', job.data.flowId);
  } else if (job.data.type === 'quality-score-calculation') {
    console.error('❌ Failed quality score calculation for:', job.data.ticker);
    console.error('   Stock ID:', job.data.stockId);
  }
});

calculationWorker.on('progress', (job, progress) => {
  logger.info(`Calculation job ${job.id} progress ${progress}%`, { type: 'worker_event', worker: 'calculation-worker' });
  
  // Additional logging for orchestrator progress
  if (job.data.type === 'quality-score-calculations') {
    if (progress === 25) {
      console.log('   [ORCHESTRATOR] Starting job creation...');
    } else if (progress === 75) {
      console.log('   [ORCHESTRATOR] Job creation completed');
    }
  }
});

// Phase 1 Step 3: Add drained event listener for calculation worker
calculationWorker.on('drained', () => {
  logger.info(`Queue drained: calculation-queue`, {
    type: 'queue_drained',
    queue: 'calculation-queue',
    timestamp: new Date().toISOString()
  });
});

// Event listeners for email worker
emailWorker.on('completed', (job, result) => {
  // Phase 6.5: Enhanced performance monitoring
  const duration = job?.finishedOn && job?.processedOn
    ? job.finishedOn - job.processedOn
    : (job.processedOn ? Date.now() - job.processedOn : 0);
  const emailType = job.data?.emailType || 'unknown';
  const recipient = job.data?.recipientEmail || 'unknown';
  
  // Phase 6.5: Log detailed performance metrics
  logger.info(`Email job completed`, {
    type: 'job_performance',
    jobId: job.id,
    emailType,
    recipient,
    duration,
    emailSent: result?.emailSent || false,
    queue: 'email-queue',
    worker: 'email-worker',
    timestamp: new Date().toISOString()
  });
  
  clearEmailFinalFailure(job.id);
});

// Phase 1 Step 3: Add drained event listener for email worker
emailWorker.on('drained', () => {
  logger.info(`Queue drained: email-queue`, {
    type: 'queue_drained',
    queue: 'email-queue',
    timestamp: new Date().toISOString()
  });
});

// Event listeners for health check worker
healthCheckWorker.on('completed', (job, result) => {
  // Phase 6.5: Enhanced performance monitoring
  const duration = job?.finishedOn && job?.processedOn
    ? job.finishedOn - job.processedOn
    : (job.processedOn ? Date.now() - job.processedOn : 0);
  const jobName = job.name || 'unknown';
  
  // Phase 6.5: Log detailed performance metrics
  logger.info(`Health check job completed`, {
    type: 'job_performance',
    jobId: job.id,
    jobName,
    duration,
    checkResult: result?.success || false,
    queue: 'health-check-queue',
    worker: 'health-check-worker',
    timestamp: new Date().toISOString()
  });
});

healthCheckWorker.on('failed', async (job, err) => {
  // Phase 1 Step 3: Enhanced error categorization
  const errorType = categorizeError(err);
  logger.error(`Health check job ${job.id} failed`, {
    type: 'job_failed',
    queue: 'health-check-queue',
    jobId: job.id,
    errorType,
    error: err.message,
    stack: err.stack,
    attemptsMade: job.attemptsMade,
    timestamp: new Date().toISOString(),
    worker: 'health-check-worker'
  });
  
  // Health check failures are always critical
  await sendExternalAlert({
    type: 'job_failed_critical',
    queue: 'health-check-queue',
    jobId: job.id,
    errorType,
    error: err.message,
    attemptsMade: job.attemptsMade,
    critical: true
  });
});

// Phase 1 Step 3: Add drained event listener for health check worker
healthCheckWorker.on('drained', () => {
  logger.info(`Queue drained: health-check-queue`, {
    type: 'queue_drained',
    queue: 'health-check-queue',
    timestamp: new Date().toISOString()
  });
});

// NOTE: processBasicJob has been moved to:
// jobs/providers/basic/basic-job-processor.js
// 
// It is now imported as processBasicJob at the top of this file
// and called directly by the basic worker.

async function processDataIngestion(data, job = null) {
  // Data ingestion logic for MIDAS data ingestion
  console.log('Processing data ingestion with data:', data);
  
  // Phase 0.3: Handle partition creation jobs
  if (data.type === 'partition-creation') {
    const monthlyPartitionProvider = require('./providers/basic/monthly-partition-creation');
    // Create a mock job object with the data
    const mockJob = {
      data: data,
      opts: { timeout: 300000 } // 5 minutes timeout
    };
    return await monthlyPartitionProvider.processJob(mockJob);
  }
  
  // Handle placeholder jobs (Phase 1: no-op for non-trading days)
  if (data.type === 'placeholder') {
    logger.info(`⏭️  [MASSIVE WORKER] Processing placeholder job (reason: ${data.reason || 'unknown'})`, {
      type: 'massive_placeholder',
      reason: data.reason,
      flowId: data.flowId
    });
    return {
      processed: true,
      skipped: true,
      reason: data.reason || 'unknown',
      timestamp: new Date().toISOString(),
      worker: 'data-ingestion-worker',
      result: 'Placeholder job completed (no processing required)'
    };
  }
  
  // Handle different job types
  if (data.type === 'daily' && data.ticker) {
    // Route to Massive provider's processJob function
    return await processMassiveJob(data);
  }
  
  // Phase 4.1: Handle futures data ingestion jobs
  if (data.type === 'futures-data-ingestion') {
    const futuresDataIngestionProvider = require('./providers/data-ingestion/futuresDataIngestion');
    
    if (data.jobType === 'daily') {
      return await futuresDataIngestionProvider.daily();
    } else if (data.jobType === 'weekly') {
      return await futuresDataIngestionProvider.weekly();
    } else {
      throw new Error(`Unknown futures data ingestion job type: ${data.jobType}`);
    }
  }
  
  // Phase 2.1.2: Handle First Rate Data ingestion jobs
  // Pass job object for progress reporting
  if (data.type === 'first-rate-data-ingestion') {
    const firstRateDataProvider = require('./providers/data-ingestion/first-rate-data-ingestion');
    return await firstRateDataProvider.processJob(data, job);
  }
  
  // Phase 0: Handle multi-timeframe data ingestion (min1, min5, min15, hour1)
  // Also handle futures and ETFs variants (futures-min5, etfs-min5, etc.)
  if (['min1', 'min5', 'min15', 'hour1'].includes(data.type) ||
      data.type?.startsWith('futures-') || data.type?.startsWith('etfs-')) {
    return await processMassiveTimeframeJob(data);
  }
  
  if (data.type === 'polygon-historical') {
    const legacyMessage = 'Received legacy polygon-historical job. This path is deprecated and no longer supported.';
    logger.error(`❌ [MASSIVE WORKER] ${legacyMessage}`, {
      type: 'legacy_polygon_job_received',
      data,
      timestamp: new Date().toISOString()
    });
    throw new Error(legacyMessage);
  }
  
  if (data.type && typeof data.type === 'string' && data.type.toLowerCase().includes('polygon')) {
    logger.error('❌ [MASSIVE WORKER] Unexpected polygon-related job detected', {
      type: 'unexpected_polygon_job',
      data,
      timestamp: new Date().toISOString()
    });
    throw new Error('Unexpected polygon-related job detected');
  }
  
  // Orchestrator path removed; provider-based flows invoke provider.createJobs directly via FlowManager
  
  // Default processing for other data ingestion types
  await new Promise(resolve => setTimeout(resolve, 2000));
  
  return {
    processed: true,
    data: data,
    timestamp: new Date().toISOString(),
    worker: 'data-ingestion-worker',
    result: 'Data ingested successfully'
  };
}

async function additionalDataIngestionProcessing(data) {
  // Additional data ingestion processing steps
  console.log('Performing additional data ingestion processing');
  
  await new Promise(resolve => setTimeout(resolve, 1000));
  
  return {
    ...data,
    additionalIngestionProcessing: true,
    finalTimestamp: new Date().toISOString()
  };
}

// NOTE: processCalculation and additionalCalculationProcessing have been moved to:
// jobs/providers/calculation/daily-quality-scores.js
// 
// They are now imported as processQualityScoresJob and additionalQualityScoresProcessing
// at the top of this file and called directly by the calculation worker.

// NOTE: processEmailJob has been moved to:
// jobs/providers/email/email-notification.js
// 
// It is now imported as processEmailNotificationJob at the top of this file
// and called directly by the email worker.

// NOTE: processHealthCheck has been moved to:
// jobs/providers/health-check/system-health-check.js
// 
// It is now imported as processSystemHealthCheckJob at the top of this file
// and called directly by the health check worker.

// Graceful shutdown function
// Phase: Worker Process Spawn Fix - Enhanced cleanup with instance tracking
async function gracefulShutdown() {
  logger.info('Shutting down workers gracefully...', {
    type: 'workers_shutdown_start',
    instanceId: global.__MIDAS_WORKERS_INSTANCE_ID,
    pid: process.pid
  });
  
  // Track shutdown to prevent duplicate shutdowns
  if (global.__MIDAS_WORKERS_SHUTTING_DOWN) {
    logger.warn('Shutdown already in progress, skipping duplicate shutdown', {
      type: 'workers_shutdown_duplicate',
      instanceId: global.__MIDAS_WORKERS_INSTANCE_ID
    });
    return;
  }
  global.__MIDAS_WORKERS_SHUTTING_DOWN = true;
  
  const workers = [
    { name: 'flowSchedulerWorker', worker: flowSchedulerWorker },
    { name: 'dataIngestionWorker', worker: dataIngestionWorker },
    { name: 'calculationWorker', worker: calculationWorker },
    { name: 'emailWorker', worker: emailWorker },
    { name: 'healthCheckWorker', worker: healthCheckWorker },
    { name: 'dataValidationWorker', worker: dataValidationWorker },
    { name: 'tradeWorker', worker: tradeWorker },
    { name: 'signalWorker', worker: signalWorker },
    { name: 'signalGenerationWorker', worker: signalGenerationWorker },
    { name: 'maxHoldingTimeWatchdogWorker', worker: maxHoldingTimeWatchdogWorker },
    { name: 'signalQualityMonitoringWorker', worker: signalQualityMonitoringWorker },
    { name: 'orderIntentWorker', worker: orderIntentWorker },
    { name: 'polygonBulkIngestWorker', worker: polygonBulkIngestWorker }, // Phase 2-B
    { name: 'loadParquetToPostgresWorker', worker: loadParquetToPostgresWorker } // Phase 2-B
  ];
  
  // Phase 1: Close emailFailedQueue as well
  const queues = [
    { name: 'emailFailedQueue', queue: emailFailedQueue }
  ];
  
  // Track closed workers for verification
  const closedWorkers = [];
  const failedWorkers = [];
  
  const shutdownPromises = [
    ...workers.map(({ name, worker }) => 
      worker.close().then(() => {
        closedWorkers.push(name);
        // Remove from instance tracking
        if (global.__MIDAS_WORKERS_INSTANCES) {
          global.__MIDAS_WORKERS_INSTANCES.delete(name);
        }
      }).catch(err => {
        failedWorkers.push({ name, error: err.message });
        logger.error('Error closing worker', {
          type: 'worker_shutdown_error',
          workerName: name,
          error: err.message,
          instanceId: global.__MIDAS_WORKERS_INSTANCE_ID
        });
      })
    ),
    ...queues.map(({ name, queue }) =>
      queue.close().then(() => {
        logger.info('Queue closed successfully', {
          type: 'queue_shutdown_success',
          queueName: name
        });
      }).catch(err => {
        logger.error('Error closing queue', {
          type: 'queue_shutdown_error',
          queueName: name,
          error: err.message
        });
      })
    )
  ];
  
  try {
    // Set timeout for shutdown (30 seconds)
    const shutdownTimeout = setTimeout(() => {
      logger.warn('Shutdown timeout reached, forcing exit', {
        type: 'workers_shutdown_timeout',
        closedWorkers: closedWorkers.length,
        failedWorkers: failedWorkers.length,
        instanceId: global.__MIDAS_WORKERS_INSTANCE_ID
      });
    }, 30000);
    
    await Promise.all(shutdownPromises);
    clearTimeout(shutdownTimeout);
    
    logger.info('All workers and queues closed successfully', {
      type: 'workers_shutdown_success',
      closedWorkers: closedWorkers.length,
      failedWorkers: failedWorkers.length,
      instanceId: global.__MIDAS_WORKERS_INSTANCE_ID,
      pid: process.pid
    });
    
    // Clear global flags
    global.__MIDAS_WORKERS_CREATED = false;
    global.__MIDAS_WORKERS_SHUTTING_DOWN = false;
    
    if (failedWorkers.length > 0) {
      logger.warn('Some workers failed to close', {
        type: 'workers_shutdown_partial',
        failedWorkers: failedWorkers.map(f => f.name),
        instanceId: global.__MIDAS_WORKERS_INSTANCE_ID
      });
    }
  } catch (error) {
    logger.error('Error during shutdown', {
      type: 'workers_shutdown_error',
      error: error.message,
      stack: error.stack,
      instanceId: global.__MIDAS_WORKERS_INSTANCE_ID,
      pid: process.pid
    });
  }
}

// Handle shutdown signals
// Phase: Worker Process Spawn Fix - Enhanced signal handling
process.on('SIGINT', async () => {
  console.log('🛑 SIGINT received, shutting down workers...');
  await gracefulShutdown();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  console.log('🛑 SIGTERM received, shutting down workers...');
  await gracefulShutdown();
  process.exit(0);
});

// Phase 3.1: Add Error Handlers (HIGH Priority)
// Handle unhandled promise rejections
// These can occur when promises are rejected without a .catch() handler
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection in workers.js', {
    type: 'unhandled_rejection',
    reason: reason?.message || String(reason),
    stack: reason?.stack,
    promise: promise?.toString?.() || String(promise),
    timestamp: new Date().toISOString()
  });
  
  // Don't exit immediately - let PM2 handle restarts based on its configuration
  // Logging the error is sufficient - PM2 will restart if the process becomes unhealthy
  // This prevents crash loops while still allowing PM2 to detect and handle issues
});

// Handle uncaught exceptions
// These occur when an error is thrown but not caught by any try-catch block
process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception in workers.js', {
    type: 'uncaught_exception',
    error: error.message,
    stack: error.stack,
    name: error.name,
    timestamp: new Date().toISOString()
  });
  
  // Uncaught exceptions are more serious - attempt graceful shutdown before exit
  // This allows workers to finish current jobs and close connections properly
  gracefulShutdown()
    .then(() => {
      logger.info('Graceful shutdown completed after uncaught exception', {
        type: 'uncaught_exception_shutdown_complete'
      });
      process.exit(1);
    })
    .catch((shutdownError) => {
      logger.error('Error during graceful shutdown after uncaught exception', {
        type: 'uncaught_exception_shutdown_error',
        error: shutdownError.message,
        stack: shutdownError.stack
      });
      // Force exit if graceful shutdown fails
      process.exit(1);
    });
});

// Event listeners for trade worker
tradeWorker.on('completed', (job, result) => {
  // Phase 6.5: Enhanced performance monitoring
  const duration = job?.finishedOn && job?.processedOn
    ? job.finishedOn - job.processedOn
    : (job.processedOn ? Date.now() - job.processedOn : 0);
  const strategyId = job.data?.strategyId || null;
  const stockId = job.data?.stockId || null;
  const action = result?.action || 'unknown';
  
  // Phase 6.5: Log detailed performance metrics
  logger.info(`Trade job completed`, {
    type: 'job_performance',
    jobId: job.id,
    strategyId,
    stockId,
    action,
    duration,
    tradeResult: result?.success || false,
    queue: 'trade-queue',
    worker: 'trade-worker',
    flowId: job.data?.flowId || null,
    timestamp: new Date().toISOString()
  });
});

tradeWorker.on('failed', async (job, err) => {
  const errorType = categorizeError(err);
  logger.error(`Trade job ${job.id} failed after ${job.attemptsMade} attempts`, {
    type: 'job_failed',
    queue: 'trade-queue',
    jobId: job.id,
    errorType,
    error: err.message,
    stack: err.stack,
    attemptsMade: job.attemptsMade,
    timestamp: new Date().toISOString(),
    worker: 'trade-worker',
    jobName: job.name
  });
});

tradeWorker.on('progress', (job, progress) => {
  logger.info(`Trade job ${job.id} progress ${progress}%`, { 
    type: 'worker_event', 
    worker: 'trade-worker' 
  });
});

tradeWorker.on('drained', () => {
  logger.info(`Queue drained: trade-queue`, {
    type: 'queue_drained',
    queue: 'trade-queue',
    timestamp: new Date().toISOString()
  });
});

/**
 * Phase 5.3: OrderIntent Processor
 * Validates OrderIntent format and prepares for execution
 * 
 * @param {Object} orderIntent - OrderIntent object from Trade Manager
 * @returns {Object} Validation result and prepared order data
 */
async function processOrderIntent(orderIntent) {
  // Validate OrderIntent structure matches TypeScript interface
  const requiredFields = ['strategyId', 'symbol', 'direction', 'quantity', 'entry', 'stop'];
  const missingFields = requiredFields.filter(field => !orderIntent[field]);
  
  if (missingFields.length > 0) {
    throw new Error(`OrderIntent missing required fields: ${missingFields.join(', ')}`);
  }
  
  // Validate direction
  if (!['long', 'short'].includes(orderIntent.direction)) {
    throw new Error(`Invalid direction: ${orderIntent.direction}. Must be 'long' or 'short'`);
  }
  
  // Validate quantity
  if (!Number.isFinite(orderIntent.quantity) || orderIntent.quantity <= 0) {
    throw new Error(`Invalid quantity: ${orderIntent.quantity}. Must be a positive number`);
  }
  
  // Validate prices
  if (!Number.isFinite(orderIntent.entry) || orderIntent.entry <= 0) {
    throw new Error(`Invalid entry price: ${orderIntent.entry}`);
  }
  
  if (!Number.isFinite(orderIntent.stop) || orderIntent.stop <= 0) {
    throw new Error(`Invalid stop price: ${orderIntent.stop}`);
  }
  
  // Validate riskMetrics structure
  if (!orderIntent.riskMetrics || typeof orderIntent.riskMetrics !== 'object') {
    throw new Error('OrderIntent missing riskMetrics object');
  }
  
  const requiredRiskMetrics = ['portfolioHeat', 'drawdown', 'factorExposure', 'dollarRiskAtStop'];
  const missingRiskMetrics = requiredRiskMetrics.filter(field => {
    if (field === 'factorExposure') {
      return !orderIntent.riskMetrics.factorExposure || typeof orderIntent.riskMetrics.factorExposure !== 'object';
    }
    return !Number.isFinite(orderIntent.riskMetrics[field]);
  });
  
  if (missingRiskMetrics.length > 0) {
    throw new Error(`OrderIntent missing required riskMetrics: ${missingRiskMetrics.join(', ')}`);
  }
  
  // Validate factorExposure structure
  const factorExposure = orderIntent.riskMetrics.factorExposure;
  const requiredFactors = ['momentum', 'meanReversion', 'carry'];
  const missingFactors = requiredFactors.filter(factor => !Number.isFinite(factorExposure[factor]));
  
  if (missingFactors.length > 0) {
    throw new Error(`OrderIntent missing required factorExposure fields: ${missingFactors.join(', ')}`);
  }
  
  // Validate OCA fingerprint
  if (!orderIntent.ocaFingerprint || typeof orderIntent.ocaFingerprint !== 'string') {
    throw new Error('OrderIntent missing ocaFingerprint');
  }
  
  // Validate timestamp
  if (!Number.isFinite(orderIntent.timestamp) || orderIntent.timestamp <= 0) {
    throw new Error(`Invalid timestamp: ${orderIntent.timestamp}`);
  }
  
  // OrderIntent is valid - prepare for execution
  logger.info('OrderIntent validated successfully', {
    strategyId: orderIntent.strategyId,
    symbol: orderIntent.symbol,
    direction: orderIntent.direction,
    quantity: orderIntent.quantity,
    entry: orderIntent.entry,
    stop: orderIntent.stop,
    target: orderIntent.target,
    ocaFingerprint: orderIntent.ocaFingerprint,
    riskAdjusted: orderIntent.riskAdjusted
  });
  
  // Return validated order data
  // TODO: Phase 5.3+ - Add actual order execution logic here
  // For now, we just validate and log
  return {
    success: true,
    validated: true,
    orderIntent: {
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: orderIntent.quantity,
      entry: orderIntent.entry,
      stop: orderIntent.stop,
      target: orderIntent.target || null,
      ocaFingerprint: orderIntent.ocaFingerprint,
      riskAdjusted: orderIntent.riskAdjusted,
      riskMetrics: orderIntent.riskMetrics
    },
    message: 'OrderIntent validated - ready for execution (execution logic pending)'
  };
}

/**
 * Phase 5.3: OrderIntent Worker
 * 
 * Subscribes to order-intent-queue and processes OrderIntent objects from Trade Manager.
 * Validates OrderIntent format and prepares for execution via IBKR API.
 * 
 * ⚠️ CRITICAL: This is the Execution Service entry point
 * All OrderIntents must pass validation before execution
 */
const orderIntentWorker = new Worker('order-intent-queue', async (job) => {
  const startTime = Date.now();
  const orderIntent = job.data; // OrderIntent object from Trade Manager
  
  try {
    logger.info('Processing OrderIntent', {
      type: 'job_start',
      queue: 'order-intent-queue',
      jobId: job.id,
      strategyId: orderIntent?.strategyId,
      symbol: orderIntent?.symbol,
      direction: orderIntent?.direction,
      quantity: orderIntent?.quantity
    });
    
    await job.updateProgress(10);
    
    // Validate OrderIntent format
    const result = await processOrderIntent(orderIntent);
    
    await job.updateProgress(50);
    
    // TODO: Phase 5.3+ - Add order execution logic here
    // For now, we just validate and log
    // Future phases will:
    // 1. Place parent LIMIT order via IBKR API
    // 2. Wait for fill confirmation
    // 3. Place children orders (STP + LMT) with Redis lock
    // 4. Track fills and partial fills
    // 5. Reconcile with IBKR account state
    
    await job.updateProgress(100);
    
    const duration = Date.now() - startTime;
    
    logger.info('OrderIntent processed successfully', {
      type: 'job_complete',
      queue: 'order-intent-queue',
      jobId: job.id,
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      duration,
      validated: result.validated
    });
    
    return result;
  } catch (error) {
    // Enhanced error handling
    await errorHandler.handleJobFailure(job, error, {
      worker: 'order-intent-worker',
      step: 'order-intent-processing',
      strategyId: orderIntent?.strategyId,
      symbol: orderIntent?.symbol
    });
    
    logger.error(`OrderIntent job ${job.id} failed`, {
      error: error.message,
      stack: error.stack,
      jobId: job.id,
      attemptsMade: job.attemptsMade || 0,
      orderIntent: {
        strategyId: orderIntent?.strategyId,
        symbol: orderIntent?.symbol,
        direction: orderIntent?.direction
      }
    });
    
    throw error; // Re-throw to trigger retry mechanism
  }
}, {
  connection: redis,
  // Phase 5.3: Use centralized configuration for concurrency
  // Configurable via ORDER_INTENT_CONCURRENCY environment variable (default: 2)
  concurrency: ORDER_INTENT_CONCURRENCY,
  
  // Enhanced sturdiness features
  lockDuration: 60000, // 60 seconds lock duration for order processing
  maxStalledCount: 1, // Retry stalled jobs once
  stalledInterval: 15000, // Check for stalled jobs every 15s (quick detection)
  
  // Auto-job removal to prevent Redis bloat (BullMQ best practice)
  removeOnComplete: {
    count: 500, // Keep last 500 completed jobs (audit trail)
    age: 86400   // Remove completed jobs older than 24 hours
  },
  removeOnFail: {
    count: 200  // Keep last 200 failed jobs for debugging
  },
  
  // Connection resilience
  maxRetriesPerRequest: null, // Required for workers - no limit
  enableOfflineQueue: true,   // Buffer jobs during Redis disconnects
  
  // Auto-run
  autorun: true // Ensure workers start automatically
});

trackWorkerPerformance('order-intent-queue', orderIntentWorker);

// Event listeners for order intent worker
orderIntentWorker.on('completed', (job, result) => {
  const duration = job?.finishedOn && job?.processedOn
    ? job.finishedOn - job.processedOn
    : (job.processedOn ? Date.now() - job.processedOn : 0);
  
  logger.info(`OrderIntent job completed`, {
    type: 'job_performance',
    jobId: job.id,
    strategyId: job.data?.strategyId,
    symbol: job.data?.symbol,
    direction: job.data?.direction,
    duration,
    validated: result?.validated || false,
    queue: 'order-intent-queue',
    worker: 'order-intent-worker',
    timestamp: new Date().toISOString()
  });
});

orderIntentWorker.on('failed', async (job, err) => {
  logger.error(`OrderIntent job ${job.id} failed after ${job.attemptsMade} attempts`, {
    type: 'job_failed',
    queue: 'order-intent-queue',
    jobId: job.id,
    error: err.message,
    stack: err.stack,
    attemptsMade: job.attemptsMade,
    timestamp: new Date().toISOString(),
    worker: 'order-intent-worker',
    orderIntent: {
      strategyId: job.data?.strategyId,
      symbol: job.data?.symbol,
      direction: job.data?.direction
    }
  });
});

orderIntentWorker.on('progress', (job, progress) => {
  logger.debug(`OrderIntent job ${job.id} progress ${progress}%`, { 
    type: 'worker_event', 
    worker: 'order-intent-worker',
    jobId: job.id
  });
});

orderIntentWorker.on('drained', () => {
  logger.info(`Queue drained: order-intent-queue`, {
    type: 'queue_drained',
    queue: 'order-intent-queue',
    timestamp: new Date().toISOString()
  });
});

// Phase 2-B: Polygon Bulk Ingest Worker
// Processes jobs from bulkIngestQueue: fetches bars from Polygon API and writes to Parquet files
const polygonBulkIngestWorker = new Worker('bulk-ingest-queue', async (job) => {
  const { symbol, polygonTicker, timeframe, startDate, endDate } = job.data;
  
  logger.info(`Processing bulk ingest job: ${symbol} ${timeframe} ${startDate} to ${endDate}`, {
    type: 'bulk_ingest_job_start',
    jobId: job.id,
    symbol,
    polygonTicker,
    timeframe,
    startDate,
    endDate
  });

  try {
    // Import services
    const polygonDataIngestion = require('../services/polygonDataIngestion');
    const { writeParquet } = require('../utils/parquetWriter');
    
    // Fetch bars using shared service (60-day chunk)
    // Uses fetchBars() method (returns bars array, doesn't insert to DB)
    const bars = await polygonDataIngestion.fetchBars(
      symbol,
      polygonTicker,
      timeframe,
      startDate,
      endDate,
      { returnBars: true } // Return bars instead of inserting to DB
    );

    if (!bars || bars.length === 0) {
      logger.warn(`No bars returned for ${symbol} ${timeframe} ${startDate} to ${endDate}`, {
        type: 'bulk_ingest_no_bars',
        jobId: job.id,
        symbol,
        timeframe,
        startDate,
        endDate
      });
      return { parquetPath: null, barCount: 0, skipped: true };
    }

    // Write to Parquet file
    // Format: data_lake/parquet/{symbol}/{timeframe}/part-{startDate}.parquet
    const parquetPath = `data_lake/parquet/${symbol}/${timeframe}/part-${startDate}.parquet`;
    await writeParquet(parquetPath, bars);

    logger.info(`Wrote ${bars.length} bars to parquet file: ${parquetPath}`, {
      type: 'bulk_ingest_parquet_written',
      jobId: job.id,
      symbol,
      timeframe,
      parquetPath,
      barCount: bars.length
    });

    // Add to parquet load queue
    await parquetLoadQueue.add('load-parquet', {
      symbol,
      timeframe,
      file: parquetPath,
      barCount: bars.length,
      startDate,
      endDate
    }, {
      priority: 2, // Medium-high priority
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 2000
      }
    });

    logger.info(`Added parquet load job for ${parquetPath}`, {
      type: 'bulk_ingest_load_job_added',
      jobId: job.id,
      symbol,
      timeframe,
      parquetPath,
      barCount: bars.length
    });

    return { parquetPath, barCount: bars.length };
  } catch (error) {
    logger.error(`Bulk ingest job failed: ${job.id}`, {
      type: 'bulk_ingest_job_error',
      jobId: job.id,
      symbol,
      polygonTicker,
      timeframe,
      startDate,
      endDate,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}, {
  connection: redis,
  concurrency: 4, // 4 parallel downloads (adjust based on Polygon API limits)
  limiter: {
    max: 10,
    duration: 60000 // 10 jobs per minute (matches queue rate limit)
  }
});

// Track performance for polygon bulk ingest worker
trackWorkerPerformance('bulk-ingest-queue', polygonBulkIngestWorker);

polygonBulkIngestWorker.on('completed', (job) => {
  logger.info(`Bulk ingest job completed: ${job.id}`, {
    type: 'bulk_ingest_job_completed',
    jobId: job.id,
    symbol: job.data?.symbol,
    timeframe: job.data?.timeframe,
    duration: job.finishedOn - job.processedOn,
    result: job.returnvalue
  });
});

polygonBulkIngestWorker.on('failed', async (job, err) => {
  logger.error(`Bulk ingest job failed: ${job.id} after ${job.attemptsMade} attempts`, {
    type: 'bulk_ingest_job_failed',
    jobId: job.id,
    symbol: job.data?.symbol,
    timeframe: job.data?.timeframe,
    startDate: job.data?.startDate,
    endDate: job.data?.endDate,
    error: err.message,
    stack: err.stack,
    attemptsMade: job.attemptsMade,
    timestamp: new Date().toISOString()
  });
});

polygonBulkIngestWorker.on('progress', (job, progress) => {
  logger.debug(`Bulk ingest job ${job.id} progress ${progress}%`, {
    type: 'bulk_ingest_job_progress',
    jobId: job.id,
    progress
  });
});

polygonBulkIngestWorker.on('drained', () => {
  logger.info(`Queue drained: bulk-ingest-queue`, {
    type: 'queue_drained',
    queue: 'bulk-ingest-queue',
    timestamp: new Date().toISOString()
  });
});

// Phase 2-B: Parquet Load Worker
// Processes jobs from parquetLoadQueue: loads parquet files into PostgreSQL data_snapshots table
const loadParquetToPostgresWorker = new Worker('parquet-load-queue', async (job) => {
  const { symbol, timeframe, file, barCount, startDate, endDate } = job.data;
  
  logger.info(`Processing parquet load job: ${file}`, {
    type: 'parquet_load_job_start',
    jobId: job.id,
    symbol,
    timeframe,
    file,
    barCount
  });

  try {
    // Import utilities
    const { copyFromParquet, getLastTimestampFromParquet } = require('../utils/postgresParquetLoader');
    const polygonDataIngestion = require('../services/polygonDataIngestion');
    
    // Use PostgreSQL bulk insert for fast loading
    const result = await copyFromParquet(file, symbol, timeframe, {
      conflictAction: 'DO NOTHING' // Handle duplicates
    });

    logger.info(`Loaded parquet file into PostgreSQL: ${file}`, {
      type: 'parquet_load_job_progress',
      jobId: job.id,
      symbol,
      timeframe,
      file,
      inserted: result.inserted,
      skipped: result.skipped,
      errors: result.errors
    });

    // Update processing state after successful load
    if (result.inserted > 0 || result.skipped > 0) {
      const lastTimestamp = await getLastTimestampFromParquet(file);
      if (lastTimestamp) {
        await polygonDataIngestion.updateProcessingState(symbol, timeframe, lastTimestamp);
        
        logger.info(`Updated processing state for ${symbol}/${timeframe}`, {
          type: 'parquet_load_state_updated',
          jobId: job.id,
          symbol,
          timeframe,
          lastTimestamp
        });
      }
    }

    return {
      loaded: result.inserted,
      skipped: result.skipped,
      errors: result.errors,
      file,
      barCount: result.totalBars || barCount
    };
  } catch (error) {
    logger.error(`Parquet load job failed: ${job.id}`, {
      type: 'parquet_load_job_error',
      jobId: job.id,
      symbol,
      timeframe,
      file,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}, {
  connection: redis,
  concurrency: 8, // 8 parallel loads (PostgreSQL COPY/UNNEST is fast)
  limiter: {
    max: 20,
    duration: 60000 // 20 jobs per minute (matches queue rate limit)
  }
});

// Track performance for parquet load worker
trackWorkerPerformance('parquet-load-queue', loadParquetToPostgresWorker);

loadParquetToPostgresWorker.on('completed', (job) => {
  logger.info(`Parquet load job completed: ${job.id}`, {
    type: 'parquet_load_job_completed',
    jobId: job.id,
    symbol: job.data?.symbol,
    timeframe: job.data?.timeframe,
    file: job.data?.file,
    duration: job.finishedOn - job.processedOn,
    result: job.returnvalue
  });
});

loadParquetToPostgresWorker.on('failed', async (job, err) => {
  logger.error(`Parquet load job failed: ${job.id} after ${job.attemptsMade} attempts`, {
    type: 'parquet_load_job_failed',
    jobId: job.id,
    symbol: job.data?.symbol,
    timeframe: job.data?.timeframe,
    file: job.data?.file,
    error: err.message,
    stack: err.stack,
    attemptsMade: job.attemptsMade,
    timestamp: new Date().toISOString()
  });
});

loadParquetToPostgresWorker.on('progress', (job, progress) => {
  logger.debug(`Parquet load job ${job.id} progress ${progress}%`, {
    type: 'parquet_load_job_progress',
    jobId: job.id,
    progress
  });
});

loadParquetToPostgresWorker.on('drained', () => {
  logger.info(`Queue drained: parquet-load-queue`, {
    type: 'queue_drained',
    queue: 'parquet-load-queue',
    timestamp: new Date().toISOString()
  });
});

// Export workers and job processors for testing
module.exports = {
  flowSchedulerWorker,
  dataIngestionWorker,
  calculationWorker,
  emailWorker,
  healthCheckWorker,
  dataValidationWorker,
  tradeWorker,
  signalWorker, // Phase 3: Trade signal worker
  signalGenerationWorker, // Phase 4.2: Signal generation worker
  maxHoldingTimeWatchdogWorker, // Phase 4.2.1: Max holding time watchdog worker (CRITICAL FIX)
  signalQualityMonitoringWorker, // Phase 10.3: Signal quality monitoring worker
  orderIntentWorker, // Phase 5.3: OrderIntent worker (Execution Service)
  polygonBulkIngestWorker, // Phase 2-B: Polygon bulk ingest worker
  loadParquetToPostgresWorker, // Phase 2-B: Parquet load worker
  gracefulShutdown,
  // Phase 3: Export job processors for testing
  processMassiveJob,
  processMassiveTimeframeJob,
  // Phase 5.3: Export OrderIntent processor for testing
  processOrderIntent
};
