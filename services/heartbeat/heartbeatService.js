/**
 * MIDAS Heartbeat Service
 * 
 * Core heartbeat monitoring system that runs as a separate process
 * Monitors critical system components and provides auto-recovery capabilities
 * 
 * Design Philosophy:
 * - Elegant & Simple: Clean interfaces, no over-engineering
 * - Bulletproof: Minimal maintenance required, self-contained reliability
 * - Comprehensive: Monitor all critical systems, not just jobs
 * - Auto-Recovery: Can restart main app and dependent services if needed
 * - Future-Ready: Easy to expand for Trade Hub and other systems
 */

class HeartbeatService {
  
  constructor() {
    this.checks = new Map();
    this.status = { 
      overall: 'healthy', 
      details: {},
      lastCheck: null,
      uptime: Date.now()
    };
    this.interval = null;
    this.checkInterval = parseInt(process.env.HEARTBEAT_INTERVAL) || 30000; // 30 seconds
    this.maxFailures = parseInt(process.env.HEARTBEAT_MAX_FAILURES) || 3;
    // Phase 5.4: Exponential backoff configuration
    this.recoveryDelayBase = parseInt(process.env.HEARTBEAT_RECOVERY_DELAY) || 10000; // 10 seconds base delay
    this.recoveryDelayMax = parseInt(process.env.HEARTBEAT_RECOVERY_DELAY_MAX) || 60000; // 60 seconds max delay
    this.isRunning = false;
    
    // Phase 5.4: Track recovery attempts per check for exponential backoff
    this.recoveryAttempts = new Map(); // Map<checkName, attemptCount>
    
    // Initialize recovery service
    this.recoveryService = null;
  }
  
  /**
   * Initialize the recovery service
   */
  initializeRecoveryService() {
    try {
      // Phase 3: Initialize intelligent recovery service
      const IntelligentRecoveryService = require('./intelligentRecoveryService');
      this.intelligentRecoveryService = new IntelligentRecoveryService();
      console.log('✅ [PHASE3] Intelligent recovery service initialized');
      
      // Fallback to legacy recovery service
      const RecoveryService = require('./recoveryService');
      this.recoveryService = new RecoveryService();
      this.recoveryService.initializeRecoveryStrategies();
      console.log('✅ Legacy recovery service initialized');
    } catch (error) {
      console.error('❌ Failed to initialize recovery service:', error);
      this.recoveryService = null;
      this.intelligentRecoveryService = null;
    }
  }
  
  /**
   * Register a health check with optional recovery action
   * @param {string} name - Name of the health check
   * @param {Function} checkFn - Function that returns health status
   * @param {Function} recoveryFn - Optional recovery function
   */
  registerCheck(name, checkFn, recoveryFn = null) {
    this.checks.set(name, {
      check: checkFn,
      recovery: recoveryFn,
      lastCheck: null,
      lastResult: null,
      consecutiveFailures: 0,
      totalChecks: 0,
      totalFailures: 0
    });
    
    console.log(`✅ Registered health check: ${name}`);
  }
  
  /**
   * Run all registered health checks
   */
  async runChecks() {
    const checkTime = new Date();
    console.log(`💓 Heartbeat check at ${checkTime.toISOString()}`);
    
    let overallHealthy = true;
    const checkResults = {};
    
    for (const [name, check] of this.checks) {
      try {
        check.totalChecks++;
        const result = await check.check();
        check.lastResult = result;
        check.lastCheck = checkTime;
        
        if (result.healthy) {
          check.consecutiveFailures = 0;
          // Phase 5.4: Reset recovery attempts on successful check
          this.recoveryAttempts.set(name, 0);
          console.log(`✅ ${name}: OK`);
        } else {
          check.consecutiveFailures++;
          check.totalFailures++;
          overallHealthy = false;
          console.log(`❌ ${name}: ${result.message}`);
          
          // Trigger recovery if configured and failure threshold reached
          if (check.recovery && check.consecutiveFailures >= this.maxFailures) {
            console.log(`🔧 Triggering recovery for ${name} (${check.consecutiveFailures} consecutive failures)`);
            await this.executeRecovery(name);
          }
        }
        
        checkResults[name] = {
          status: result.healthy ? 'healthy' : 'unhealthy',
          message: result.message,
          lastCheck: check.lastCheck,
          consecutiveFailures: check.consecutiveFailures,
          totalChecks: check.totalChecks,
          totalFailures: check.totalFailures,
          data: result.data || null
        };
        
      } catch (error) {
        check.consecutiveFailures++;
        check.totalFailures++;
        overallHealthy = false;
        console.error(`❌ ${name}: ${error.message}`);
        
        checkResults[name] = {
          status: 'error',
          message: error.message,
          lastCheck: checkTime,
          consecutiveFailures: check.consecutiveFailures,
          totalChecks: check.totalChecks,
          totalFailures: check.totalFailures,
          error: error.message
        };
      }
    }
    
    // Update overall status
    this.status.overall = overallHealthy ? 'healthy' : 'unhealthy';
    this.status.details = checkResults;
    this.status.lastCheck = checkTime;
    
    // Log overall status
    const statusEmoji = overallHealthy ? '✅' : '❌';
    console.log(`${statusEmoji} Overall system status: ${this.status.overall}`);
    
    // Broadcast status update via WebSocket
    this.broadcastStatusUpdate();
  }
  
