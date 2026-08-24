#!/usr/bin/env node

/**
 * Execute All Flows Script
 * 
 * Phase 3: Execute All Flows Script
 * 
 * Executes all flows from seed-app/JSON/seed-flow-values.json in chronological order,
 * compressing a full day's execution into a shorter time period for testing and validation.
 * 
 * Usage:
 *   node seed-app/execute-all-flows.js
 * 
 * Environment Variables:
 *   ENABLE_ALL_FLOW_FEATURES=1  - Override all feature flags (execute all flows)
 * 
 * Features:
 *   - Sequential execution (one flow at a time)
 *   - Chronological ordering by runTime
 *   - Dependency resolution
 *   - Job completion waiting
 *   - Resource monitoring and alerting
 *   - Comprehensive error handling
 *   - Dry-run mode for testing
 */

// Load environment variables first (before requiring dbConfig and other configs)
// Use explicit path to ensure .env is loaded from project root
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const { flowManager } = require('../jobs/flows');
const { providerRegistry } = require('../jobs/providerRegistry');
const pool = require('../config/dbConfig');
const { MAX_POOL_CONNECTIONS } = pool;
const redis = require('../config/redisConfig');
const { Queue } = require('bullmq');
const fs = require('fs');
const { 
  dataIngestionQueue, 
  calculationQueue, 
  emailQueue, 
  healthCheckQueue, 
  tradeQueue,
  basicQueue,
  dataValidationQueue
} = require('../jobs/queues');
const alertManager = require('../services/alerting/alert-manager');

// ============================================================================
// CONFIGURATION
// ============================================================================

/**
 * Dry-run mode: Set to true to preview execution without actually running flows
 * When true, script will:
 *   - Load and process configurations
 *   - Show execution order
 *   - Display skipped flows and reasons
 *   - Show dependencies
 *   - NOT execute any flows
 */
const DRY_RUN = false;

/**
 * Excluded providers: These providers will be skipped during execution
 * Rationale:
 *   - start-trade-heartbeat: Has trading window validation, runs every 30 seconds
 *   - clear-redis-flow: Resets/clears Redis queues, would interfere with other flows
 *   - cleanup-flow: Clears queues and cleans up data, would interfere with execution
 *   - reset-redis-queues: Part of clear-redis-flow, resets/clears Redis queues
 */
const EXCLUDED_PROVIDERS = [
  'start-trade-heartbeat',
  'clear-redis-flow',
  'cleanup-flow',
  'reset-redis-queues'
];

/**
 * Feature flag override: Check if ENABLE_ALL_FLOW_FEATURES is set
 * When set to '1', 'true', 'yes', or 'on', all feature flags are overridden
 */
const FORCE_ALL_FEATURES = process.env.ENABLE_ALL_FLOW_FEATURES && 
  /^(1|true|yes|on)$/i.test(process.env.ENABLE_ALL_FLOW_FEATURES);

/**
 * Job completion timeout configuration
 * Controls how long to wait for jobs to complete before continuing
 */
const JOB_WAIT_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes default
const CONTINUE_ON_JOB_TIMEOUT = true; // Continue execution even if jobs timeout

// ============================================================================
// HELPER FUNCTIONS - Feature Flags
// ============================================================================

/**
 * Check if a feature flag is enabled
 * Reuses logic from seed-flows.js
 * 
 * @param {string} flagName - Feature flag name (e.g., 'ENABLE_CLEAR_REDIS_FLOW')
 * @returns {boolean} - True if feature is enabled
 */
function isFeatureFlagEnabled(flagName) {
  if (!flagName) {
    return true; // No flag means enabled
  }

  // Check override first
  if (FORCE_ALL_FEATURES) {
    return true;
  }

  // Check individual flag
  const flagValue = process.env[flagName];
  return Boolean(flagValue && /^(1|true|yes|on)$/i.test(flagValue));
}

// ============================================================================
// HELPER FUNCTIONS - Configuration Loading
// ============================================================================

/**
 * Load flow configurations from JSON file
 * 
 * @returns {Array} - Array of flow configuration objects
 */
function loadFlowConfigurations() {
  const configPath = path.join(__dirname, 'JSON/seed-flow-values.json');
  
  try {
    const configData = fs.readFileSync(configPath, 'utf8');
    const configurations = JSON.parse(configData);
    
    console.log(`📋 Loaded ${configurations.length} flow configurations from JSON`);
    return configurations;
    
  } catch (error) {
    console.error('❌ Failed to load flow configurations:', error);
    throw error;
  }
}

/**
 * Filter out excluded providers from configurations
 * 
 * @param {Array} configurations - Flow configurations
 * @returns {Array} - Filtered configurations
 */
function filterExcludedProviders(configurations) {
  const filtered = configurations.filter(config => {
    // Check if provider name is in excluded list
    if (config.providerName && EXCLUDED_PROVIDERS.includes(config.providerName)) {
      return false;
    }
    
    // Check if any provider in grouped flows is excluded
    if (config.providers && Array.isArray(config.providers)) {
      const hasExcluded = config.providers.some(provider => 
        EXCLUDED_PROVIDERS.includes(provider)
      );
      if (hasExcluded) {
        return false;
      }
    }
    
    return true;
  });
  
  const excludedCount = configurations.length - filtered.length;
  if (excludedCount > 0) {
    console.log(`🚫 Filtered out ${excludedCount} excluded provider(s)`);
  }
  
  return filtered;
}

/**
 * Sort configurations by runTime (chronological order)
 * 
 * @param {Array} configurations - Flow configurations
 * @returns {Array} - Sorted configurations
 */
function sortByRunTime(configurations) {
  return [...configurations].sort((a, b) => {
    const timeA = a.runTime || '00:00';
    const timeB = b.runTime || '00:00';
    
    // Compare HH:MM format
    const [hoursA, minutesA] = timeA.split(':').map(Number);
    const [hoursB, minutesB] = timeB.split(':').map(Number);
    
    const totalMinutesA = (hoursA * 60) + minutesA;
    const totalMinutesB = (hoursB * 60) + minutesB;
    
    return totalMinutesA - totalMinutesB;
  });
}

/**
 * Filter configurations based on feature flags
 * 
 * @param {Array} configurations - Flow configurations
 * @returns {Object} - Object with filtered configurations and skipped list
 */
function filterByFeatureFlags(configurations) {
  const enabled = [];
  const skipped = [];
  
  configurations.forEach(config => {
    const flagName = config.featureFlag;
    
    if (isFeatureFlagEnabled(flagName)) {
      enabled.push(config);
    } else {
      skipped.push({
        config,
        reason: `Feature flag disabled: ${flagName || 'N/A'}`
      });
    }
  });
  
  if (skipped.length > 0) {
    console.log(`⏭️  Skipped ${skipped.length} flow(s) due to feature flags`);
  }
  
  return { enabled, skipped };
}

// ============================================================================
// HELPER FUNCTIONS - Flow Creation
// ============================================================================

/**
 * Check if a flow exists in the database
 * 
 * @param {string} flowName - Flow name (e.g., 'provider-name-flow')
 * @returns {Promise<Object|null>} - Flow metadata or null if not found
 */
async function flowExists(flowName) {
  try {
    const query = `
      SELECT flow_id, flow_name, status
      FROM flow_metadata
      WHERE flow_name = $1
      LIMIT 1
    `;
    
    const result = await pool.query(query, [flowName]);
    return result.rows.length > 0 ? result.rows[0] : null;
    
  } catch (error) {
    console.error(`❌ Error checking if flow exists: ${flowName}`, error.message);
    return null;
  }
}

/**
 * Create a flow from configuration
 * Reuses logic from seed-flows.js
 * Phase 3 Step 3.3: Flow Creation Logic
 * 
 * @param {Object} config - Flow configuration
 * @returns {Promise<Object>} - Created flow result
 */
