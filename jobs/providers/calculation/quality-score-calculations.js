/**
 * Quality Score Calculations Provider - Phase 2 Enhanced
 * 
 * This provider calculates and stores quality scores for high-priority stocks.
 * It is triggered by dependency after Polygon data ingestion completes.
 * 
 * Phase 2 Enhancements:
 * - Detects Polygon parent job completion
 * - Implements idempotency keys to prevent duplicate calculations
 * - Enhanced error handling and completion tracking
 * - BullMQ events for flow dependency detection
 * 
 * Flow: Polygon Data Ingestion (Parent Completes) → Quality Score Calculations
 */

const pool = require('../../../config/dbConfig');
const { calculationQueue } = require('../../queues');
const { v4: uuidv4 } = require('uuid');

/**
 * Job Configuration
 */
const jobConfig = {
  name: 'quality-score-calculations',
  description: 'Quality Score Calculations for High-Priority Stocks (Dependency-Triggered)',
  queue: 'calculation-queue',
  data: {
    type: 'quality-score-calculations',
    script: 'quality-score-calculations.js',
    triggerType: 'dependency-based', // No fixed time - waits for Polygon completion
    dependsOn: 'polygon-fetch-daily-data'
  },
  options: {
    priority: 2,
    attempts: 3,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: { age: 86400, count: 1000 },
    removeOnFail: { age: 604800, count: 500 },
    delay: 0 // No delay - triggered by dependency completion
  }
};

/**
 * Phase 2: Enhanced job creation with idempotency and completion tracking
 * This function is called after Polygon jobs complete
 * 
 * @param {String} flowId - Flow ID for tracking (optional)
 * @param {String} polygonRunId - Polygon run ID for dependency tracking (optional)
 * @returns {Object} - Job creation results with tracking data
 */
async function createJobsForAllStocks(flowId = null, polygonRunId = null) {
  const startTime = Date.now();
  const runId = flowId || `quality-scores-run-${Date.now()}`;
  
  try {
    console.log('🚀 [PHASE 2 QUALITY SCORES] Starting enhanced job creation...');
    console.log('═'.repeat(80));
    if (flowId) {
      console.log(`📊 [PHASE 2 QUALITY SCORES] Flow ID: ${flowId}`);
    }
    if (polygonRunId) {
      console.log(`🔗 [PHASE 2 QUALITY SCORES] Polygon Run ID: ${polygonRunId} (dependency)`);
    }
    
    // Query high-priority stocks from stock_data table
    const query = `
      SELECT id, ticker, name 
      FROM stock_data 
      WHERE high_priority = true
      ORDER BY ticker
    `;
    
    console.log('📊 [PHASE 2 QUALITY SCORES] Querying database for high-priority stocks...');
    const result = await pool.query(query);
    const stocks = result.rows;
    
    console.log(`✅ [PHASE 2 QUALITY SCORES] Found ${stocks.length} high-priority stocks`);
    
    if (stocks.length === 0) {
      console.log('⚠️  [PHASE 2 QUALITY SCORES] No high-priority stocks found. No jobs to create.');
      return {
        success: true,
        totalStocks: 0,
        jobsCreated: 0,
        failedJobs: 0,
        runId,
        flowId,
        polygonRunId,
        duration: Date.now() - startTime,
        message: 'No high-priority stocks found'
      };
    }
    
    let jobsCreated = 0;
    let jobsFailed = 0;
    const errors = [];
    
    console.log('\n🔄 [PHASE 2 QUALITY SCORES] Creating individual quality score jobs with idempotency...');
    
    // Phase 2: Prepare bulk jobs with idempotency keys
    const bulkJobs = stocks.map((stock, index) => ({
      name: 'calculate-quality-score',
      data: {
        stockId: stock.id,
        ticker: stock.ticker,
        name: stock.name,
        type: 'quality-score-calculation',
        runId,
        flowId,
        polygonRunId,
        stockIndex: index,
        timestamp: new Date().toISOString(),
        // Phase 2: Idempotency key to prevent duplicates
        idempotencyKey: `${runId}-${stock.ticker}-${Date.now()}`
      },
      opts: {
        priority: 2,
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: { age: 86400, count: 1000 },
        removeOnFail: { age: 604800, count: 500 },
        // Phase 2: Use idempotency key as job ID
        jobId: `quality-score-${stock.ticker}-${runId}`
      }
    }));
    
    // Phase 2: Use addBulk for efficient bulk job creation
    try {
      console.log(`⚡ [PHASE 2 QUALITY SCORES] Adding ${bulkJobs.length} jobs using addBulk...`);
      const jobs = await calculationQueue.addBulk(bulkJobs);
      
      jobsCreated = jobs.filter(job => job).length;
      jobsFailed = bulkJobs.length - jobsCreated;
      
      console.log(`✅ [PHASE 2 QUALITY SCORES] Bulk job creation completed`);
      
    } catch (bulkError) {
      console.error(`❌ [PHASE 2 QUALITY SCORES] Bulk job creation failed:`, bulkError.message);
      
      // Fallback: Create jobs individually
      console.log('🔄 [PHASE 2 QUALITY SCORES] Falling back to individual job creation...');
      
      for (const jobData of bulkJobs) {
        try {
          await calculationQueue.add(jobData.name, jobData.data, jobData.opts);
          jobsCreated++;
          
          // Log progress every 100 stocks
          if (jobsCreated % 100 === 0) {
            console.log(`   Progress: ${jobsCreated}/${stocks.length} jobs created...`);
          }
          
        } catch (error) {
          console.error(`❌ Failed to create job for ${jobData.data.ticker}:`, error.message);
          jobsFailed++;
          errors.push({
            ticker: jobData.data.ticker,
            error: error.message
          });
        }
      }
    }
    
    const duration = Date.now() - startTime;
    
    console.log('\n' + '═'.repeat(80));
    console.log('📊 [PHASE 2 QUALITY SCORES] JOB CREATION SUMMARY');
    console.log('═'.repeat(80));
    console.log(`✅ Jobs created: ${jobsCreated}`);
    if (jobsFailed > 0) {
      console.log(`❌ Jobs failed: ${jobsFailed}`);
    }
    console.log(`📋 Total stocks: ${stocks.length}`);
    console.log(`⏱️  Duration: ${duration}ms (${(duration / 1000).toFixed(2)}s)`);
    console.log(`📈 Average: ${(jobsCreated / (duration / 1000)).toFixed(0)} jobs/second`);
    if (flowId) {
      console.log(`🔗 Flow ID: ${flowId}`);
    }
    if (polygonRunId) {
      console.log(`🔗 Polygon Run ID: ${polygonRunId}`);
    }
    console.log('═'.repeat(80));
    
    if (errors.length > 0 && errors.length <= 10) {
      console.log('\n⚠️  Failed jobs:');
      errors.forEach(err => {
        console.log(`   - ${err.ticker}: ${err.error}`);
      });
    }
    
    return {
      success: true,
      totalStocks: stocks.length,
      jobsCreated: jobsCreated,
      failedJobs: jobsFailed,
      runId,
      flowId,
      polygonRunId,
      duration: duration,
      averageJobsPerSecond: (jobsCreated / (duration / 1000)).toFixed(0),
      errors: errors.length > 0 ? errors : undefined
    };
    
  } catch (error) {
    const duration = Date.now() - startTime;
    console.error('\n' + '═'.repeat(80));
    console.error('❌ [PHASE 2 QUALITY SCORES] ERROR IN JOB CREATION');
    console.error('═'.repeat(80));
    console.error('Error:', error.message);
    console.error('Stack:', error.stack);
    console.error('Duration:', `${duration}ms`);
    if (flowId) {
      console.error('Flow ID:', flowId);
    }
    if (polygonRunId) {
      console.error('Polygon Run ID:', polygonRunId);
    }
    console.error('═'.repeat(80));
    
    throw error;
  }
}

