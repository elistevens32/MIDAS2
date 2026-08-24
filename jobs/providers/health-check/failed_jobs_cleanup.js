const { healthCheckQueue, dataIngestionQueue, calculationQueue, emailQueue } = require('../../queues');
const { logger } = require('../../../utils/logger');

const DEFAULT_MODE = 'deep';
const MODE_OVERRIDES = {
  light: {
    maxAge: 6 * 60 * 60 * 1000, // 6 hours
    maxCleanupPerQueue: 200
  },
  deep: {
    maxAge: 24 * 60 * 60 * 1000, // 24 hours
    maxCleanupPerQueue: 1000
  }
};

const BASE_CLEANUP_CONFIG = {
  testFlowIds: [
    'phase4-large-scale-test',
    'chunking-test',
    'polygon-quality-scores-pipeline-',
    'e2e-test',
    'manual-test'
  ],
  maxAge: MODE_OVERRIDES.deep.maxAge,
  maxCleanupPerQueue: MODE_OVERRIDES.deep.maxCleanupPerQueue
};

const LIGHT_REMEDIATION_DEFAULTS = {
  maxFailedSample: 25,
  retryWindowMinutes: 120,
  removeOlderThanMinutes: 720,
  backlogWarningThreshold: 150,
  backlogCriticalThreshold: 400
};

function normalizeMode(mode = DEFAULT_MODE) {
  const normalized = String(mode || DEFAULT_MODE).toLowerCase();
  return MODE_OVERRIDES[normalized] ? normalized : DEFAULT_MODE;
}

function buildCleanupConfig(mode, overrides = {}) {
  const normalized = normalizeMode(mode);
  return {
    ...BASE_CLEANUP_CONFIG,
    ...MODE_OVERRIDES[normalized],
    ...overrides
  };
}

module.exports = {
  jobConfig: {
    name: 'failed_jobs_cleanup',
    description: 'Failed jobs cleanup provider',
    queue: 'health-check-queue',
    data: {
      type: 'health-check',
      script: 'failed_jobs_cleanup.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },

  createJobs: async function(parameters = {}, flowId = null, overrideOptions = {}) {
    try {
      console.log(`🚀 Provider 'failed_jobs_cleanup' executed for Flow ${flowId}`);

      const start = Date.now();
      const requestedMode = (parameters.mode || '').toString().toLowerCase();

      if (requestedMode === 'trim-retry') {
        const remediationOptions = {
          ...LIGHT_REMEDIATION_DEFAULTS,
          ...(parameters.remediationOptions || {}),
          ...(overrideOptions.lightOptions || {})
        };

        const summary = await runLightCleanup(remediationOptions);

        const job = await healthCheckQueue.add('failed_jobs_cleanup_trim_retry', {
          flowId,
          provider: 'failed_jobs_cleanup',
          executedAt: new Date().toISOString(),
          parameters,
          mode: 'trim-retry',
          remediationOptions,
          summary
        });

        logger.info('Failed jobs trim + retry run completed', {
          provider: 'failed_jobs_cleanup',
          flowId,
          summary: {
            totalRetried: summary.totalRetried,
            totalRemoved: summary.totalRemoved,
            totalSkipped: summary.totalSkipped,
            warnings: summary.backlogWarnings.length,
            errors: summary.errors.length
          }
        });

        return {
          success: summary.errors.length === 0,
          totalJobsCreated: 1,
          failedJobs: summary.errors.length,
          duration: Date.now() - start,
          jobs: [job],
          mode: 'trim-retry',
          cleanupResults: summary
        };
      }

      const mode = normalizeMode(parameters.mode || DEFAULT_MODE);
      const dryRun = Boolean(parameters.dryRun);
      const cleanupConfig = buildCleanupConfig(mode, parameters.config || {});
      const executeRemovals = Object.prototype.hasOwnProperty.call(parameters, 'executeRemovals')
        ? Boolean(parameters.executeRemovals)
        : !dryRun;

      const cleanupResults = await cleanupFailedJobs({
        mode,
        dryRun,
        executeRemovals,
        config: cleanupConfig
      });

      const job = await healthCheckQueue.add(
        'failed_jobs_cleanup-summary',
        {
          flowId,
          provider: 'failed_jobs_cleanup',
          executedAt: new Date().toISOString(),
          parameters: {
            ...parameters,
            mode,
            dryRun,
            executeRemovals,
            config: cleanupConfig
          },
          results: cleanupResults
        },
        {
          ...module.exports.jobConfig.options,
          ...overrideOptions
        }
      );

      console.log(`✅ Provider 'failed_jobs_cleanup' created job: ${job.id}`);

      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: cleanupResults.duration || Date.now() - start,
        jobs: [job],
        mode,
        dryRun,
        executeRemovals,
        cleanupResults
      };
    } catch (error) {
      console.error(`❌ Provider 'failed_jobs_cleanup' failed:`, error);

      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 1,
        error: error.message
      };
    }
  },

  normalizeMode,
  buildCleanupConfig
};

