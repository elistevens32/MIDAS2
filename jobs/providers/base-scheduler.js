const { basicQueue, dataIngestionQueue, calculationQueue, emailQueue, healthCheckQueue } = require('../queues'); // researchQueue removed (Phase 3: Alpha Miner Removal)
const moment = require('moment-timezone');

/**
 * Base Scheduler Class
 * 
 * Common functionality for all provider schedulers in the MIDAS system.
 * All times are configured to use EST timezone as per user preference.
 */
class BaseScheduler {
  constructor() {
    this.scheduledJobs = new Map();
    this.isInitialized = false;
  }

  /**
   * Get queue instance by name (Phase 4)
   * @param {string} queueName - Queue name
   * @returns {Queue} Queue instance
   */
  getQueueByName(queueName) {
    const queues = {
      'basic-queue': basicQueue,
      'data-ingestion-queue': dataIngestionQueue,
      'calculation-queue': calculationQueue,
      'email-queue': emailQueue,
      'health-check-queue': healthCheckQueue,
      // 'research-queue': researchQueue // REMOVED (Phase 3: Alpha Miner Removal)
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
   * Schedule a single job
   * @param {string} name - Job name/ID
   * @param {string} description - Job description
   * @param {Queue} queue - BullMQ queue instance
   * @param {Object} data - Job data payload
   * @param {string} cronExpression - Cron expression for scheduling
   * @param {Object} options - Additional job options
   * @returns {Promise<Job>} The scheduled job
   */
  async scheduleJob(name, description, queue, data, cronExpression, options = {}) {
    try {
      const jobOptions = {
        repeat: {
          cron: cronExpression,
          tz: 'America/New_York', // EST timezone
          limit: 100, // Prevent infinite backlog
        },
        jobId: name, // Prevent duplicates
        priority: options.priority || 5,
        attempts: options.attempts || 3,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
        ...options,
      };

      const job = await queue.add(name, {
        ...data,
        description,
        scheduledAt: new Date().toISOString(),
        cronExpression,
        timezone: 'America/New_York'
      }, jobOptions);

      this.scheduledJobs.set(name, {
        job,
        description,
        queue: queue.name,
        cronExpression,
        data,
        options
      });

      console.log(`✅ Scheduled: ${description} (${cronExpression})`);
      return job;

    } catch (error) {
      console.error(`❌ Failed to schedule ${name}:`, error.message);
      throw error;
    }
  }

  /**
   * Remove a scheduled job
   * @param {string} name - Job name/ID to remove
   * @returns {Promise<boolean>} Success status
   */
  async removeScheduledJob(name) {
    try {
      const scheduledJob = this.scheduledJobs.get(name);
      if (scheduledJob) {
        // For repeatable jobs, we need to remove them using the queue's removeRepeatable method
        const queue = scheduledJob.job.queue;
        const repeatableJobs = await queue.getRepeatableJobs();
        const repeatableJob = repeatableJobs.find(rj => rj.name === name || rj.id === name);
        
        if (repeatableJob) {
          await queue.removeRepeatable(repeatableJob.name, repeatableJob);
        }
        
        this.scheduledJobs.delete(name);
        console.log(`🗑️ Removed scheduled job: ${name}`);
        return true;
      } else {
        console.log(`⚠️ Scheduled job not found: ${name}`);
        return false;
      }
    } catch (error) {
      console.error(`❌ Failed to remove scheduled job ${name}:`, error.message);
      throw error;
    }
  }

  /**
   * Get all scheduled jobs with details
   * @returns {Promise<Array>} Array of job details
   */
  async getScheduledJobs() {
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
      if (repeatableJob) {
        const nextRunDate = new Date(repeatableJob.next);
        nextRun = moment(nextRunDate).tz('America/New_York').format('YYYY-MM-DD HH:mm:ss z');
      }
      
      const jobDetails = {
        name,
        description: jobInfo.description,
        queue: jobInfo.queue,
        cronExpression: jobInfo.cronExpression,
        nextRun: nextRun,
        nextRunTimestamp: repeatableJob ? repeatableJob.next : null,
        status: repeatableJob ? 'Active' : 'Inactive',
        enabled: repeatableJob ? true : false
      };
      
      jobs.push(jobDetails);
      
      console.log(`📅 ${jobDetails.name}`);
      console.log(`   Description: ${jobDetails.description}`);
      console.log(`   Queue: ${jobDetails.queue}`);
      console.log(`   Schedule: ${jobDetails.cronExpression}`);
      console.log(`   Next Run: ${jobDetails.nextRun}`);
      console.log(`   Status: ${jobDetails.status}`);
      console.log('');
    }
    
    console.log(`Total scheduled jobs: ${jobs.length}`);
    console.log('=' .repeat(80));
    
    return jobs;
  }

  /**
   * Get scheduler status
   * @returns {Object} Status information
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
      scheduledJobs: Array.from(this.scheduledJobs.keys())
    };
  }

  /**
   * Update a scheduled job's configuration (Phase 4 - Enhanced)
   * Properly removes old job and adds new one to prevent duplicates
   * @param {string} jobId - Job ID to update
   * @param {Object} updates - Updates to apply
   * @returns {Promise<Object>} Update result
   */
  async updateScheduledJob(jobId, updates) {
    try {
      console.log(`\n🔄 Updating scheduled job: ${jobId}`);
      console.log(`   New cron expression: ${updates.cronExpression}`);
      
      const scheduledJob = this.scheduledJobs.get(jobId);
      if (!scheduledJob) {
        console.error(`   ❌ Job not found in scheduler memory`);
        return {
          success: false,
          error: `Job ${jobId} not found`
        };
      }
      
      console.log(`   Old cron expression: ${scheduledJob.cronExpression || 'N/A'}`);
      
      // Step 1: Get the queue instance (Phase 4 - always use getQueueByName)
      console.log(`   scheduledJob.queue: ${scheduledJob.queue}`);
      
      // Always get queue by name since scheduledJob.queue is stored as a string
      const queue = this.getQueueByName(scheduledJob.queue);
      
      if (!queue) {
        console.error(`   ❌ Queue not found: ${scheduledJob.queue}`);
        return {
          success: false,
          error: `Queue ${scheduledJob.queue} not found`
        };
      }
      
      console.log(`   Queue: ${queue.name}`);
      
      // Step 2: Remove ALL old repeatable jobs with this jobId (Phase 4)
      console.log(`   📋 Checking for existing repeatable jobs...`);
      const repeatableJobs = await queue.getRepeatableJobs();
      const matchingJobs = repeatableJobs.filter(rj => rj.name === jobId || rj.id === jobId);
      
      console.log(`   Found ${matchingJobs.length} existing repeatable job(s) for ${jobId}`);
      
      for (const oldJob of matchingJobs) {
        try {
          console.log(`   🗑️  Removing old repeatable job:`);
          console.log(`      - Name: ${oldJob.name}`);
          console.log(`      - Pattern: ${oldJob.pattern || oldJob.cron}`);
          console.log(`      - Key: ${oldJob.key}`);
          
          // Remove using the exact job configuration
          await queue.removeRepeatableByKey(oldJob.key);
          console.log(`   ✅ Successfully removed old repeatable job`);
        } catch (removeError) {
          console.error(`   ⚠️  Error removing old job (continuing anyway):`, removeError.message);
          // Continue even if removal fails - we'll add the new job
        }
      }
      
      // Step 3: Validate no duplicates remain (Phase 4)
      const afterRemoval = await queue.getRepeatableJobs();
      const stillExists = afterRemoval.filter(rj => rj.name === jobId || rj.id === jobId);
      
      if (stillExists.length > 0) {
        console.warn(`   ⚠️  Warning: ${stillExists.length} old job(s) still exist after removal`);
        stillExists.forEach(job => {
          console.warn(`      - ${job.name}: ${job.pattern || job.cron} (key: ${job.key})`);
        });
      } else {
        console.log(`   ✅ Confirmed: All old jobs removed from BullMQ`);
      }
      
      // Step 4: Create new job with updated configuration
      console.log(`   ➕ Adding new job with updated schedule...`);
      const newJob = await this.scheduleJob(
        jobId,
        updates.description || scheduledJob.description,
        queue,
        scheduledJob.data,
        updates.cronExpression,
        { ...scheduledJob.options, ...updates.options }
      );
      
      console.log(`   ✅ New job scheduled successfully`);
      
      // Step 5: Verify the new job was added (Phase 4)
      const finalCheck = await queue.getRepeatableJobs();
      const newJobExists = finalCheck.find(rj => rj.name === jobId);
      
      if (newJobExists) {
        console.log(`   ✅ Verification: New job exists in BullMQ`);
        console.log(`      - Pattern: ${newJobExists.pattern || newJobExists.cron}`);
        console.log(`      - Key: ${newJobExists.key}`);
      } else {
        console.warn(`   ⚠️  Warning: New job not found in BullMQ repeatable jobs list`);
      }
      
      console.log(`✅ Job update complete: ${jobId}\n`);
      
      return {
        success: true,
        job: newJob,
        oldJobsRemoved: matchingJobs.length,
        newJobScheduled: true
      };
    } catch (error) {
      console.error(`❌ Failed to update job ${jobId}:`, error.message);
      console.error(`   Stack trace:`, error.stack);
      return {
        success: false,
        error: error.message
      };
    }
  }

  /**
   * Enable or disable a scheduled job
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
        // Disable the job - remove it from the queue but keep the job info
        if (scheduledJob.job) {
          const queue = scheduledJob.job.queue;
          const repeatableJobs = await queue.getRepeatableJobs();
          const repeatableJob = repeatableJobs.find(rj => rj.name === jobId || rj.id === jobId);
          
          if (repeatableJob) {
            await queue.removeRepeatable(repeatableJob.name, repeatableJob);
          }
          
          // Update the scheduled job to remove the job reference but keep the info
          this.scheduledJobs.set(jobId, {
            ...scheduledJob,
            job: undefined
          });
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
   * Pause all scheduled jobs
   * @returns {Promise<void>}
   */
  async pauseAllScheduledJobs() {
    console.log('⏸️ Pausing all scheduled jobs...');
    
    for (const [name, jobInfo] of this.scheduledJobs) {
      try {
        // For repeatable jobs, we need to remove them using the queue's removeRepeatable method
        const queue = jobInfo.job.queue;
        const repeatableJobs = await queue.getRepeatableJobs();
        const repeatableJob = repeatableJobs.find(rj => rj.name === name || rj.id === name);
        
        if (repeatableJob) {
          await queue.removeRepeatable(repeatableJob.name, repeatableJob);
        }
        
        console.log(`⏸️ Paused: ${name}`);
      } catch (error) {
        console.error(`❌ Failed to pause ${name}:`, error.message);
      }
    }
    
    this.scheduledJobs.clear();
    console.log('✅ All scheduled jobs paused');
  }

  /**
   * Resume all scheduled jobs
   * @returns {Promise<void>}
   */
  async resumeAllScheduledJobs() {
    console.log('▶️ Resuming all scheduled jobs...');
    
    if (this.isInitialized) {
      await this.initialize();
    } else {
      console.log('⚠️ Scheduler not initialized, initializing now...');
      await this.initialize();
    }
  }

  /**
   * Get queue instance by name
   * @param {string} queueName - Queue name
   * @returns {Queue} Queue instance
   */
  getQueueByName(queueName) {
    const queueMap = {
      'basic-queue': basicQueue,
      'data-ingestion-queue': dataIngestionQueue,
      'calculation-queue': calculationQueue,
      'email-queue': emailQueue,
      'health-check-queue': healthCheckQueue
    };
    
    return queueMap[queueName] || basicQueue;
  }

  /**
   * Validate cron expression
   * @param {string} cronExpression - Cron expression to validate
   * @returns {boolean} Whether the expression is valid
   */
  validateCronExpression(cronExpression) {
    try {
      const parts = cronExpression.trim().split(/\s+/);
      if (parts.length !== 5) {
        return false;
      }
      
      // Basic validation - check if all parts are valid
      const [minute, hour, day, month, dayOfWeek] = parts;
      
      // Validate minute (0-59 or * or */n or n-m or n,m)
      if (!this.validateCronField(minute, 0, 59)) return false;
      
      // Validate hour (0-23 or * or */n or n-m or n,m)
      if (!this.validateCronField(hour, 0, 23)) return false;
      
      // Validate day (1-31 or * or */n or n-m or n,m)
      if (!this.validateCronField(day, 1, 31)) return false;
      
      // Validate month (1-12 or * or */n or n-m or n,m)
      if (!this.validateCronField(month, 1, 12)) return false;
      
      // Validate day of week (0-7 or * or */n or n-m or n,m)
      if (!this.validateCronField(dayOfWeek, 0, 7)) return false;
      
      return true;
    } catch (error) {
      return false;
    }
  }

  /**
   * Validate a single cron field
   * @param {string} field - Field to validate
   * @param {number} min - Minimum value
   * @param {number} max - Maximum value
   * @returns {boolean} Whether the field is valid
   */
  validateCronField(field, min, max) {
    if (field === '*') return true;
    
    // Handle */n format
    if (field.startsWith('*/')) {
      const interval = parseInt(field.substring(2));
      return !isNaN(interval) && interval > 0 && interval <= max;
    }
    
    // Handle n-m format
    if (field.includes('-')) {
      const [start, end] = field.split('-');
      const startNum = parseInt(start);
      const endNum = parseInt(end);
      return !isNaN(startNum) && !isNaN(endNum) && 
             startNum >= min && endNum <= max && startNum <= endNum;
    }
    
    // Handle n,m format
    if (field.includes(',')) {
      const values = field.split(',');
      return values.every(value => {
        const num = parseInt(value);
        return !isNaN(num) && num >= min && num <= max;
      });
    }
    
    // Handle single number
    const num = parseInt(field);
    return !isNaN(num) && num >= min && num <= max;
  }

  /**
   * Initialize the scheduler (to be implemented by subclasses)
   * @returns {Promise<void>}
   */
  async initialize() {
    throw new Error('initialize() method must be implemented by subclass');
  }
}

module.exports = BaseScheduler;
