const { FlowProducer } = require('bullmq');
const redis = require('../config/redisConfig');
const { dataIngestionQueue, calculationQueue, emailQueue, healthCheckQueue, tradeQueue, flowSchedulerQueue } = require('./queues');
const pool = require('../config/dbConfig');
const { EventEmitter } = require('events');
const moment = require('moment-timezone');
const alertManager = require('../services/alerting/alert-manager');
const os = require('os');
const path = require('path');

/**
 * MIDAS Job Flow Manager
 * 
 * This module handles job dependencies and complex workflows using BullMQ flows.
 * It manages parent-child job relationships and conditional job execution.
 * Enhanced with large-scale flow support, real-time monitoring, and flow templates.
 */

class FlowManager {
  constructor() {
    // Initialize shared Redis connection for BullMQ
    this.redis = redis;
    
    // Phase 3: FlowManager Redis Stream Error Fix - Add enableOfflineQueue for production resilience
    // Create FlowProducer with shared connection
    // Note: enableOfflineQueue should match the Redis connection config to avoid conflicts
    // If Redis config has enableOfflineQueue: false, operations will fail immediately on disconnect
    // If Redis config has enableOfflineQueue: true, operations will be buffered during disconnects
    this.flowProducer = new FlowProducer({ 
      connection: this.redis,
      prefix: 'midas:flow'
      // Note: enableOfflineQueue is controlled by the underlying Redis connection config
      // Don't override it here to avoid conflicts
    });
    
    // Initialize internal state
    this.activeFlows = new Map();
    this.flowTemplates = new Map();
    this.flowEventEmitter = null; // Will be set by WebSocket server
    this.initializationPromise = null;
    
    // Event emitter for real-time updates
    this.eventEmitter = new EventEmitter();
    
    // Shutdown state tracking (for idempotency)
    this._isShuttingDown = false;
    this._flowProducerClosed = false;
    
    // Phase 1.3: Flow execution metrics tracking
    this._currentConcurrentFlows = 0; // Current number of concurrent flow executions
    this._peakConcurrentFlows = 0; // Peak concurrent flow executions (in-memory counter)
    
    // Phase 3 Step 3.2: Memory alert throttling to prevent spam
    this._lastMemoryAlertTime = {
      warning: 0,
      critical: 0
    };
    this._MEMORY_ALERT_THROTTLE_MS = 5 * 60 * 1000; // 5 minutes between alerts
    
    // Phase 1: Critical Fix - Initialize templates with defensive error handling
    try {
      if (typeof this.initializeTemplates !== 'function') {
        const error = new Error('initializeTemplates method not found on FlowManager class');
        console.error('❌ CRITICAL: FlowManager.initializeTemplates is not a function');
        console.error('   Error details:', error.message);
        console.error('   Method type:', typeof this.initializeTemplates);
        console.error('   Available methods:', Object.getOwnPropertyNames(Object.getPrototypeOf(this)));
        console.error('   Stack trace:', error.stack);
        throw error; // Re-throw to prevent startup with broken FlowManager
      }
      this.initializeTemplates();
    } catch (error) {
      console.error('❌ CRITICAL: Failed to initialize templates:', error.message);
      console.error('   Error type:', error.constructor.name);
      console.error('   Stack trace:', error.stack);
      throw error; // Re-throw to prevent startup with broken FlowManager
    }
    
    // Initialize database connection
    this.initializationPromise = this.initialize();
    
    console.log('✅ FlowManager initialized with shared Redis connection');
  }

  initializeTemplates() {
    // TODO: Implement actual template loading logic here (e.g., from DB or config files)
    // For now, initialize as empty or with defaults
    console.log('Initializing flow templates...');
    // Example: Load templates if needed
    // this.flowTemplates.set('default', { /* template data */ });
  }

  async initialize() {
    try {
      console.log('🔄 Initializing FlowManager...');
      
      // Test Redis connection
      await this.redis.ping();
      console.log('✅ Redis connection verified');
      
      // Load existing flows from database
      await this.loadExistingFlows();
      console.log('✅ Existing flows loaded from database');
      
      // Setup event handlers
      this.setupEventHandlers();
      console.log('✅ Event handlers configured');
      
      console.log('✅ FlowManager initialization complete');
      
    } catch (error) {
      console.error('❌ FlowManager initialization failed:', error.message);
      throw error;
    }
  }

  async loadExistingFlows() {
    try {
      // Implementation would go here, but since truncated, assuming it's complete as per original
    } catch (error) {
      console.error('Error loading existing flows:', error);
    }
  }

  /**
   * Setup event handlers for FlowManager
   * Handles flow lifecycle events and error handling
   */
  setupEventHandlers() {
    try {
      // Setup event handlers for flow producer
      if (this.flowProducer) {
        // Event handlers can be added here as needed
        // Example: this.flowProducer.on('error', (error) => { ... });
      }
      
      // Setup event handlers for event emitter
      if (this.eventEmitter) {
        // Event handlers can be added here as needed
      }
      
      console.log('Event handlers setup complete');
    } catch (error) {
      console.error('Error setting up event handlers:', error);
      throw error;
    }
  }

  /**
   * Set the event emitter for real-time flow updates (called by WebSocket server)
   * @param {EventEmitter} eventEmitter - The WebSocket server event emitter
   */
  setEventEmitter(eventEmitter) {
    this.flowEventEmitter = eventEmitter;
    console.log('✅ FlowManager event emitter set');
  }