function getCleanupQueues() {
  return [
    { name: 'data-ingestion-queue', queue: dataIngestionQueue },
    { name: 'calculation-queue', queue: calculationQueue },
    { name: 'email-queue', queue: emailQueue },
    { name: 'health-check-queue', queue: healthCheckQueue }
  ];
}

async function analyzeCurrentState(queues, cleanupResults) {
  console.log('\n📊 ANALYZING CURRENT STATE');
  console.log('-'.repeat(40));

  for (const { name, queue } of queues) {
    try {
      const counts = await queue.getJobCounts();
      cleanupResults.queues[name].before = counts;

      console.log(`📋 ${name}:`);
      console.log(`  Active: ${counts.active}`);
      console.log(`  Waiting: ${counts.waiting}`);
      console.log(`  Completed: ${counts.completed}`);
      console.log(`  Failed: ${counts.failed}`);
      console.log(`  Delayed: ${counts.delayed}`);
    } catch (error) {
      console.error(`❌ Error analyzing ${name}:`, error.message);
      cleanupResults.queues[name].errors++;
      cleanupResults.totalErrors++;
    }
  }
}

async function cleanupFailedJobs(options = {}) {
  const mode = normalizeMode(options.mode || DEFAULT_MODE);
  const cleanupConfig = buildCleanupConfig(mode, options.config);
  const queues = getCleanupQueues();

  const cleanupResults = {
    mode,
    dryRun: Boolean(options.dryRun),
    executeRemovals: Object.prototype.hasOwnProperty.call(options, 'executeRemovals')
      ? Boolean(options.executeRemovals)
      : !options.dryRun,
    config: cleanupConfig,
    queues: {},
    totalCleaned: 0,
    totalWouldClean: 0,
    totalErrors: 0,
    startTime: Date.now()
  };

  for (const { name } of queues) {
    cleanupResults.queues[name] = {
      before: { failed: 0 },
      after: { failed: 0 },
      cleaned: 0,
      wouldClean: 0,
      errors: 0
    };
  }

  await analyzeCurrentState(queues, cleanupResults);
  await cleanupFailedJobsInternal(queues, cleanupResults, cleanupConfig);

  cleanupResults.duration = Date.now() - cleanupResults.startTime;
  generateCleanupReport(cleanupResults);
  return cleanupResults;
}

