#!/usr/bin/env node

/**
 * Daily Quality Scores Provider
 * 
 * This module handles the complete lifecycle of daily quality score calculations:
 * 1. Job Configuration - defines cron schedule and metadata
 * 2. Job Processing - performs quality score calculations and updates database
 */

require('dotenv').config();
const pool = require('../../../config/dbConfig');
const alertManager = require('../../../services/alerting/alert-manager');
const moment = require('moment-timezone');

// ============================================================================
// CONFIGURATION
// ============================================================================

/**
 * Daily Quality Scores Job Configuration
 * Runs at 7:00 AM EST, Monday-Friday
 */
const jobConfig = {
  name: 'daily-quality-scores',
  description: 'Daily Quality Score Calculations',
  queue: 'calculation-queue',  // String name matching queue.name
  data: {
    type: 'quality-scores',
    frequency: 'daily'
  },
  options: {
    priority: 1,
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000,
    },
    removeOnComplete: {
      age: 86400,  // 24 hours
      count: 1000
    },
    removeOnFail: {
      age: 604800,  // 7 days
      count: 500
    }
  }
};

// ============================================================================
// JOB PROCESSING LOGIC
// ============================================================================

/**
 * Process a single quality scores calculation job
 * This function is called by the worker for each job
 */
async function processJob(data) {
  const timestamp = moment.tz('America/New_York').toISOString();
  console.log(`🔄 [QUALITY SCORES] Processing quality scores calculation job`);
  
  try {
    // Simulate quality score calculation work
    console.log(`📊 [QUALITY SCORES] Starting quality score calculations...`);
    
    // TODO: Implement actual quality score calculation logic here
    // This would include:
    // - Querying stock data
    // - Calculating quality metrics
    // - Updating quality_scores table
    // - Handling edge cases
    
    // Simulate database query for stock data
    let stockData;
    try {
      // Placeholder query - replace with actual query when implemented
      // stockData = await pool.query('SELECT * FROM stocks WHERE ...');
      await new Promise(resolve => setTimeout(resolve, 2000));
      stockData = { rows: [] }; // Placeholder
    } catch (error) {
      console.error(`❌ [QUALITY SCORES] Database query failed:`, error);
      await alertManager.createAlert({
        type: 'quality-scores-db-query-failure',
        category: 'database',
        severity: 'critical',
        title: 'Daily Quality Scores - Database Query Failed',
        message: `Failed to query stock data for quality score calculation. Error: ${error.message}. Cannot retrieve required stock information.`,
        context_data: {
          provider: 'daily-quality-scores',
          operation: 'query-stock-data',
          error: error.message,
          timestamp
        },
        source: 'daily-quality-scores'
      });
      error.alertCreated = true; // Mark that alert was created
      throw error;
    }
    
    // Simulate score calculation
    let scoresCalculated = 0;
    try {
      // Placeholder calculation - replace with actual logic when implemented
      // scoresCalculated = await calculateQualityScores(stockData.rows);
      await new Promise(resolve => setTimeout(resolve, 1000));
      scoresCalculated = 0; // Placeholder
    } catch (error) {
      console.error(`❌ [QUALITY SCORES] Calculation failed:`, error);
      await alertManager.createAlert({
        type: 'quality-scores-calculation-failure',
        category: 'calculation',
        severity: 'critical',
        title: 'Daily Quality Scores - Calculation Failed',
        message: `Daily quality score calculation failed. Error: ${error.message}. Stock quality metrics will not be updated.`,
        context_data: {
          provider: 'daily-quality-scores',
          error: error.message,
          stack: error.stack,
          data,
          timestamp
        },
        source: 'daily-quality-scores'
      });
      error.alertCreated = true; // Mark that alert was created
      throw error;
    }
    
    // Check for zero scores calculated
    if (scoresCalculated === 0) {
      await alertManager.createAlert({
        type: 'quality-scores-zero-results',
        category: 'calculation',
        severity: 'warning',
        title: 'Daily Quality Scores - No Scores Calculated',
        message: `Quality score calculation completed but 0 scores were calculated. This may indicate no stocks were processed or all calculations were skipped.`,
        context_data: {
          provider: 'daily-quality-scores',
          scoresUpdated: 0,
          data,
          timestamp
        },
        source: 'daily-quality-scores'
      });
    }
    
    // Simulate score update to database
    try {
      // Placeholder update - replace with actual update when implemented
      // await pool.query('UPDATE quality_scores SET ...');
      await new Promise(resolve => setTimeout(resolve, 500));
    } catch (error) {
      console.error(`❌ [QUALITY SCORES] Score update failed:`, error);
      await alertManager.createAlert({
        type: 'quality-scores-update-failure',
        category: 'database',
        severity: 'critical',
        title: 'Daily Quality Scores - Score Update Failed',
        message: `Failed to update quality_scores table. Error: ${error.message}. Calculated scores were not persisted to database.`,
        context_data: {
          provider: 'daily-quality-scores',
          operation: 'update-scores',
          error: error.message,
          scoresCalculated: scoresCalculated,
          timestamp
        },
        source: 'daily-quality-scores'
      });
      error.alertCreated = true; // Mark that alert was created
      throw error;
    }
    
    console.log(`✅ [QUALITY SCORES] Quality score calculations completed`);
    
    return {
      processed: true,
      data: data,
      timestamp: new Date().toISOString(),
      worker: 'calculation-worker',
      result: 'Quality scores calculated successfully',
      scoresUpdated: scoresCalculated
    };
    
  } catch (error) {
    console.error(`❌ [QUALITY SCORES] Error processing quality scores calculation:`, error.message);
    
    // Note: Specific alerts are already created in the inner try-catch blocks above
    // This outer catch handles any unexpected errors that weren't caught by inner blocks
    // Check if alert was already created to avoid duplicates
    if (!error.alertCreated) {
      // Unexpected error - create general failure alert
      await alertManager.createAlert({
        type: 'quality-scores-calculation-failure',
        category: 'calculation',
        severity: 'critical',
        title: 'Daily Quality Scores - Calculation Failed',
        message: `Daily quality score calculation failed. Error: ${error.message}. Stock quality metrics will not be updated.`,
        context_data: {
          provider: 'daily-quality-scores',
          error: error.message,
          stack: error.stack,
          data,
          timestamp
        },
        source: 'daily-quality-scores'
      });
    }
    
    throw error;
  }
}

