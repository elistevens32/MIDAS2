// Import recovery actions with error handling
let recreateCategorySchedules, restartProcesses, emergencyRestartAll, restartMainApp, emergencySystemRestart;

try {
  recreateCategorySchedules = require('./recoveryActions/scheduleRecovery');
} catch (error) {
  console.warn('⚠️ Schedule recovery module not available:', error.message);
  recreateCategorySchedules = null;
}

try {
  const processRecovery = require('./recoveryActions/processRecovery');
  restartProcesses = processRecovery.restartProcess;
  emergencyRestartAll = processRecovery.emergencyRestartAll;
} catch (error) {
  console.warn('⚠️ Process recovery module not available:', error.message);
  restartProcesses = null;
  emergencyRestartAll = null;
}

try {
  const appRecovery = require('./recoveryActions/appRecovery');
  restartMainApp = appRecovery.restartMainApp;
  emergencySystemRestart = appRecovery.emergencySystemRestart;
} catch (error) {
  console.warn('⚠️ App recovery module not available:', error.message);
  restartMainApp = null;
  emergencySystemRestart = null;
}

try {
  const jobRecovery = require('./recoveryActions/jobRecovery');
  var JobRecoveryActions = jobRecovery;
} catch (error) {
  console.warn('⚠️ Job recovery module not available:', error.message);
  JobRecoveryActions = null;
}

/**
 * Recovery Service Orchestrator
 * 
 * Coordinates recovery actions based on health check failures.
 * Implements intelligent recovery strategies with escalation levels.
 */
class RecoveryService {
  
  constructor() {
    this.recoveryStrategies = new Map();
    this.recoveryHistory = [];
    this.maxRecoveryAttempts = 3;
    this.recoveryCooldown = 300000; // 5 minutes
  }
  
  /**
   * Initialize recovery strategies for each health check
   */
  initializeRecoveryStrategies() {
    // Database recovery strategy
    this.recoveryStrategies.set('database', {
      level1: null, // Database issues usually require manual intervention
      level2: null,
      level3: null,
      description: 'Database connectivity issues require manual intervention'
    });
    
    // Redis recovery strategy
    this.recoveryStrategies.set('redis', {
      level1: null, // Redis issues usually require manual intervention
      level2: null,
      level3: null,
      description: 'Redis connectivity issues require manual intervention'
    });
    
    // Jobs Monitor recovery strategy
    this.recoveryStrategies.set('jobs-monitor', {
      level1: recreateCategorySchedules, // Recreate missing schedules
      level2: async () => {
        if (restartProcesses) {
          return await restartProcesses('app');
        } else {
          return { success: false, message: 'Process recovery not available' };
        }
      },
      level3: restartMainApp,            // Last resort: restart main app
      description: 'Jobs Monitor recovery with schedule recreation and process restart'
    });
    
    // Scheduled Jobs recovery strategy
    this.recoveryStrategies.set('scheduled-jobs', {
      level1: recreateCategorySchedules, // Recreate missing schedules
      level2: async () => {
        if (restartProcesses) {
          return await restartProcesses('app');
        } else {
          return { success: false, message: 'Process recovery not available' };
        }
      },
      level3: restartMainApp,            // Last resort: restart main app
      description: 'Scheduled Jobs recovery with schedule recreation and process restart'
    });
    
    // Failed Jobs Retry recovery strategy
    if (JobRecoveryActions) {
      const jobRecovery = new JobRecoveryActions();
      this.recoveryStrategies.set('failed-jobs-retry', {
        level1: async () => await jobRecovery.clearStuckJobs(),
        level2: async () => await jobRecovery.resetFailedJobRetries(),
        level3: async () => await jobRecovery.executeAllRecoveryActions(),
        description: 'Failed Jobs Retry recovery with stuck job cleanup and retry reset'
      });
    }
    
    console.log('✅ Recovery strategies initialized');
  }
  
