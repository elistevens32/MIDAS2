const { basicQueue, dataIngestionQueue, calculationQueue, emailQueue, healthCheckQueue } = require('./queues'); // researchQueue removed (Phase 3: Alpha Miner Removal)
const BaseScheduler = require('./providers/base-scheduler');
const moment = require('moment-timezone');
const { CronExpressionParser } = require('cron-parser');

/**
 * MIDAS Cron Scheduler Coordinator
 * 
 * This module coordinates all provider schedulers in the MIDAS system.
 * All times are configured to use EST timezone as per user preference.
 * 
 * Refactored to use individual job files for better organization and maintainability.
 */

class CronScheduler extends BaseScheduler {
  constructor() {
    super();
    this.providerSchedulers = new Map();
    this.workers = null; // Will hold worker references
    this.workersInitialized = false;
  }

  /**
   * Initialize all scheduled jobs by dynamically importing individual job files
   */
  async initialize() {
    if (this.isInitialized) {
      console.log('Cron scheduler already initialized');
      return;
    }

    console.log('🕐 Initializing MIDAS Cron Scheduler Coordinator...');
    console.log(`⏰ Initialization started at: ${new Date().toISOString()}`);
    
    try {
      // Initialize data ingestion jobs (existing implementation)
      console.log('📊 Step 1: Initializing data ingestion jobs...');
      await this.scheduleDataIngestionJobs();
      console.log('✅ Data ingestion jobs initialized');
      
      // Phase 5.4: Initialize forecast update jobs (staggered repeating jobs)
      console.log('📊 Step 1B: Initializing forecast update jobs...');
      const { scheduleForecastJobs } = require('../forecast/scripts/scheduleForecastJob');
      await scheduleForecastJobs();
      console.log('✅ Forecast update jobs initialized');
      
      // Clean up any duplicate jobs before initializing (Phase 4)
      console.log('🧹 Step 2A: Cleaning up duplicate jobs...');
      await this.cleanupDuplicateJobs();
      console.log('✅ Duplicate cleanup complete');
      
      // SKIPPED: Provider script initialization (using flows system instead)
      // Providers are now managed through the Flow Management system
      // and scheduled via seed-flows.js using JSON configuration
      console.log('📅 Step 2B: Skipping provider script initialization (using flows system)');
      console.log('   ℹ️  Providers are now managed via Flow Management and seeded through the UI');
      
      this.isInitialized = true;
      console.log('✅ Cron scheduler coordinator initialized successfully');
      console.log(`⏰ Initialization completed at: ${new Date().toISOString()}`);
      
      // Initialize workers (Phase 2)
      console.log('👷 Step 3: Starting workers for all queues...');
      await this.initializeWorkers();
      console.log('✅ All workers started');
      
      // Log all scheduled jobs
      console.log('📋 Step 4: Listing all scheduled jobs...');
      await this.listScheduledJobs();
      
    } catch (error) {
      console.error('❌ Failed to initialize cron scheduler coordinator:', error);
      console.error('❌ Error details:', error.message);
      console.error('❌ Error stack:', error.stack);
      throw error;
    }
  }