async function runLightCleanup(customOptions = {}) {
  const options = {
    ...LIGHT_REMEDIATION_DEFAULTS,
    ...(customOptions || {})
  };

  const queues = getCleanupQueues();
  const start = Date.now();
  const summary = {
    mode: 'trim-retry',
    timestamp: new Date().toISOString(),
    totalRetried: 0,
    totalRemoved: 0,
    totalSkipped: 0,
    durationMs: 0,
    queueSummaries: {},
    backlogWarnings: [],
    errors: []
  };

  const cleanupConfig = buildCleanupConfig(DEFAULT_MODE, {
    maxAge: options.removeOlderThanMinutes * 60 * 1000
  });

  for (const { name, queue } of queues) {
    const queueSummary = {
      name,
      retried: 0,
      removed: 0,
      skipped: 0,
      inspected: 0,
      warnings: [],
      errors: [],
      jobCounts: null
    };

    summary.queueSummaries[name] = queueSummary;

    try {
      const counts = await queue.getJobCounts();
      queueSummary.jobCounts = counts;

      const waiting = counts.waiting || 0;
      if (waiting > options.backlogCriticalThreshold) {
        const warning = {
          type: 'backlog',
          severity: 'critical',
          message: `Waiting jobs exceed critical threshold (${waiting} > ${options.backlogCriticalThreshold})`
        };
        queueSummary.warnings.push(warning);
        summary.backlogWarnings.push({ queue: name, ...warning });
      } else if (waiting > options.backlogWarningThreshold) {
        const warning = {
          type: 'backlog',
          severity: 'warning',
          message: `Waiting jobs exceed warning threshold (${waiting} > ${options.backlogWarningThreshold})`
        };
        queueSummary.warnings.push(warning);
        summary.backlogWarnings.push({ queue: name, ...warning });
      }

      const failedJobs = await queue.getFailed(0, Math.max(0, options.maxFailedSample - 1));

      for (const job of failedJobs) {
        queueSummary.inspected++;

        const attemptsMade = job.attemptsMade ?? 0;
        const maxAttempts = job.opts?.attempts ?? 3;
        const referenceTime = job.finishedOn || job.timestamp || Date.now();
        const ageMinutes = Math.floor((Date.now() - referenceTime) / 60000);

        const isTestJob = isTestJobToCleanup(job, cleanupConfig);
        const isOld = ageMinutes >= options.removeOlderThanMinutes;
        const withinRetryWindow = ageMinutes <= options.retryWindowMinutes;
        const canRetry = !isTestJob && !isOld && attemptsMade < maxAttempts && withinRetryWindow;

        if (canRetry) {
          try {
            await job.retry();
            queueSummary.retried++;
            summary.totalRetried++;
          } catch (retryError) {
            const message = `Retry failed for job ${job.id}: ${retryError.message}`;
            queueSummary.errors.push(message);
            summary.errors.push({ queue: name, jobId: job.id, action: 'retry', message: retryError.message });
          }
          continue;
        }

        if (isTestJob || isOld) {
          try {
            await job.remove();
            queueSummary.removed++;
            summary.totalRemoved++;
          } catch (removeError) {
            const message = `Remove failed for job ${job.id}: ${removeError.message}`;
            queueSummary.errors.push(message);
            summary.errors.push({ queue: name, jobId: job.id, action: 'remove', message: removeError.message });
          }
        } else {
          queueSummary.skipped++;
          summary.totalSkipped++;
        }
      }
    } catch (error) {
      const message = `Queue remediation failed: ${error.message}`;
      queueSummary.errors.push(message);
      summary.errors.push({ queue: name, message: error.message });
      logger.error('Failed jobs light cleanup queue error', {
        provider: 'failed_jobs_cleanup',
        queue: name,
        error: error.message
      });
    }
  }

  summary.durationMs = Date.now() - start;

  logger.info('Failed jobs trim + retry summary', {
    provider: 'failed_jobs_cleanup',
    totalRetried: summary.totalRetried,
    totalRemoved: summary.totalRemoved,
    totalSkipped: summary.totalSkipped,
    warnings: summary.backlogWarnings.length,
    errors: summary.errors.length
  });

  return summary;
}

async function cleanupFailedJobsInternal(queues, cleanupResults, config) {
  console.log('\n🧹 CLEANING UP FAILED JOBS');
  console.log('-'.repeat(40));

  for (const { name, queue } of queues) {
    console.log(`\n🎯 Processing ${name}...`);

    try {
      const failedJobs = await queue.getFailed(0, config.maxCleanupPerQueue || BASE_CLEANUP_CONFIG.maxCleanupPerQueue);
      console.log(`  Found ${failedJobs.length} failed jobs`);

      if (failedJobs.length === 0) {
        console.log('  ✅ No failed jobs to clean up');
        continue;
      }

      let cleaned = 0;
      let wouldClean = 0;
      let errors = 0;

      for (const job of failedJobs) {
        try {
          const testJob = isTestJobToCleanup(job, config);
          const oldJob = isOldJob(job, config);

          if (testJob || oldJob) {
            if (cleanupResults.executeRemovals) {
              await job.remove();
              cleaned++;
              cleanupResults.totalCleaned++;

              if (testJob) {
                console.log(`    ✅ Removed test job: ${job.data?.ticker || job.name} (${job.id})`);
              } else {
                console.log(`    ✅ Removed old job: ${job.data?.ticker || job.name} (${job.id})`);
              }
            } else {
              wouldClean++;
              cleanupResults.totalWouldClean++;
            }
          }
        } catch (error) {
          errors++;
          cleanupResults.totalErrors++;
          console.error(`    ❌ Error processing job ${job.id}:`, error.message);
        }
      }

      cleanupResults.queues[name].cleaned = cleaned;
      cleanupResults.queues[name].wouldClean = wouldClean;
      cleanupResults.queues[name].errors = errors;

      if (cleanupResults.executeRemovals) {
        console.log(`  📊 Cleaned: ${cleaned}, Errors: ${errors}`);
      } else {
        console.log(`  📊 Identified for cleanup: ${wouldClean}, Errors: ${errors}`);
      }
    } catch (error) {
      console.error(`❌ Error processing ${name}:`, error.message);
      cleanupResults.queues[name].errors++;
      cleanupResults.totalErrors++;
    }
  }
}