  /**
   * Calculate exponential backoff delay for recovery
   * Phase 5.4: Exponential backoff prevents thundering herd and reduces load on failing services
   * @param {string} checkName - Name of the check
   * @returns {number} Delay in milliseconds
   */
  calculateRecoveryDelay(checkName) {
    const attempts = this.recoveryAttempts.get(checkName) || 0;
    // Phase 5.4: Exponential backoff: base * 2^attempts, capped at max
    const exponentialDelay = this.recoveryDelayBase * Math.pow(2, attempts);
    const delay = Math.min(exponentialDelay, this.recoveryDelayMax);
    
    // Add jitter (0-1000ms) to prevent synchronized retries
    const jitter = Math.floor(Math.random() * 1000);
    return delay + jitter;
  }

  /**
   * Execute recovery action for a specific check
   * Phase 3: Enhanced with intelligent recovery based on health data
   * Phase 5.4: Exponential backoff delay before recovery
   * @param {string} checkName - Name of the check to recover
   */
  async executeRecovery(checkName) {
    try {
      // Phase 5.4: Get current recovery attempt count and calculate exponential backoff delay
      const attempts = this.recoveryAttempts.get(checkName) || 0;
      const delay = this.calculateRecoveryDelay(checkName);
      
      console.log(`🔧 [PHASE3] Executing intelligent recovery for ${checkName}... (attempt ${attempts + 1}, delay ${Math.round(delay / 1000)}s)`);
      
      // Phase 5.4: Add exponential backoff delay before recovery to prevent rapid retries
      await new Promise(resolve => setTimeout(resolve, delay));
      
      // Phase 5.4: Increment recovery attempt count
      this.recoveryAttempts.set(checkName, attempts + 1);
      
      const check = this.checks.get(checkName);
      const failureCount = check ? check.consecutiveFailures : 1;
      
      let result;
      
      // Phase 3: Try intelligent recovery first
      if (this.intelligentRecoveryService) {
        try {
          // Get comprehensive health data for intelligent recovery
          const internalApiClient = require('../../config/internalApiClient');
          const healthResponse = await internalApiClient.getComprehensiveHealth();
          const healthData = healthResponse?.data || null;
          
          result = await this.intelligentRecoveryService.executeIntelligentRecovery(
            checkName, 
            failureCount, 
            healthData
          );
          
          console.log(`🧠 [PHASE3] Intelligent recovery result: ${result.success ? 'SUCCESS' : 'FAILED'}`);
          
        } catch (intelligentError) {
          console.log(`⚠️ [PHASE3] Intelligent recovery failed, falling back to legacy: ${intelligentError.message}`);
          result = null;
        }
      }
      
      // Fallback to legacy recovery if intelligent recovery failed or unavailable
      if (!result || !result.success) {
        console.log(`🔄 [PHASE3] Falling back to legacy recovery for ${checkName}`);
        
        if (this.recoveryService) {
          result = await this.recoveryService.executeRecovery(checkName, failureCount);
        } else {
          // Legacy recovery method
          if (!check || !check.recovery) {
            console.log(`⚠️ No recovery action configured for ${checkName}`);
            return false;
          }
          
          result = await check.recovery();
        }
      }
      
      if (result.success) {
        const check = this.checks.get(checkName);
        if (check) {
          check.consecutiveFailures = 0;
        }
        // Phase 5.4: Reset recovery attempts on successful recovery
        this.recoveryAttempts.set(checkName, 0);
        console.log(`✅ [PHASE3] Recovery successful for ${checkName}: ${result.message}`);
        return true;
      } else {
        console.log(`❌ [PHASE3] Recovery failed for ${checkName}: ${result.message}`);
        return false;
      }
      
    } catch (error) {
      console.error(`❌ [PHASE3] Recovery error for ${checkName}: ${error.message}`);
      return false;
    }
  }
  
  /**
   * Start the heartbeat service
   */
  start() {
    if (this.isRunning) {
      console.log('⚠️ Heartbeat service is already running');
      return;
    }
    
    console.log(`💓 Starting heartbeat service (${this.checkInterval/1000}s interval)`);
    this.isRunning = true;
    this.status.uptime = Date.now();
    
    // Run initial check immediately
    this.runChecks();
    
    // Set up interval for regular checks
    this.interval = setInterval(() => {
      this.runChecks();
    }, this.checkInterval);
    
    console.log('✅ Heartbeat service started');
  }
  
