/**
 * Flow WebSocket Client for Real-time Flow Monitoring
 * Handles WebSocket connections and real-time flow updates
 */

class FlowWebSocketClient {
  constructor() {
    this.socket = null;
    this.isConnected = false;
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = 5;
    this.reconnectDelay = 1000; // Start with 1 second
    this.subscribedFlows = new Set();
    this.eventHandlers = new Map();
    
    this.init();
  }

  /**
   * Initialize WebSocket connection
   */
  init() {
    this.connect();
    this.setupEventHandlers();
  }

  /**
   * Connect to WebSocket server
   */
  connect() {
    try {
      // Get JWT token from localStorage or session
      const token = localStorage.getItem('jwt_token') || sessionStorage.getItem('jwt_token');
      
      if (!token) {
        console.warn('No JWT token found for WebSocket connection');
        return;
      }

      // Connect to WebSocket server
      this.socket = io({
        auth: {
          token: token
        },
        transports: ['websocket', 'polling']
      });

      this.socket.on('connect', () => {
        console.log('🔌 Flow WebSocket connected:', this.socket.id);
        this.isConnected = true;
        this.reconnectAttempts = 0;
        this.reconnectDelay = 1000;
        
        // Re-subscribe to flows after reconnection
        this.resubscribeToFlows();
        
        this.emit('connected');
      });

      this.socket.on('disconnect', (reason) => {
        console.log('🔌 Flow WebSocket disconnected:', reason);
        this.isConnected = false;
        this.emit('disconnected', reason);
        
        // Attempt reconnection if not intentional
        if (reason !== 'io client disconnect') {
          this.attemptReconnect();
        }
      });

      this.socket.on('connect_error', (error) => {
        console.error('🔌 Flow WebSocket connection error:', error);
        this.emit('error', error);
        this.attemptReconnect();
      });

      // Flow-specific event handlers
      this.socket.on('flow-update', (data) => {
        this.handleFlowUpdate(data);
      });

      this.socket.on('flow-status-response', (data) => {
        this.emit('flow-status', data);
      });

      this.socket.on('flow-dependencies-response', (data) => {
        this.emit('flow-dependencies', data);
      });

      this.socket.on('flow-tree-response', (data) => {
        this.emit('flow-tree', data);
      });

      this.socket.on('error', (error) => {
        console.error('Flow WebSocket error:', error);
        this.emit('error', error);
      });

    } catch (error) {
      console.error('Error initializing Flow WebSocket:', error);
    }
  }