function isTestJobToCleanup(job, config = BASE_CLEANUP_CONFIG) {
  const testFlowIds = config.testFlowIds || BASE_CLEANUP_CONFIG.testFlowIds;

  if (job.data && job.data.flowId) {
    return testFlowIds.some(testId => job.data.flowId.includes(testId));
  }

  if (job.data && job.data.runId) {
    return testFlowIds.some(testId => job.data.runId.includes(testId));
  }

  return testFlowIds.some(testId => job.id.includes(testId));
}

function isOldJob(job, config = BASE_CLEANUP_CONFIG) {
  if (!job.finishedOn) {
    return false;
  }

  const maxAge = config.maxAge || BASE_CLEANUP_CONFIG.maxAge;
  const jobAge = Date.now() - job.finishedOn;
  return jobAge > maxAge;
}

function generateCleanupReport(cleanupResults) {
  console.log('\n📋 CLEANUP REPORT');
  console.log('='.repeat(80));

  const duration = cleanupResults.duration || (Date.now() - cleanupResults.startTime);

  console.log('\n⏱️  Execution Summary:');
  console.log(`  Duration: ${(duration / 1000).toFixed(2)}s`);
  console.log(`  Mode: ${cleanupResults.mode}`);
  console.log(`  Dry Run: ${cleanupResults.dryRun}`);
  console.log(`  Execute Removals: ${cleanupResults.executeRemovals}`);
  console.log(`  Total Jobs Cleaned: ${cleanupResults.totalCleaned}`);
  if (!cleanupResults.executeRemovals && cleanupResults.totalWouldClean > 0) {
    console.log(`  Total Jobs Identified: ${cleanupResults.totalWouldClean}`);
  }
  console.log(`  Total Errors: ${cleanupResults.totalErrors}`);

  console.log('\n📊 Queue-by-Queue Results:');
  for (const [queueName, results] of Object.entries(cleanupResults.queues)) {
    console.log(`\n  ${queueName}:`);
    console.log(`    Before: ${results.before.failed} failed jobs`);
    if (cleanupResults.executeRemovals) {
      console.log(`    Cleaned: ${results.cleaned} jobs`);
    } else {
      console.log(`    Identified: ${results.wouldClean} jobs`);
    }
    console.log(`    Errors: ${results.errors}`);

    if (cleanupResults.executeRemovals && results.cleaned > 0 && results.before.failed > 0) {
      const reduction = ((results.cleaned / results.before.failed) * 100).toFixed(1);
      console.log(`    Reduction: ${reduction}%`);
    }
  }

  const totalBefore = Object.values(cleanupResults.queues)
    .reduce((sum, q) => sum + q.before.failed, 0);

  if (cleanupResults.executeRemovals && cleanupResults.totalCleaned > 0 && totalBefore > 0) {
    const overallReduction = ((cleanupResults.totalCleaned / totalBefore) * 100).toFixed(1);
    console.log('\n🎯 Overall Improvement:');
    console.log(`  Total Failed Jobs Before: ${totalBefore}`);
    console.log(`  Jobs Cleaned: ${cleanupResults.totalCleaned}`);
    console.log(`  Overall Reduction: ${overallReduction}%`);
  } else if (!cleanupResults.executeRemovals && cleanupResults.totalWouldClean > 0) {
    console.log('\n📝 Light Mode Summary:');
    console.log(`  Total Failed Jobs Before: ${totalBefore}`);
    console.log(`  Jobs Identified: ${cleanupResults.totalWouldClean}`);
  }

  if (cleanupResults.totalErrors > 0) {
    console.log(`\n⚠️  Errors Encountered: ${cleanupResults.totalErrors}`);
  } else {
    console.log('\n✅ No errors encountered');
  }
}

async function dryRun(mode = DEFAULT_MODE) {
  console.log('🧪 DRY RUN MODE - No changes will be made');
  console.log('='.repeat(80));

  try {
    await cleanupFailedJobs({
      mode,
      dryRun: true,
      executeRemovals: false,
      config: buildCleanupConfig(mode)
    });
  } catch (error) {
    console.error('❌ Dry run failed:', error.message);
  } finally {
    await Promise.all([
      dataIngestionQueue.close(),
      calculationQueue.close(),
      emailQueue.close(),
      healthCheckQueue.close()
    ]);
  }
}

module.exports.runLightCleanup = runLightCleanup;
module.exports.cleanupFailedJobs = cleanupFailedJobs;
module.exports.dryRun = dryRun;
module.exports.isTestJobToCleanup = isTestJobToCleanup;
module.exports.isOldJob = isOldJob;