  /**
   * Stop the heartbeat service
   */
  stop() {
    if (!this.isRunning) {
      console.log('⚠️ Heartbeat service is not running');
      return;
    }
    
    console.log('🛑 Stopping heartbeat service...');
    
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    
    this.isRunning = false;
    console.log('✅ Heartbeat service stopped');
  }
  
  /**
   * Get current status for API responses
   */
  getStatus() {
    const uptime = Date.now() - this.status.uptime;
    
    return {
      overall: this.status.overall,
      uptime: uptime,
      uptimeFormatted: this.formatUptime(uptime),
      lastCheck: this.status.lastCheck,
      checks: Array.from(this.checks.entries()).map(([name, check]) => ({
        name,
        status: check.lastResult?.healthy ? 'healthy' : 'unhealthy',
        message: check.lastResult?.message || 'Not checked yet',
        lastCheck: check.lastCheck,
        consecutiveFailures: check.consecutiveFailures,
        totalChecks: check.totalChecks,
        totalFailures: check.totalFailures,
        data: check.lastResult?.data || null
      })),
      service: {
        isRunning: this.isRunning,
        checkInterval: this.checkInterval,
        maxFailures: this.maxFailures,
        recoveryDelayBase: this.recoveryDelayBase,
        recoveryDelayMax: this.recoveryDelayMax,
        recoveryAttempts: Object.fromEntries(this.recoveryAttempts)
      }
    };
  }
  
  /**
   * Format uptime in human-readable format
   */
  formatUptime(ms) {
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);
    
    if (days > 0) return `${days}d ${hours % 24}h ${minutes % 60}m`;
    if (hours > 0) return `${hours}h ${minutes % 60}m ${seconds % 60}s`;
    if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
    return `${seconds}s`;
  }
  
  /**
   * Get health check statistics
   */
  getStats() {
    const stats = {
      totalChecks: 0,
      totalFailures: 0,
      checkCount: this.checks.size,
      uptime: Date.now() - this.status.uptime
    };
    
    for (const [name, check] of this.checks) {
      stats.totalChecks += check.totalChecks;
      stats.totalFailures += check.totalFailures;
    }
    
    stats.successRate = stats.totalChecks > 0 
      ? Math.round(((stats.totalChecks - stats.totalFailures) / stats.totalChecks) * 100)
      : 0;
    
    // Add recovery statistics if available
    if (this.recoveryService) {
      stats.recovery = this.recoveryService.getRecoveryStats();
    }
    
    return stats;
  }
  
  /**
   * Get recovery history
   */
  getRecoveryHistory(limit = 20) {
    if (!this.recoveryService) {
      return [];
    }
    return this.recoveryService.getRecoveryHistory(limit);
  }
  
  /**
   * Reset consecutive failures for healthy checks
   * This helps with self-recovery when checks are actually healthy but showing stale failure counts
   */
  resetConsecutiveFailures() {
    console.log('🔄 Resetting consecutive failures for healthy checks...');
    
    let anyReset = false;
    for (const [name, check] of this.checks) {
      if (check.lastResult && check.lastResult.healthy) {
        if (check.consecutiveFailures > 0) {
          console.log(`✅ Resetting consecutive failures for ${name}: ${check.consecutiveFailures} → 0`);
          check.consecutiveFailures = 0;
          anyReset = true;
        }
      }
    }
    
    if (anyReset) {
      // Recalculate overall status
      const allHealthy = Array.from(this.checks.values()).every(check => 
        check.lastResult && check.lastResult.healthy
      );
      this.status.overall = allHealthy ? 'healthy' : 'unhealthy';
      console.log(`✅ Overall status updated to: ${this.status.overall}`);
      
      // Broadcast the update
      this.broadcastStatusUpdate();
    }
  }
  
  /**
   * Broadcast status update via WebSocket
   */
  broadcastStatusUpdate() {
    try {
      // Import the broadcast function dynamically to avoid circular dependencies
      const { broadcastStatusUpdate } = require('./api');
      if (broadcastStatusUpdate) {
        broadcastStatusUpdate(this.status);
      }
    } catch (error) {
      // Silently fail if API module is not available yet
      // This prevents crashes during initialization
    }
  }
  
  /**
   * Execute emergency recovery
   */
  async emergencyRecovery() {
    if (!this.recoveryService) {
      return {
        success: false,
        message: 'Recovery service not available',
        timestamp: new Date().toISOString()
      };
    }
    
    return await this.recoveryService.emergencyRecovery();
  }
}

module.exports = HeartbeatService;
