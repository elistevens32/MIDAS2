/**
 * Worker Configuration
 * Phase 6.2: Centralized configuration for worker concurrency and scaling settings
 * 
 * These settings control how many jobs each worker instance can process simultaneously.
 * Concurrency can be adjusted via environment variables without code changes.
 * 
 * **Total Concurrent Jobs = Worker Instances × Concurrency per Instance**
 * 
 * Example:
 * - 2 worker instances × 10 concurrency = 20 total concurrent jobs
 * - 3 worker instances × 10 concurrency = 30 total concurrent jobs
 */

require('dotenv').config();

/**
 * Data Ingestion Worker Configuration
 * Controls concurrency for data ingestion jobs (Massive API, Polygon API, etc.)
 * Default: 10 per instance
 * 
 * Higher concurrency = more parallel API calls, but also more memory/CPU usage
 * Recommended: 5-15 depending on API rate limits and server resources
 */
const DATA_INGESTION_CONCURRENCY = parseInt(process.env.DATA_INGESTION_CONCURRENCY || '10', 10);

/**
 * Flow Scheduler Worker Configuration
 * Controls concurrency for flow scheduler jobs (flow execution)
 * Default: 15 per instance
 * 
 * Higher concurrency = more parallel flow executions
 * Recommended: 10-20 depending on database connection pool size
 */
const FLOW_SCHEDULER_CONCURRENCY = parseInt(process.env.FLOW_SCHEDULER_CONCURRENCY || '15', 10);

/**
 * Calculation Worker Configuration
 * Controls concurrency for calculation jobs (quality scores, etc.)
 * Default: 5 per instance
 * 
 * Calculation jobs can be CPU-intensive, so lower concurrency is recommended
 * Recommended: 3-10 depending on CPU cores and job complexity
 */
const CALCULATION_CONCURRENCY = parseInt(process.env.CALCULATION_CONCURRENCY || '5', 10);

/**
 * Email Worker Configuration
 * Controls concurrency for email jobs
 * Default: 2 per instance
 * 
 * Email jobs are typically I/O bound (SMTP), but too many concurrent emails can trigger spam filters
 * Recommended: 1-5 depending on email service provider limits
 */
const EMAIL_CONCURRENCY = parseInt(process.env.EMAIL_CONCURRENCY || '2', 10);

/**
 * Health Check Worker Configuration
 * Controls concurrency for health check jobs
 * Default: 1 per instance
 * 
 * Health checks should run sequentially to avoid overwhelming monitored services
 * Recommended: 1 (keep sequential)
 */
const HEALTH_CHECK_CONCURRENCY = parseInt(process.env.HEALTH_CHECK_CONCURRENCY || '1', 10);

/**
 * Data Validation Worker Configuration
 * Controls concurrency for data validation jobs
 * Default: 1 per instance
 * 
 * Validation jobs can be resource-intensive, so lower concurrency is recommended
 * Recommended: 1-3 depending on validation complexity
 */
const DATA_VALIDATION_CONCURRENCY = parseInt(process.env.DATA_VALIDATION_CONCURRENCY || '1', 10);

/**
 * Trade Worker Configuration
 * Controls concurrency for trade jobs
 * Default: 2 per instance
 * 
 * Trade jobs require careful handling to avoid race conditions
 * Recommended: 1-3 depending on trading strategy
 */
const TRADE_CONCURRENCY = parseInt(process.env.TRADE_CONCURRENCY || '2', 10);

/**
 * Trade Signal Worker Configuration (Phase 3)
 * Controls concurrency for trade signal jobs (executing signals from Run Engine)
 * Default: 2 per instance
 * 
 * Trade signal jobs execute orders through Risk Engine
 * Lower concurrency recommended to avoid overwhelming Risk Engine
 * Recommended: 1-3 depending on trading strategy
 */
const TRADE_SIGNAL_CONCURRENCY = parseInt(process.env.TRADE_SIGNAL_CONCURRENCY || '2', 10);

/**
 * OrderIntent Worker Configuration (Phase 5.3)
 * Controls concurrency for OrderIntent jobs (Execution Service)
 * Default: 2 per instance
 * 
 * OrderIntent jobs process enriched order intents from Trade Manager
 * Lower concurrency recommended to avoid overwhelming IBKR API
 * Recommended: 1-3 depending on IBKR rate limits
 */
const ORDER_INTENT_CONCURRENCY = parseInt(process.env.ORDER_INTENT_CONCURRENCY || '2', 10);

/**
 * Research Worker Configuration - REMOVED (Phase 3: Alpha Miner Removal)
 * 
 * Research worker and RESEARCH_CONCURRENCY have been removed as part of Alpha Miner removal.
 * Strategy discovery is now handled by an external Python Alpha Miner application.
 */
// const RESEARCH_CONCURRENCY = ... // REMOVED (Phase 3: Alpha Miner Removal)

// Log configuration on module load (only in development)
if (process.env.NODE_ENV === 'development') {
  console.log('📋 Worker Configuration Loaded:');
  console.log(`   Data Ingestion: ${DATA_INGESTION_CONCURRENCY} concurrent jobs per instance`);
  console.log(`   Flow Scheduler: ${FLOW_SCHEDULER_CONCURRENCY} concurrent jobs per instance`);
  console.log(`   Calculation: ${CALCULATION_CONCURRENCY} concurrent jobs per instance`);
  console.log(`   Email: ${EMAIL_CONCURRENCY} concurrent jobs per instance`);
  console.log(`   Health Check: ${HEALTH_CHECK_CONCURRENCY} concurrent jobs per instance`);
    console.log(`   Data Validation: ${DATA_VALIDATION_CONCURRENCY} concurrent jobs per instance`);
    // Research worker removed (Phase 3: Alpha Miner Removal)
  console.log(`   Trade: ${TRADE_CONCURRENCY} concurrent jobs per instance`);
  console.log(`   Trade Signal: ${TRADE_SIGNAL_CONCURRENCY} concurrent jobs per instance`);
  console.log(`   OrderIntent: ${ORDER_INTENT_CONCURRENCY} concurrent jobs per instance`);
}

module.exports = {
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
};