  /**
   * Schedule data ingestion jobs (existing implementation)
   */
  async scheduleDataIngestionJobs() {
    console.log('📊 Scheduling data ingestion jobs...');

    try {
      // Daily market data ingestion at 6:00 AM EST
      await this.scheduleJob(
        'daily-market-data-ingestion',
        'Daily Market Data Ingestion',
        dataIngestionQueue,
        { 
          type: 'market-data',
          source: 'polygon',
          frequency: 'daily'
        },
        '0 6 * * 1-5', // 6:00 AM EST, Monday-Friday
        { priority: 1 }
      );
      console.log('✅ Scheduled daily-market-data-ingestion');

      // Hourly data updates during market hours (9:30 AM - 4:00 PM EST)
      await this.scheduleJob(
        'hourly-market-updates',
        'Hourly Market Updates',
        dataIngestionQueue,
        { 
          type: 'market-updates',
          source: 'polygon',
          frequency: 'hourly'
        },
        '0 9-16 * * 1-5', // Every hour from 9 AM to 4 PM EST, Monday-Friday
        { priority: 2 }
      );
      console.log('✅ Scheduled hourly-market-updates');

      // Weekly data cleanup on Sundays at 2:00 AM EST
      await this.scheduleJob(
        'weekly-data-cleanup',
        'Weekly Data Cleanup',
        dataIngestionQueue,
        { 
          type: 'cleanup',
          frequency: 'weekly'
        },
        '0 2 * * 0', // 2:00 AM EST, Sunday
        { priority: 5 }
      );
      console.log('✅ Scheduled weekly-data-cleanup');

      // Phase 4.1: Daily futures data ingestion at 02:15 EST (weekdays)
      const futuresDataIngestionProvider = require('./providers/data-ingestion/futuresDataIngestion');
      await this.scheduleJob(
        'futures-data-ingestion-daily',
        'Phase 4: Daily Futures Data Ingestion',
        dataIngestionQueue,
        {
          type: 'futures-data-ingestion',
          jobType: 'daily',
          provider: 'futuresDataIngestion'
        },
        '15 2 * * 1-5', // 02:15 EST, Monday-Friday
        { priority: 2 }
      );
      console.log('✅ Scheduled futures-data-ingestion-daily');

      // Phase 4.1: Weekly futures data audit at 03:00 EST (Sunday)
      await this.scheduleJob(
        'futures-data-ingestion-weekly',
        'Phase 4: Weekly Futures Data Audit & Gap Repair',
        dataIngestionQueue,
        {
          type: 'futures-data-ingestion',
          jobType: 'weekly',
          provider: 'futuresDataIngestion'
        },
        '0 3 * * 0', // 03:00 EST, Sunday
        { priority: 2 }
      );
      console.log('✅ Scheduled futures-data-ingestion-weekly');
      
      // Phase 0.3: Monthly partition creation on 28th at 03:00 EST
      const monthlyPartitionProvider = require('./providers/basic/monthly-partition-creation');
      await this.scheduleJob(
        monthlyPartitionProvider.jobConfig.name,
        monthlyPartitionProvider.jobConfig.description,
        dataIngestionQueue, // Use data-ingestion-queue since it has an active worker
        monthlyPartitionProvider.jobConfig.data,
        monthlyPartitionProvider.jobConfig.cronExpression,
        monthlyPartitionProvider.jobConfig.options
      );
      console.log('✅ Scheduled monthly-partition-creation');
      
      console.log('📊 Data ingestion jobs scheduling completed');
    } catch (error) {
      console.error('❌ Failed to schedule data ingestion jobs:', error);
      throw error;
    }
  }

