/**
 * Prepare day trade strategy provider
 * Queue: trade-queue
 * Phase 2.1 - Alert Monitoring Implementation
 */

const { tradeQueue } = require('../../queues');
const alertManager = require('../../../services/alerting/alert-manager');
const moment = require('moment-timezone');

module.exports = {
  jobConfig: {
    name: 'prepare-day-trade-strategy',
    description: 'Prepare day trade strategy provider',
    queue: 'trade-queue',
    data: {
      type: 'trade',
      script: 'prepare-day-trade-strategy.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null) {
    const timestamp = moment.tz('America/New_York').toISOString();
    
    try {
      console.log(`🚀 Provider 'prepare-day-trade-strategy' executed for Flow ${flowId}`);
      
      // Add placeholder job to trade-queue
      const job = await tradeQueue.add('test-job-prepare-day-trade-strategy', {
        flowId,
        provider: 'prepare-day-trade-strategy',
        executedAt: new Date().toISOString(),
        parameters
      });
      
      console.log(`✅ Provider 'prepare-day-trade-strategy' created job: ${job.id}`);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: 0,
        jobs: [job]
      };
      
    } catch (error) {
      console.error(`❌ Provider 'prepare-day-trade-strategy' failed:`, error);
      
      // Determine if it's a queue connection failure or job creation failure
      const isQueueError = error.message && (
        error.message.includes('ECONNREFUSED') ||
        error.message.includes('Redis') ||
        error.message.includes('queue') ||
        error.message.includes('connection')
      );
      
      if (isQueueError) {
        // Queue connection failure
        await alertManager.createAlert({
          type: 'trade-strategy-queue-failure',
          category: 'queue',
          severity: 'critical',
          title: 'Prepare Day Trade Strategy - Queue Connection Failed',
          message: `Cannot connect to trade-queue. Error: ${error.message}. This may indicate Redis connectivity issues or queue configuration problems.`,
          context_data: {
            provider: 'prepare-day-trade-strategy',
            flowId,
            error: error.message,
            queue: 'trade-queue',
            timestamp
          },
          source: 'prepare-day-trade-strategy'
        });
      } else {
        // Job creation failure
        await alertManager.createAlert({
          type: 'trade-strategy-job-creation-failure',
          category: 'job-creation',
          severity: 'critical',
          title: 'Prepare Day Trade Strategy - Job Creation Failed',
          message: `Failed to create trade strategy job in trade-queue. Error: ${error.message}. Day trading strategy preparation cannot proceed.`,
          context_data: {
            provider: 'prepare-day-trade-strategy',
            flowId,
            error: error.message,
            stack: error.stack,
            parameters,
            timestamp
          },
          source: 'prepare-day-trade-strategy'
        });
      }
      
      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 1,
        error: error.message
      };
    }
  }
};