async function createFlowFromConfig(config) {
  try {
    // Validate provider exists before creating flow
    if (config.providerName && config.providerName !== 'cleanup-flow') {
      const provider = providerRegistry.getProvider(config.providerName);
      if (!provider) {
        throw new Error(`Provider not found: ${config.providerName}`);
      }
    }
    
    let result;
    
    // Handle cleanup flow (grouped flow with multiple providers)
    if (config.providerName === 'cleanup-flow' && config.providers && Array.isArray(config.providers)) {
      console.log(`   Type: Grouped Flow (${config.providers.length} providers)`);
      
      // Validate all cleanup providers exist
      for (const providerName of config.providers) {
        const provider = providerRegistry.getProvider(providerName);
        if (!provider) {
          console.warn(`   ⚠️  Provider not found: ${providerName}`);
        } else {
          console.log(`   ✓ Provider validated: ${providerName}`);
        }
      }
      
      // Create cleanup flow with multiple providers
      const flowConfig = {
        name: 'evening-cleanup-flow',
        description: config.description || 'Evening cleanup operations',
        executionInterval: config.interval,
        scheduleTime: config.runTime,
        timezone: 'America/New_York',
        providers: config.providers.map((providerName) => ({
          name: providerName,
          dependsOn: null // All cleanup providers can run in parallel for now
        }))
      };
      
      result = await flowManager.createFlowWithProviders(flowConfig);
      
    } else {
      // Create individual provider flow
      console.log('   Type: Individual Provider Flow');
      
      const flowConfig = {
        name: `${config.providerName}-flow`,
        description: config.description || `Flow for ${config.providerName}`,
        executionInterval: config.interval,
        scheduleTime: config.runTime,
        timezone: 'America/New_York',
        providers: [
          {
            name: config.providerName,
            dependsOn: null
          }
        ]
      };
      
      result = await flowManager.createFlowWithProviders(flowConfig);
      
      // Create cross-flow dependency if specified
      if (config.hasDependency && config.dependencyJobComplete) {
        console.log(`   🔗 Setting up cross-flow dependency: ${config.dependencyJobComplete}`);
        try {
          await flowManager.createCrossFlowDependency(result.flowId, config.dependencyJobComplete);
        } catch (error) {
          console.error(`   ⚠️  Failed to create cross-flow dependency:`, error.message);
          // Don't fail flow creation if dependency creation fails
        }
      }
    }
    
    console.log(`   ✅ Flow created successfully!`);
    console.log(`      Flow ID: ${result.flowId}`);
    console.log(`      Providers: ${result.providers || 'N/A'}`);
    console.log(`      Next Run: ${result.nextRunTime || 'N/A'}`);
    
    return result;
    
  } catch (error) {
    console.error(`   ❌ Failed to create flow: ${error.message}`);
    throw error;
  }
}

/**
 * Ensure flow exists, create if missing
 * Phase 3 Step 3.3: Flow Creation Logic
 * 
 * @param {Object} config - Flow configuration
 * @returns {Promise<string>} - Flow ID
 */
async function ensureFlowExists(config) {
  try {
    // Determine flow name from config
    let flowName;
    if (config.providerName === 'cleanup-flow' && config.providers) {
      flowName = 'evening-cleanup-flow';
    } else {
      flowName = `${config.providerName}-flow`;
    }
    
    // Check if flow exists
    const existingFlow = await flowExists(flowName);
    
    if (existingFlow) {
      console.log(`   ✓ Flow already exists: ${flowName} (ID: ${existingFlow.flow_id})`);
      return existingFlow.flow_id;
    }
    
    // Flow doesn't exist, create it
    console.log(`   📝 Creating flow: ${flowName}`);
    const result = await createFlowFromConfig(config);
    
    if (!result || !result.flowId) {
      throw new Error(`Flow creation returned invalid result for ${flowName}`);
    }
    
    return result.flowId;
    
  } catch (error) {
    console.error(`   ❌ Error ensuring flow exists: ${error.message}`);
    throw error;
  }
}

// ============================================================================
// HELPER FUNCTIONS - Job Completion Waiting
// ============================================================================

/**
 * Wait for all jobs from a flow to complete
 * CRITICAL: This ensures sequential execution - next flow won't start until all jobs complete
 * Phase 3 Step 3.5: Sequential Execution Loop
 * 
 * @param {string} flowId - Flow ID
 * @param {string} flowName - Flow name for logging
 * @param {Object} options - Options for waiting
 * @param {number} options.maxWaitTimeMs - Maximum time to wait in milliseconds (default: 30 minutes)
 * @param {boolean} options.continueOnTimeout - If true, continue execution even if timeout is reached (default: false)
 * @returns {Promise<boolean>} - True if all jobs completed successfully, false if timeout or error
 */