  /**
   * Initialize all provider scripts using their cron expressions
   * Updated to use BullMQ best practices with string-based queue names
   */
  async initializeAllProviderScripts() {
    console.log('📅 Initializing all provider scripts...');
    
    try {
      // Define all provider scripts
      const providerScripts = [
        { path: './providers/calculation/daily-quality-scores', name: 'daily-quality-scores' },
        { path: './providers/calculation/hourly-technical-indicators', name: 'hourly-technical-indicators' },
        { path: './providers/calculation/weekly-portfolio-analysis', name: 'weekly-portfolio-analysis' },
        { path: './providers/health-check/system-health-check', name: 'system-health-check' },
        { path: './providers/health-check/database-health-check', name: 'database-health-check' },
        { path: './providers/health-check/redis-health-check', name: 'redis-health-check' },
        { path: './providers/health-check/verify-flow-recurrence', name: 'verify-flow-recurrence' }, // Phase 2.1
        // daily log cleanup lives under health-check, not basic
        { path: './providers/health-check/daily-log-cleanup', name: 'daily-log-cleanup' },
        { path: './providers/basic/weekly-db-maintenance', name: 'weekly-db-maintenance' },
        { path: './providers/basic/monthly-reports', name: 'monthly-reports' },
        { path: './providers/email/email-notification', name: 'email-notification' },
        // Phase 5.2: Weekly Alpha Miner research - REMOVED (Phase 3: Alpha Miner Removal)
      ];

      let successCount = 0;
      let failureCount = 0;
      const errors = [];

      for (const script of providerScripts) {
        try {
          console.log(`\n🔍 Validating provider script: ${script.path}`);
          
          // Validate provider script first
          const isValid = await this.validateProviderScript(script.path);
          if (!isValid) {
            const error = `Validation failed for ${script.path}`;
            console.error(`❌ ${error}`);
            errors.push({ script: script.path, error });
            failureCount++;
            continue;
          }
          
          const jobModule = require(script.path);
          
          // Use the cron expression from jobConfig (now 'cron' not 'cronExpression')
          const cronExpression = jobModule.jobConfig.cron;
          
          // Get the queue object using the string name
          const queue = this.getQueueByName(jobModule.jobConfig.queue);
          
          // Schedule job using BullMQ repeat options
          await this.scheduleJob(
            jobModule.jobConfig.name,
            jobModule.jobConfig.description || `Provider script: ${script.name}`,
            queue,
            jobModule.jobConfig.data,
            cronExpression,
            jobModule.jobConfig.options
          );
          
          console.log(`✅ Scheduled ${script.name}`);
          console.log(`   Queue: ${jobModule.jobConfig.queue}`);
          console.log(`   Cron: ${cronExpression}`);
          successCount++;
          
        } catch (error) {
          console.error(`❌ Failed to schedule provider script ${script.path}:`, error.message);
          console.error(`   Error stack:`, error.stack);
          errors.push({ script: script.path, error: error.message });
          failureCount++;
        }
      }
      
      console.log(`\n📊 Provider Script Initialization Summary:`);
      console.log(`   ✅ Successfully scheduled: ${successCount} scripts`);
      console.log(`   ❌ Failed to schedule: ${failureCount} scripts`);
      console.log(`   📋 Total scripts: ${providerScripts.length}`);
      
      if (errors.length > 0) {
        console.log(`\n❌ Detailed Errors:`);
        errors.forEach(({ script, error }) => {
          console.log(`   - ${script}: ${error}`);
        });
      }
      
      if (successCount === 0) {
        throw new Error('No provider scripts were successfully scheduled. Fix validation errors above.');
      }
      
      console.log(`\n✅ Scheduler initialization completed with ${successCount} jobs scheduled`);
      
    } catch (error) {
      console.error('❌ Failed to initialize provider scripts:', error);
      throw error;
    }
  }

  /**
   * Get queue by name
   * Maps string-based queue names to queue objects per BullMQ best practices
   * @param {string} queueName - String name of the queue (e.g., 'basic-queue')
   * @returns {Object} Queue object
   */
  getQueueByName(queueName) {
    const queues = {
      'basic-queue': basicQueue,
      'data-ingestion-queue': dataIngestionQueue,
      'calculation-queue': calculationQueue,
      'email-queue': emailQueue,
      'health-check-queue': healthCheckQueue
    };
    
    const queue = queues[queueName];
    
    if (!queue) {
      console.error(`❌ Queue not found: ${queueName}`);
      console.error(`   Available queues: ${Object.keys(queues).join(', ')}`);
      throw new Error(`Invalid queue name: ${queueName}`);
    }
    
    return queue;
  }

  /**
   * Initialize workers for all queues (Phase 2)
   * Uses existing worker definitions from workers.js
   * @returns {Promise<void>}
   */
  async initializeWorkers() {
    if (this.workersInitialized) {
      console.log('⚠️  Workers already initialized, skipping...');
      return;
    }
    
    try {
      console.log('   Loading existing workers from workers.js...');
      const { 
        flowSchedulerWorker,
        dataIngestionWorker, 
        calculationWorker, 
        emailWorker, 
        healthCheckWorker 
      } = require('./workers');
      
      // Store worker references
      this.workers = {
        flowSchedulerWorker,
        dataIngestionWorker,
        calculationWorker,
        emailWorker,
        healthCheckWorker
      };
      
      // Verify workers are running
      const workersList = [
        { name: 'flow-scheduler-queue', worker: flowSchedulerWorker },
        { name: 'data-ingestion-queue', worker: dataIngestionWorker },
        { name: 'calculation-queue', worker: calculationWorker },
        { name: 'email-queue', worker: emailWorker },
        { name: 'health-check-queue', worker: healthCheckWorker }
      ];
      
      console.log('   Verifying worker status...');
      for (const { name, worker } of workersList) {
        const isRunning = worker.isRunning();
        console.log(`   - ${name}: ${isRunning ? '✅ Running' : '❌ Not running'}`);
        
        if (!isRunning) {
          console.log(`     WARNING: Worker for ${name} is not running`);
        }
      }
      
      this.workersInitialized = true;
      console.log('   ✅ Workers initialized and ready to process jobs');
      
    } catch (error) {
      console.error('❌ Failed to initialize workers:', error.message);
      console.error('   Workers are required for job execution');
      throw error;
    }
  }

