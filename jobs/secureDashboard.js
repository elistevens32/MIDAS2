const express = require('express');
const { createBullBoard } = require('@bull-board/api');
const { BullMQAdapter } = require('@bull-board/api/bullMQAdapter');
const { ExpressAdapter } = require('@bull-board/express');
const rateLimit = require('express-rate-limit');
const { 
  basicQueue, 
  dataIngestionQueue, 
  calculationQueue, 
  emailQueue, 
  dataValidationQueue, 
  healthCheckQueue,
  // researchQueue removed (Phase 3: Alpha Miner Removal)
  tradeQueue      // Trade execution queue
} = require('./queues');

/**
 * Secure Bull Board Dashboard for MIDAS
 * Provides authenticated access to job queue monitoring
 */

class SecureDashboard {
  constructor() {
    this.app = express();
    this.setupMiddleware();
    this.setupBullBoard();
    this.setupRoutes();
  }

  /**
   * Setup security middleware
   */
  setupMiddleware() {
    // Rate limiting
    const limiter = rateLimit({
      windowMs: 15 * 60 * 1000, // 15 minutes
      max: 100, // limit each IP to 100 requests per windowMs
      message: {
        error: 'Too many requests from this IP, please try again later.',
        retryAfter: '15 minutes'
      },
      standardHeaders: true,
      legacyHeaders: false,
    });

    this.app.use(limiter);

    // Security headers
    this.app.use((req, res, next) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('X-XSS-Protection', '1; mode=block');
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'");
      next();
    });

