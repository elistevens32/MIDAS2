const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { flowManager } = require('../../jobs/flows');

/**
 * WebSocket server for real-time flow monitoring
 * Handles flow state updates, progress tracking, and client subscriptions
 */
class FlowWebSocketServer {
  constructor(server) {
    this.io = new Server(server, {
      cors: {
        origin: process.env.NODE_ENV === 'production' ? ['https://midasapp.xyz'] : ['http://localhost:3000'],
        methods: ['GET', 'POST']
      }
    });

    this.flowSubscribers = new Map(); // Map<flowId, Set<socketId>>
    this.socketFlowSubscriptions = new Map(); // Map<socketId, Set<flowId>>
    this.flowUpdateInterval = null;
    
    this.initializeMiddleware();
    this.initializeEventHandlers();
    this.startFlowUpdateBroadcast();
  }

  /**
   * Initialize authentication and connection middleware
   */
  initializeMiddleware() {
    // Authentication middleware
    this.io.use((socket, next) => {
      const token = socket.handshake.auth.token || socket.handshake.headers.authorization?.split(' ')[1];
      
      if (!token) {
        return next(new Error('Authentication token required'));
      }

      try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET || 'midas-jwt-secret');
        socket.userId = decoded.userId;
        socket.userRole = decoded.role || 'user';
        next();
      } catch (error) {
        next(new Error('Invalid authentication token'));
      }
    });

    // Connection logging
    this.io.on('connection', (socket) => {
      console.log(`🔌 Flow WebSocket client connected: ${socket.id} (User: ${socket.userId})`);
      
      socket.on('disconnect', (reason) => {
        console.log(`🔌 Flow WebSocket client disconnected: ${socket.id} (Reason: ${reason})`);
        this.cleanupSocketSubscriptions(socket.id);
      });
    });
  }

  /**
   * Initialize WebSocket event handlers
   */
  initializeEventHandlers() {
    this.io.on('connection', (socket) => {
      // Subscribe to specific flow updates
      socket.on('subscribe-to-flow', (data) => {
        this.handleFlowSubscription(socket, data);
      });

      // Unsubscribe from flow updates
      socket.on('unsubscribe-from-flow', (data) => {
        this.handleFlowUnsubscription(socket, data);
      });

      // Request current flow status
      socket.on('get-flow-status', (data) => {
        this.handleFlowStatusRequest(socket, data);
      });

      // Request flow dependencies (for large-scale flows)
      socket.on('get-flow-dependencies', (data) => {
        this.handleFlowDependenciesRequest(socket, data);
      });

      // Request flow tree structure
      socket.on('get-flow-tree', (data) => {
        this.handleFlowTreeRequest(socket, data);
      });
    });
  }

  /**
   * Handle flow subscription
   */
  async handleFlowSubscription(socket, data) {
    try {
      const { flowId } = data;
      
      if (!flowId) {
        socket.emit('error', { message: 'Flow ID is required' });
        return;
      }

      // Verify flow exists and user has access
      const flowStatus = await flowManager.getFlowStatus(flowId);
      if (!flowStatus) {
        socket.emit('error', { message: 'Flow not found' });
        return;
      }

      // Add subscription
      if (!this.flowSubscribers.has(flowId)) {
        this.flowSubscribers.set(flowId, new Set());
      }
      
      this.flowSubscribers.get(flowId).add(socket.id);
      
      if (!this.socketFlowSubscriptions.has(socket.id)) {
        this.socketFlowSubscriptions.set(socket.id, new Set());
      }
      
      this.socketFlowSubscriptions.get(socket.id).add(flowId);

      console.log(`📡 Flow subscription: Socket ${socket.id} subscribed to flow ${flowId}`);
      
      // Send current flow status immediately
      socket.emit('flow-update', {
        flowId,
        type: 'subscription-confirmed',
        data: flowStatus,
        timestamp: new Date().toISOString()
      });

    } catch (error) {
      console.error('Error handling flow subscription:', error);
      socket.emit('error', { message: 'Failed to subscribe to flow updates' });
    }
  }

  /**
   * Handle flow unsubscription
   */
  handleFlowUnsubscription(socket, data) {
    try {
      const { flowId } = data;
      
      if (!flowId) {
        socket.emit('error', { message: 'Flow ID is required' });
        return;
      }

      // Remove subscription
      if (this.flowSubscribers.has(flowId)) {
        this.flowSubscribers.get(flowId).delete(socket.id);
        
        // Clean up empty subscription sets
        if (this.flowSubscribers.get(flowId).size === 0) {
          this.flowSubscribers.delete(flowId);
        }
      }

      if (this.socketFlowSubscriptions.has(socket.id)) {
        this.socketFlowSubscriptions.get(socket.id).delete(flowId);
      }

      console.log(`📡 Flow unsubscription: Socket ${socket.id} unsubscribed from flow ${flowId}`);
      
      socket.emit('flow-update', {
        flowId,
        type: 'unsubscription-confirmed',
        timestamp: new Date().toISOString()
      });

    } catch (error) {
      console.error('Error handling flow unsubscription:', error);
      socket.emit('error', { message: 'Failed to unsubscribe from flow updates' });
    }
  }

  /**
   * Handle flow status request
   */
  async handleFlowStatusRequest(socket, data) {
    try {
      const { flowId } = data;
      
      if (!flowId) {
        socket.emit('error', { message: 'Flow ID is required' });
        return;
      }

      const flowStatus = await flowManager.getFlowStatus(flowId);
      
      socket.emit('flow-status-response', {
        flowId,
        data: flowStatus,
        timestamp: new Date().toISOString()
      });

    } catch (error) {
      console.error('Error handling flow status request:', error);
      socket.emit('error', { message: 'Failed to get flow status' });
    }
  }

  /**
   * Handle flow dependencies request (for large-scale flows)
   */
  async handleFlowDependenciesRequest(socket, data) {
    try {
      const { flowId } = data;
      
      if (!flowId) {
        socket.emit('error', { message: 'Flow ID is required' });
        return;
      }

      const dependencies = await flowManager.getFlowDependencies(flowId);
      
      socket.emit('flow-dependencies-response', {
        flowId,
        data: dependencies,
        timestamp: new Date().toISOString()
      });

    } catch (error) {
      console.error('Error handling flow dependencies request:', error);
      socket.emit('error', { message: 'Failed to get flow dependencies' });
    }
  }

  /**
   * Handle flow tree request
   */
  async handleFlowTreeRequest(socket, data) {
    try {
      const { flowId } = data;
      
      if (!flowId) {
        socket.emit('error', { message: 'Flow ID is required' });
        return;
      }

      const flowTree = await flowManager.getFlowTree(flowId);
      
      socket.emit('flow-tree-response', {
        flowId,
        data: flowTree,
        timestamp: new Date().toISOString()
      });

    } catch (error) {
      console.error('Error handling flow tree request:', error);
      socket.emit('error', { message: 'Failed to get flow tree' });
    }
  }

  /**
   * Broadcast flow update to all subscribers
   */
  broadcastFlowUpdate(flowId, updateType, updateData) {
    try {
      const subscribers = this.flowSubscribers.get(flowId);
      
      if (!subscribers || subscribers.size === 0) {
        return; // No subscribers
      }

      const message = {
        flowId,
        type: updateType,
        data: updateData,
        timestamp: new Date().toISOString()
      };

      // Broadcast to all subscribers
      subscribers.forEach(socketId => {
        const socket = this.io.sockets.sockets.get(socketId);
        if (socket && socket.connected) {
          socket.emit('flow-update', message);
        } else {
          // Clean up disconnected sockets
          subscribers.delete(socketId);
        }
      });

      console.log(`📡 Flow update broadcast: ${updateType} for flow ${flowId} to ${subscribers.size} subscribers`);

    } catch (error) {
      console.error('Error broadcasting flow update:', error);
    }
  }

  /**
   * Start periodic flow update broadcasting
   */
  startFlowUpdateBroadcast() {
    // Broadcast updates every 2 seconds
    this.flowUpdateInterval = setInterval(async () => {
      try {
        if (this.flowSubscribers.size === 0) {
          return; // No active subscriptions
        }

        // Get all active flows
        const activeFlows = await flowManager.listActiveFlows();
        
        for (const flow of activeFlows) {
          const subscribers = this.flowSubscribers.get(flow.flowId);
          
          if (subscribers && subscribers.size > 0) {
            // Get updated flow status
            const flowStatus = await flowManager.getFlowStatus(flow.flowId);
            const dependencies = await flowManager.getFlowDependencies(flow.flowId);
            
            this.broadcastFlowUpdate(flow.flowId, 'status-update', {
              status: flowStatus,
              dependencies: dependencies,
              progress: this.calculateProgress(flowStatus, dependencies)
            });
          }
        }

      } catch (error) {
        console.error('Error in flow update broadcast:', error);
      }
    }, 2000);
  }

  /**
   * Calculate flow progress percentage
   */
  calculateProgress(flowStatus, dependencies) {
    try {
      if (!flowStatus || !dependencies) {
        return { percentage: 0, eta: null };
      }

      const total = dependencies.totalChildren || 0;
      const completed = dependencies.completedChildren || 0;
      const failed = dependencies.failedChildren || 0;
      
      if (total === 0) {
        return { percentage: 0, eta: null };
      }

      const percentage = Math.round((completed / total) * 100);
      
      // Simple ETA calculation based on current progress
      let eta = null;
      if (flowStatus.startTime && completed > 0) {
        const elapsed = Date.now() - new Date(flowStatus.startTime).getTime();
        const rate = completed / elapsed; // jobs per ms
        const remaining = total - completed;
        eta = new Date(Date.now() + (remaining / rate)).toISOString();
      }

      return {
        percentage,
        completed,
        total,
        failed,
        eta
      };

    } catch (error) {
      console.error('Error calculating flow progress:', error);
      return { percentage: 0, eta: null };
    }
  }

  /**
   * Clean up socket subscriptions on disconnect
   */
  cleanupSocketSubscriptions(socketId) {
    const flowSubscriptions = this.socketFlowSubscriptions.get(socketId);
    
    if (flowSubscriptions) {
      flowSubscriptions.forEach(flowId => {
        const subscribers = this.flowSubscribers.get(flowId);
        if (subscribers) {
          subscribers.delete(socketId);
          
          if (subscribers.size === 0) {
            this.flowSubscribers.delete(flowId);
          }
        }
      });
      
      this.socketFlowSubscriptions.delete(socketId);
    }
  }

  /**
   * Get server statistics
   */
  getStats() {
    return {
      connectedClients: this.io.sockets.sockets.size,
      activeFlowSubscriptions: this.flowSubscribers.size,
      totalSubscriptions: Array.from(this.flowSubscribers.values())
        .reduce((sum, subscribers) => sum + subscribers.size, 0)
    };
  }

  /**
   * Stop the WebSocket server
   */
  stop() {
    if (this.flowUpdateInterval) {
      clearInterval(this.flowUpdateInterval);
      this.flowUpdateInterval = null;
    }
    
    this.io.close();
    console.log('🔌 Flow WebSocket server stopped');
  }
}

module.exports = { FlowWebSocketServer };