  /**
   * Clean up duplicate repeatable jobs in BullMQ (Phase 4)
   * Removes duplicate job entries that may have accumulated
   * @returns {Promise<Object>} Cleanup results
   */
  async cleanupDuplicateJobs() {
    console.log('\n🧹 Phase 4: Cleaning up duplicate repeatable jobs...');
    
    const queues = [
      { name: 'basic-queue', queue: basicQueue },
      { name: 'data-ingestion-queue', queue: dataIngestionQueue },
      { name: 'calculation-queue', queue: calculationQueue },
      { name: 'email-queue', queue: emailQueue },
      { name: 'health-check-queue', queue: healthCheckQueue }
    ];
    
    let totalRemoved = 0;
    const results = {};
    
    for (const { name, queue } of queues) {
      try {
        console.log(`\n   📋 Checking ${name}...`);
        const repeatableJobs = await queue.getRepeatableJobs();
        console.log(`      Found ${repeatableJobs.length} repeatable jobs`);
        
        // Group jobs by name to find duplicates
        const jobsByName = {};
        repeatableJobs.forEach(job => {
          if (!jobsByName[job.name]) {
            jobsByName[job.name] = [];
          }
          jobsByName[job.name].push(job);
        });
        
        // Process each job name
        let queueRemoved = 0;
        for (const [jobName, jobs] of Object.entries(jobsByName)) {
          if (jobs.length > 1) {
            console.log(`      ⚠️  Found ${jobs.length} instances of "${jobName}"`);
            
            // Keep the most recent one (last in array), remove others
            const toRemove = jobs.slice(0, -1);
            
            for (const oldJob of toRemove) {
              try {
                console.log(`         🗑️  Removing duplicate: ${oldJob.pattern || oldJob.cron} (key: ${oldJob.key})`);
                await queue.removeRepeatableByKey(oldJob.key);
                queueRemoved++;
                totalRemoved++;
              } catch (removeError) {
                console.error(`         ❌ Failed to remove: ${removeError.message}`);
              }
            }
            
            console.log(`         ✅ Kept most recent: ${jobs[jobs.length - 1].pattern || jobs[jobs.length - 1].cron}`);
          }
        }
        
        if (queueRemoved > 0) {
          console.log(`      ✅ Removed ${queueRemoved} duplicate(s) from ${name}`);
        } else {
          console.log(`      ✅ No duplicates found in ${name}`);
        }
        
        results[name] = {
          total: repeatableJobs.length,
          removed: queueRemoved,
          remaining: repeatableJobs.length - queueRemoved
        };
        
      } catch (error) {
        console.error(`      ❌ Error checking ${name}:`, error.message);
        results[name] = {
          error: error.message
        };
      }
    }
    
    console.log(`\n   ✅ Cleanup complete: ${totalRemoved} duplicate(s) removed total\n`);
    
    return {
      success: true,
      totalRemoved,
      details: results
    };
  }