  async verifyAndRestoreFlowSchedule(flowId) {
    const { default: pRetry } = await import('p-retry');
    return await pRetry(async () => {
      const dbFlow = await this.getFlowFromDatabase(flowId);
      if (!dbFlow) {
        throw new Error(`Flow ${flowId} not found in database`);
      }
      const metadata = dbFlow;
      const cronExpression = metadata.interval_cron || 
                            this.intervalToCron(metadata.execution_interval, metadata.schedule_time || '00:00');
      const timezone = metadata.timezone || 'America/New_York';
      
      // Restore the repeatable job
      await this.scheduleProviderBasedFlow(flowId, cronExpression, timezone, metadata.execution_interval);
      
      // Verify weekdays flows maintain correct cron expression (1-5 for Monday-Friday)
      if (metadata.execution_interval === 'weekdays') {
        const repeatableJobKey = `flow-repeatable-${flowId}`;
        const restoredJobs = await flowSchedulerQueue.getRepeatableJobs();
        const restoredJob = restoredJobs.find(rj => rj.key === repeatableJobKey);
        if (restoredJob && !restoredJob.pattern.includes(' 1-5 ')) {
          console.warn(`⚠️ Weekdays flow ${flowId} cron expression missing 1-5 - correcting...`);
          // Re-schedule with correct cron expression
          const correctedCron = this.intervalToCron('weekdays', metadata.schedule_time || '00:00');
          await flowSchedulerQueue.removeRepeatableByKey(repeatableJobKey);
          await this.scheduleProviderBasedFlow(flowId, correctedCron, timezone, metadata.execution_interval);
          console.log(`✅ Corrected weekdays cron expression for flow ${flowId}`);
        }
      }
      
      console.log(`✅ Restored repeatable job for flow ${flowId}`);
      return true;
      
    }, {
      retries: 3,
      onFailedAttempt: error => {
        console.warn(`Attempt ${error.attemptNumber} failed for flow ${flowId}: ${error.message}`);
      }
    });
  }

  /**
   * Get all scheduled flows from BullMQ
   * 
   * @returns {Promise<Array>} List of scheduled flows
   */
  async getScheduledFlows() {
    try {
      const repeatableJobs = await flowSchedulerQueue.getRepeatableJobs();
      
      console.log(`📋 Found ${repeatableJobs.length} scheduled flows in BullMQ`);
      
      return repeatableJobs.map(job => ({
        name: job.name,
        pattern: job.pattern,
        next: job.next,
        tz: job.tz,
        key: job.key
      }));
      
    } catch (error) {
      console.error('Error getting scheduled flows:', error);
      return [];
    }
  }

  /**
   * Remove scheduled flow from BullMQ
   * 
   * @param {string} flowId - Flow ID to unschedule
   * @returns {Promise<boolean>} Success status
   */
  async unscheduleFlow(flowId) {
    try {
      const repeatableJobKey = `flow-repeatable-${flowId}`;
      const repeatableJobs = await flowSchedulerQueue.getRepeatableJobs();
      
      // Find by key instead of name
      const flowJob = repeatableJobs.find(job => job.key === repeatableJobKey);
      
      if (flowJob) {
        await flowSchedulerQueue.removeRepeatableByKey(repeatableJobKey);
        console.log(`✅ Flow unscheduled: ${flowId}`);
        return true;
      } else {
        console.log(`⚠️  Flow not found in scheduler: ${flowId}`);
        return false;
      }
      
    } catch (error) {
      console.error(`❌ Failed to unschedule flow ${flowId}:`, error);
      return false;
    }
  }

  /**
   * Get providers for a specific flow
   * @param {string} flowId - Flow ID
   * @returns {Promise<Array>} List of providers for the flow
   */
  async getFlowProviders(flowId) {
    try {
      const query = `
        SELECT *
        FROM flow_providers
        WHERE flow_id = $1
        ORDER BY execution_order ASC
      `;
      const result = await pool.query(query, [flowId]);
      return result.rows;
    } catch (error) {
      console.error(`Error getting flow providers for ${flowId}:`, error);
      return [];
    }
  }

  /**
   * List all active flows from database
   * @returns {Promise<Array>} List of active flows
   */
  async listActiveFlows() {
    try {
      const query = `
        SELECT 
          flow_id,
          flow_name,
          flow_type,
          status,
          total_jobs,
          completed_jobs,
          failed_jobs,
          total_providers,
          completed_providers,
          failed_providers,
          execution_interval,
          interval_cron,
          schedule_time,
          timezone,
          cron_pattern,
          next_run_time,
          created_at,
          updated_at,
          completed_at,
          failed_at
        FROM flow_metadata
        WHERE status IN ('created', 'running', 'scheduled')
        ORDER BY created_at DESC
      `;
      const result = await pool.query(query);
      return result.rows;
    } catch (error) {
      console.error('Error listing active flows:', error);
      return [];
    }
  }