  /**
   * Setup global event handlers
   */
  setupEventHandlers() {
    // Handle page visibility changes
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        // Page is hidden, reduce update frequency
        console.log('Page hidden, reducing WebSocket activity');
      } else {
        // Page is visible, resume normal activity
        console.log('Page visible, resuming WebSocket activity');
        if (this.isConnected) {
          this.resubscribeToFlows();
        }
      }
    });

    // Handle beforeunload to clean up subscriptions
    window.addEventListener('beforeunload', () => {
      if (this.socket) {
        this.socket.disconnect();
      }
    });
  }

  /**
   * Attempt to reconnect to WebSocket
   */
  attemptReconnect() {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      console.error('Max WebSocket reconnection attempts reached');
      this.emit('max-reconnect-attempts');
      return;
    }

    this.reconnectAttempts++;
    const delay = this.reconnectDelay * Math.pow(2, this.reconnectAttempts - 1); // Exponential backoff

    console.log(`Attempting WebSocket reconnection ${this.reconnectAttempts}/${this.maxReconnectAttempts} in ${delay}ms`);

    setTimeout(() => {
      if (!this.isConnected) {
        this.connect();
      }
    }, delay);
  }

  /**
   * Subscribe to flow updates
   */
  subscribeToFlow(flowId) {
    if (!this.isConnected) {
      console.warn('WebSocket not connected, cannot subscribe to flow');
      return false;
    }

    this.socket.emit('subscribe-to-flow', { flowId });
    this.subscribedFlows.add(flowId);
    
    console.log(`📡 Subscribed to flow updates: ${flowId}`);
    return true;
  }

  /**
   * Unsubscribe from flow updates
   */
  unsubscribeFromFlow(flowId) {
    if (!this.isConnected) {
      return false;
    }

    this.socket.emit('unsubscribe-from-flow', { flowId });
    this.subscribedFlows.delete(flowId);
    
    console.log(`📡 Unsubscribed from flow updates: ${flowId}`);
    return true;
  }

  /**
   * Request current flow status
   */
  requestFlowStatus(flowId) {
    if (!this.isConnected) {
      console.warn('WebSocket not connected, cannot request flow status');
      return false;
    }

    this.socket.emit('get-flow-status', { flowId });
    return true;
  }

  /**
   * Request flow dependencies (for large-scale flows)
   */
  requestFlowDependencies(flowId) {
    if (!this.isConnected) {
      console.warn('WebSocket not connected, cannot request flow dependencies');
      return false;
    }

    this.socket.emit('get-flow-dependencies', { flowId });
    return true;
  }

  /**
   * Request flow tree structure
   */
  requestFlowTree(flowId) {
    if (!this.isConnected) {
      console.warn('WebSocket not connected, cannot request flow tree');
      return false;
    }

    this.socket.emit('get-flow-tree', { flowId });
    return true;
  }

  /**
   * Handle incoming flow updates
   */
  handleFlowUpdate(data) {
    const { flowId, type, data: updateData, timestamp } = data;
    
    console.log(`📡 Flow update received: ${type} for flow ${flowId}`);
    
    // Emit specific event types
    switch (type) {
      case 'flow-created':
        this.emit('flow-created', { flowId, data: updateData, timestamp });
        break;
      case 'status-update':
        this.emit('flow-status-update', { flowId, data: updateData, timestamp });
        break;
      case 'flow-completed':
        this.emit('flow-completed', { flowId, data: updateData, timestamp });
        break;
      case 'flow-error':
        this.emit('flow-error', { flowId, data: updateData, timestamp });
        break;
      case 'subscription-confirmed':
        this.emit('subscription-confirmed', { flowId, data: updateData, timestamp });
        break;
      case 'unsubscription-confirmed':
        this.emit('unsubscription-confirmed', { flowId, timestamp });
        break;
      default:
        this.emit('flow-update', { flowId, type, data: updateData, timestamp });
    }
  }

  /**
   * Re-subscribe to all flows after reconnection
   */
  resubscribeToFlows() {
    this.subscribedFlows.forEach(flowId => {
      this.subscribeToFlow(flowId);
    });
  }

  /**
   * Event emitter functionality
   */
  on(event, callback) {
    if (!this.eventHandlers.has(event)) {
      this.eventHandlers.set(event, []);
    }
    this.eventHandlers.get(event).push(callback);
  }

  /**
   * Remove event listener
   */
  off(event, callback) {
    if (this.eventHandlers.has(event)) {
      const handlers = this.eventHandlers.get(event);
      const index = handlers.indexOf(callback);
      if (index > -1) {
        handlers.splice(index, 1);
      }
    }
  }

  /**
   * Emit event to all listeners
   */
  emit(event, data) {
    if (this.eventHandlers.has(event)) {
      this.eventHandlers.get(event).forEach(callback => {
        try {
          callback(data);
        } catch (error) {
          console.error(`Error in event handler for ${event}:`, error);
        }
      });
    }
  }

  /**
   * Get connection status
   */
  getConnectionStatus() {
    return {
      isConnected: this.isConnected,
      socketId: this.socket?.id || null,
      subscribedFlows: Array.from(this.subscribedFlows),
      reconnectAttempts: this.reconnectAttempts
    };
  }

  /**
   * Disconnect WebSocket
   */
  disconnect() {
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
      this.isConnected = false;
      this.subscribedFlows.clear();
      console.log('🔌 Flow WebSocket disconnected');
    }
  }
}

// Create global instance
window.flowWebSocket = new FlowWebSocketClient();

// Export for module usage
if (typeof module !== 'undefined' && module.exports) {
  module.exports = FlowWebSocketClient;
}