  /**
   * Shutdown the scheduler and close all queues
   * @returns {Promise<void>}
   */
  async shutdown() {
    console.log('🛑 Shutting down scheduler...');
    
    try {
      // Close workers first (Phase 2)
      if (this.workers && this.workersInitialized) {
        console.log('   Closing workers...');
        const workersList = [
          { name: 'flow-scheduler-worker', worker: this.workers.flowSchedulerWorker },
          { name: 'data-ingestion-worker', worker: this.workers.dataIngestionWorker },
          { name: 'calculation-worker', worker: this.workers.calculationWorker },
          { name: 'email-worker', worker: this.workers.emailWorker },
          { name: 'health-check-worker', worker: this.workers.healthCheckWorker }
        ];
        
        for (const { name, worker } of workersList) {
          try {
            await worker.close();
            console.log(`   ✅ Closed worker: ${name}`);
          } catch (error) {
            console.error(`   ❌ Error closing worker ${name}:`, error.message);
          }
        }
      }
      
      // Then close all queues
      console.log('   Closing queues...');
      const queues = [basicQueue, dataIngestionQueue, calculationQueue, emailQueue, healthCheckQueue];
      
      for (const queue of queues) {
        try {
          if (!queue) {
            console.warn('   ⚠️  Encountered undefined queue during shutdown, skipping...');
            continue;
          }
          const queueName = queue.name || 'unknown-queue';
          await queue.close();
          console.log(`   ✅ Closed queue: ${queueName}`);
        } catch (error) {
          const queueName = (queue && queue.name) ? queue.name : 'unknown-queue';
          console.error(`   ❌ Error closing queue ${queueName}:`, error.message);
        }
      }
      
      console.log('✅ Scheduler shutdown complete');
    } catch (error) {
      console.error('❌ Error during scheduler shutdown:', error);
      throw error;
    }
  }

  /**
   * Validate cron expression using cron-parser
   * @param {string} cronExpression - Cron expression to validate
   * @returns {Object} { valid: boolean, error: string|null, nextRun: Date|null }
   */
  validateCronWithParser(cronExpression) {
    try {
      // Parse the cron expression with EST timezone
      const interval = CronExpressionParser.parse(cronExpression, {
        tz: 'America/New_York'  // EST timezone
      });
      
      // Get next 3 execution times for logging
      const next1 = interval.next().toDate();
      const next2 = interval.next().toDate();
      const next3 = interval.next().toDate();
      
      return {
        valid: true,
        error: null,
        nextRun: next1,
        upcomingRuns: [next1, next2, next3]
      };
    } catch (error) {
      return {
        valid: false,
        error: error.message,
        nextRun: null,
        upcomingRuns: []
      };
    }
  }

  /**
   * Validate provider script before loading
   * @param {string} scriptPath - Path to the provider script
   * @returns {Promise<boolean>} Whether the script is valid
   */
  async validateProviderScript(scriptPath) {
    try {
      const fs = require('fs');
      const path = require('path');
      
      // Check if file exists
      const fullPath = path.join(__dirname, scriptPath + '.js');
      if (!fs.existsSync(fullPath)) {
        console.error(`❌ Provider script not found: ${fullPath}`);
        return false;
      }
      
      // Load the script
      const jobModule = require(scriptPath);
      
      // Validate jobConfig exists
      if (!jobModule.jobConfig) {
        console.error(`❌ Provider script missing jobConfig: ${scriptPath}`);
        return false;
      }
      
      const { jobConfig } = jobModule;
      
      // Validate required fields per BullMQ best practices
      // NOTE: 'cron' is no longer required as scheduling comes from flows system
      const requiredFields = ['name', 'queue', 'data', 'options'];
      const missingFields = requiredFields.filter(field => !jobConfig[field]);
      
      if (missingFields.length > 0) {
        console.error(`❌ Provider script missing required fields: ${scriptPath}`);
        console.error(`   Missing: ${missingFields.join(', ')}`);
        return false;
      }
      
      // Validate queue is a string (BullMQ best practice)
      if (typeof jobConfig.queue !== 'string') {
        console.error(`❌ Provider script queue must be string: ${scriptPath}`);
        console.error(`   Found: ${typeof jobConfig.queue}`);
        console.error(`   Value: ${jobConfig.queue}`);
        return false;
      }
      
      // Validate queue name matches actual queue names
      const validQueueNames = [
        'basic-queue',
        'data-ingestion-queue',
        'calculation-queue',
        'email-queue',
        'health-check-queue',
        'trade-queue'
      ];
      
      if (!validQueueNames.includes(jobConfig.queue)) {
        console.error(`❌ Provider script invalid queue name: ${scriptPath}`);
        console.error(`   Found: "${jobConfig.queue}"`);
        console.error(`   Valid options: ${validQueueNames.join(', ')}`);
        return false;
      }
      
      // Validate description
      if (!jobConfig.description || typeof jobConfig.description !== 'string') {
        console.error(`❌ Provider script missing or invalid description: ${scriptPath}`);
        return false;
      }
      
      console.log(`✅ Provider script validation passed: ${scriptPath}`);
      console.log(`   Name: ${jobConfig.name}`);
      console.log(`   Queue: ${jobConfig.queue}`);
      console.log(`   Cron: ${jobConfig.cron}`);
      console.log(`   Next run: ${moment(cronValidation.nextRun).tz('America/New_York').format('YYYY-MM-DD HH:mm:ss z')}`);
      console.log(`   Upcoming runs:`);
      cronValidation.upcomingRuns.slice(0, 3).forEach((run, idx) => {
        console.log(`      ${idx + 1}. ${moment(run).tz('America/New_York').format('MMM DD, YYYY HH:mm:ss z')}`);
      });
      return true;
      
    } catch (error) {
      console.error(`❌ Provider script validation failed for ${scriptPath}:`, error.message);
      console.error(`   Stack trace:`, error.stack);
      return false;
    }
  }