/**
 * Additional calculation processing steps
 * This handles post-processing tasks for calculation jobs
 */
async function additionalCalculationProcessing(data) {
  const timestamp = moment.tz('America/New_York').toISOString();
  console.log(`🔄 [QUALITY SCORES] Performing additional calculation processing`);
  
  try {
    // Simulate additional processing work
    await new Promise(resolve => setTimeout(resolve, 1000));
    
    console.log(`✅ [QUALITY SCORES] Additional calculation processing completed`);
    
    return {
      ...data,
      additionalCalculationProcessing: true,
      finalTimestamp: new Date().toISOString()
    };
    
  } catch (error) {
    console.error(`❌ [QUALITY SCORES] Error in additional calculation processing:`, error.message);
    
    await alertManager.createAlert({
      type: 'quality-scores-additional-processing-failure',
      category: 'calculation',
      severity: 'warning',
      title: 'Daily Quality Scores - Additional Processing Failed',
      message: `Additional calculation processing step failed. Error: ${error.message}. Main calculation may have succeeded but post-processing failed.`,
      context_data: {
        provider: 'daily-quality-scores',
        step: 'additional-calculation-processing',
        error: error.message,
        timestamp
      },
      source: 'daily-quality-scores'
    });
    
    throw error;
  }
}

// ============================================================================
// MAIN FUNCTION (for manual execution)
// ============================================================================

async function main() {
  console.log('🚀 [QUALITY SCORES] MIDAS Daily Quality Scores Calculator');
  console.log('📅 Script started at:', new Date().toLocaleString());
  
  try {
    // Manual execution of quality scores calculation
    const result = await processJob({
      type: 'quality-scores',
      frequency: 'daily',
      manual: true
    });
    
    console.log('✅ [QUALITY SCORES] Script completed successfully:', result);
  } catch (error) {
    console.error('❌ [QUALITY SCORES] Critical error:', error);
    throw error;
  }
}

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\n🛑 [QUALITY SCORES] Shutting down gracefully...');
  process.exit(0);
});

// Run if executed directly
if (require.main === module) {
  main().catch(console.error);
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  jobConfig,
  processJob,
  additionalCalculationProcessing,
  main
};
