const express = require('express');
const cors = require('cors');
const http = require('http');
const WebSocket = require('ws');
const rateLimit = require('express-rate-limit');
const { getRegistry } = require('./utils/monitoringUtils');
const { logger } = require('../../utils/logger');

/**
 * Heartbeat Service HTTP API
 * 
 * Provides REST endpoints for health status communication
 * Runs on port 3002 to avoid conflicts with main app (port 3000)
 */

let heartbeatService;
let app;
let server;
let wss;
let connectedClients = new Set();

/**
 * Initialize the HTTP API
 * @param {HeartbeatService} service - The heartbeat service instance
 * @param {number} port - Port to run the API on (default: 4000)
 */
function startAPI(service, port = 4000) {
  heartbeatService = service;
  
  app = express();
  
  // Middleware
  app.use(cors());
  app.use(express.json());
  
  // Request logging middleware
  app.use((req, res, next) => {
    console.log(`📡 ${req.method} ${req.path} - ${new Date().toISOString()}`);
    next();
  });
  
  // Rate limiting for worker endpoints (120 requests per minute)
  const workerEndpointsRateLimit = rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: Number(process.env.HEARTBEAT_API_RATE_LIMIT || 120),
    standardHeaders: true,
    legacyHeaders: false,
    message: 'Too many requests, please try again later',
    skip: (req) => {
      // Skip rate limiting for health check endpoint
      return req.path === '/health';
    }
  });
  
  // Health check endpoint - simple ping
  app.get('/health', (req, res) => {
    res.json({ 
      status: 'OK', 
      timestamp: new Date().toISOString(),
      service: 'midas-heartbeat'
    });
  });
  
  // Main status endpoint - comprehensive health status
  app.get('/status', (req, res) => {
    try {
      const status = heartbeatService.getStatus();
      res.json(status);
    } catch (error) {
      res.status(500).json({
        error: 'Failed to get status',
        message: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  // Statistics endpoint - health check metrics
  app.get('/stats', (req, res) => {
    try {
      const stats = heartbeatService.getStats();
      res.json(stats);
    } catch (error) {
      res.status(500).json({
        error: 'Failed to get stats',
        message: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  // Manual health check trigger
  app.post('/check', async (req, res) => {
    try {
      await heartbeatService.runChecks();
      const status = heartbeatService.getStatus();
      res.json({
        message: 'Manual health check completed',
        status: status.overall,
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      res.status(500).json({
        error: 'Failed to run manual check',
        message: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  // Reset consecutive failures for healthy checks
  app.post('/reset-failures', async (req, res) => {
    try {
      heartbeatService.resetConsecutiveFailures();
      const status = heartbeatService.getStatus();
      res.json({
        message: 'Consecutive failures reset for healthy checks',
        status: status.overall,
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      res.status(500).json({
        error: 'Failed to reset failures',
        message: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  // Recovery action endpoint
  app.post('/recover/:checkName', async (req, res) => {
    const { checkName } = req.params;
    
    try {
      const success = await heartbeatService.executeRecovery(checkName);
      
      res.json({
        message: success ? 'Recovery action completed' : 'Recovery action failed',
        success: success,
        checkName: checkName,
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      res.status(500).json({
        error: 'Failed to execute recovery',
        message: error.message,
        checkName: checkName,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  // Recovery history endpoint
  app.get('/recovery-history', (req, res) => {
    try {
      const limit = parseInt(req.query.limit) || 20;
      const history = heartbeatService.getRecoveryHistory(limit);
      res.json({
        history: history,
        count: history.length,
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      res.status(500).json({
        error: 'Failed to get recovery history',
        message: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  // Emergency recovery endpoint
  app.post('/emergency-recovery', async (req, res) => {
    try {
      const result = await heartbeatService.emergencyRecovery();
      
      res.json({
        message: result.success ? 'Emergency recovery completed' : 'Emergency recovery failed',
        success: result.success,
        data: result.data || null,
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      res.status(500).json({
        error: 'Failed to execute emergency recovery',
        message: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  // Phase 3: Intelligent recovery endpoints
  
  // Get intelligent recovery statistics
  app.get('/intelligent-recovery/stats', async (req, res) => {
    try {
      console.log('📊 [PHASE3] Intelligent recovery stats requested');
      
      if (!heartbeatService.intelligentRecoveryService) {
        return res.status(404).json({
          success: false,
          message: 'Intelligent recovery service not available',
          timestamp: new Date().toISOString()
        });
      }
      
      const stats = heartbeatService.intelligentRecoveryService.getRecoveryStats();
      
      res.json({
        success: true,
        data: stats,
        timestamp: new Date().toISOString()
      });
      
    } catch (error) {
      console.error('❌ [PHASE3] Intelligent recovery stats error:', error);
      res.status(500).json({
        success: false,
        error: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  // Enable/disable emergency mode (MUST be before :serviceName route)
  app.post('/intelligent-recovery/emergency-mode', async (req, res) => {
    try {
      const { enabled } = req.body;
      console.log(`🚨 [PHASE3] Emergency mode ${enabled ? 'enabled' : 'disabled'}`);
      
      if (!heartbeatService.intelligentRecoveryService) {
        return res.status(404).json({
          success: false,
          message: 'Intelligent recovery service not available',
          timestamp: new Date().toISOString()
        });
      }
      
      if (enabled) {
        heartbeatService.intelligentRecoveryService.enableEmergencyMode();
      } else {
        heartbeatService.intelligentRecoveryService.disableEmergencyMode();
      }
      
      res.json({
        success: true,
        message: `Emergency mode ${enabled ? 'enabled' : 'disabled'}`,
        emergencyMode: enabled,
        timestamp: new Date().toISOString()
      });
      
    } catch (error) {
      console.error('❌ [PHASE3] Emergency mode toggle error:', error);
      res.status(500).json({
        success: false,
        error: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  // Get recovery history with intelligent recovery data
  app.get('/intelligent-recovery/history', async (req, res) => {
    try {
      console.log('📜 [PHASE3] Intelligent recovery history requested');
      
      if (!heartbeatService.intelligentRecoveryService) {
        return res.status(404).json({
          success: false,
          message: 'Intelligent recovery service not available',
          timestamp: new Date().toISOString()
        });
      }
      
      const stats = heartbeatService.intelligentRecoveryService.getRecoveryStats();
      
      res.json({
        success: true,
        data: {
          recentAttempts: stats.recentAttempts,
          totalAttempts: stats.totalRecoveryAttempts,
          totalRollbackAttempts: stats.totalRollbackAttempts,
          recentRollbacks: stats.recentRollbacks,
          serviceStats: stats.serviceStats,
          emergencyMode: stats.emergencyMode
        },
        timestamp: new Date().toISOString()
      });
      
    } catch (error) {
      console.error('❌ [PHASE3] Intelligent recovery history error:', error);
      res.status(500).json({
        success: false,
        error: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  // Execute rollback for failed recovery attempt
  app.post('/intelligent-recovery/rollback/:serviceName', async (req, res) => {
    try {
      const { serviceName } = req.params;
      const { recoveryAttempt } = req.body;
      console.log(`🔄 [PHASE3] Rollback requested for ${serviceName}`);
      
      if (!heartbeatService.intelligentRecoveryService) {
        return res.status(404).json({
          success: false,
          message: 'Intelligent recovery service not available',
          timestamp: new Date().toISOString()
        });
      }
      
      // Validate service name
      const validServices = ['database', 'redis', 'queues', 'processors', 'memory', 'system'];
      if (!validServices.includes(serviceName)) {
        return res.status(400).json({
          success: false,
          message: `Invalid service name: ${serviceName}. Valid services: ${validServices.join(', ')}`,
          timestamp: new Date().toISOString()
        });
      }
      
      if (!recoveryAttempt) {
        return res.status(400).json({
          success: false,
          message: 'Recovery attempt data required for rollback',
          timestamp: new Date().toISOString()
        });
      }
      
      // Validate recovery attempt structure
      if (!recoveryAttempt.timestamp || !recoveryAttempt.level || !recoveryAttempt.action) {
        return res.status(400).json({
          success: false,
          message: 'Invalid recovery attempt data structure. Required: timestamp, level, action',
          timestamp: new Date().toISOString()
        });
      }
      
      // Execute rollback
      const result = await heartbeatService.intelligentRecoveryService.executeRollback(
        serviceName,
        recoveryAttempt
      );
      
      res.json({
        success: result.success,
        data: result,
        timestamp: new Date().toISOString()
      });
      
    } catch (error) {
      console.error(`❌ [PHASE3] Rollback error for ${req.params.serviceName}:`, error);
      res.status(500).json({
        success: false,
        error: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  // Execute intelligent recovery for specific service (MUST be after specific routes)
  app.post('/intelligent-recovery/:serviceName', async (req, res) => {
    try {
      const { serviceName } = req.params;
      console.log(`🧠 [PHASE3] Intelligent recovery requested for ${serviceName}`);
      
      if (!heartbeatService.intelligentRecoveryService) {
        return res.status(404).json({
          success: false,
          message: 'Intelligent recovery service not available',
          timestamp: new Date().toISOString()
        });
      }
      
      // Validate service name
      const validServices = ['database', 'redis', 'queues', 'processors', 'memory', 'system'];
      if (!validServices.includes(serviceName)) {
        return res.status(400).json({
          success: false,
          message: `Invalid service name: ${serviceName}. Valid services: ${validServices.join(', ')}`,
          timestamp: new Date().toISOString()
        });
      }
      
      // Get comprehensive health data
      const internalApiClient = require('../../config/internalApiClient');
      const healthResponse = await internalApiClient.getComprehensiveHealth();
      const healthData = healthResponse?.data || null;
      
      // Execute intelligent recovery
      const result = await heartbeatService.intelligentRecoveryService.executeIntelligentRecovery(
        serviceName,
        1, // failure count
        healthData
      );
      
      res.json({
        success: result.success,
        data: result,
        timestamp: new Date().toISOString()
      });
      
    } catch (error) {
      console.error(`❌ [PHASE3] Intelligent recovery error for ${req.params.serviceName}:`, error);
      res.status(500).json({
        success: false,
        error: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  // Instance monitoring endpoint
  app.get('/instance-info', (req, res) => {
    try {
      const instanceInfo = {
        processId: process.pid,
        instanceId: global.__MIDAS_HEARTBEAT_INSTANCE_ID || 'unknown',
        uptime: process.uptime(),
        memoryUsage: process.memoryUsage(),
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        timestamp: new Date().toISOString(),
        environment: process.env.NODE_ENV || 'development',
        pm2SingleInstance: process.env.PM2_SINGLE_INSTANCE === 'true',
        heartbeatPort: process.env.HEARTBEAT_PORT || 4000,
        mainAppPort: process.env.MAIN_APP_PORT || 3000,
        singletonGuard: !!global.__MIDAS_HEARTBEAT_INSTANCE
      };
      
      res.json({
        success: true,
        data: instanceInfo,
        message: 'Instance information retrieved successfully'
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        message: `Failed to get instance info: ${error.message}`,
        error: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  // Service control endpoints
  app.post('/start', (req, res) => {
    try {
      heartbeatService.start();
      res.json({
        message: 'Heartbeat service started',
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      res.status(500).json({
        error: 'Failed to start service',
        message: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  app.post('/stop', (req, res) => {
    try {
      heartbeatService.stop();
      res.json({
        message: 'Heartbeat service stopped',
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      res.status(500).json({
        error: 'Failed to stop service',
        message: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  // ============================================================================
  // Phase 1.6: Worker Endpoints
  // ============================================================================
  
  /**
   * GET /api/workers/health
   * Worker and queue health status
   * Returns same format as workers /health endpoint for backward compatibility
   */
  app.get('/api/workers/health', workerEndpointsRateLimit, async (req, res) => {
    try {
      const registry = getRegistry();
      
      // Get worker status
      const workerStatus = registry.collectWorkerStatusSnapshot();
      
      // Get queue metrics
      const queueMetrics = await registry.getAllQueueMetrics();
      
      // Determine overall health
      const allRunning = Object.values(workerStatus).every(status => status.running === true);
      
      const health = {
        status: allRunning ? 'healthy' : 'unhealthy',
        workers: workerStatus,
        queues: queueMetrics,
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        memory: process.memoryUsage(),
        pid: process.pid
      };
      
      res.status(allRunning ? 200 : 503).json(health);
    } catch (error) {
      logger.error('Error in /api/workers/health', {
        type: 'worker_health_endpoint_error',
        error: error.message
      });
      res.status(503).json({
        status: 'error',
        error: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  /**
   * GET /api/workers/metrics
   * Worker performance metrics
   * Returns same format as workers /metrics endpoint for backward compatibility
   */
  app.get('/api/workers/metrics', workerEndpointsRateLimit, async (req, res) => {
    try {
      const registry = getRegistry();
      
      // Get all metrics in parallel
      const [queueMetrics, performanceSnapshot] = await Promise.all([
        registry.getAllQueueMetrics(),
        registry.getPerformanceSnapshot()
      ]);
      
      const workerStatus = registry.collectWorkerStatusSnapshot();
      
      // Format workers in same structure as workers endpoint
      const workers = {
        flowScheduler: {
          running: workerStatus.flowScheduler?.running ?? false,
          name: 'flow-scheduler-worker'
        },
        dataIngestion: {
          running: workerStatus.dataIngestion?.running ?? false,
          name: 'data-ingestion-worker'
        },
        calculation: {
          running: workerStatus.calculation?.running ?? false,
          name: 'calculation-worker'
        },
        email: {
          running: workerStatus.email?.running ?? false,
          name: 'email-worker'
        },
        healthCheck: {
          running: workerStatus.healthCheck?.running ?? false,
          name: 'health-check-worker'
        },
        dataValidation: {
          running: workerStatus.dataValidation?.running ?? false,
          name: 'data-validation-worker'
        },
        trade: {
          running: workerStatus.trade?.running ?? false,
          name: 'trade-worker'
        }
      };
      
      const metrics = {
        workers,
        process: {
          uptime: process.uptime(),
          memory: process.memoryUsage(),
          pid: process.pid
        },
        queues: queueMetrics,
        performance: performanceSnapshot,
        timestamp: new Date().toISOString()
      };
      
      res.json(metrics);
    } catch (error) {
      logger.error('Error in /api/workers/metrics', {
        type: 'worker_metrics_endpoint_error',
        error: error.message
      });
      res.status(500).json({
        error: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  /**
   * GET /api/workers/status
   * Detailed worker status with queue statistics
   * Returns same format as workers /api/workers/status endpoint for backward compatibility
   */
  app.get('/api/workers/status', workerEndpointsRateLimit, async (req, res) => {
    try {
      const registry = getRegistry();
      
      const workerStatus = registry.collectWorkerStatusSnapshot();
      const queues = registry.getQueues();
      
      // Add queue stats to each worker
      for (const [key, worker] of Object.entries(workerStatus)) {
        try {
          const queueName = worker.queue;
          const queue = queues.get(queueName);
          
          if (queue) {
            const counts = await queue.getJobCounts();
            worker.queueStats = {
              waiting: counts.waiting,
              active: counts.active,
              completed: counts.completed,
              failed: counts.failed,
              delayed: counts.delayed
            };
          }
        } catch (error) {
          worker.queueStats = { error: error.message };
        }
        worker.name = worker.label;
      }
      
      const allRunning = Object.values(workerStatus).every(w => w.running);
      
      res.json({
        workers: workerStatus,
        timestamp: new Date().toISOString(),
        overallStatus: allRunning ? 'healthy' : 'unhealthy'
      });
    } catch (error) {
      logger.error('Error in /api/workers/status', {
        type: 'worker_status_endpoint_error',
        error: error.message
      });
      res.status(500).json({
        error: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  /**
   * GET /api/monitoring/summary
   * Comprehensive monitoring summary with SLO alerts
   * Returns same format as workers /api/monitoring/summary endpoint for backward compatibility
   */
  app.get('/api/monitoring/summary', workerEndpointsRateLimit, async (req, res) => {
    try {
      const registry = getRegistry();
      
      // Get all metrics in parallel
      const [queueMetrics, performanceSnapshot, queuePerformanceMetrics] = await Promise.all([
        registry.getAllQueueMetrics(),
        registry.getPerformanceSnapshot(),
        registry.getQueuePerformanceMetrics()
      ]);
      
      const workerStatus = registry.collectWorkerStatusSnapshot();
      const sloMonitor = registry.getSLOMonitor();
      const sloAlerts = sloMonitor.checkSLOs(queuePerformanceMetrics);
      
      // Evaluate monitoring summary
      const evaluation = registry.evaluateMonitoringSummary({
        queueMetrics,
        workerStatus,
        capacity: performanceSnapshot.capacity,
        sloAlerts
      });
      
      if (evaluation.overallStatus !== 'healthy') {
        logger.warn('Monitoring summary raised alerts', {
          type: 'monitoring_summary_alert',
          overallStatus: evaluation.overallStatus,
          alerts: evaluation.summaryAlerts
        });
      }
      
      res.json({
        status: evaluation.overallStatus,
        thresholds: registry.getThresholds(),
        alerts: {
          slo: sloAlerts,
          computed: evaluation.summaryAlerts
        },
        workers: workerStatus,
        queues: queueMetrics,
        performance: queuePerformanceMetrics,
        capacity: performanceSnapshot.capacity,
        system: performanceSnapshot.system,
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      logger.error('Error in /api/monitoring/summary', {
        type: 'monitoring_summary_endpoint_error',
        error: error.message
      });
      res.status(500).json({
        status: 'error',
        error: error.message,
        timestamp: new Date().toISOString()
      });
    }
  });
  
  // Error handling middleware
  app.use((error, req, res, next) => {
    console.error('API Error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: error.message,
      timestamp: new Date().toISOString()
    });
  });
  
  // 404 handler
  app.use((req, res) => {
    res.status(404).json({
      error: 'Not found',
      message: `Route ${req.method} ${req.path} not found`,
      timestamp: new Date().toISOString()
    });
  });
  
  // Start the HTTP server
  server = http.createServer(app);
  
  // Initialize WebSocket server
  wss = new WebSocket.Server({ server });
  
  // WebSocket connection handling
  wss.on('connection', (ws, req) => {
    console.log(`🔌 WebSocket client connected from ${req.socket.remoteAddress}`);
    connectedClients.add(ws);
    
    // Send initial status to new client
    try {
      const status = heartbeatService.getStatus();
      ws.send(JSON.stringify({
        type: 'status_update',
        data: status,
        timestamp: new Date().toISOString()
      }));
    } catch (error) {
      console.error('❌ Failed to send initial status:', error);
    }
    
    // Handle client messages
    ws.on('message', (message) => {
      try {
        const data = JSON.parse(message);
        console.log(`📨 WebSocket message from client:`, data);
        
        // Handle different message types
        switch (data.type) {
          case 'ping':
            ws.send(JSON.stringify({
              type: 'pong',
              timestamp: new Date().toISOString()
            }));
            break;
          case 'request_status':
            const status = heartbeatService.getStatus();
            ws.send(JSON.stringify({
              type: 'status_update',
              data: status,
              timestamp: new Date().toISOString()
            }));
            break;
          default:
            console.log(`⚠️ Unknown WebSocket message type: ${data.type}`);
        }
      } catch (error) {
        console.error('❌ Error processing WebSocket message:', error);
      }
    });
    
    // Handle client disconnect
    ws.on('close', () => {
      console.log(`🔌 WebSocket client disconnected`);
      connectedClients.delete(ws);
    });
    
    // Handle WebSocket errors
    ws.on('error', (error) => {
      console.error('❌ WebSocket error:', error);
      connectedClients.delete(ws);
    });
  });
  
  // Start the server
  server.listen(port, () => {
    console.log(`✅ Heartbeat API running on port ${port}`);
    console.log(`🔌 WebSocket server running on port ${port}`);
    console.log(`📡 Available endpoints:`);
    console.log(`   GET  /health - Simple health check`);
    console.log(`   GET  /status - Comprehensive status`);
    console.log(`   GET  /stats  - Health check statistics`);
    console.log(`   POST /check  - Manual health check`);
    console.log(`   POST /recover/:checkName - Execute recovery`);
    console.log(`   GET  /recovery-history - Get recovery history`);
    console.log(`   POST /emergency-recovery - Emergency system restart`);
    console.log(`   GET  /intelligent-recovery/stats - Phase 3: Intelligent recovery statistics`);
    console.log(`   POST /intelligent-recovery/:serviceName - Phase 3: Execute intelligent recovery`);
    console.log(`   POST /intelligent-recovery/emergency-mode - Phase 3: Toggle emergency mode`);
    console.log(`   GET  /intelligent-recovery/history - Phase 3: Intelligent recovery history`);
    console.log(`   POST /intelligent-recovery/rollback/:serviceName - Phase 3: Execute rollback`);
    console.log(`   GET  /instance-info - Instance monitoring information`);
    console.log(`   POST /start  - Start heartbeat service`);
    console.log(`   POST /stop   - Stop heartbeat service`);
    console.log(`   GET  /api/workers/health - Phase 1.6: Worker and queue health status`);
    console.log(`   GET  /api/workers/metrics - Phase 1.6: Worker performance metrics`);
    console.log(`   GET  /api/workers/status - Phase 1.6: Detailed worker status`);
    console.log(`   GET  /api/monitoring/summary - Phase 1.6: Comprehensive monitoring summary`);
    console.log(`   WS   /       - WebSocket connection for real-time updates`);
  });
  
  // Graceful shutdown handling
  process.on('SIGTERM', () => {
    console.log('🛑 SIGTERM received, shutting down gracefully...');
    if (wss) {
      wss.close(() => {
        console.log('✅ WebSocket server closed');
      });
    }
    if (server) {
      server.close(() => {
        console.log('✅ HTTP server closed');
        process.exit(0);
      });
    }
  });
  
  process.on('SIGINT', () => {
    console.log('🛑 SIGINT received, shutting down gracefully...');
    if (wss) {
      wss.close(() => {
        console.log('✅ WebSocket server closed');
      });
    }
    if (server) {
      server.close(() => {
        console.log('✅ HTTP server closed');
        process.exit(0);
      });
    }
  });
}

/**
 * Broadcast status update to all connected WebSocket clients
 * @param {Object} status - The health status to broadcast
 */
function broadcastStatusUpdate(status) {
  if (!wss || connectedClients.size === 0) {
    return;
  }
  
  const message = JSON.stringify({
    type: 'status_update',
    data: status,
    timestamp: new Date().toISOString()
  });
  
  console.log(`📡 Broadcasting status update to ${connectedClients.size} clients`);
  
  connectedClients.forEach((ws) => {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(message);
      } catch (error) {
        console.error('❌ Failed to send WebSocket message:', error);
        connectedClients.delete(ws);
      }
    } else {
      connectedClients.delete(ws);
    }
  });
}

/**
 * Get WebSocket connection statistics
 */
function getWebSocketStats() {
  return {
    connectedClients: connectedClients.size,
    serverRunning: wss ? true : false
  };
}

/**
 * Stop the HTTP API
 */
function stopAPI() {
  if (wss) {
    wss.close(() => {
      console.log('✅ WebSocket server stopped');
    });
  }
  if (server) {
    server.close(() => {
      console.log('✅ Heartbeat API stopped');
    });
  }
}

module.exports = { startAPI, stopAPI, broadcastStatusUpdate, getWebSocketStats };