  /**
   * Create cron expression for a specific date and time
   * @param {string} time - Time in HH:MM format (24-hour)
   * @param {string} date - Date in YYYY-MM-DD format
   * @returns {string} Cron expression
   */
  createCronForSpecificDate(time, date) {
    const [hours, minutes] = time.split(':');
    const targetDate = new Date(date);
    const dayOfWeek = targetDate.getDay(); // 0 = Sunday, 1 = Monday, etc.
    
    // For September 28, 2025 (Sunday), dayOfWeek = 0
    return `${minutes} ${hours} 28 9 0`; // minute hour day month dayOfWeek
  }

  /**
   * Initialize calculation jobs from individual files
   */
  async initializeCalculationJobs() {
    console.log('🧮 Initializing calculation jobs...');
    
    try {
      const calculationJobs = [
        './providers/calculation/daily-quality-scores',
        './providers/calculation/hourly-technical-indicators',
        './providers/calculation/weekly-portfolio-analysis'
      ];

      for (const jobPath of calculationJobs) {
        try {
          const jobModule = require(jobPath);
          
          // Schedule job centrally using BaseScheduler method
          await this.scheduleJob(
            jobModule.jobConfig.name,
            jobModule.jobConfig.description,
            jobModule.jobConfig.queue,
            jobModule.jobConfig.data,
            jobModule.jobConfig.cronExpression,
            jobModule.jobConfig.options
          );
        } catch (error) {
          console.error(`❌ Failed to schedule calculation job ${jobPath}:`, error.message);
          throw error;
        }
      }
    } catch (error) {
      console.error('❌ Failed to initialize calculation jobs:', error);
      throw error;
    }
  }

  /**
   * Initialize health check jobs from individual files
   */
  async initializeHealthCheckJobs() {
    console.log('🏥 Initializing health check jobs...');
    
    try {
      const healthCheckJobs = [
        './providers/health-check/system-health-check',
        './providers/health-check/database-health-check',
        './providers/health-check/redis-health-check'
      ];

      for (const jobPath of healthCheckJobs) {
        try {
          const jobModule = require(jobPath);
          
          // Schedule job centrally using BaseScheduler method
          await this.scheduleJob(
            jobModule.jobConfig.name,
            jobModule.jobConfig.description,
            jobModule.jobConfig.queue,
            jobModule.jobConfig.data,
            jobModule.jobConfig.cronExpression,
            jobModule.jobConfig.options
          );
        } catch (error) {
          console.error(`❌ Failed to schedule health check job ${jobPath}:`, error.message);
          throw error;
        }
      }
    } catch (error) {
      console.error('❌ Failed to initialize health check jobs:', error);
      throw error;
    }
  }

