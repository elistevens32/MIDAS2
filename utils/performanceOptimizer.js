const os = require('os');
const cluster = require('cluster');
const { Worker } = require('bullmq');
const redis = require('../config/redisConfig');
const { basicQueue, dataIngestionQueue, calculationQueue, emailQueue, healthCheckQueue } = require('../jobs/queues');

/**
 * Performance Optimizer for MIDAS
 * Provides high-volume processing, worker scaling, and performance monitoring
 */

class PerformanceOptimizer {
  constructor() {
    this.cpuCount = os.cpus().length;
    this.memoryGB = Math.round(os.totalmem() / 1024 / 1024 / 1024);
    this.workers = [];
    this.metrics = {
      jobsProcessed: 0,
      averageProcessingTime: 0,
      throughput: 0,
      errorRate: 0,
      lastUpdated: null
    };
    
    this.optimizationSettings = {
      maxConcurrency: this.cpuCount * 2,
      batchSize: 100,
      pipelineSize: 50,
      memoryThreshold: 0.8, // 80% memory usage threshold
      cpuThreshold: 0.8,    // 80% CPU usage threshold
    };
  }

  /**
   * Get system information
   */
  getSystemInfo() {
    return {
      cpu: {
        count: this.cpuCount,
        model: os.cpus()[0].model,
        speed: os.cpus()[0].speed
      },
      memory: {
        total: this.memoryGB,
        free: Math.round(os.freemem() / 1024 / 1024 / 1024),
        used: Math.round((os.totalmem() - os.freemem()) / 1024 / 1024 / 1024)
      },
      platform: {
        type: os.type(),
        release: os.release(),
        arch: os.arch()
      },
      uptime: os.uptime(),
      loadAverage: os.loadavg()
    };
  }

  /**
   * Create optimized worker configuration
   */
  createOptimizedWorkerConfig(queueName, processor, options = {}) {
    const defaultConfig = {
      connection: redis,
      concurrency: Math.min(this.optimizationSettings.maxConcurrency, 10),
      limiter: {
        max: 100,
        duration: 1000, // 100 jobs per second
      },
      settings: {
        stalledInterval: 30000,
        maxStalledCount: 1,
      },
      ...options
    };

    // Adjust concurrency based on queue type
    switch (queueName) {
      case 'data-ingestion-queue':
        defaultConfig.concurrency = Math.min(this.cpuCount, 5);
        defaultConfig.limiter.max = 50;
        break;
      case 'calculation-queue':
        defaultConfig.concurrency = Math.min(this.cpuCount * 2, 8);
        defaultConfig.limiter.max = 75;
        break;
      case 'email-queue':
        defaultConfig.concurrency = Math.min(this.cpuCount, 3);
        defaultConfig.limiter.max = 25;
        break;
      case 'health-check-queue':
        defaultConfig.concurrency = 2;
        defaultConfig.limiter.max = 10;
        break;
    }

    return defaultConfig;
  }

  /**
   * Create high-performance worker
   */
  createHighPerformanceWorker(queueName, processor, options = {}) {
    const config = this.createOptimizedWorkerConfig(queueName, processor, options);
    
    const worker = new Worker(queueName, processor, config);
    
    // Enhanced event listeners for performance monitoring
    worker.on('completed', (job) => {
      this.updateMetrics('completed', job);
    });
    
    worker.on('failed', (job, err) => {
      this.updateMetrics('failed', job, err);
    });
    
    worker.on('stalled', (jobId) => {
      console.warn(`⚠️  Worker stalled: ${jobId}`);
      this.updateMetrics('stalled', { id: jobId });
    });
    
    worker.on('error', (err) => {
      console.error(`❌ Worker error:`, err);
      this.updateMetrics('error', null, err);
    });
    
    this.workers.push(worker);
    console.log(`🚀 Created high-performance worker for ${queueName} with concurrency ${config.concurrency}`);
    
    return worker;
  }

  /**
   * Update performance metrics
   */
  updateMetrics(event, job, error = null) {
    const now = Date.now();
    
    switch (event) {
      case 'completed':
        this.metrics.jobsProcessed++;
        if (job && job.processedOn && job.timestamp) {
          const processingTime = job.processedOn - job.timestamp;
          this.metrics.averageProcessingTime = 
            (this.metrics.averageProcessingTime + processingTime) / 2;
        }
        break;
        
      case 'failed':
        this.metrics.jobsProcessed++;
        // Calculate error rate
        const totalJobs = this.metrics.jobsProcessed;
        const failedJobs = (this.metrics.errorRate * (totalJobs - 1) + 1) / totalJobs;
        this.metrics.errorRate = failedJobs;
        break;
        
      case 'stalled':
        console.warn(`⚠️  Stalled job detected: ${job ? job.id : 'unknown'}`);
        break;
        
      case 'error':
        console.error(`❌ Worker error:`, error);
        break;
    }
    
    this.metrics.lastUpdated = new Date().toISOString();
  }