async function waitForFlowJobsToComplete(flowId, flowName, options = {}) {
  const POLL_INTERVAL_MS = 2000; // Poll every 2 seconds
  const MAX_WAIT_TIME_MS = options.maxWaitTimeMs || 30 * 60 * 1000; // Default: 30 minutes
  const CONTINUE_ON_TIMEOUT = options.continueOnTimeout || false;
  const startTime = Date.now();
  let pollCount = 0;
  
  // Map of queue names to queue instances
  const queues = {
    'data-ingestion-queue': dataIngestionQueue,
    'calculation-queue': calculationQueue,
    'email-queue': emailQueue,
    'health-check-queue': healthCheckQueue,
    'trade-queue': tradeQueue,
    'basic-queue': basicQueue,
    'data-validation-queue': dataValidationQueue
  };
  
  console.log(`\n   ⏳ Waiting for all jobs from flow "${flowName}" to complete...`);
  
  while (true) {
    pollCount++;
    const elapsed = Date.now() - startTime;
    
    // Check timeout
    if (elapsed > MAX_WAIT_TIME_MS) {
      if (CONTINUE_ON_TIMEOUT) {
        console.warn(`   ⚠️  Timeout waiting for jobs to complete (${Math.round(elapsed / 1000)}s)`);
        console.warn(`   ⏭️  Continuing with next flow (continueOnTimeout enabled)`);
        return false; // Return false but continue execution
      } else {
        console.error(`   ❌ Timeout waiting for jobs to complete (${Math.round(elapsed / 1000)}s)`);
        return false;
      }
    }
    
    // Get job counts for all queues
    const queueStatuses = {};
    let totalWaiting = 0;
    let totalActive = 0;
    let allQueuesEmpty = true;
    
    for (const [queueName, queue] of Object.entries(queues)) {
      try {
        const counts = await queue.getJobCounts();
        const waiting = counts.waiting || 0;
        const active = counts.active || 0;
        const total = waiting + active;
        
        queueStatuses[queueName] = {
          waiting,
          active,
          total
        };
        
        totalWaiting += waiting;
        totalActive += active;
        
        if (total > 0) {
          allQueuesEmpty = false;
        }
      } catch (error) {
        console.warn(`   ⚠️  Error checking queue ${queueName}:`, error.message);
        // Continue checking other queues
      }
    }
    
    // Log progress every 10 polls (20 seconds) or if queues are empty
    if (pollCount % 10 === 0 || allQueuesEmpty) {
      const statusLines = Object.entries(queueStatuses)
        .filter(([_, status]) => status.total > 0)
        .map(([name, status]) => `      ${name}: ${status.waiting} waiting, ${status.active} active`)
        .join('\n');
      
      if (statusLines) {
        console.log(`   📊 [${Math.round(elapsed / 1000)}s] Queue status:`);
        console.log(statusLines);
      }
    }
    
    // Check if all queues are empty
    if (allQueuesEmpty) {
      const waitTime = Math.round(elapsed / 1000);
      console.log(`   ✅ All jobs completed! (waited ${waitTime}s)`);
      return true;
    }
    
    // Monitor resources during waiting
    if (pollCount % 5 === 0) {
      // Check database pool every 10 seconds
      const poolMetrics = await monitorDatabasePool();
      if (poolMetrics.alerts && poolMetrics.alerts.length > 0) {
        console.warn(`   ⚠️  Database pool alerts: ${poolMetrics.alerts.map(a => a.message).join(', ')}`);
      }
    }
    
    // Wait before next poll
    await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

// ============================================================================
// HELPER FUNCTIONS - Dependency Resolution
// ============================================================================

/**
 * Phase 3 Step 3.4: Check if flow dependencies are satisfied
 * 
 * @param {Object} config - Flow configuration
 * @param {Array} completedFlows - Array of completed flow IDs and flow names
 * @returns {Promise<boolean>} - True if dependencies are satisfied
 */
async function checkDependencies(config, completedFlows) {
  try {
    // If no dependency flag, dependencies are satisfied
    if (!config.hasDependency || !config.dependencyJobComplete) {
      return true;
    }
    
    const dependencyPattern = config.dependencyJobComplete;
    console.log(`   🔍 Checking dependency: ${dependencyPattern}`);
    
    // Handle specific dependency patterns
    if (dependencyPattern === 'All Data Ingestion Jobs Complete') {
      // Verify all data ingestion jobs are complete
      const counts = await dataIngestionQueue.getJobCounts();
      const allComplete = (counts.waiting || 0) + (counts.active || 0) === 0;
      
      if (!allComplete) {
        console.log(`   ⏸️  Data ingestion jobs still running: ${counts.waiting || 0} waiting, ${counts.active || 0} active`);
        return false;
      }
      
      // Also verify all data ingestion flows have completed
      // Note: completedFlows tracking will be added in Step 3.5 execution loop
      
      // Check if there are any data ingestion flows that haven't completed yet
      const query = `
        SELECT flow_id, flow_name, status
        FROM flow_metadata
        WHERE (flow_name LIKE '%data-ingestion%' OR flow_name LIKE '%massive-fetch%')
          AND status IN ('running', 'queued', 'waiting')
        LIMIT 1
      `;
      const result = await pool.query(query);
      
      if (result.rows.length > 0) {
        console.log(`   ⏸️  Data ingestion flows still running: ${result.rows.map(r => r.flow_name).join(', ')}`);
        return false;
      }
      
      console.log(`   ✅ All data ingestion jobs and flows complete`);
      return true;
      
    } else if (dependencyPattern === 'All Calculations Jobs Complete') {
      // Verify all calculation jobs are complete
      const counts = await calculationQueue.getJobCounts();
      const allComplete = (counts.waiting || 0) + (counts.active || 0) === 0;
      
      if (!allComplete) {
        console.log(`   ⏸️  Calculation jobs still running: ${counts.waiting || 0} waiting, ${counts.active || 0} active`);
        return false;
      }
      
      // Also verify all calculation flows have completed
      const query = `
        SELECT flow_id, flow_name, status
        FROM flow_metadata
        WHERE (flow_name LIKE '%calculation%' OR flow_name LIKE '%quality-score%' OR flow_name LIKE '%price-level%')
          AND status IN ('running', 'queued', 'waiting')
        LIMIT 1
      `;
      const result = await pool.query(query);
      
      if (result.rows.length > 0) {
        console.log(`   ⏸️  Calculation flows still running: ${result.rows.map(r => r.flow_name).join(', ')}`);
        return false;
      }
      
      console.log(`   ✅ All calculation jobs and flows complete`);
      return true;
      
    } else {
      // Use FlowManager's checkDependencyPattern for other patterns
      // Map dependency description to pattern
      const patternMap = {
        'All Data Ingestion Jobs Complete': 'data-ingestion',
        'All Calculations Jobs Complete': 'calculation'
      };
      
      const pattern = patternMap[dependencyPattern] || dependencyPattern;
      const satisfied = await flowManager.checkDependencyPattern(pattern);
      
      if (!satisfied) {
        console.log(`   ⏸️  Dependency pattern not satisfied: ${pattern}`);
        return false;
      }
      
      console.log(`   ✅ Dependency pattern satisfied: ${pattern}`);
      return true;
    }
    
  } catch (error) {
    console.error(`   ❌ Error checking dependencies: ${error.message}`);
    // On error, assume dependencies not satisfied to be safe
    return false;
  }
}

/**
 * Phase 3 Step 3.4: Wait for dependency completion
 * Polls until dependency is satisfied, with resource monitoring
 * 
 * @param {Object} config - Flow configuration
 * @param {Array} completedFlows - Array of completed flow IDs and flow names
 * @param {number} maxWaitTimeMs - Maximum time to wait (default: 30 minutes)
 * @param {number} pollIntervalMs - Polling interval in milliseconds (default: 5 seconds)
 * @returns {Promise<boolean>} - True if dependency completed successfully
 */
async function waitForDependencyCompletion(config, completedFlows, maxWaitTimeMs = 30 * 60 * 1000, pollIntervalMs = 5000) {
  if (!config.hasDependency || !config.dependencyJobComplete) {
    return true; // No dependency to wait for
  }
  
  const startTime = Date.now();
  const dependencyPattern = config.dependencyJobComplete;
  let pollCount = 0;
  
  console.log(`   ⏳ Waiting for dependency: ${dependencyPattern}`);
  console.log(`      Max wait time: ${maxWaitTimeMs / 1000 / 60} minutes`);
  console.log(`      Poll interval: ${pollIntervalMs / 1000} seconds`);
  
  while (Date.now() - startTime < maxWaitTimeMs) {
    pollCount++;
    
    // Check if dependency is satisfied
    const satisfied = await checkDependencies(config, completedFlows);
    
    if (satisfied) {
      const waitTime = Date.now() - startTime;
      console.log(`   ✅ Dependency satisfied after ${Math.round(waitTime / 1000)}s (${pollCount} polls)`);
      return true;
    }
    
    // Monitor resources during waiting
    if (pollCount % 12 === 0) { // Every 60 seconds (12 * 5s)
      const poolMetrics = await monitorDatabasePool('dependency-wait', null);
      const redisMetrics = await monitorRedis('dependency-wait');
      
      console.log(`   📊 Resource status (poll ${pollCount}):`);
      console.log(`      DB Pool: ${poolMetrics.totalCount || 0}/${poolMetrics.max || 30} connections`);
      console.log(`      Redis: ${redisMetrics.connected ? 'Connected' : 'Disconnected'}`);
    }
    
    // Wait before next poll
    await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
  }
  
  // Timeout reached
  const waitTime = Date.now() - startTime;
  console.error(`   ❌ Dependency wait timeout after ${Math.round(waitTime / 1000)}s (${pollCount} polls)`);
  console.error(`      Dependency: ${dependencyPattern}`);
  return false;
}

// ============================================================================
// HELPER FUNCTIONS - Resource Monitoring
// ============================================================================

/**
 * Phase 3 Step 3.9: Monitor database connection pool usage
 * Checks pool usage and sends alerts if thresholds exceeded
 * Phase 3 Step 3.10: Tracks peak usage for summary report
 * 
 * @param {string} flowName - Current flow name (for context)
 * @param {Object} metricsTracker - Optional metrics tracker object to update peaks
 * @returns {Promise<Object>} - Pool metrics and alert status
 */
async function monitorDatabasePool(flowName = 'unknown', metricsTracker = null) {
  try {
    const totalCount = pool.totalCount || 0;
    const idleCount = pool.idleCount || 0;
    const waitingCount = pool.waitingCount || 0;
    const maxConnections = MAX_POOL_CONNECTIONS;
    const activeConnections = totalCount - idleCount;
    const usagePercent = (totalCount / maxConnections) * 100;
    
    const metrics = {
      totalCount,
      idleCount,
      waitingCount,
      activeConnections,
      max: maxConnections,
      usagePercent: Math.round(usagePercent),
      alerts: []
    };
    
    // Phase 3 Step 3.10: Track peak usage for summary report
    if (metricsTracker && metricsTracker.resources && metricsTracker.resources.databasePool) {
      const poolTracker = metricsTracker.resources.databasePool;
      if (totalCount > poolTracker.peakTotal) {
        poolTracker.peakTotal = totalCount;
        poolTracker.peakIdle = idleCount;
        poolTracker.peakWaiting = waitingCount;
        poolTracker.peakUsagePercent = usagePercent;
      }
    }
    
    // Thresholds
    const WARNING_THRESHOLD = 25; // 25/30 connections
    const CRITICAL_THRESHOLD = 28; // 28/30 connections
    
    // Alert throttling (5 minutes between alerts)
    const now = Date.now();
    const ALERT_THROTTLE_MS = 5 * 60 * 1000;
    const lastAlertKey = `db-pool-${totalCount > CRITICAL_THRESHOLD ? 'critical' : 'warning'}`;
    
    // Check critical threshold
    if (totalCount > CRITICAL_THRESHOLD) {
      const lastAlertTime = monitorDatabasePool[lastAlertKey] || 0;
      
      if (now - lastAlertTime > ALERT_THROTTLE_MS) {
        try {
          await alertManager.createAlert({
            type: 'execute-all-flows-db-pool-critical',
            category: 'system',
            severity: 'critical',
            title: 'Database Pool Usage Critical',
            message: `Database connection pool is critically high: ${totalCount}/${maxConnections} connections in use (${usagePercent.toFixed(1)}%). ${idleCount} idle, ${waitingCount} waiting. Pool exhaustion may cause flow execution delays.`,
            context_data: {
              totalConnections: totalCount,
              activeConnections,
              idleConnections: idleCount,
              waitingConnections: waitingCount,
              maxConnections,
              usagePercent: Math.round(usagePercent),
              flowName,
              threshold: CRITICAL_THRESHOLD
            },
            source: 'execute-all-flows'
          });
          
          monitorDatabasePool[lastAlertKey] = now;
          
          // Track alert in metrics tracker if provided
          if (metricsTracker && metricsTracker.alerts) {
            metricsTracker.alerts.push({
              severity: 'critical',
              type: 'execute-all-flows-db-pool-critical',
              title: 'Database Pool Usage Critical',
              message: `Database connection pool is critically high: ${totalCount}/${maxConnections} connections in use (${usagePercent.toFixed(1)}%)`
            });
          }
          
          console.warn(`   🚨 CRITICAL: Database pool usage: ${totalCount}/${maxConnections} (${usagePercent.toFixed(1)}%)`);
        } catch (alertError) {
          console.error(`   ❌ Failed to send critical alert: ${alertError.message}`);
        }
      }
    } 
    // Check warning threshold
    else if (totalCount > WARNING_THRESHOLD) {
      const lastAlertTime = monitorDatabasePool[lastAlertKey] || 0;
      
      if (now - lastAlertTime > ALERT_THROTTLE_MS) {
        try {
          await alertManager.createAlert({
            type: 'execute-all-flows-db-pool-warning',
            category: 'system',
            severity: 'warning',
            title: 'Database Pool Usage High',
            message: `Database connection pool usage is high: ${totalCount}/${maxConnections} connections in use (${usagePercent.toFixed(1)}%). ${idleCount} idle, ${waitingCount} waiting. Monitor for potential pool exhaustion.`,
            context_data: {
              totalConnections: totalCount,
              activeConnections,
              idleConnections: idleCount,
              waitingConnections: waitingCount,
              maxConnections,
              usagePercent: Math.round(usagePercent),
              flowName,
              threshold: WARNING_THRESHOLD
            },
            source: 'execute-all-flows'
          });
          
          monitorDatabasePool[lastAlertKey] = now;
          
          // Track alert in metrics tracker if provided
          if (metricsTracker && metricsTracker.alerts) {
            metricsTracker.alerts.push({
              severity: 'warning',
              type: 'execute-all-flows-db-pool-warning',
              title: 'Database Pool Usage High',
              message: `Database connection pool usage is high: ${totalCount}/${maxConnections} connections in use (${usagePercent.toFixed(1)}%)`
            });
          }
          
          console.warn(`   ⚠️  WARNING: Database pool usage: ${totalCount}/${maxConnections} (${usagePercent.toFixed(1)}%)`);
        } catch (alertError) {
          console.error(`   ❌ Failed to send warning alert: ${alertError.message}`);
        }
      }
    }
    
    return metrics;
    
  } catch (error) {
    console.error(`   ❌ Error monitoring database pool: ${error.message}`);
    return {
      totalCount: 0,
      idleCount: 0,
      waitingCount: 0,
      activeConnections: 0,
      max: 30,
      usagePercent: 0,
      alerts: [{
        severity: 'error',
        message: `Monitoring error: ${error.message}`
      }]
    };
  }
}

/**
 * Phase 3 Step 3.9: Monitor Redis memory and connection status
 * Checks Redis memory usage and connection status, sends alerts if thresholds exceeded
 * 
 * @param {string} flowName - Current flow name (for context)
 * @param {Object} metricsTracker - Optional metrics tracker object to update peaks
 * @returns {Promise<Object>} - Redis metrics and alert status
 */
async function monitorRedis(flowName = 'unknown', metricsTracker = null) {
  try {
    // Check connection status
    let connected = false;
    try {
      await redis.ping();
      connected = true;
    } catch (pingError) {
      connected = false;
    }
    
    const metrics = {
      connected,
      memoryUsage: 0,
      memoryUsagePercent: 0,
      usedMemory: 0,
      maxMemory: 0,
      alerts: []
    };
    
    // If not connected, send critical alert
    if (!connected) {
      const now = Date.now();
      const ALERT_THROTTLE_MS = 5 * 60 * 1000;
      const lastAlertTime = monitorRedis.lastConnectionAlertTime || 0;
      
      if (now - lastAlertTime > ALERT_THROTTLE_MS) {
        try {
          await alertManager.createAlert({
            type: 'execute-all-flows-redis-connection-failure',
            category: 'system',
            severity: 'critical',
            title: 'Redis Connection Failure',
            message: `Redis connection failed during flow execution. Cannot verify memory usage or connection status. Flow execution may be impacted.`,
            context_data: {
              flowName,
              timestamp: new Date().toISOString()
            },
            source: 'execute-all-flows'
          });
          
          monitorRedis.lastConnectionAlertTime = now;
          
          // Track alert in metrics tracker if provided
          if (metricsTracker && metricsTracker.alerts) {
            metricsTracker.alerts.push({
              severity: 'critical',
              type: 'execute-all-flows-redis-connection-failure',
              title: 'Redis Connection Failure',
              message: `Redis connection failed`
            });
          }
          
          metrics.alerts.push({
            severity: 'critical',
            message: 'Redis connection failed'
          });
          
          console.error(`   🚨 CRITICAL: Redis connection failed`);
        } catch (alertError) {
          console.error(`   ❌ Failed to send Redis connection alert: ${alertError.message}`);
        }
      }
      
      // Update metrics tracker
      if (metricsTracker && metricsTracker.resources && metricsTracker.resources.redis) {
        metricsTracker.resources.redis.connected = connected;
      }
      
      return metrics;
    }
    
    // Get memory info
    try {
      const info = await redis.info('memory');
      const memoryLines = info.split('\r\n');
      
      let usedMemory = 0;
      let maxMemory = 0;
      
      for (const line of memoryLines) {
        if (line.startsWith('used_memory:')) {
          usedMemory = parseInt(line.split(':')[1], 10);
        } else if (line.startsWith('maxmemory:')) {
          const maxMemStr = line.split(':')[1];
          maxMemory = maxMemStr === '0' ? 0 : parseInt(maxMemStr, 10);
        }
      }
      
      metrics.usedMemory = usedMemory;
      metrics.maxMemory = maxMemory;
      metrics.memoryUsage = usedMemory; // Store bytes for peak tracking
      
      // Calculate memory usage percentage
      if (maxMemory > 0) {
        metrics.memoryUsagePercent = Math.round((usedMemory / maxMemory) * 100);
      } else {
        // If maxmemory is 0, Redis has no limit set
        // Use a heuristic: if used_memory > 1GB, consider it high usage
        const oneGB = 1024 * 1024 * 1024;
        if (usedMemory > oneGB) {
          metrics.memoryUsagePercent = Math.round((usedMemory / (oneGB * 2)) * 100); // Assume 2GB as baseline
        } else {
          metrics.memoryUsagePercent = 0;
        }
      }
      
      // Phase 3 Step 3.10: Track peak usage for summary report
      if (metricsTracker && metricsTracker.resources && metricsTracker.resources.redis) {
        const redisTracker = metricsTracker.resources.redis;
        if (usedMemory > redisTracker.peakMemoryUsage) {
          redisTracker.peakMemoryUsage = usedMemory;
          redisTracker.peakMemoryPercent = metrics.memoryUsagePercent;
        }
        redisTracker.connected = connected;
      }
      
      // Check memory threshold (85%)
      const MEMORY_THRESHOLD = 85;
      if (metrics.memoryUsagePercent > MEMORY_THRESHOLD) {
        const now = Date.now();
        const ALERT_THROTTLE_MS = 5 * 60 * 1000;
        const lastAlertTime = monitorRedis.lastMemoryAlertTime || 0;
        
        if (now - lastAlertTime > ALERT_THROTTLE_MS) {
          try {
            await alertManager.createAlert({
              type: 'execute-all-flows-redis-memory-critical',
              category: 'system',
              severity: 'critical',
              title: 'Redis Memory Usage Critical',
              message: `Redis memory usage is critical: ${metrics.memoryUsagePercent}% (${Math.round(usedMemory / 1024 / 1024)}MB used). Memory exhaustion may cause job failures.`,
              context_data: {
                memoryUsagePercent: metrics.memoryUsagePercent,
                usedMemoryMB: Math.round(usedMemory / 1024 / 1024),
                maxMemoryMB: maxMemory > 0 ? Math.round(maxMemory / 1024 / 1024) : 'unlimited',
                flowName,
                threshold: MEMORY_THRESHOLD
              },
              source: 'execute-all-flows'
            });
            
            monitorRedis.lastMemoryAlertTime = now;
            metrics.alerts.push({
              severity: 'critical',
              message: `Memory usage critical: ${metrics.memoryUsagePercent}%`
            });
            
            console.error(`   🚨 CRITICAL: Redis memory usage: ${metrics.memoryUsagePercent}%`);
          } catch (alertError) {
            console.error(`   ❌ Failed to send Redis memory alert: ${alertError.message}`);
          }
        }
      }
      
    } catch (infoError) {
      console.warn(`   ⚠️  Could not get Redis memory info: ${infoError.message}`);
      metrics.alerts.push({
        severity: 'warning',
        message: `Could not retrieve memory info: ${infoError.message}`
      });
    }
    
    return metrics;
    
  } catch (error) {
    console.error(`   ❌ Error monitoring Redis: ${error.message}`);
    return {
      connected: false,
      memoryUsage: 0,
      memoryUsagePercent: 0,
      usedMemory: 0,
      maxMemory: 0,
      alerts: [{
        severity: 'error',
        message: `Monitoring error: ${error.message}`
      }]
    };
  }
}

/**
 * Monitor queue job counts
 * 
 * @param {Array} queueNames - Array of queue names to monitor
 * @returns {Object} - Queue metrics and alert status
 */
async function monitorQueues(queueNames) {
  // TODO: Step 3.9 - Implement queue monitoring
  // 1. Get job counts for each queue (waiting, active, completed, failed)
  // 2. Send alerts if thresholds exceeded
  // 3. Return queue metrics
  return {
    queues: {},
    alerts: []
  };
}

// ============================================================================
// HELPER FUNCTIONS - Summary Report
// ============================================================================

/**
 * Phase 3 Step 3.10: Generate comprehensive summary report
 * 
 * @param {Object} results - Execution results
 * @param {Object} metrics - Resource metrics (peaks, alerts)
 * @returns {string} - Formatted summary report
 */
function generateSummaryReport(results, metrics = {}) {
  const lines = [];
  
  lines.push('='.repeat(80));
  lines.push('📊 EXECUTION SUMMARY REPORT');
  lines.push('='.repeat(80));
  lines.push('');
  
  // Overall Statistics
  lines.push('📈 Overall Statistics:');
  lines.push(`   Total flows configured: ${results.total || 0}`);
  lines.push(`   ✅ Successful executions: ${results.successful?.length || 0}`);
  lines.push(`   ❌ Failed executions: ${results.failed?.length || 0}`);
  lines.push(`   ⏭️  Skipped flows: ${results.skipped?.length || 0}`);
  lines.push(`   ⏱️  Total execution time: ${formatDuration(results.executionTime || 0)}`);
  lines.push('');
  
  // Job Statistics
  const totalJobsCreated = (results.successful || []).reduce((sum, r) => sum + (r.jobsCreated || 0), 0);
  const totalJobsFailed = (results.successful || []).reduce((sum, r) => sum + (r.jobsFailed || 0), 0);
  const totalProvidersCompleted = (results.successful || []).reduce((sum, r) => sum + (r.completedProviders || 0), 0);
  const totalProvidersTotal = (results.successful || []).reduce((sum, r) => sum + (r.totalProviders || 0), 0);
  
  lines.push('📦 Job Statistics:');
  lines.push(`   Total jobs created: ${totalJobsCreated}`);
  lines.push(`   Total jobs failed: ${totalJobsFailed}`);
  lines.push(`   Total jobs completed: ${totalJobsCreated - totalJobsFailed}`);
  lines.push(`   Providers completed: ${totalProvidersCompleted}/${totalProvidersTotal}`);
  lines.push('');
  
  // Successful Executions
  if (results.successful && results.successful.length > 0) {
    lines.push('✅ Successful Executions:');
    results.successful.forEach((result, index) => {
      lines.push(`   ${index + 1}. ${result.flowName || 'Unknown'}`);
      lines.push(`      Execution time: ${formatDuration(result.executionTime || 0)}`);
      lines.push(`      Jobs created: ${result.jobsCreated || 0} | Failed: ${result.jobsFailed || 0}`);
      lines.push(`      Providers: ${result.completedProviders || 0}/${result.totalProviders || 0}`);
      if (result.config?.runTime) {
        lines.push(`      Scheduled time: ${result.config.runTime}`);
      }
    });
    lines.push('');
  }
  
  // Failed Executions
  if (results.failed && results.failed.length > 0) {
    lines.push('❌ Failed Executions:');
    results.failed.forEach((result, index) => {
      lines.push(`   ${index + 1}. ${result.flowName || 'Unknown'}`);
      lines.push(`      Error: ${result.error || 'Unknown error'}`);
      if (result.stage) {
        lines.push(`      Stage: ${result.stage}`);
      }
      if (result.config?.runTime) {
        lines.push(`      Scheduled time: ${result.config.runTime}`);
      }
    });
    lines.push('');
  }
  
  // Skipped Flows
  if (results.skipped && results.skipped.length > 0) {
    lines.push('⏭️  Skipped Flows:');
    const skippedByReason = {};
    results.skipped.forEach(item => {
      const reason = item.reason || 'Unknown reason';
      if (!skippedByReason[reason]) {
        skippedByReason[reason] = [];
      }
      const flowName = item.config?.providerName || item.flowName || 'Unknown';
      skippedByReason[reason].push(flowName);
    });
    
    Object.entries(skippedByReason).forEach(([reason, flows]) => {
      lines.push(`   ${reason} (${flows.length}):`);
      flows.forEach(flowName => {
        lines.push(`      - ${flowName}`);
      });
    });
    lines.push('');
  }
  
  // Resource Usage Statistics
  if (metrics.resources) {
    lines.push('💾 Resource Usage Statistics:');
    
    // Database Pool
    if (metrics.resources.databasePool) {
      const pool = metrics.resources.databasePool;
      lines.push(`   Database Connection Pool:`);
      lines.push(`      Peak usage: ${pool.peakTotal || 0}/${pool.max || 30} connections`);
      lines.push(`      Peak idle: ${pool.peakIdle || 0} connections`);
      lines.push(`      Peak waiting: ${pool.peakWaiting || 0} connections`);
      if (pool.peakUsagePercent) {
        lines.push(`      Peak usage: ${pool.peakUsagePercent.toFixed(1)}%`);
      }
    }
    
    // Redis Memory
    if (metrics.resources.redis) {
      const redis = metrics.resources.redis;
      lines.push(`   Redis:`);
      lines.push(`      Peak memory usage: ${formatBytes(redis.peakMemoryUsage || 0)}`);
      if (redis.peakMemoryPercent) {
        lines.push(`      Peak memory: ${redis.peakMemoryPercent.toFixed(1)}%`);
      }
      lines.push(`      Connection status: ${redis.connected ? '✅ Connected' : '❌ Disconnected'}`);
    }
    
    lines.push('');
  }
  
  // Alert Summary
  if (metrics.alerts && metrics.alerts.length > 0) {
    lines.push('🚨 Alerts Triggered:');
    const alertsBySeverity = {
      critical: [],
      warning: [],
      info: []
    };
    
    metrics.alerts.forEach(alert => {
      const severity = alert.severity || 'info';
      alertsBySeverity[severity].push(alert);
    });
    
    if (alertsBySeverity.critical.length > 0) {
      lines.push(`   🔴 Critical (${alertsBySeverity.critical.length}):`);
      alertsBySeverity.critical.forEach(alert => {
        lines.push(`      - ${alert.title || alert.type || 'Unknown'}: ${alert.message || ''}`);
      });
    }
    
    if (alertsBySeverity.warning.length > 0) {
      lines.push(`   🟡 Warning (${alertsBySeverity.warning.length}):`);
      alertsBySeverity.warning.forEach(alert => {
        lines.push(`      - ${alert.title || alert.type || 'Unknown'}: ${alert.message || ''}`);
      });
    }
    
    if (alertsBySeverity.info.length > 0) {
      lines.push(`   🔵 Info (${alertsBySeverity.info.length}):`);
      alertsBySeverity.info.forEach(alert => {
        lines.push(`      - ${alert.title || alert.type || 'Unknown'}: ${alert.message || ''}`);
      });
    }
    
    lines.push('');
  }
  
  // Execution Time Breakdown
  if (results.successful && results.successful.length > 0) {
    const executionTimes = results.successful
      .map(r => r.executionTime || 0)
      .filter(t => t > 0)
      .sort((a, b) => b - a);
    
    if (executionTimes.length > 0) {
      const avgTime = executionTimes.reduce((sum, t) => sum + t, 0) / executionTimes.length;
      const minTime = Math.min(...executionTimes);
      const maxTime = Math.max(...executionTimes);
      
      lines.push('⏱️  Execution Time Breakdown:');
      lines.push(`   Average: ${formatDuration(avgTime)}`);
      lines.push(`   Fastest: ${formatDuration(minTime)}`);
      lines.push(`   Slowest: ${formatDuration(maxTime)}`);
      lines.push('');
      
      // Top 5 slowest flows
      if (executionTimes.length > 0) {
        lines.push('   Top 5 Slowest Flows:');
        const slowestFlows = results.successful
          .filter(r => r.executionTime > 0)
          .sort((a, b) => (b.executionTime || 0) - (a.executionTime || 0))
          .slice(0, 5);
        
        slowestFlows.forEach((result, index) => {
          lines.push(`      ${index + 1}. ${result.flowName || 'Unknown'}: ${formatDuration(result.executionTime || 0)}`);
        });
        lines.push('');
      }
    }
  }
  
  // Success Rate
  const totalProcessed = (results.successful?.length || 0) + (results.failed?.length || 0);
  if (totalProcessed > 0) {
    const successRate = ((results.successful?.length || 0) / totalProcessed * 100).toFixed(1);
    lines.push('📊 Success Rate:');
    lines.push(`   ${successRate}% (${results.successful?.length || 0}/${totalProcessed} flows)`);
    lines.push('');
  }
  
  lines.push('='.repeat(80));
  lines.push('✅ Summary Report Complete');
  lines.push('='.repeat(80));
  
  return lines.join('\n');
}

/**
 * Format duration in milliseconds to human-readable string
 * 
 * @param {number} ms - Duration in milliseconds
 * @returns {string} - Formatted duration
 */
function formatDuration(ms) {
  if (!ms || ms < 0) return '0s';
  
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  
  if (hours > 0) {
    return `${hours}h ${minutes % 60}m ${seconds % 60}s`;
  } else if (minutes > 0) {
    return `${minutes}m ${seconds % 60}s`;
  } else {
    return `${seconds}s`;
  }
}

/**
 * Format bytes to human-readable string
 * 
 * @param {number} bytes - Bytes
 * @returns {string} - Formatted size
 */
function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

// ============================================================================
// MAIN EXECUTION FUNCTION
// ============================================================================

/**
 * Main execution function
 * Orchestrates the entire flow execution process
 */
async function executeAllFlows() {
  const startTime = Date.now();
  const results = {
    total: 0,
    successful: [],
    failed: [],
    skipped: [],
    executionTime: 0
  };
  
  // Phase 3 Step 3.10: Track resource metrics and alerts throughout execution
  const metrics = {
    resources: {
      databasePool: {
        peakTotal: 0,
        peakIdle: 0,
        peakWaiting: 0,
        max: 30,
        peakUsagePercent: 0
      },
      redis: {
        peakMemoryUsage: 0,
        peakMemoryPercent: 0,
        connected: true
      }
    },
    alerts: []
  };
  
  console.log('='.repeat(80));
  console.log('Execute All Flows Script');
  console.log('='.repeat(80));
  console.log(`Mode: ${DRY_RUN ? '🔍 DRY-RUN (Preview Only)' : '🚀 EXECUTION'}`);
  console.log(`Feature Flag Override: ${FORCE_ALL_FEATURES ? '✅ Enabled' : '❌ Disabled'}`);
  console.log(`Excluded Providers: ${EXCLUDED_PROVIDERS.join(', ')}`);
  console.log('='.repeat(80));
  console.log('');
  
  try {
    // Step 1: Load configurations
    console.log('📋 Step 1: Loading configurations...');
    const configurations = loadFlowConfigurations();
    results.total = configurations.length;
    
    // Step 2: Filter excluded providers
    console.log('\n🚫 Step 2: Filtering excluded providers...');
    const filteredConfigs = filterExcludedProviders(configurations);
    
    // Step 3: Sort by runTime
    console.log('\n⏰ Step 3: Sorting by runTime (chronological order)...');
    const sortedConfigs = sortByRunTime(filteredConfigs);
    
    // Step 4: Filter by feature flags
    console.log('\n🚩 Step 4: Checking feature flags...');
    const { enabled, skipped } = filterByFeatureFlags(sortedConfigs);
    results.skipped.push(...skipped);
    
    console.log(`\n✅ Ready to execute ${enabled.length} flow(s)`);
    console.log(`⏭️  Skipped ${skipped.length} flow(s)`);
    console.log(`🚫 Excluded ${configurations.length - filteredConfigs.length} provider(s)`);
    
    // Phase 3 Step 3.7: Enhanced Dry-Run Mode
    if (DRY_RUN) {
      console.log('\n' + '='.repeat(80));
      console.log('🔍 DRY-RUN MODE: Preview Only');
      console.log('='.repeat(80));
      console.log(`\n📊 Configuration Summary:`);
      console.log(`   Total configurations loaded: ${configurations.length}`);
      console.log(`   Excluded providers: ${configurations.length - filteredConfigs.length}`);
      console.log(`   Feature flag skipped: ${skipped.length}`);
      console.log(`   Ready to execute: ${enabled.length}`);
      
      // Show excluded providers
      const excludedConfigs = configurations.filter(config => {
        if (config.providerName && EXCLUDED_PROVIDERS.includes(config.providerName)) {
          return true;
        }
        if (config.providers && Array.isArray(config.providers)) {
          return config.providers.some(provider => EXCLUDED_PROVIDERS.includes(provider));
        }
        return false;
      });
      
      if (excludedConfigs.length > 0) {
        console.log(`\n🚫 Excluded Providers (${excludedConfigs.length}):`);
        excludedConfigs.forEach((config, index) => {
          const providerName = config.providerName || config.name || 'Unknown';
          const excludedReason = config.providerName && EXCLUDED_PROVIDERS.includes(config.providerName)
            ? `Provider excluded: ${config.providerName}`
            : `Contains excluded provider(s): ${config.providers?.filter(p => EXCLUDED_PROVIDERS.includes(p)).join(', ') || 'Unknown'}`;
          console.log(`   ${index + 1}. ${providerName} (${config.runTime || 'N/A'})`);
          console.log(`      Reason: ${excludedReason}`);
        });
      }
      
      // Show feature flag skipped flows
      if (skipped.length > 0) {
        console.log(`\n⏭️  Feature Flag Skipped Flows (${skipped.length}):`);
        skipped.forEach((item, index) => {
          const config = item.config;
          const providerName = config.providerName || config.name || 'Unknown';
          console.log(`   ${index + 1}. ${providerName} (${config.runTime || 'N/A'})`);
          console.log(`      Reason: ${item.reason}`);
          if (config.description) {
            console.log(`      Description: ${config.description}`);
          }
        });
      }
      
      // Show execution order with dependencies
      console.log(`\n📋 Execution Order (${enabled.length} flows):`);
      console.log('   ' + '-'.repeat(76));
      
      // Group flows by dependency type for better visualization
      const flowsWithDependencies = enabled.filter(c => c.hasDependency);
      const flowsWithoutDependencies = enabled.filter(c => !c.hasDependency);
      
      // Show independent flows first
      flowsWithoutDependencies.forEach((config, index) => {
        const providerName = config.providerName || config.name || 'Unknown';
        const flowName = `${providerName}-flow`;
        console.log(`   ${index + 1}. ${flowName}`);
        console.log(`      Time: ${config.runTime || 'N/A'} | Interval: ${config.interval || 'N/A'}`);
        if (config.description) {
          console.log(`      Description: ${config.description}`);
        }
        if (config.providers && Array.isArray(config.providers)) {
          console.log(`      Providers: ${config.providers.join(', ')}`);
        }
      });
      
      // Show flows with dependencies
      if (flowsWithDependencies.length > 0) {
        console.log(`\n   🔗 Flows with Dependencies (${flowsWithDependencies.length}):`);
        flowsWithDependencies.forEach((config, index) => {
          const providerName = config.providerName || config.name || 'Unknown';
          const flowName = `${providerName}-flow`;
          const globalIndex = flowsWithoutDependencies.length + index + 1;
          console.log(`   ${globalIndex}. ${flowName}`);
          console.log(`      Time: ${config.runTime || 'N/A'} | Interval: ${config.interval || 'N/A'}`);
          console.log(`      ⚠️  Dependency: ${config.dependencyJobComplete || 'Unknown'}`);
          if (config.description) {
            console.log(`      Description: ${config.description}`);
          }
          if (config.providers && Array.isArray(config.providers)) {
            console.log(`      Providers: ${config.providers.join(', ')}`);
          }
        });
      }
      
      // Show dependency relationships
      console.log(`\n🔗 Dependency Relationships:`);
      const dependencyMap = new Map();
      enabled.forEach(config => {
        if (config.hasDependency && config.dependencyJobComplete) {
          const dependency = config.dependencyJobComplete;
          if (!dependencyMap.has(dependency)) {
            dependencyMap.set(dependency, []);
          }
          dependencyMap.get(dependency).push(config.providerName || config.name || 'Unknown');
        }
      });
      
      if (dependencyMap.size > 0) {
        dependencyMap.forEach((dependentFlows, dependency) => {
          console.log(`   "${dependency}"`);
          dependentFlows.forEach(flowName => {
            console.log(`      └─ ${flowName}-flow`);
          });
        });
      } else {
        console.log('   No cross-flow dependencies found');
      }
      
      // Show feature flag override status
      console.log(`\n🚩 Feature Flag Status:`);
      console.log(`   Override Enabled: ${FORCE_ALL_FEATURES ? '✅ Yes (ENABLE_ALL_FLOW_FEATURES=1)' : '❌ No (respecting individual flags)'}`);
      
      // Show execution summary
      console.log(`\n📊 Execution Summary:`);
      console.log(`   ✅ Would execute: ${enabled.length} flow(s)`);
      console.log(`   🚫 Would exclude: ${excludedConfigs.length} provider(s)`);
      console.log(`   ⏭️  Would skip: ${skipped.length} flow(s) (feature flags)`);
      console.log(`   📋 Total configured: ${configurations.length} flow(s)`);
      
      console.log('\n' + '='.repeat(80));
      console.log('✅ Dry-run complete - No flows were executed');
      console.log('   Set DRY_RUN = false to execute flows');
      console.log('='.repeat(80));
      
      // Return early to prevent any execution
      return {
        success: true,
        dryRun: true,
        total: configurations.length,
        enabled: enabled.length,
        excluded: excludedConfigs.length,
        skipped: skipped.length,
        executionOrder: enabled.map((c, i) => ({
          index: i + 1,
          providerName: c.providerName || c.name || 'Unknown',
          runTime: c.runTime || 'N/A',
          hasDependency: c.hasDependency || false,
          dependency: c.dependencyJobComplete || null
        })),
        excludedFlows: excludedConfigs.map(c => ({
          providerName: c.providerName || c.name || 'Unknown',
          reason: c.providerName && EXCLUDED_PROVIDERS.includes(c.providerName)
            ? `Provider excluded: ${c.providerName}`
            : `Contains excluded provider(s)`
        })),
        skippedFlows: skipped.map(item => ({
          providerName: item.config.providerName || item.config.name || 'Unknown',
          reason: item.reason
        }))
      };
    }
    
    // Step 5: Initialize resource monitoring
    console.log('\n📊 Step 5: Initializing resource monitoring...');
    // TODO: Step 3.9 - Initialize monitoring
    
    // Step 6: Ensure flows exist
    console.log('\n🔧 Step 6: Ensuring flows exist...');
    const flowIds = [];
    let flowCreationSuccess = 0;
    let flowCreationFailed = 0;
    
    // Initialize Provider Registry if needed
    if (!providerRegistry.initialized) {
      console.log('   🔄 Initializing Provider Registry...');
      await providerRegistry.initialize();
      console.log(`   ✅ Provider Registry initialized: ${providerRegistry.getProviderCount()} providers found`);
    }
    
    for (let i = 0; i < enabled.length; i++) {
      const config = enabled[i];
      const flowName = config.providerName === 'cleanup-flow' && config.providers
        ? 'evening-cleanup-flow'
        : `${config.providerName}-flow`;
      
      try {
        console.log(`\n   [${i + 1}/${enabled.length}] Checking flow: ${flowName}`);
        const flowId = await ensureFlowExists(config);
        flowIds.push({ flowId, config, flowName });
        flowCreationSuccess++;
      } catch (error) {
        console.error(`   ❌ Failed to ensure flow exists: ${flowName}`, error.message);
        flowCreationFailed++;
        results.failed.push({
          flowName,
          config,
          error: error.message,
          stage: 'flow-creation'
        });
        // Continue with next flow even if this one fails
      }
    }
    
    console.log(`\n   ✅ Flow creation complete:`);
    console.log(`      Success: ${flowCreationSuccess}`);
    console.log(`      Failed: ${flowCreationFailed}`);
    
    if (flowCreationFailed > 0) {
      console.warn(`   ⚠️  ${flowCreationFailed} flow(s) failed to create - they will be skipped during execution`);
    }
    
    // Filter out failed flows from execution list
    const validFlowIds = flowIds.filter(item => item.flowId);
    console.log(`\n   📋 Ready to execute ${validFlowIds.length} flow(s)`);
    
    // Step 7: Execute flows sequentially
    console.log('\n🚀 Step 7: Executing flows sequentially...');
    const completedFlows = [];
    let executionStartTime = Date.now();
    
    for (let i = 0; i < validFlowIds.length; i++) {
      const { flowId, config, flowName } = validFlowIds[i];
      const flowNumber = i + 1;
      const totalFlows = validFlowIds.length;
      
      console.log(`\n${'='.repeat(80)}`);
      console.log(`Flow ${flowNumber}/${totalFlows}: ${flowName}`);
      console.log(`${'='.repeat(80)}`);
      console.log(`   Provider: ${config.providerName || 'N/A'}`);
      console.log(`   Schedule: ${config.runTime || 'N/A'} (${config.interval || 'N/A'})`);
      if (config.description) {
        console.log(`   Description: ${config.description}`);
      }
      
      try {
        // Check dependencies
        if (config.hasDependency && config.dependencyJobComplete) {
          const dependencySatisfied = await checkDependencies(config, completedFlows);
          
          if (!dependencySatisfied) {
            console.log(`   ⏸️  Dependency not satisfied, waiting...`);
            const dependencyCompleted = await waitForDependencyCompletion(config, completedFlows);
            
            if (!dependencyCompleted) {
              console.warn(`   ⚠️  Dependency timeout, skipping flow: ${flowName}`);
              results.skipped.push({
                flowName,
                config,
                reason: `Dependency timeout: ${config.dependencyJobComplete}`
              });
              continue;
            }
          }
        }
        
        // Monitor resources before execution
        console.log(`\n   📊 Monitoring resources before execution...`);
        const poolMetrics = await monitorDatabasePool(flowName, metrics);
        const redisMetrics = await monitorRedis(flowName, metrics);
        const queueMetrics = await monitorQueues(null);
        
        if (poolMetrics.alerts && poolMetrics.alerts.length > 0) {
          console.warn(`   ⚠️  Database pool warnings: ${poolMetrics.alerts.map(a => a.message).join(', ')}`);
          metrics.alerts.push(...poolMetrics.alerts.map(a => ({ ...a, source: 'database-pool' })));
        }
        
        if (redisMetrics.alerts && redisMetrics.alerts.length > 0) {
          console.warn(`   ⚠️  Redis warnings: ${redisMetrics.alerts.map(a => a.message).join(', ')}`);
          metrics.alerts.push(...redisMetrics.alerts.map(a => ({ ...a, source: 'redis' })));
        }
        
        if (queueMetrics.alerts && queueMetrics.alerts.length > 0) {
          console.warn(`   ⚠️  Queue warnings: ${queueMetrics.alerts.map(a => a.message).join(', ')}`);
          metrics.alerts.push(...queueMetrics.alerts.map(a => ({ ...a, source: 'queues' })));
        }
        
        // Track peak resource usage
        if (poolMetrics.usagePercent > metrics.resources.databasePool.peakUsagePercent) {
          metrics.resources.databasePool.peakTotal = poolMetrics.totalCount;
          metrics.resources.databasePool.peakIdle = poolMetrics.idleCount;
          metrics.resources.databasePool.peakWaiting = poolMetrics.waitingCount;
          metrics.resources.databasePool.peakUsagePercent = poolMetrics.usagePercent;
        }
        
        if (redisMetrics.memoryUsagePercent > metrics.resources.redis.peakMemoryPercent) {
          metrics.resources.redis.peakMemoryUsage = redisMetrics.usedMemory;
          metrics.resources.redis.peakMemoryPercent = redisMetrics.memoryUsagePercent;
        }
        
        metrics.resources.redis.connected = redisMetrics.connected;
        
        console.log(`   ✅ Resources OK - Proceeding with execution`);
        
        // Execute flow
        console.log(`\n   🚀 Executing flow: ${flowName}...`);
        const flowStartTime = Date.now();
        
        // Execute flow with createdBy parameter to mark as test execution
        // Phase 3 Step 3.6: Execution History Tracking - Mark executions from execute-all-flows script
        const executionResult = await flowManager.executeFlow(flowId, 'execute-all-flows');
        
        const flowDuration = Date.now() - flowStartTime;
        console.log(`\n   ✅ Flow execution completed in ${Math.round(flowDuration / 1000)}s`);
        console.log(`      Providers: ${executionResult.completedProviders}/${executionResult.totalProviders}`);
        console.log(`      Jobs created: ${executionResult.jobsCreated || 0}`);
        console.log(`      Jobs failed: ${executionResult.jobsFailed || 0}`);
        
        // Wait for all jobs from this flow to complete
        // For flows with direct execution (processJob providers), skip waiting
        const hasDirectExecution = executionResult.metadata?.directExecution || 
                                   executionResult.jobsCreated === 1 && executionResult.jobsFailed === 0;
        
        if (hasDirectExecution && executionResult.jobsCreated === 1) {
          console.log(`\n   ✅ Direct execution provider - no jobs to wait for`);
        } else {
          console.log(`\n   ⏳ Waiting for all jobs to complete...`);
          // Use timeout option from configuration
          const jobsCompleted = await waitForFlowJobsToComplete(flowId, flowName, {
            maxWaitTimeMs: JOB_WAIT_TIMEOUT_MS,
            continueOnTimeout: CONTINUE_ON_JOB_TIMEOUT
          });
          
          if (!jobsCompleted) {
            console.warn(`   ⚠️  Some jobs may not have completed (timeout or error)`);
          }
        }
        
        // Track successful execution
        completedFlows.push({ flowId, flowName, config });
        results.successful.push({
          flowName,
          flowId,
          config,
          executionTime: flowDuration,
          jobsCreated: executionResult.jobsCreated || 0,
          jobsFailed: executionResult.jobsFailed || 0,
          completedProviders: executionResult.completedProviders,
          totalProviders: executionResult.totalProviders
        });
        
        console.log(`\n   ✅ Flow ${flowNumber}/${totalFlows} completed successfully`);
        
      } catch (error) {
        console.error(`\n   ❌ Flow execution failed: ${flowName}`);
        console.error(`      Error: ${error.message}`);
        if (error.stack) {
          console.error(`      Stack: ${error.stack.split('\n').slice(0, 3).join('\n')}`);
        }
        
        // Track failed execution but continue with next flow
        results.failed.push({
          flowName,
          flowId,
          config,
          error: error.message,
          stack: error.stack,
          stage: 'execution'
        });
        
        // Still wait for any jobs that may have been created before failure
        try {
          console.log(`   ⏳ Waiting for any jobs created before failure...`);
          await waitForFlowJobsToComplete(flowId, flowName);
        } catch (waitError) {
          console.warn(`   ⚠️  Error waiting for jobs: ${waitError.message}`);
        }
        
        console.log(`\n   ⏭️  Continuing with next flow...`);
      }
      
      // Small delay between flows to allow system to stabilize
      if (i < validFlowIds.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
    
    const totalExecutionTime = Date.now() - executionStartTime;
    console.log(`\n${'='.repeat(80)}`);
    console.log(`✅ Sequential execution complete`);
    console.log(`${'='.repeat(80)}`);
    console.log(`   Total flows executed: ${results.successful.length}`);
    console.log(`   Failed flows: ${results.failed.length}`);
    console.log(`   Skipped flows: ${results.skipped.length}`);
    console.log(`   Total execution time: ${Math.round(totalExecutionTime / 1000)}s`);
    console.log(`${'='.repeat(80)}`);
    
    // Step 8: Generate summary report
    console.log('\n📊 Step 8: Generating summary report...');
    results.executionTime = Date.now() - startTime;
    const report = generateSummaryReport(results, metrics);
    console.log(report);
    
  } catch (error) {
    console.error('\n❌ Fatal error during execution:', error);
    console.error('Stack:', error.stack);
    results.failed.push({
      error: error.message,
      stack: error.stack
    });
  } finally {
    console.log('\n' + '='.repeat(80));
    console.log('Execution complete');
    console.log('='.repeat(80));
  }
}

// ============================================================================
// SCRIPT ENTRY POINT
// ============================================================================

// Run if executed directly
if (require.main === module) {
  executeAllFlows()
    .then(() => {
      console.log('\n✅ Script completed successfully');
      process.exit(0);
    })
    .catch((error) => {
      console.error('\n❌ Script failed:', error);
      process.exit(1);
    });
}

module.exports = {
  executeAllFlows,
  loadFlowConfigurations,
  filterExcludedProviders,
  sortByRunTime,
  filterByFeatureFlags,
  isFeatureFlagEnabled,
  flowExists,
  createFlowFromConfig,
  ensureFlowExists,
  // Phase 3 Step 3.4: Dependency Resolution
  checkDependencies,
  waitForDependencyCompletion,
  // Phase 3 Step 3.9: Resource Monitoring and Alerting
  monitorDatabasePool,
  monitorRedis,
  monitorQueues
};