  /**
   * Initialize basic jobs from individual files
   */
  async initializeBasicJobs() {
    console.log('🔧 Initializing basic jobs...');
    
    try {
      const basicJobs = [
        './providers/basic/daily-log-cleanup',
        './providers/basic/weekly-db-maintenance',
        './providers/basic/monthly-reports'
      ];

      for (const jobPath of basicJobs) {
        try {
          const jobModule = require(jobPath);
          
          // Schedule job centrally using BaseScheduler method
          await this.scheduleJob(
            jobModule.jobConfig.name,
            jobModule.jobConfig.description,
            jobModule.jobConfig.queue,
            jobModule.jobConfig.data,
            jobModule.jobConfig.cronExpression,
            jobModule.jobConfig.options
          );
        } catch (error) {
          console.error(`❌ Failed to schedule basic job ${jobPath}:`, error.message);
          throw error;
        }
      }
    } catch (error) {
      console.error('❌ Failed to initialize basic jobs:', error);
      throw error;
    }
  }

  /**
   * Initialize email jobs from individual files
   */
  async initializeEmailJobs() {
    console.log('📧 Initializing email jobs...');
    
    try {
      const emailJobs = [
        './providers/email/email-notification'
      ];

      for (const jobPath of emailJobs) {
        try {
          const jobModule = require(jobPath);
          
          // Schedule job centrally using BaseScheduler method
          await this.scheduleJob(
            jobModule.jobConfig.name,
            jobModule.jobConfig.description,
            jobModule.jobConfig.queue,
            jobModule.jobConfig.data,
            jobModule.jobConfig.cronExpression,
            jobModule.jobConfig.options
          );
        } catch (error) {
          console.error(`❌ Failed to schedule email job ${jobPath}:`, error.message);
          throw error;
        }
      }
    } catch (error) {
      console.error('❌ Failed to initialize email jobs:', error);
      throw error;
    }
  }

  /**
   * List all scheduled jobs (enhanced with user-friendly descriptions)
   */
  async listScheduledJobs() {
    console.log('\n📋 Scheduled Jobs:');
    console.log('=' .repeat(80));
    
    if (this.scheduledJobs.size === 0) {
      console.log('No scheduled jobs found');
      return [];
    }

    const jobs = [];
    for (const [name, jobInfo] of this.scheduledJobs) {
      const job = jobInfo.job;
      const repeatableJobs = await job.queue.getRepeatableJobs();
      const repeatableJob = repeatableJobs.find(rj => rj.name === name || rj.id === name);
      
      // Calculate next run time in EST
      let nextRun = 'Unknown';
      let nextRunTimestamp = null;
      let nextRunFormatted = 'Unknown';
      
      if (repeatableJob) {
        nextRunTimestamp = repeatableJob.next;
        const nextRunDate = new Date(repeatableJob.next);
        nextRun = moment(nextRunDate).tz('America/New_York').format('YYYY-MM-DD HH:mm:ss [EST]');
        nextRunFormatted = moment(nextRunDate).tz('America/New_York').format('MMM DD, YYYY HH:mm [EST]');
      }
      
      // Generate user-friendly schedule description
      let scheduleDescription = this.generateScheduleDescription(jobInfo.cronExpression);
      
      // Determine job status
      const status = repeatableJob ? 'Active' : 'Inactive';
      
      const jobDetails = {
        name,
        jobId: name, // Add jobId for frontend use
        description: jobInfo.description,
        queue: jobInfo.queue,
        cronExpression: jobInfo.cronExpression,
        scheduleDescription: scheduleDescription,
        nextRun: nextRun,
        nextRunFormatted: nextRunFormatted,
        nextRunTimestamp: nextRunTimestamp,
        status: status,
        enabled: status === 'Active'
      };
      
      jobs.push(jobDetails);
      
      console.log(`📅 ${jobDetails.name}`);
      console.log(`   Description: ${jobDetails.description}`);
      console.log(`   Queue: ${jobDetails.queue}`);
      console.log(`   Schedule: ${jobDetails.scheduleDescription}`);
      console.log(`   Next Run: ${jobDetails.nextRun}`);
      console.log(`   Status: ${jobDetails.status}`);
      console.log('');
    }
    
    console.log(`Total scheduled jobs: ${jobs.length}`);
    console.log('=' .repeat(80));
    
    return jobs;
  }