/**
 * Process a single quality score calculation job
 * Called by calculation worker for each stock
 * 
 * @param {Object} data - Job data containing stockId, ticker, name
 * @returns {Object} Processing result
 */
async function processJob(data) {
  const startTime = Date.now();
  
  try {
    console.log(`🔄 Processing quality score for ${data.ticker} (${data.stockId})`);
    
    // Validate input data
    if (!data.stockId || !data.ticker) {
      throw new Error('Missing required fields: stockId or ticker');
    }
    
    // Generate random quality score between 1 and 100
    // In a real implementation, this would be a complex calculation
    // based on various stock metrics and indicators
    const qualityScore = Math.floor(Math.random() * 100) + 1;
    
    console.log(`   Generated score: ${qualityScore} for ${data.ticker}`);
    
    // Insert or update quality score in stock_quality_scores table
    const insertQuery = `
      INSERT INTO stock_quality_scores (id, stock_id, quality_score, date_created)
      VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
      ON CONFLICT (stock_id) 
      DO UPDATE SET 
        quality_score = EXCLUDED.quality_score,
        date_created = CURRENT_TIMESTAMP
      RETURNING id, quality_score, date_created
    `;
    
    const result = await pool.query(insertQuery, [
      uuidv4(),
      data.stockId,
      qualityScore
    ]);
    
    const duration = Date.now() - startTime;
    
    console.log(`✅ Quality score ${qualityScore} stored for ${data.ticker} (${duration}ms)`);
    
    return {
      success: true,
      processed: true,
      ticker: data.ticker,
      stockId: data.stockId,
      qualityScore: qualityScore,
      recordId: result.rows[0].id,
      dateCreated: result.rows[0].date_created,
      duration: duration,
      timestamp: new Date().toISOString()
    };
    
  } catch (error) {
    const duration = Date.now() - startTime;
    
    console.error(`❌ Error processing quality score for ${data.ticker}:`, error.message);
    console.error(`   Duration: ${duration}ms`);
    console.error(`   Stack:`, error.stack);
    
    // Re-throw to let BullMQ handle retries
    throw error;
  }
}

/**
 * Get job statistics
 * Useful for monitoring and analytics
 */
async function getJobStatistics() {
  try {
    const query = `
      SELECT 
        COUNT(*) as total_scores,
        AVG(quality_score) as avg_score,
        MIN(quality_score) as min_score,
        MAX(quality_score) as max_score,
        COUNT(CASE WHEN quality_score >= 80 THEN 1 END) as high_quality_count,
        COUNT(CASE WHEN quality_score >= 50 AND quality_score < 80 THEN 1 END) as medium_quality_count,
        COUNT(CASE WHEN quality_score < 50 THEN 1 END) as low_quality_count
      FROM stock_quality_scores
      WHERE date_created >= CURRENT_TIMESTAMP - INTERVAL '24 hours'
    `;
    
    const result = await pool.query(query);
    const stats = result.rows[0];
    
    return {
      totalScores: parseInt(stats.total_scores),
      avgScore: parseFloat(stats.avg_score).toFixed(2),
      minScore: parseInt(stats.min_score),
      maxScore: parseInt(stats.max_score),
      highQualityCount: parseInt(stats.high_quality_count),
      mediumQualityCount: parseInt(stats.medium_quality_count),
      lowQualityCount: parseInt(stats.low_quality_count),
      period: '24 hours'
    };
    
  } catch (error) {
    console.error('Error getting job statistics:', error);
    throw error;
  }
}

module.exports = {
  jobConfig,
  createJobsForAllStocks,
  processJob,
  getJobStatistics
};