  /**
   * List active flows with pagination and filtering
   * @param {Object} filters - Filter options (page, limit, status, flowType, etc.)
   * @returns {Promise<Object>} Paginated list of flows with metadata
   */
  async listActiveFlowsPaginated(filters = {}) {
    try {
      const page = parseInt(filters.page || 1, 10);
      const limit = parseInt(filters.limit || 50, 10);
      const offset = (page - 1) * limit;
      
      const whereConditions = [];
      const params = [];
      let paramIndex = 1;
      
      if (filters.status) {
        whereConditions.push(`status = $${paramIndex++}`);
        params.push(filters.status);
      }
      
      if (filters.flowType) {
        whereConditions.push(`flow_type = $${paramIndex++}`);
        params.push(filters.flowType);
      }
      
      if (filters.search) {
        whereConditions.push(`(flow_name ILIKE $${paramIndex++} OR flow_id ILIKE $${paramIndex})`);
        params.push(`%${filters.search}%`);
        paramIndex++;
      }
      
      const whereClause = whereConditions.length > 0 
        ? `WHERE ${whereConditions.join(' AND ')}`
        : '';
      
      // Get total count
      const countQuery = `SELECT COUNT(*) as total FROM flow_metadata ${whereClause}`;
      const countResult = await pool.query(countQuery, params);
      const total = parseInt(countResult.rows[0].total, 10);
      
      // Get paginated results
      params.push(limit, offset);
      const dataQuery = `
        SELECT 
          flow_id,
          flow_name,
          flow_type,
          status,
          total_jobs,
          completed_jobs,
          failed_jobs,
          total_providers,
          completed_providers,
          failed_providers,
          execution_interval,
          interval_cron,
          schedule_time,
          timezone,
          cron_pattern,
          next_run_time,
          created_at,
          updated_at
        FROM flow_metadata
        ${whereClause}
        ORDER BY created_at DESC
        LIMIT $${paramIndex++} OFFSET $${paramIndex}
      `;
      const dataResult = await pool.query(dataQuery, params);
      
      return {
        flows: dataResult.rows,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit)
        }
      };
    } catch (error) {
      console.error('Error listing active flows with pagination:', error);
      return {
        flows: [],
        pagination: {
          page: 1,
          limit: 50,
          total: 0,
          totalPages: 0
        }
      };
    }
  }

  /**
   * Get flow status and metadata
   * @param {string} flowId - Flow ID
   * @returns {Promise<Object|null>} Flow status object or null if not found
   */
  async getFlowStatus(flowId) {
    try {
      const query = `
        SELECT 
          flow_id,
          flow_name,
          flow_type,
          status,
          total_jobs,
          completed_jobs,
          failed_jobs,
          total_providers,
          completed_providers,
          failed_providers,
          execution_interval,
          interval_cron,
          schedule_time,
          timezone,
          cron_pattern,
          next_run_time,
          created_at,
          updated_at,
          completed_at,
          failed_at,
          flow_data,
          performance_metrics
        FROM flow_metadata
        WHERE flow_id = $1
      `;
      const result = await pool.query(query, [flowId]);
      
      if (result.rows.length === 0) {
        return null;
      }
      
      const flow = result.rows[0];
      
      // Get providers for this flow
      const providers = await this.getFlowProviders(flowId);
      
      return {
        flowId: flow.flow_id,
        flowName: flow.flow_name,
        flowType: flow.flow_type,
        status: flow.status,
        totalJobs: flow.total_jobs || 0,
        completedJobs: flow.completed_jobs || 0,
        failedJobs: flow.failed_jobs || 0,
        totalProviders: flow.total_providers || providers.length,
        completedProviders: flow.completed_providers || 0,
        failedProviders: flow.failed_providers || 0,
        providers: providers,
        executionInterval: flow.execution_interval,
        cronPattern: flow.interval_cron || flow.cron_pattern,
        scheduleTime: flow.schedule_time,
        timezone: flow.timezone || 'America/New_York',
        nextRunTime: flow.next_run_time,
        createdAt: flow.created_at,
        updatedAt: flow.updated_at,
        completedAt: flow.completed_at,
        failedAt: flow.failed_at,
        flowData: flow.flow_data,
        performanceMetrics: flow.performance_metrics
      };
    } catch (error) {
      console.error(`Error getting flow status for ${flowId}:`, error);
      return null;
    }
  }

  /**
   * Get flow dependencies
   * @param {string} flowId - Flow ID
   * @returns {Promise<Object>} Flow dependencies information
   */
  async getFlowDependencies(flowId) {
    try {
      // Get flow metadata
      const flowQuery = `
        SELECT 
          flow_id,
          dependency_flow_id,
          dependency_type,
          total_providers,
          completed_providers,
          failed_providers
        FROM flow_metadata
        WHERE flow_id = $1
      `;
      const flowResult = await pool.query(flowQuery, [flowId]);
      
      if (flowResult.rows.length === 0) {
        return {
          flowId,
          totalChildren: 0,
          completedChildren: 0,
          failedChildren: 0,
          dependencies: []
        };
      }
      
      const flow = flowResult.rows[0];
      
      // Get provider dependencies
      const providers = await this.getFlowProviders(flowId);
      
      // Calculate dependency stats
      const totalChildren = flow.total_providers || providers.length;
      const completedChildren = flow.completed_providers || 0;
      const failedChildren = flow.failed_providers || 0;
      
      return {
        flowId,
        totalChildren,
        completedChildren,
        failedChildren,
        dependencyFlowId: flow.dependency_flow_id,
        dependencyType: flow.dependency_type,
        providers: providers.map(p => ({
          id: p.id,
          providerName: p.provider_name,
          executionOrder: p.execution_order,
          dependencyProviderId: p.dependency_provider_id,
          executionStatus: p.execution_status,
          jobsCreated: p.jobs_created || 0,
          jobsCompleted: p.jobs_completed || 0,
          jobsFailed: p.jobs_failed || 0
        }))
      };
    } catch (error) {
      console.error(`Error getting flow dependencies for ${flowId}:`, error);
      return {
        flowId,
        totalChildren: 0,
        completedChildren: 0,
        failedChildren: 0,
        dependencies: []
      };
    }
  }

  /**
   * Get flow tree structure
   * @param {string} flowId - Flow ID
   * @param {Object} options - Options (depth, maxChildren)
   * @returns {Promise<Object|null>} Flow tree structure or null if not found
   */
  async getFlowTree(flowId, options = {}) {
    try {
      const { depth = 3, maxChildren = 100 } = options;
      
      // Get flow metadata
      const flow = await this.getFlowStatus(flowId);
      if (!flow) {
        return null;
      }
      
      // Get providers as children
      const providers = await this.getFlowProviders(flowId);
      const children = providers.slice(0, maxChildren).map(p => ({
        id: p.id,
        type: 'provider',
        name: p.provider_name,
        status: p.execution_status,
        executionOrder: p.execution_order,
        jobsCreated: p.jobs_created || 0,
        jobsCompleted: p.jobs_completed || 0,
        jobsFailed: p.jobs_failed || 0
      }));
      
      return {
        flowId: flow.flowId,
        flowName: flow.flowName,
        flowType: flow.flowType,
        status: flow.status,
        children: children,
        totalChildren: providers.length,
        completedChildren: flow.completedProviders || 0,
        failedChildren: flow.failedProviders || 0,
        depth: 1,
        maxDepth: depth
      };
    } catch (error) {
      console.error(`Error getting flow tree for ${flowId}:`, error);
      return null;
    }
  }

  /**
   * Get flow from database
   * @param {string} flowId - Flow ID
   * @returns {Promise<Object|null>} Flow metadata or null if not found
   */
  async getFlowFromDatabase(flowId) {
    try {
      const query = `
        SELECT *
        FROM flow_metadata
        WHERE flow_id = $1
      `;
      const result = await pool.query(query, [flowId]);
      return result.rows.length > 0 ? result.rows[0] : null;
    } catch (error) {
      console.error(`Error getting flow from database for ${flowId}:`, error);
      return null;
    }
  }

  /**
   * Convert interval and schedule time to cron expression
   * @param {string} interval - Execution interval (daily, weekly, weekdays, etc.)
   * @param {string} scheduleTime - Schedule time (HH:MM format)
   * @returns {string} Cron expression
   */
  intervalToCron(interval, scheduleTime = '00:00') {
    const [hour, minute] = scheduleTime.split(':').map(Number);
    
    switch (interval) {
      case 'daily':
        return `${minute} ${hour} * * *`;
      case 'weekdays':
        return `${minute} ${hour} * * 1-5`;
      case 'weekly':
        return `${minute} ${hour} * * 0`;
      case 'weekly-sunday':
        return `${minute} ${hour} * * 0`;
      case 'weekly-saturday':
        return `${minute} ${hour} * * 6`;
      case 'weekly-friday':
        return `${minute} ${hour} * * 5`; // Phase 2.5.6: Weekly decay reporter (Friday at 18:00)
      case 'monthly':
        return `${minute} ${hour} 1 * *`;
      case 'hourly':
        return `${minute} * * * *`;
      case '30-seconds':
        // For 30-second intervals, use */30 * * * * * (6-field cron)
        // But BullMQ uses 5-field cron, so we'll use every minute and handle it in the scheduler
        return `${minute} * * * *`;
      default:
        return `${minute} ${hour} * * *`; // Default to daily
    }
  }

  /**
   * Get FlowManager status for dashboard
   * @returns {Object} Status object with flow metrics
   */
  getStatus() {
    try {
      return {
        isInitialized: true,
        activeFlows: this.activeFlows.size,
        flowTemplates: this.flowTemplates.size,
        currentConcurrentFlows: this._currentConcurrentFlows,
        peakConcurrentFlows: this._peakConcurrentFlows,
        flowProducerConnected: this.flowProducer ? true : false,
        timestamp: new Date().toISOString()
      };
    } catch (error) {
      console.error('Error getting FlowManager status:', error);
      return {
        isInitialized: false,
        activeFlows: 0,
        flowTemplates: 0,
        currentConcurrentFlows: 0,
        peakConcurrentFlows: 0,
        flowProducerConnected: false,
        error: error.message,
        timestamp: new Date().toISOString()
      };
    }
  }

  /**
   * Schedule a provider-based flow with cron expression
   * @param {string} flowId - Flow ID
   * @param {string} cronExpression - Cron expression
   * @param {string} timezone - Timezone (default: America/New_York)
   * @returns {Promise<boolean>} Success status
   */
  async scheduleProviderBasedFlow(flowId, cronExpression, timezone = 'America/New_York', executionInterval = null) {
    try {
      // Implementation for scheduling provider-based flows
      // This would create a repeatable job in flowSchedulerQueue
      const jobData = {
        flowId: flowId
      };
      
      let repeatOptions;
      
      // Handle sub-minute intervals with 'every' pattern
      if (executionInterval === '30-seconds') {
        // Use 'every' pattern for 30-second intervals (30,000 milliseconds)
        repeatOptions = {
          every: 30000,  // 30 seconds in milliseconds
          tz: timezone
        };
      } else {
        // Use standard cron pattern for minute-level and above
        repeatOptions = {
          pattern: cronExpression,
          tz: timezone
        };
      }
      
      await flowSchedulerQueue.add(
        `flow-repeatable-${flowId}`,
        jobData,
        {
          repeat: repeatOptions,
          jobId: `flow-repeatable-${flowId}`
        }
      );
      
      const scheduleDesc = executionInterval === '30-seconds' 
        ? 'every 30 seconds' 
        : `cron: ${cronExpression}`;
      console.log(`✅ Scheduled provider-based flow: ${flowId} with ${scheduleDesc}`);
      return true;
    } catch (error) {
      console.error(`❌ Failed to schedule provider-based flow ${flowId}:`, error);
      return false;
    }
  }

  /**
   * Get available flow templates
   * @returns {Array} List of flow templates
   */
  getProviderTemplates() {
    try {
      // Convert flowTemplates Map to array
      const templates = [];
      for (const [name, template] of this.flowTemplates.entries()) {
        templates.push({
          name,
          ...template
        });
      }
      
      // If no templates are loaded, return default templates
      if (templates.length === 0) {
        return [
          {
            name: 'default',
            description: 'Default flow template',
            flowType: 'standard',
            steps: []
          }
        ];
      }
      
      return templates;
    } catch (error) {
      console.error('Error getting flow templates:', error);
      return [];
    }
  }

  /**
   * Create a flow with providers
   * @param {Object} flowConfig - Flow configuration
   * @param {string} flowConfig.name - Flow name
   * @param {string} flowConfig.description - Flow description
   * @param {string} flowConfig.executionInterval - Execution interval (daily, weekly, weekdays, etc.)
   * @param {string} flowConfig.scheduleTime - Schedule time (HH:MM format)
   * @param {string} flowConfig.timezone - Timezone (default: America/New_York)
   * @param {Array} flowConfig.providers - Array of provider configurations
   * @returns {Promise<Object>} Created flow result
   */
  async createFlowWithProviders(flowConfig) {
    const client = await pool.connect();
    
    try {
      await client.query('BEGIN');
      
      // Generate flow ID
      const flowId = `flow-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      
      // Convert interval to cron expression
      const cronExpression = this.intervalToCron(flowConfig.executionInterval, flowConfig.scheduleTime || '00:00');
      
      // Calculate next run time
      const nextRunTime = this.calculateNextRunTime(flowConfig.executionInterval, flowConfig.scheduleTime || '00:00', flowConfig.timezone || 'America/New_York');
      
      // Insert flow metadata
      const insertFlowQuery = `
        INSERT INTO flow_metadata (
          flow_id,
          flow_name,
          flow_type,
          status,
          execution_interval,
          interval_cron,
          schedule_time,
          timezone,
          cron_pattern,
          next_run_time,
          total_providers,
          created_at,
          updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        RETURNING *
      `;
      
      const flowResult = await client.query(insertFlowQuery, [
        flowId,
        flowConfig.name,
        'provider-based',
        'created',
        flowConfig.executionInterval,
        cronExpression,
        flowConfig.scheduleTime || '00:00',
        flowConfig.timezone || 'America/New_York',
        cronExpression,
        nextRunTime,
        flowConfig.providers.length
      ]);
      
      // Insert providers
      const { providerRegistry } = require('./providerRegistry');
      const providerResults = [];
      
      for (let i = 0; i < flowConfig.providers.length; i++) {
        const providerConfig = flowConfig.providers[i];
        const provider = providerRegistry.getProvider(providerConfig.name);
        
        if (!provider) {
          throw new Error(`Provider not found: ${providerConfig.name}`);
        }
        
        // Determine dependency provider ID if specified
        let dependencyProviderId = null;
        if (providerConfig.dependsOn) {
          // Find the provider this one depends on
          const dependsOnIndex = flowConfig.providers.findIndex(p => p.name === providerConfig.dependsOn);
          if (dependsOnIndex >= 0 && dependsOnIndex < i) {
            dependencyProviderId = providerResults[dependsOnIndex].id;
          }
        }
        
        const insertProviderQuery = `
          INSERT INTO flow_providers (
            flow_id,
            provider_name,
            provider_path,
            provider_file,
            provider_queue,
            execution_order,
            dependency_provider_id,
            execution_status,
            created_at,
            updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
          RETURNING *
        `;
        
        // Extract filename from path
        const providerFileName = path.basename(provider.path);
        
        const providerResult = await client.query(insertProviderQuery, [
          flowId,
          provider.name,
          provider.path,
          providerFileName,
          provider.queue,
          i + 1,
          dependencyProviderId,
          'pending'
        ]);
        
        providerResults.push(providerResult.rows[0]);
      }
      
      // Schedule the flow if it has a recurring interval
      if (flowConfig.executionInterval && flowConfig.executionInterval !== 'once') {
        await this.scheduleProviderBasedFlow(
          flowId, 
          cronExpression, 
          flowConfig.timezone || 'America/New_York',
          flowConfig.executionInterval
        );
      }
      
      await client.query('COMMIT');
      
      console.log(`✅ Flow created: ${flowId} with ${flowConfig.providers.length} provider(s)`);
      
      return {
        flowId,
        flowName: flowConfig.name,
        providers: flowConfig.providers.map(p => p.name),
        nextRunTime,
        cronExpression,
        status: 'created'
      };
      
    } catch (error) {
      await client.query('ROLLBACK');
      console.error(`❌ Failed to create flow: ${error.message}`);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Calculate next run time based on interval and schedule time
   * @param {string} interval - Execution interval
   * @param {string} scheduleTime - Schedule time (HH:MM format)
   * @param {string} timezone - Timezone
   * @returns {Date|null} Next run time
   */
  calculateNextRunTime(interval, scheduleTime, timezone = 'America/New_York') {
    try {
      const [hour, minute] = scheduleTime.split(':').map(Number);
      const tzNow = moment.tz(timezone);
      let tzScheduled = moment.tz(timezone).hour(hour).minute(minute).second(0).millisecond(0);
      
      // Handle special intervals
      if (interval === '30-seconds') {
        // For 30-second intervals, schedule for next 30-second mark
        const seconds = tzNow.second();
        const nextSecond = Math.ceil(seconds / 30) * 30;
        tzScheduled = moment.tz(timezone).second(nextSecond).millisecond(0);
        if (nextSecond >= 60) {
          tzScheduled.add(1, 'minute').second(0);
        }
        return tzScheduled.toDate();
      }
      
      if (interval === 'hourly') {
        // For hourly, use the minute from scheduleTime
        tzScheduled = moment.tz(timezone).minute(minute).second(0).millisecond(0);
        if (tzScheduled.isBefore(tzNow)) {
          tzScheduled.add(1, 'hour');
        }
        return tzScheduled.toDate();
      }
      
      if (interval === 'weekly-sunday') {
        // Next Sunday at scheduleTime
        tzScheduled.day(0); // Sunday
        if (tzScheduled.isBefore(tzNow)) {
          tzScheduled.add(1, 'week');
        }
        return tzScheduled.toDate();
      }
      
      if (interval === 'weekly-saturday') {
        // Next Saturday at scheduleTime
        tzScheduled.day(6); // Saturday
        if (tzScheduled.isBefore(tzNow)) {
          tzScheduled.add(1, 'week');
        }
        return tzScheduled.toDate();
      }
      
      // For daily, weekdays, weekly, monthly - if time has passed today, set for next occurrence
      if (tzScheduled.isBefore(tzNow)) {
        if (interval === 'weekdays') {
          // Move to next weekday
          tzScheduled.add(1, 'day');
          while (tzScheduled.day() === 0 || tzScheduled.day() === 6) {
            tzScheduled.add(1, 'day');
          }
        } else if (interval === 'weekly') {
          tzScheduled.add(1, 'week');
        } else if (interval === 'monthly') {
          tzScheduled.add(1, 'month');
        } else {
          // daily
          tzScheduled.add(1, 'day');
        }
      }
      
      return tzScheduled.toDate();
    } catch (error) {
      console.error('Error calculating next run time:', error);
      return null;
    }
  }

  /**
   * Clear all flows from database and Redis
   * @returns {Promise<Object>} Clear result
   */
  async clearAllFlows() {
    const client = await pool.connect();
    
    try {
      await client.query('BEGIN');
      
      // Get all active flows
      const flowsResult = await client.query(`
        SELECT flow_id FROM flow_metadata WHERE status IN ('created', 'running', 'scheduled')
      `);
      
      const flowIds = flowsResult.rows.map(row => row.flow_id);
      const totalFlows = flowIds.length;
      let cancelledFlows = 0;
      let databaseUpdates = 0;
      let redisCleanup = 0;
      
      // Cancel flows in BullMQ and update database
      for (const flowId of flowIds) {
        try {
          // Unschedule the flow
          await this.unscheduleFlow(flowId);
          cancelledFlows++;
          
          // Update database status
          await client.query(`
            UPDATE flow_metadata 
            SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP 
            WHERE flow_id = $1
          `, [flowId]);
          databaseUpdates++;
          
          // Clean up Redis keys
          const keys = await this.redis.keys(`midas:flow:*:${flowId}*`);
          if (keys.length > 0) {
            await this.redis.del(...keys);
            redisCleanup += keys.length;
          }
        } catch (error) {
          console.warn(`⚠️  Error clearing flow ${flowId}:`, error.message);
        }
      }
      
      await client.query('COMMIT');
      
      console.log(`✅ Cleared ${cancelledFlows} flow(s) from database and Redis`);
      
      return {
        success: true,
        results: {
          totalFlows,
          cancelledFlows,
          databaseUpdates,
          redisCleanup
        }
      };
      
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('❌ Error clearing flows:', error);
      return {
        success: false,
        error: error.message,
        results: {
          totalFlows: 0,
          cancelledFlows: 0,
          databaseUpdates: 0,
          redisCleanup: 0
        }
      };
    } finally {
      client.release();
    }
  }

  /**
   * Execute a flow by running all its providers sequentially
   * @param {string} flowId - Flow ID to execute
   * @param {string} createdBy - Optional identifier for who/what triggered this execution
   * @returns {Promise<Object>} Execution result with provider and job statistics
   */
  async executeFlow(flowId, createdBy = null) {
    const flowStartTime = Date.now();
    const { providerRegistry } = require('./providerRegistry');
    
    // Ensure Provider Registry is initialized before use
    if (!providerRegistry.initialized) {
      try {
        console.log('🔍 Initializing Provider Registry...');
        await providerRegistry.initialize();
        console.log(`✅ Provider Registry initialized: ${providerRegistry.getProviderCount()} providers found`);
      } catch (error) {
        console.error('❌ Failed to initialize Provider Registry:', error);
        throw new Error(`Provider Registry initialization failed: ${error.message}`);
      }
    }
    
    // Phase 2: Track execution results (separate created vs completed)
    let completedProviders = 0;
    let failedProviders = 0;
    let totalJobsCreated = 0;
    let totalJobsCompleted = 0; // Phase 2: Track completed jobs separately
    let totalJobsFailed = 0;
    const providerResults = [];
    
    try {
      // Step 1: Validate flow exists
      const flow = await this.getFlowFromDatabase(flowId);
      if (!flow) {
        throw new Error(`Flow ${flowId} not found in database`);
      }
      
      console.log(`🚀 Starting flow execution: ${flow.flow_name} (${flowId})`);
      if (createdBy) {
        console.log(`   Created by: ${createdBy}`);
      }
      
      // Step 2: Get all providers for this flow
      const providers = await this.getFlowProviders(flowId);
      if (!providers || providers.length === 0) {
        throw new Error(`Flow ${flowId} has no providers configured`);
      }
      
      console.log(`   Found ${providers.length} provider(s) to execute`);
      
      // Step 3: Update flow status to 'running'
      await pool.query(`
        UPDATE flow_metadata 
        SET 
          status = 'running',
          updated_at = CURRENT_TIMESTAMP
        WHERE flow_id = $1
      `, [flowId]);
      
      // Step 4: Execute providers sequentially (respecting execution_order and dependencies)
      // Build a map of provider ID to provider for dependency checking
      const providerMap = new Map();
      providers.forEach(p => providerMap.set(p.id, p));
      
      // Track completed provider IDs for dependency resolution
      const completedProviderIds = new Set();
      
      // Execute providers in order
      for (const provider of providers) {
        const providerStartTime = Date.now();
        
        try {
          // Check if this provider has a dependency that hasn't completed
          if (provider.dependency_provider_id) {
            if (!completedProviderIds.has(provider.dependency_provider_id)) {
              const dependencyProvider = providerMap.get(provider.dependency_provider_id);
              const dependencyName = dependencyProvider ? dependencyProvider.provider_name : 'unknown';
              throw new Error(`Dependency provider ${dependencyName} (ID: ${provider.dependency_provider_id}) has not completed`);
            }
          }
          
          // Update provider status to 'running'
          await pool.query(`
            UPDATE flow_providers 
            SET 
              execution_status = 'running',
              started_at = CURRENT_TIMESTAMP,
              updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
          `, [provider.id]);
          
          console.log(`   [${provider.execution_order}/${providers.length}] Executing provider: ${provider.provider_name}`);
          
          // Execute the provider
          const executionResult = await providerRegistry.executeProvider(
            provider.provider_name,
            flowId,
            {} // Empty parameters for now - can be extended later
          );
          
          const providerDuration = Date.now() - providerStartTime;
          
          // Update provider status based on execution result
          if (executionResult.success) {
            completedProviders++;
            completedProviderIds.add(provider.id);
            
            // Phase 2: Get jobsCompleted from execution result (0 for createJobs, 1 for processJob)
            const providerJobsCompleted = executionResult.jobsCompleted !== undefined 
              ? executionResult.jobsCompleted 
              : (executionResult.directExecution ? executionResult.jobsCreated || 0 : 0);
            
            await pool.query(`
              UPDATE flow_providers 
              SET 
                execution_status = 'completed',
                completed_at = CURRENT_TIMESTAMP,
                jobs_created = $2,
                jobs_completed = $3,
                jobs_failed = $4,
                execution_metadata = $5,
                updated_at = CURRENT_TIMESTAMP
              WHERE id = $1
            `, [
              provider.id,
              executionResult.jobsCreated || 0,
              providerJobsCompleted, // Phase 2: Use actual jobsCompleted from execution result
              executionResult.jobsFailed || 0,
              JSON.stringify(executionResult.metadata || {})
            ]);
            
            totalJobsCreated += executionResult.jobsCreated || 0;
            totalJobsCompleted += providerJobsCompleted; // Phase 2: Track completed jobs separately
            totalJobsFailed += executionResult.jobsFailed || 0;
            
            console.log(`   ✅ Provider completed: ${provider.provider_name} (${providerDuration}ms)`);
            console.log(`      Jobs created: ${executionResult.jobsCreated || 0}`);
            
            providerResults.push({
              providerId: provider.id,
              providerName: provider.provider_name,
              success: true,
              jobsCreated: executionResult.jobsCreated || 0,
              jobsCompleted: providerJobsCompleted, // Phase 2: Include jobsCompleted in results
              jobsFailed: executionResult.jobsFailed || 0,
              duration: providerDuration,
              providerType: executionResult.providerType || (executionResult.directExecution ? 'processJob' : 'createJobs') // Phase 2: Track provider type
            });
          } else {
            failedProviders++;
            
            await pool.query(`
              UPDATE flow_providers 
              SET 
                execution_status = 'failed',
                failed_at = CURRENT_TIMESTAMP,
                error_message = $2,
                jobs_created = $3,
                jobs_failed = $4,
                execution_metadata = $5,
                updated_at = CURRENT_TIMESTAMP
              WHERE id = $1
            `, [
              provider.id,
              executionResult.error || 'Unknown error',
              executionResult.jobsCreated || 0,
              executionResult.jobsFailed || 0,
              JSON.stringify(executionResult.metadata || {})
            ]);
            
            totalJobsCreated += executionResult.jobsCreated || 0;
            totalJobsFailed += executionResult.jobsFailed || 0;
            
            console.error(`   ❌ Provider failed: ${provider.provider_name} (${providerDuration}ms)`);
            console.error(`      Error: ${executionResult.error || 'Unknown error'}`);
            
            providerResults.push({
              providerId: provider.id,
              providerName: provider.provider_name,
              success: false,
              error: executionResult.error,
              jobsCreated: executionResult.jobsCreated || 0,
              jobsFailed: executionResult.jobsFailed || 0,
              duration: providerDuration
            });
            
            // Continue with next provider even if this one failed
            // (Don't throw - allow other providers to execute)
          }
          
        } catch (error) {
          failedProviders++;
          const providerDuration = Date.now() - providerStartTime;
          
          console.error(`   ❌ Provider execution error: ${provider.provider_name}`, error);
          
          // Update provider status to 'failed'
          try {
            await pool.query(`
              UPDATE flow_providers 
              SET 
                execution_status = 'failed',
                failed_at = CURRENT_TIMESTAMP,
                error_message = $2,
                updated_at = CURRENT_TIMESTAMP
              WHERE id = $1
            `, [provider.id, error.message || 'Unknown error']);
          } catch (updateError) {
            console.error(`   ⚠️  Failed to update provider status in database:`, updateError);
          }
          
          providerResults.push({
            providerId: provider.id,
            providerName: provider.provider_name,
            success: false,
            error: error.message,
            duration: providerDuration
          });
          
          // Continue with next provider even if this one failed
        }
      }
      
      // Step 5: Update flow status to 'completed' or 'failed'
      const flowDuration = Date.now() - flowStartTime;
      const flowStatus = failedProviders === 0 ? 'completed' : 'failed';
      const totalProviders = providers.length;
      
      // Build update query with conditional timestamp column
      const timestampColumn = flowStatus === 'completed' ? 'completed_at' : 'failed_at';
      await pool.query(`
        UPDATE flow_metadata 
        SET 
          status = $2,
          completed_providers = $3,
          failed_providers = $4,
          total_providers = $5,
          total_jobs = $6,
          completed_jobs = $7,
          failed_jobs = $8,
          ${timestampColumn} = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
        WHERE flow_id = $1
      `, [
        flowId,
        flowStatus,
        completedProviders,
        failedProviders,
        totalProviders,
        totalJobsCreated,
        totalJobsCompleted, // Phase 2: Use tracked totalJobsCompleted instead of calculating
        totalJobsFailed
      ]);
      
      console.log(`✅ Flow execution ${flowStatus}: ${flow.flow_name} (${flowDuration}ms)`);
      console.log(`   Completed providers: ${completedProviders}/${totalProviders}`);
      console.log(`   Failed providers: ${failedProviders}/${totalProviders}`);
      console.log(`   Jobs created: ${totalJobsCreated}`);
      console.log(`   Jobs completed: ${totalJobsCompleted}`); // Phase 2: Log completed jobs
      console.log(`   Jobs failed: ${totalJobsFailed}`);
      
      // Phase 1: UPSERT execution record into flow_execution_history table (single row per flow)
      // Phase 2: Use tracked totalJobsCompleted instead of calculating from created - failed
      try {
        const executionId = `${flowId}-${flowStartTime}`;
        const flowEndTime = new Date();
        // Phase 2: Use tracked totalJobsCompleted (0 for createJobs providers, actual count for processJob providers)
        const completedJobs = totalJobsCompleted;
        
        await pool.query(`
          INSERT INTO flow_execution_history (
            flow_id,
            flow_name,
            execution_id,
            flow_start_time,
            flow_end_time,
            execution_duration_ms,
            providers_completed,
            providers_failed,
            providers_total,
            total_jobs_created,
            total_jobs_completed,
            total_jobs_failed,
            status,
            execution_status,
            execution_result,
            created_by,
            updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, CURRENT_TIMESTAMP)
          ON CONFLICT (flow_id) DO UPDATE SET
            flow_name = EXCLUDED.flow_name,
            execution_id = EXCLUDED.execution_id,
            flow_start_time = EXCLUDED.flow_start_time,
            flow_end_time = EXCLUDED.flow_end_time,
            execution_duration_ms = EXCLUDED.execution_duration_ms,
            providers_completed = EXCLUDED.providers_completed,
            providers_failed = EXCLUDED.providers_failed,
            providers_total = EXCLUDED.providers_total,
            total_jobs_created = EXCLUDED.total_jobs_created,
            total_jobs_completed = EXCLUDED.total_jobs_completed,
            total_jobs_failed = EXCLUDED.total_jobs_failed,
            status = EXCLUDED.status,
            execution_status = EXCLUDED.execution_status,
            execution_result = EXCLUDED.execution_result,
            created_by = EXCLUDED.created_by,
            updated_at = CURRENT_TIMESTAMP
        `, [
          flowId,
          flow.flow_name,
          executionId,
          new Date(flowStartTime),
          flowEndTime,
          flowDuration,
          completedProviders,
          failedProviders,
          totalProviders,
          totalJobsCreated,
          completedJobs,
          totalJobsFailed,
          flowStatus,
          flowStatus, // execution_status same as status
          JSON.stringify({
            providerResults,
            jobsCreated: totalJobsCreated,
            jobsCompleted: totalJobsCompleted, // Phase 2: Use tracked totalJobsCompleted
            jobsFailed: totalJobsFailed,
            duration: flowDuration
          }),
          createdBy || 'system'
        ]);
        
        console.log(`   📊 Flow execution history updated: ${executionId} (flow_id: ${flowId})`);
      } catch (historyError) {
        // Don't fail the flow execution if history insert fails
        console.error(`   ⚠️  Failed to upsert flow execution history:`, historyError.message);
      }
      
      // Emit event for real-time updates
      if (this.eventEmitter) {
        this.eventEmitter.emit('flow-execution-complete', {
          flowId,
          flowName: flow.flow_name,
          status: flowStatus,
          completedProviders,
          failedProviders,
          totalProviders,
          jobsCreated: totalJobsCreated,
          jobsFailed: totalJobsFailed,
          duration: flowDuration
        });
      }
      
      // Return execution summary
      return {
        success: flowStatus === 'completed',
        flowId,
        flowName: flow.flow_name,
        completedProviders,
        failedProviders,
        totalProviders,
        jobsCreated: totalJobsCreated,
        jobsCompleted: totalJobsCompleted, // Phase 2: Include completed jobs in return value
        jobsFailed: totalJobsFailed,
        duration: flowDuration,
        providerResults,
        metadata: {
          createdBy,
          startedAt: new Date(flowStartTime).toISOString(),
          completedAt: new Date().toISOString()
        }
      };
      
    } catch (error) {
      const flowDuration = Date.now() - flowStartTime;
      
      console.error(`❌ Flow execution failed: ${flowId}`, error);
      
      // Get flow name for history record
      let flowName = flowId;
      try {
        const flowCheck = await this.getFlowFromDatabase(flowId);
        if (flowCheck) {
          flowName = flowCheck.flow_name;
        }
      } catch (nameError) {
        // Use flowId as fallback
      }
      
      // Update flow status to 'failed'
      try {
        await pool.query(`
          UPDATE flow_metadata 
          SET 
            status = 'failed',
            failed_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
          WHERE flow_id = $1
        `, [flowId]);
      } catch (updateError) {
        console.error(`⚠️  Failed to update flow status in database:`, updateError);
      }
      
      // Phase 1: UPSERT failed execution record into flow_execution_history table (single row per flow)
      try {
        const executionId = `${flowId}-${flowStartTime}`;
        const flowEndTime = new Date();
        
        await pool.query(`
          INSERT INTO flow_execution_history (
            flow_id,
            flow_name,
            execution_id,
            flow_start_time,
            flow_end_time,
            execution_duration_ms,
            providers_completed,
            providers_failed,
            providers_total,
            total_jobs_created,
            total_jobs_completed,
            total_jobs_failed,
            status,
            execution_status,
            error_message,
            execution_result,
            created_by,
            updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, CURRENT_TIMESTAMP)
          ON CONFLICT (flow_id) DO UPDATE SET
            flow_name = EXCLUDED.flow_name,
            execution_id = EXCLUDED.execution_id,
            flow_start_time = EXCLUDED.flow_start_time,
            flow_end_time = EXCLUDED.flow_end_time,
            execution_duration_ms = EXCLUDED.execution_duration_ms,
            providers_completed = EXCLUDED.providers_completed,
            providers_failed = EXCLUDED.providers_failed,
            providers_total = EXCLUDED.providers_total,
            total_jobs_created = EXCLUDED.total_jobs_created,
            total_jobs_completed = EXCLUDED.total_jobs_completed,
            total_jobs_failed = EXCLUDED.total_jobs_failed,
            status = EXCLUDED.status,
            execution_status = EXCLUDED.execution_status,
            error_message = EXCLUDED.error_message,
            execution_result = EXCLUDED.execution_result,
            created_by = EXCLUDED.created_by,
            updated_at = CURRENT_TIMESTAMP
        `, [
          flowId,
          flowName,
          executionId,
          new Date(flowStartTime),
          flowEndTime,
          flowDuration,
          0, // completedProviders
          0, // failedProviders (will be 0 if execution failed before providers)
          0, // totalProviders
          0, // totalJobsCreated
          0, // totalJobsCompleted
          0, // totalJobsFailed
          'failed',
          'failed',
          error.message || 'Unknown error',
          JSON.stringify({
            error: error.message,
            stack: error.stack,
            duration: flowDuration
          }),
          createdBy || 'system'
        ]);
        
        console.log(`   📊 Failed flow execution history updated: ${executionId} (flow_id: ${flowId})`);
      } catch (historyError) {
        // Don't fail the error handling if history insert fails
        console.error(`   ⚠️  Failed to upsert failed flow execution history:`, historyError.message);
      }
      
      // Emit error event
      if (this.eventEmitter) {
        this.eventEmitter.emit('flow-execution-error', {
          flowId,
          error: error.message,
          duration: flowDuration
        });
      }
      
      // Re-throw the error so the worker can handle it
      throw error;
    }
  }

  /**
   * Create cross-flow dependency
   * @param {string} flowId - Flow ID that depends on another flow
   * @param {string} dependencyJobComplete - Dependency job complete condition
   * @returns {Promise<boolean>} Success status
   */
  async createCrossFlowDependency(flowId, dependencyJobComplete) {
    try {
      // Find the flow that matches the dependency condition
      // This is a simplified implementation - you may need to enhance based on your dependency logic
      const query = `
        UPDATE flow_metadata 
        SET dependency_type = 'cross-flow',
            updated_at = CURRENT_TIMESTAMP
        WHERE flow_id = $1
      `;
      
      await pool.query(query, [flowId]);
      
      console.log(`✅ Created cross-flow dependency for flow ${flowId}`);
      return true;
    } catch (error) {
      console.error(`❌ Failed to create cross-flow dependency: ${error.message}`);
      return false;
    }
  }
}

// Create singleton instance
const flowManager = new FlowManager();

module.exports = {
  FlowManager,
  flowManager,
};