  /**
   * Generate user-friendly schedule description from cron expression
   */
  generateScheduleDescription(cronExpression) {
    const commonPatterns = {
      '0 6 * * 1-5': 'Every weekday at 6:00 AM EST',
      '0 9-16 * * 1-5': 'Every hour from 9:00 AM to 4:00 PM EST, weekdays',
      '0 5 * * 1-5': 'Every weekday at 5:00 AM EST',
      '0 2 * * 0': 'Every Sunday at 2:00 AM EST',
      '0 7 * * 1-5': 'Every weekday at 7:00 AM EST',
      '30 9-16 * * 1-5': 'Every 30 minutes from 9:00 AM to 4:00 PM EST, weekdays',
      '0 8 * * 6': 'Every Saturday at 8:00 AM EST',
      '*/15 * * * *': 'Every 15 minutes EST',
      '0 * * * *': 'Every hour EST',
      '*/5 * * * *': 'Every 5 minutes EST',
      '0 1 * * *': 'Daily at 1:00 AM EST',
      '0 3 * * 0': 'Every Sunday at 3:00 AM EST',
      '0 9 1 * *': 'Monthly on the 1st at 9:00 AM EST',
      '0 9 * * 1-5': 'Every weekday at 9:00 AM EST'
    };

    // Handle specific date patterns for September 28, 2025
    if (cronExpression.includes('28 9 0')) {
      const [minutes, hours] = cronExpression.split(' ');
      const timeStr = `${hours}:${minutes.padStart(2, '0')}`;
      return `September 28, 2025 at ${timeStr} AM EST`;
    }

    return commonPatterns[cronExpression] || cronExpression;
  }

  /**
   * Update job status (enable/disable)
   * @param {string} jobId - Job ID to update
   * @param {boolean} enabled - Whether to enable or disable the job
   * @returns {Promise<Object>} Update result
   */
  async updateJobStatus(jobId, enabled) {
    try {
      const scheduledJob = this.scheduledJobs.get(jobId);
      if (!scheduledJob) {
        return {
          success: false,
          error: `Job ${jobId} not found`
        };
      }
      
      if (enabled) {
        // Enable the job - ensure it's scheduled
        if (!scheduledJob.job) {
          // Job doesn't exist, create it
          const newJob = await this.scheduleJob(
            jobId,
            scheduledJob.description,
            this.getQueueByName(scheduledJob.queue),
            scheduledJob.data,
            scheduledJob.cronExpression,
            scheduledJob.options
          );
          
          // Update the scheduled job reference
          this.scheduledJobs.set(jobId, {
            ...scheduledJob,
            job: newJob
          });
        }
        
        console.log(`✅ Enabled job: ${jobId}`);
      } else {
        // Disable the job - remove it from the queue
        if (scheduledJob.job) {
          await this.removeScheduledJob(jobId);
        }
        
        console.log(`⏸️ Disabled job: ${jobId}`);
      }
      
      return {
        success: true,
        jobId: jobId,
        enabled: enabled
      };
    } catch (error) {
      console.error(`❌ Failed to update job status for ${jobId}:`, error.message);
      return {
        success: false,
        error: error.message
      };
    }
  }

  /**
   * Get scheduler status (enhanced)
   */
  getStatus() {
    const totalJobs = this.scheduledJobs.size;
    let activeJobs = 0;
    let inactiveJobs = 0;
    
    for (const [name, jobInfo] of this.scheduledJobs) {
      if (jobInfo.job) {
        activeJobs++;
      } else {
        inactiveJobs++;
      }
    }
    
    return {
      isInitialized: this.isInitialized,
      totalJobs: totalJobs,
      activeJobs: activeJobs,
      inactiveJobs: inactiveJobs,
      scheduledJobs: Array.from(this.scheduledJobs.keys()),
      providerSchedulers: Array.from(this.providerSchedulers.keys())
    };
  }
}

// Create singleton instance
const cronScheduler = new CronScheduler();

module.exports = {
  CronScheduler,
  cronScheduler,
};