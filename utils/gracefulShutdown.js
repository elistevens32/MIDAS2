const fs = require('fs');
const path = require('path');

/**
 * Graceful Shutdown Manager for MIDAS
 * Handles clean shutdown of workers, queues, and other resources
 */

class GracefulShutdown {
  constructor() {
    this.shutdownHandlers = [];
    this.isShuttingDown = false;
    this.shutdownTimeout = 30000; // 30 seconds
    this.forceShutdownTimeout = 10000; // 10 seconds for force shutdown
    
    this.setupSignalHandlers();
    this.setupProcessHandlers();
  }

  /**
   * Setup signal handlers for graceful shutdown
   */
  setupSignalHandlers() {
    // Handle SIGTERM (termination signal)
    process.on('SIGTERM', () => {
      console.log('📡 Received SIGTERM signal');
      this.initiateShutdown('SIGTERM');
    });

    // Handle SIGINT (interrupt signal - Ctrl+C)
    process.on('SIGINT', () => {
      console.log('📡 Received SIGINT signal');
      this.initiateShutdown('SIGINT');
    });

    // Handle SIGHUP (hangup signal)
    process.on('SIGHUP', () => {
      console.log('📡 Received SIGHUP signal');
      this.initiateShutdown('SIGHUP');
    });
  }

  /**
   * Setup process event handlers
   */
  setupProcessHandlers() {
    // Handle uncaught exceptions
    process.on('uncaughtException', (error) => {
      console.error('❌ Uncaught Exception:', error);
      this.logError('Uncaught Exception', error);
      this.initiateShutdown('uncaughtException');
    });

    // Handle unhandled promise rejections
    process.on('unhandledRejection', (reason, promise) => {
      console.error('❌ Unhandled Rejection at:', promise, 'reason:', reason);
      this.logError('Unhandled Rejection', { reason, promise });
      this.initiateShutdown('unhandledRejection');
    });

    // Handle process warnings
    process.on('warning', (warning) => {
      console.warn('⚠️  Process Warning:', warning.name, warning.message);
      this.logWarning('Process Warning', warning);
    });
  }

  /**
   * Register a shutdown handler
   * @param {string} name - Name of the handler
   * @param {Function} handler - Shutdown handler function
   * @param {number} timeout - Timeout for this handler (optional)
   */
  registerShutdownHandler(name, handler, timeout = 5000) {
    this.shutdownHandlers.push({
      name,
      handler,
      timeout,
      executed: false
    });
    
    console.log(`📝 Registered shutdown handler: ${name}`);
  }

  /**
   * Unregister a shutdown handler
   * @param {string} name - Name of the handler to remove
   */
  unregisterShutdownHandler(name) {
    this.shutdownHandlers = this.shutdownHandlers.filter(h => h.name !== name);
    console.log(`🗑️  Unregistered shutdown handler: ${name}`);
  }

  /**
   * Initiate graceful shutdown
   * @param {string} reason - Reason for shutdown
   */
  async initiateShutdown(reason) {
    if (this.isShuttingDown) {
      console.log('⚠️  Shutdown already in progress');
      return;
    }

    this.isShuttingDown = true;
    console.log(`🛑 Initiating graceful shutdown (reason: ${reason})`);
    
    const startTime = Date.now();
    
    try {
      // Log shutdown initiation
      await this.logShutdownEvent('shutdown_initiated', { reason, timestamp: new Date().toISOString() });
      
      // Execute all shutdown handlers
      await this.executeShutdownHandlers();
      
      // Log successful shutdown
      const duration = Date.now() - startTime;
      await this.logShutdownEvent('shutdown_completed', { 
        reason, 
        duration, 
        timestamp: new Date().toISOString() 
      });
      
      console.log(`✅ Graceful shutdown completed in ${duration}ms`);
      process.exit(0);
      
    } catch (error) {
      console.error('❌ Error during graceful shutdown:', error);
      await this.logError('Shutdown Error', error);
      
      // Force shutdown after timeout
      setTimeout(() => {
        console.log('🚨 Force shutdown after timeout');
        process.exit(1);
      }, this.forceShutdownTimeout);
    }
  }

  /**
   * Execute all registered shutdown handlers
   */
  async executeShutdownHandlers() {
    console.log(`🔄 Executing ${this.shutdownHandlers.length} shutdown handlers`);
    
    const handlerPromises = this.shutdownHandlers.map(async (handler) => {
      if (handler.executed) {
        return;
      }
      
      try {
        console.log(`🔄 Executing shutdown handler: ${handler.name}`);
        
        // Create a timeout promise
        const timeoutPromise = new Promise((_, reject) => {
          setTimeout(() => {
            reject(new Error(`Shutdown handler ${handler.name} timed out after ${handler.timeout}ms`));
          }, handler.timeout);
        });
        
        // Execute handler with timeout
        await Promise.race([
          handler.handler(),
          timeoutPromise
        ]);
        
        handler.executed = true;
        console.log(`✅ Shutdown handler completed: ${handler.name}`);
        
      } catch (error) {
        console.error(`❌ Shutdown handler failed: ${handler.name}`, error.message);
        await this.logError(`Shutdown Handler Error: ${handler.name}`, error);
        // Continue with other handlers even if one fails
      }
    });
    
    // Wait for all handlers to complete
    await Promise.allSettled(handlerPromises);
  }

