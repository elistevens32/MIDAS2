/**
 * Start trade heartbeat monitoring provider
 * Queue: trade-queue
 * Phase 2.2 - Standardized Provider
 * Phase 1 Step 7 - Worker Availability Verification
 */

const { tradeQueue } = require('../../queues');
const { addJobWithWorkerVerification } = require('../../../utils/workerVerification');
const alertManager = require('../../../services/alerting/alert-manager');
const moment = require('moment-timezone');

const EST_OFFSET_MINUTES = 5 * 60;
const TRADING_WINDOW_START_MINUTES = (9 * 60) + 15; // 09:15
const TRADING_WINDOW_END_MINUTES = (16 * 60) + 15;  // 16:15 exclusive

function getFixedEstDate(referenceDate = new Date()) {
  const estTimestamp = referenceDate.getTime() - (EST_OFFSET_MINUTES * 60 * 1000);
  return new Date(estTimestamp);
}

function isWithinTradingWindow(referenceDate = new Date()) {
  const estDate = getFixedEstDate(referenceDate);
  const dayOfWeek = estDate.getUTCDay();
  const minutesSinceMidnight = (estDate.getUTCHours() * 60) + estDate.getUTCMinutes();

  const isWeekday = dayOfWeek >= 1 && dayOfWeek <= 5;
  const withinWindow = minutesSinceMidnight >= TRADING_WINDOW_START_MINUTES &&
    minutesSinceMidnight < TRADING_WINDOW_END_MINUTES;

  return { isAllowed: isWeekday && withinWindow, estDate, minutesSinceMidnight, dayOfWeek };
}

async function enqueueHeartbeatJob(flowId, parameters = {}) {
  return addJobWithWorkerVerification('trade-queue', async () => {
    return tradeQueue.add('test-job-start-trade-heartbeat', {
      flowId,
      provider: 'start-trade-heartbeat',
      executedAt: new Date().toISOString(),
      parameters
    });
  });
}

module.exports = {
  jobConfig: {
    name: 'start-trade-heartbeat',
    description: 'Start trade heartbeat monitoring provider',
    queue: 'trade-queue',
    data: {
      type: 'trade',
      script: 'start-trade-heartbeat.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null, options = {}) {
    const timestamp = moment.tz('America/New_York').toISOString();
    const {
      currentDate = new Date(),
      enqueue = enqueueHeartbeatJob
    } = options;

    try {
      console.log(`🚀 Provider 'start-trade-heartbeat' executed for Flow ${flowId}`);

      let tradingWindowResult;
      try {
        tradingWindowResult = isWithinTradingWindow(currentDate);
      } catch (error) {
        console.error(`❌ Trading window validation error:`, error);
        await alertManager.createAlert({
          type: 'trade-heartbeat-window-validation-error',
          category: 'validation',
          severity: 'warning',
          title: 'Start Trade Heartbeat - Trading Window Validation Error',
          message: `Trading window validation encountered an error. Error: ${error.message}. Provider execution may have been skipped incorrectly.`,
          context_data: {
            provider: 'start-trade-heartbeat',
            flowId,
            error: error.message,
            currentDate: currentDate.toISOString(),
            timestamp
          },
          source: 'start-trade-heartbeat'
        });
        throw error;
      }

      const { isAllowed, estDate } = tradingWindowResult;

      if (!isAllowed) {
        const estDay = estDate.toUTCString().split(',')[0];
        const hours = String(estDate.getUTCHours()).padStart(2, '0');
        const minutes = String(estDate.getUTCMinutes()).padStart(2, '0');

        console.log(`⏭️ Provider 'start-trade-heartbeat' skipped — outside trading window (EST ${estDay} ${hours}:${minutes})`);

        return {
          success: true,
          totalJobsCreated: 0,
          failedJobs: 0,
          duration: 0,
          jobs: []
        };
      }
      
      // Phase 1 Step 7: Verify worker availability before adding job
      let job;
      try {
        job = await enqueue(flowId, parameters, currentDate);
      } catch (error) {
        // Check if it's a worker availability error
        const isWorkerError = error.message && (
          error.message.includes('worker') ||
          error.message.includes('Worker') ||
          error.message.includes('unavailable') ||
          error.message.includes('not available')
        );
        
        // Check if it's a queue connection error
        const isQueueError = error.message && (
          error.message.includes('ECONNREFUSED') ||
          error.message.includes('Redis') ||
          error.message.includes('queue') ||
          error.message.includes('connection')
        );
        
        if (isWorkerError) {
          await alertManager.createAlert({
            type: 'trade-heartbeat-worker-unavailable',
            category: 'worker',
            severity: 'critical',
            title: 'Start Trade Heartbeat - Worker Unavailable',
            message: `Trade worker is not available to process heartbeat jobs. Error: ${error.message}. Heartbeat monitoring cannot start without an active worker.`,
            context_data: {
              provider: 'start-trade-heartbeat',
              flowId,
              error: error.message,
              queue: 'trade-queue',
              timestamp
            },
            source: 'start-trade-heartbeat'
          });
        } else if (isQueueError) {
          await alertManager.createAlert({
            type: 'trade-heartbeat-queue-failure',
            category: 'queue',
            severity: 'critical',
            title: 'Start Trade Heartbeat - Queue Connection Failed',
            message: `Cannot connect to trade-queue. Error: ${error.message}. This may indicate Redis connectivity issues or queue configuration problems.`,
            context_data: {
              provider: 'start-trade-heartbeat',
              flowId,
              error: error.message,
              queue: 'trade-queue',
              timestamp
            },
            source: 'start-trade-heartbeat'
          });
        } else {
          // General job creation failure
          await alertManager.createAlert({
            type: 'trade-heartbeat-job-creation-failure',
            category: 'job-creation',
            severity: 'critical',
            title: 'Start Trade Heartbeat - Job Creation Failed',
            message: `Failed to create trade heartbeat monitoring job in trade-queue. Error: ${error.message}. Trade heartbeat monitoring will not start.`,
            context_data: {
              provider: 'start-trade-heartbeat',
              flowId,
              error: error.message,
              stack: error.stack,
              parameters,
              timestamp
            },
            source: 'start-trade-heartbeat'
          });
        }
        throw error;
      }
      
      console.log(`✅ Provider 'start-trade-heartbeat' created job: ${job.id}`);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: 0,
        jobs: [job]
      };
      
    } catch (error) {
      console.error(`❌ Provider 'start-trade-heartbeat' failed:`, error);
      
      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 1,
        error: error.message
      };
    }
  },

  scheduleUtils: {
    getFixedEstDate,
    isWithinTradingWindow,
    enqueueHeartbeatJob
  }
};