    // Request logging
    this.app.use((req, res, next) => {
      console.log(`📊 Dashboard access: ${req.method} ${req.path} from ${req.ip} at ${new Date().toISOString()}`);
      next();
    });
  }

  /**
   * Setup Bull Board with authentication
   */
  setupBullBoard() {
    // Create server adapter with authentication
    const serverAdapter = new ExpressAdapter({
      basePath: '/admin/queues',
      auth: {
        username: process.env.DASHBOARD_USERNAME || 'admin',
        password: process.env.DASHBOARD_PASSWORD || 'midas_admin_2024',
      },
    });

    // Create Bull Board with all queues
    createBullBoard({
      queues: [
        new BullMQAdapter(basicQueue, { readOnlyMode: false }),
        new BullMQAdapter(dataIngestionQueue, { readOnlyMode: false }),
        new BullMQAdapter(calculationQueue, { readOnlyMode: false }),
        new BullMQAdapter(emailQueue, { readOnlyMode: false }),
        new BullMQAdapter(dataValidationQueue, { readOnlyMode: false }),
        new BullMQAdapter(healthCheckQueue, { readOnlyMode: true }), // Read-only for health checks
        // researchQueue removed (Phase 3: Alpha Miner Removal)
        new BullMQAdapter(tradeQueue, { readOnlyMode: false }), // Trade execution queue
      ],
      serverAdapter,
      options: {
        uiConfig: {
          boardTitle: 'MIDAS Job Queue Dashboard',
          boardLogo: {
            path: '/images/midas-logo.png',
            width: '100px',
            height: '100px',
          },
          miscLinks: [
            {
              text: 'MIDAS Main App',
              url: '/',
            },
            {
              text: 'Jobs Monitor',
              url: '/jobs-monitor',
            },
          ],
        },
      },
    });

    // Mount the dashboard
    this.app.use('/admin/queues', serverAdapter.getRouter());
  }

  /**
   * Setup additional API routes
   */
  setupRoutes() {
    // Health check endpoint (proxies unified status)
    this.app.get('/health', async (req, res) => {
      try {
        const statusUrl = process.env.MAIN_APP_STATUS_URL || 'http://localhost:3000/status';
        let fetchFn;
        if (typeof fetch !== 'undefined') {
          fetchFn = fetch;
        } else {
          const http = require('http');
          fetchFn = (url) => new Promise((resolve, reject) => {
            const request = http.get(url, (response) => {
              let data = '';
              response.on('data', chunk => data += chunk);
              response.on('end', () => {
                resolve({
                  ok: response.statusCode >= 200 && response.statusCode < 300,
                  status: response.statusCode,
                  statusText: response.statusMessage,
                  json: () => Promise.resolve(JSON.parse(data))
                });
              });
            });
            request.on('error', reject);
          });
        }

        const response = await fetchFn(statusUrl);

        if (!response.ok) {
          throw new Error(`Unified status endpoint responded with ${response.status}`);
        }

        const body = await response.json();
        res.json(body);
      } catch (error) {
        res.status(500).json({
          status: 'unhealthy',
          error: error.message,
          timestamp: new Date().toISOString()
        });
      }
    });

    // Queue statistics endpoint
    this.app.get('/api/queues/stats', async (req, res) => {
      try {
        const stats = await this.getQueueStatistics();
        res.json({
          timestamp: new Date().toISOString(),
          statistics: stats
        });
      } catch (error) {
        res.status(500).json({
          error: error.message,
          timestamp: new Date().toISOString()
        });
      }
    });

    // Queue management endpoints
    this.app.post('/api/queues/:queueName/pause', async (req, res) => {
      try {
        const { queueName } = req.params;
        const queue = this.getQueueByName(queueName);
        
        if (!queue) {
          return res.status(404).json({ error: 'Queue not found' });
        }

        await queue.pause();
        res.json({ message: `Queue ${queueName} paused successfully` });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    this.app.post('/api/queues/:queueName/resume', async (req, res) => {
      try {
        const { queueName } = req.params;
        const queue = this.getQueueByName(queueName);
        
        if (!queue) {
          return res.status(404).json({ error: 'Queue not found' });
        }

        await queue.resume();
        res.json({ message: `Queue ${queueName} resumed successfully` });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Cleanup endpoints
    this.app.post('/api/queues/:queueName/clean', async (req, res) => {
      try {
        const { queueName } = req.params;
        const { type = 'completed' } = req.body;
        const queue = this.getQueueByName(queueName);
        
        if (!queue) {
          return res.status(404).json({ error: 'Queue not found' });
        }

        const jobs = await queue.getJobs([type], 0, -1);
        let cleanedCount = 0;

        for (const job of jobs) {
          await job.remove();
          cleanedCount++;
        }

        res.json({ 
          message: `Cleaned ${cleanedCount} ${type} jobs from ${queueName}`,
          cleanedCount,
          queueName,
          type
        });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Error handling middleware
    this.app.use((error, req, res, next) => {
      console.error('❌ Dashboard error:', error);
      res.status(500).json({
        error: 'Internal server error',
        timestamp: new Date().toISOString()
      });
    });

    // 404 handler
    this.app.use((req, res) => {
      res.status(404).json({
        error: 'Endpoint not found',
        timestamp: new Date().toISOString()
      });
    });
  }

  /**
   * Get queue by name
   */
  getQueueByName(queueName) {
    const queues = {
      'basic-queue': basicQueue,
      'data-ingestion-queue': dataIngestionQueue,
      'calculation-queue': calculationQueue,
      'email-queue': emailQueue,
      'health-check-queue': healthCheckQueue,
      // 'research-queue' removed (Phase 3: Alpha Miner Removal)
      'trade-queue': tradeQueue
    };
    
    return queues[queueName];
  }

  /**
   * Check health of all queues
   */
  async checkQueueHealth() {
    const queues = [
      { name: 'basic-queue', queue: basicQueue },
      { name: 'data-ingestion-queue', queue: dataIngestionQueue },
      { name: 'calculation-queue', queue: calculationQueue },
      { name: 'email-queue', queue: emailQueue },
      { name: 'health-check-queue', queue: healthCheckQueue },
      // { name: 'research-queue', queue: researchQueue }, // removed (Phase 3)
      { name: 'trade-queue', queue: tradeQueue }
    ];

    const healthStatus = {};

    for (const { name, queue } of queues) {
      try {
        const counts = await queue.getJobCounts();
        const isHealthy = counts.waiting < 1000 && counts.failed < 100;
        
        healthStatus[name] = {
          healthy: isHealthy,
          counts,
          timestamp: new Date().toISOString()
        };
      } catch (error) {
        healthStatus[name] = {
          healthy: false,
          error: error.message,
          timestamp: new Date().toISOString()
        };
      }
    }

    return healthStatus;
  }

  /**
   * Get comprehensive queue statistics
   */
  async getQueueStatistics() {
    const queues = [
      { name: 'basic-queue', queue: basicQueue },
      { name: 'data-ingestion-queue', queue: dataIngestionQueue },
      { name: 'calculation-queue', queue: calculationQueue },
      { name: 'email-queue', queue: emailQueue },
      { name: 'health-check-queue', queue: healthCheckQueue },
      // { name: 'research-queue', queue: researchQueue }, // removed (Phase 3)
      { name: 'trade-queue', queue: tradeQueue }
    ];

    const statistics = {};

    for (const { name, queue } of queues) {
      try {
        const counts = await queue.getJobCounts();
        const waiting = await queue.getJobs(['waiting'], 0, 10);
        const active = await queue.getJobs(['active'], 0, 10);
        const completed = await queue.getJobs(['completed'], 0, 10);
        const failed = await queue.getJobs(['failed'], 0, 10);

        statistics[name] = {
          counts,
          recentJobs: {
            waiting: waiting.length,
            active: active.length,
            completed: completed.length,
            failed: failed.length
          },
          timestamp: new Date().toISOString()
        };
      } catch (error) {
        statistics[name] = {
          error: error.message,
          timestamp: new Date().toISOString()
        };
      }
    }

    return statistics;
  }

  /**
   * Start the dashboard server
   */
  start(port = 3001) {
    this.app.listen(port, () => {
      console.log(`🔐 Secure Bull Board dashboard running on http://localhost:${port}/admin/queues`);
      console.log(`📊 Health check available at http://localhost:${port}/health`);
      console.log(`📈 Statistics available at http://localhost:${port}/api/queues/stats`);
    });
  }
}

// Export the class and create instance
const secureDashboard = new SecureDashboard();

module.exports = {
  SecureDashboard,
  secureDashboard
};