  /**
   * Create a shutdown handler for BullMQ workers
   * @param {Array} workers - Array of BullMQ workers
   * @param {string} name - Name for the handler
   */
  createWorkerShutdownHandler(workers, name = 'workers') {
    return this.registerShutdownHandler(name, async () => {
      console.log(`🔄 Shutting down ${workers.length} workers`);
      
      const shutdownPromises = workers.map(async (worker, index) => {
        try {
          if (worker && typeof worker.close === 'function') {
            console.log(`🔄 Closing worker ${index + 1}/${workers.length}`);
            await worker.close();
            console.log(`✅ Worker ${index + 1} closed successfully`);
          }
        } catch (error) {
          console.error(`❌ Error closing worker ${index + 1}:`, error.message);
          throw error;
        }
      });
      
      await Promise.allSettled(shutdownPromises);
      console.log(`✅ All ${workers.length} workers closed`);
    }, 10000); // 10 second timeout for workers
  }

  /**
   * Create a shutdown handler for BullMQ queues
   * @param {Array} queues - Array of BullMQ queues
   * @param {string} name - Name for the handler
   */
  createQueueShutdownHandler(queues, name = 'queues') {
    return this.registerShutdownHandler(name, async () => {
      console.log(`🔄 Shutting down ${queues.length} queues`);
      
      const shutdownPromises = queues.map(async (queue, index) => {
        try {
          if (queue && typeof queue.close === 'function') {
            console.log(`🔄 Closing queue ${index + 1}/${queues.length}`);
            await queue.close();
            console.log(`✅ Queue ${index + 1} closed successfully`);
          }
        } catch (error) {
          console.error(`❌ Error closing queue ${index + 1}:`, error.message);
          throw error;
        }
      });
      
      await Promise.allSettled(shutdownPromises);
      console.log(`✅ All ${queues.length} queues closed`);
    }, 5000); // 5 second timeout for queues
  }

  /**
   * Create a shutdown handler for Redis connection
   * @param {Object} redis - Redis connection
   * @param {string} name - Name for the handler
   */
  createRedisShutdownHandler(redis, name = 'redis') {
    return this.registerShutdownHandler(name, async () => {
      console.log('🔄 Closing Redis connection');
      
      if (redis && typeof redis.disconnect === 'function') {
        await redis.disconnect();
        console.log('✅ Redis connection closed');
      }
    }, 3000); // 3 second timeout for Redis
  }

  /**
   * Create a shutdown handler for monitoring services
   * @param {Array} monitors - Array of monitoring services
   * @param {string} name - Name for the handler
   */
  createMonitorShutdownHandler(monitors, name = 'monitors') {
    return this.registerShutdownHandler(name, async () => {
      console.log(`🔄 Shutting down ${monitors.length} monitoring services`);
      
      const shutdownPromises = monitors.map(async (monitor, index) => {
        try {
          if (monitor && typeof monitor.stopMonitoring === 'function') {
            console.log(`🔄 Stopping monitor ${index + 1}/${monitors.length}`);
            monitor.stopMonitoring();
            console.log(`✅ Monitor ${index + 1} stopped successfully`);
          }
        } catch (error) {
          console.error(`❌ Error stopping monitor ${index + 1}:`, error.message);
          throw error;
        }
      });
      
      await Promise.allSettled(shutdownPromises);
      console.log(`✅ All ${monitors.length} monitoring services stopped`);
    }, 2000); // 2 second timeout for monitors
  }

  /**
   * Log shutdown event
   */
  async logShutdownEvent(event, data) {
    try {
      const logEntry = {
        timestamp: new Date().toISOString(),
        event,
        data
      };
      
      const logFile = path.join(__dirname, '..', 'logs', 'shutdown.log');
      fs.appendFileSync(logFile, JSON.stringify(logEntry) + '\n');
    } catch (error) {
      console.error('❌ Failed to log shutdown event:', error.message);
    }
  }

  /**
   * Log error
   */
  async logError(message, error) {
    try {
      const logEntry = {
        timestamp: new Date().toISOString(),
        level: 'ERROR',
        message,
        error: error.message,
        stack: error.stack
      };
      
      const logFile = path.join(__dirname, '..', 'logs', 'shutdown-errors.log');
      fs.appendFileSync(logFile, JSON.stringify(logEntry) + '\n');
    } catch (logError) {
      console.error('❌ Failed to log error:', logError.message);
    }
  }

  /**
   * Log warning
   */
  async logWarning(message, warning) {
    try {
      const logEntry = {
        timestamp: new Date().toISOString(),
        level: 'WARNING',
        message,
        warning: warning.message || warning
      };
      
      const logFile = path.join(__dirname, '..', 'logs', 'shutdown-warnings.log');
      fs.appendFileSync(logFile, JSON.stringify(logEntry) + '\n');
    } catch (error) {
      console.error('❌ Failed to log warning:', error.message);
    }
  }

  /**
   * Get shutdown status
   */
  getShutdownStatus() {
    return {
      isShuttingDown: this.isShuttingDown,
      handlersCount: this.shutdownHandlers.length,
      executedHandlers: this.shutdownHandlers.filter(h => h.executed).length,
      timestamp: new Date().toISOString()
    };
  }

  /**
   * Force shutdown (emergency)
   */
  forceShutdown() {
    console.log('🚨 Force shutdown initiated');
    process.exit(1);
  }
}

// Export singleton instance
const gracefulShutdown = new GracefulShutdown();

module.exports = {
  GracefulShutdown,
  gracefulShutdown
};