  /**
   * Batch job processing for high volume
   */
  async addBatchJobs(queue, jobs, options = {}) {
    const batchSize = options.batchSize || this.optimizationSettings.batchSize;
    const batches = [];
    
    // Split jobs into batches
    for (let i = 0; i < jobs.length; i += batchSize) {
      batches.push(jobs.slice(i, i + batchSize));
    }
    
    console.log(`📦 Processing ${jobs.length} jobs in ${batches.length} batches`);
    
    const results = [];
    
    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      try {
        const batchResults = await queue.addBulk(batch);
        results.push(...batchResults);
        
        if (i % 10 === 0) {
          console.log(`📦 Processed batch ${i + 1}/${batches.length}`);
        }
      } catch (error) {
        console.error(`❌ Batch ${i + 1} failed:`, error);
        throw error;
      }
    }
    
    console.log(`✅ Successfully processed ${results.length} jobs in ${batches.length} batches`);
    return results;
  }

  /**
   * Optimize Redis connection for high throughput
   */
  createOptimizedRedisConnection() {
    const optimizedRedis = redis.duplicate();
    
    // Enable pipelining for high throughput
    optimizedRedis.options.enableAutoPipelining = true;
    optimizedRedis.options.maxRetriesPerRequest = 3;
    optimizedRedis.options.retryDelayOnFailover = 100;
    
    // Connection pool settings
    optimizedRedis.options.family = 4;
    optimizedRedis.options.keepAlive = true;
    optimizedRedis.options.connectTimeout = 10000;
    optimizedRedis.options.commandTimeout = 5000;
    
    console.log('🚀 Created optimized Redis connection for high throughput');
    return optimizedRedis;
  }

  /**
   * Monitor system performance
   */
  async monitorPerformance() {
    const memUsage = process.memoryUsage();
    const cpuUsage = process.cpuUsage();
    
    const performance = {
      memory: {
        rss: Math.round(memUsage.rss / 1024 / 1024), // MB
        heapTotal: Math.round(memUsage.heapTotal / 1024 / 1024), // MB
        heapUsed: Math.round(memUsage.heapUsed / 1024 / 1024), // MB
        external: Math.round(memUsage.external / 1024 / 1024), // MB
        usagePercent: Math.round((memUsage.heapUsed / memUsage.heapTotal) * 100)
      },
      cpu: {
        user: cpuUsage.user,
        system: cpuUsage.system
      },
      load: os.loadavg() || [0, 0, 0],
      uptime: process.uptime(),
      workers: this.workers.length,
      metrics: this.metrics
    };
    
    // Check for performance issues
    if (performance.memory.usagePercent > 80) {
      console.warn(`⚠️  High memory usage: ${performance.memory.usagePercent}%`);
    }
    
    if (performance.load && performance.load[0] > this.cpuCount * 0.8) {
      console.warn(`⚠️  High CPU load: ${performance.load[0]}`);
    }
    
    return performance;
  }

  /**
   * Auto-scale workers based on load
   */
  async autoScaleWorkers() {
    const performance = await this.monitorPerformance();
    const currentWorkers = this.workers.length;
    
    // Check if load array exists and has values
    const currentLoad = (performance.load && performance.load.length > 0) ? performance.load[0] : 0;
    
    // Scale up if high load and low worker count
    if (currentLoad > this.cpuCount * 0.7 && currentWorkers < this.cpuCount) {
      console.log(`📈 Auto-scaling: High load detected, consider adding workers`);
      return { action: 'scale_up', reason: 'high_load' };
    }
    
    // Scale down if low load and high worker count
    if (currentLoad < this.cpuCount * 0.3 && currentWorkers > 2) {
      console.log(`📉 Auto-scaling: Low load detected, consider reducing workers`);
      return { action: 'scale_down', reason: 'low_load' };
    }
    
    return { action: 'maintain', reason: 'optimal_load' };
  }

  /**
   * Optimize queue settings for high volume
   */
  optimizeQueueSettings(queue, queueName) {
    const optimizedSettings = {
      defaultJobOptions: {
        removeOnComplete: 50,
        removeOnFail: 25,
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
        timeout: 30000,
      },
      settings: {
        stalledInterval: 30000,
        maxStalledCount: 1,
      }
    };
    
    // Queue-specific optimizations
    switch (queueName) {
      case 'data-ingestion-queue':
        optimizedSettings.defaultJobOptions.timeout = 60000;
        optimizedSettings.defaultJobOptions.attempts = 5;
        break;
      case 'calculation-queue':
        optimizedSettings.defaultJobOptions.timeout = 120000;
        optimizedSettings.defaultJobOptions.attempts = 3;
        break;
      case 'email-queue':
        optimizedSettings.defaultJobOptions.timeout = 15000;
        optimizedSettings.defaultJobOptions.attempts = 2;
        break;
    }
    
    console.log(`⚙️  Optimized settings for ${queueName}`);
    return optimizedSettings;
  }

  /**
   * Create cluster workers for horizontal scaling
   */
  createClusterWorkers(workerCount = null) {
    if (cluster.isMaster) {
      const numWorkers = workerCount || this.cpuCount;
      console.log(`🚀 Starting ${numWorkers} cluster workers`);
      
      // Fork workers
      for (let i = 0; i < numWorkers; i++) {
        const worker = cluster.fork();
        console.log(`👷 Worker ${worker.process.pid} started`);
      }
      
      // Handle worker exit
      cluster.on('exit', (worker, code, signal) => {
        console.log(`👷 Worker ${worker.process.pid} died (${signal || code})`);
        console.log('🔄 Restarting worker...');
        cluster.fork();
      });
      
      // Handle worker messages
      cluster.on('message', (worker, message) => {
        console.log(`📨 Message from worker ${worker.process.pid}:`, message);
      });
      
    } else {
      // Worker process
      console.log(`👷 Worker ${process.pid} started`);
      
      // Start workers in this process
      this.startWorkers();
    }
  }

  /**
   * Start all workers
   */
  startWorkers() {
    // This would be implemented based on your specific worker requirements
    console.log(`👷 Starting workers in process ${process.pid}`);
  }

  /**
   * Get performance recommendations
   */
  getPerformanceRecommendations() {
    const recommendations = [];
    const systemInfo = this.getSystemInfo();
    
    // Memory recommendations
    if (systemInfo.memory.used / systemInfo.memory.total > 0.8) {
      recommendations.push({
        type: 'memory',
        priority: 'high',
        message: 'High memory usage detected. Consider reducing concurrency or increasing memory.',
        action: 'Reduce worker concurrency or add more memory'
      });
    }
    
    // CPU recommendations
    if (systemInfo.load && systemInfo.load[0] && systemInfo.cpu && systemInfo.cpu.count && 
        systemInfo.load[0] > systemInfo.cpu.count * 0.8) {
      recommendations.push({
        type: 'cpu',
        priority: 'high',
        message: 'High CPU load detected. Consider adding more workers or optimizing job processing.',
        action: 'Add more workers or optimize job processing logic'
      });
    }
    
    // Worker recommendations
    if (systemInfo.cpu && systemInfo.cpu.count && this.workers.length < systemInfo.cpu.count) {
      recommendations.push({
        type: 'workers',
        priority: 'medium',
        message: 'Consider adding more workers to utilize all CPU cores.',
        action: `Add ${systemInfo.cpu.count - this.workers.length} more workers`
      });
    }
    
    // Queue-specific recommendations
    if (this.metrics.errorRate > 0.1) {
      recommendations.push({
        type: 'error_rate',
        priority: 'high',
        message: 'High error rate detected. Review job processing logic and error handling.',
        action: 'Review and fix job processing errors'
      });
    }
    
    return recommendations;
  }

  /**
   * Get current performance metrics
   */
  getPerformanceMetrics() {
    return {
      ...this.metrics,
      system: this.getSystemInfo(),
      workers: this.workers.length,
      recommendations: this.getPerformanceRecommendations(),
      timestamp: new Date().toISOString()
    };
  }

  /**
   * Cleanup resources
   */
  async cleanup() {
    console.log('🧹 Cleaning up performance optimizer resources');
    
    // Close all workers
    const closePromises = this.workers.map(async (worker) => {
      try {
        await worker.close();
        console.log('✅ Worker closed');
      } catch (error) {
        console.error('❌ Error closing worker:', error);
      }
    });
    
    await Promise.allSettled(closePromises);
    this.workers = [];
    
    console.log('✅ Performance optimizer cleanup completed');
  }
}

// Export singleton instance
const performanceOptimizer = new PerformanceOptimizer();

module.exports = {
  PerformanceOptimizer,
  performanceOptimizer
};