  /**
   * Execute recovery action for a specific health check
   * @param {string} checkName - Name of the failed health check
   * @param {number} failureCount - Number of consecutive failures
   * @returns {object} - Recovery result
   */
  async executeRecovery(checkName, failureCount = 1) {
    try {
      console.log(`🔧 Executing recovery for ${checkName} (failure count: ${failureCount})`);
      
      // Check if we've exceeded max recovery attempts
      const recentAttempts = this.getRecentRecoveryAttempts(checkName);
      if (recentAttempts >= this.maxRecoveryAttempts) {
        console.log(`⚠️ Max recovery attempts (${this.maxRecoveryAttempts}) exceeded for ${checkName}`);
        return {
          success: false,
          message: `Max recovery attempts exceeded for ${checkName}`,
          skipped: true,
          timestamp: new Date().toISOString()
        };
      }
      
      // Determine recovery level based on failure count
      const recoveryLevel = this.determineRecoveryLevel(failureCount);
      const strategy = this.recoveryStrategies.get(checkName);
      
      if (!strategy) {
        console.log(`⚠️ No recovery strategy configured for ${checkName}`);
        return {
          success: false,
          message: `No recovery strategy configured for ${checkName}`,
          timestamp: new Date().toISOString()
        };
      }
      
      // Execute recovery action based on level
      const recoveryAction = strategy[`level${recoveryLevel}`];
      
      if (!recoveryAction) {
        console.log(`⚠️ No recovery action available for ${checkName} at level ${recoveryLevel}`);
        return {
          success: false,
          message: `No recovery action available for ${checkName} at level ${recoveryLevel}`,
          timestamp: new Date().toISOString()
        };
      }
      
      console.log(`🚀 Executing level ${recoveryLevel} recovery for ${checkName}`);
      
      // Execute the recovery action
      const result = await recoveryAction();
      
      // Log recovery attempt
      this.logRecoveryAttempt(checkName, recoveryLevel, result);
      
      return {
        ...result,
        recoveryLevel: recoveryLevel,
        checkName: checkName,
        failureCount: failureCount
      };
      
    } catch (error) {
      console.error(`❌ Recovery execution failed for ${checkName}:`, error);
      
      this.logRecoveryAttempt(checkName, 'error', {
        success: false,
        message: error.message,
        error: error.message
      });
      
      return {
        success: false,
        message: `Recovery execution failed: ${error.message}`,
        error: error.message,
        checkName: checkName,
        failureCount: failureCount,
        timestamp: new Date().toISOString()
      };
    }
  }
  
  /**
   * Determine recovery level based on failure count
   */
  determineRecoveryLevel(failureCount) {
    if (failureCount <= 2) {
      return 1; // Level 1: Light recovery (schedule recreation)
    } else if (failureCount <= 5) {
      return 2; // Level 2: Medium recovery (process restart)
    } else {
      return 3; // Level 3: Heavy recovery (app restart)
    }
  }
  
  /**
   * Get recent recovery attempts for a check
   */
  getRecentRecoveryAttempts(checkName) {
    const cutoffTime = Date.now() - this.recoveryCooldown;
    
    return this.recoveryHistory.filter(attempt => 
      attempt.checkName === checkName && 
      attempt.timestamp > cutoffTime
    ).length;
  }
  
  /**
   * Log recovery attempt
   */
  logRecoveryAttempt(checkName, level, result) {
    const attempt = {
      checkName: checkName,
      level: level,
      success: result.success,
      message: result.message,
      timestamp: Date.now(),
      data: result.data || null
    };
    
    this.recoveryHistory.push(attempt);
    
    // Keep only last 100 recovery attempts
    if (this.recoveryHistory.length > 100) {
      this.recoveryHistory = this.recoveryHistory.slice(-100);
    }
    
    console.log(`📝 Recovery attempt logged: ${checkName} level ${level} - ${result.success ? 'SUCCESS' : 'FAILED'}`);
  }
  
  /**
   * Get recovery history
   */
  getRecoveryHistory(limit = 20) {
    return this.recoveryHistory
      .slice(-limit)
      .map(attempt => ({
        ...attempt,
        timestamp: new Date(attempt.timestamp).toISOString()
      }));
  }
  
  /**
   * Get recovery statistics
   */
  getRecoveryStats() {
    const totalAttempts = this.recoveryHistory.length;
    const successfulAttempts = this.recoveryHistory.filter(a => a.success).length;
    const failedAttempts = totalAttempts - successfulAttempts;
    
    const statsByCheck = {};
    for (const attempt of this.recoveryHistory) {
      if (!statsByCheck[attempt.checkName]) {
        statsByCheck[attempt.checkName] = { total: 0, successful: 0, failed: 0 };
      }
      statsByCheck[attempt.checkName].total++;
      if (attempt.success) {
        statsByCheck[attempt.checkName].successful++;
      } else {
        statsByCheck[attempt.checkName].failed++;
      }
    }
    
    return {
      totalAttempts: totalAttempts,
      successfulAttempts: successfulAttempts,
      failedAttempts: failedAttempts,
      successRate: totalAttempts > 0 ? Math.round((successfulAttempts / totalAttempts) * 100) : 0,
      statsByCheck: statsByCheck,
      lastRecovery: this.recoveryHistory.length > 0 
        ? new Date(this.recoveryHistory[this.recoveryHistory.length - 1].timestamp).toISOString()
        : null
    };
  }
  
  /**
   * Emergency recovery - nuclear option
   */
  async emergencyRecovery() {
    try {
      console.log('🚨 EMERGENCY RECOVERY INITIATED');
      
      if (!emergencySystemRestart) {
        return {
          success: false,
          message: 'Emergency recovery not available - app recovery module not loaded',
          timestamp: new Date().toISOString()
        };
      }
      
      const result = await emergencySystemRestart();
      
      this.logRecoveryAttempt('emergency', 'nuclear', result);
      
      return result;
      
    } catch (error) {
      console.error('❌ Emergency recovery failed:', error);
      return {
        success: false,
        message: `Emergency recovery failed: ${error.message}`,
        error: error.message,
        timestamp: new Date().toISOString()
      };
    }
  }
}

module.exports = RecoveryService;
