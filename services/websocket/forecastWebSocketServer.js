/**
 * Forecast WebSocket Server
 * 
 * Broadcasts real-time forecast updates to connected clients.
 * Uses namespace on existing FlowWebSocketServer (no new server).
 * 
 * PRODUCTION-GRADE: Uses namespace on existing FlowWebSocketServer
 * No new server - same auth, same scaling, same code
 */

const jwt = require('jsonwebtoken');

/**
 * Forecast WebSocket Server
 * 
 * Creates a namespace on the existing Socket.IO server for forecast updates.
 * Shares authentication and infrastructure with FlowWebSocketServer.
 */
class ForecastWebSocketServer {
  constructor(io) {
    // Create namespace on existing Socket.IO server
    this.forecastNamespace = io.of('/forecast');
    
    // Symbol subscriptions: Map<symbol, Set<socketId>>
    this.symbolSubscriptions = new Map();
    
    // Socket subscriptions: Map<socketId, Set<symbol>> (for cleanup)
    this.socketSubscriptions = new Map();
    
    this.initializeMiddleware();
    this.initializeEventHandlers();
    
    console.log('✅ Forecast WebSocket namespace initialized');
  }

  /**
   * Initialize authentication middleware
   * Uses same auth pattern as FlowWebSocketServer
   */
  initializeMiddleware() {
    this.forecastNamespace.use((socket, next) => {
      try {
        const token = socket.handshake.auth.token || socket.handshake.headers.authorization?.split(' ')[1];
        
        if (!token) {
          return next(new Error('Authentication token required'));
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET || 'midas-jwt-secret');
        socket.userId = decoded.userId;
        socket.userRole = decoded.role || 'user';
        next();
      } catch (error) {
        next(new Error('Invalid authentication token'));
      }
    });
  }

  /**
   * Initialize WebSocket event handlers
   */
  initializeEventHandlers() {
    this.forecastNamespace.on('connection', (socket) => {
      console.log(`🔌 Forecast WebSocket client connected: ${socket.id} (User: ${socket.userId})`);

      // Join forecast-updates room (for broadcast to all clients)
      socket.join('forecast-updates');

      // Subscribe to symbol updates
      socket.on('subscribe-symbol', (data) => {
        this.handleSymbolSubscription(socket, data);
      });

      // Unsubscribe from symbol updates
      socket.on('unsubscribe-symbol', (data) => {
        this.handleSymbolUnsubscription(socket, data);
      });

      // Request current forecast for a symbol/timeframe
      socket.on('get-forecast', (data) => {
        this.handleForecastRequest(socket, data);
      });

      // Handle disconnect
      socket.on('disconnect', (reason) => {
        console.log(`🔌 Forecast WebSocket client disconnected: ${socket.id} (Reason: ${reason})`);
        this.cleanupSocketSubscriptions(socket.id);
      });
    });
  }

  /**
   * Handle symbol subscription
   * @param {Object} socket - Socket.IO socket instance
   * @param {Object} data - Subscription data { symbol, timeframes? }
   */
  handleSymbolSubscription(socket, data) {
    try {
      const { symbol } = data;
      
      if (!symbol) {
        socket.emit('error', { message: 'Symbol is required' });
        return;
      }

      // Add subscription
      if (!this.symbolSubscriptions.has(symbol)) {
        this.symbolSubscriptions.set(symbol, new Set());
      }
      
      this.symbolSubscriptions.get(symbol).add(socket.id);
      
      // Track socket subscriptions for cleanup
      if (!this.socketSubscriptions.has(socket.id)) {
        this.socketSubscriptions.set(socket.id, new Set());
      }
      this.socketSubscriptions.get(socket.id).add(symbol);

      console.log(`📊 Forecast subscription: Socket ${socket.id} subscribed to ${symbol}`);
      
      // Send confirmation
      socket.emit('subscription-confirmed', {
        symbol,
        timestamp: new Date().toISOString()
      });

    } catch (error) {
      console.error('Error handling symbol subscription:', error);
      socket.emit('error', { message: 'Failed to subscribe to symbol updates' });
    }
  }

  /**
   * Handle symbol unsubscription
   * @param {Object} socket - Socket.IO socket instance
   * @param {Object} data - Unsubscription data { symbol }
   */
  handleSymbolUnsubscription(socket, data) {
    try {
      const { symbol } = data;
      
      if (!symbol) {
        socket.emit('error', { message: 'Symbol is required' });
        return;
      }

      // Remove subscription
      if (this.symbolSubscriptions.has(symbol)) {
        this.symbolSubscriptions.get(symbol).delete(socket.id);
        
        // Clean up empty subscription sets
        if (this.symbolSubscriptions.get(symbol).size === 0) {
          this.symbolSubscriptions.delete(symbol);
        }
      }

      // Remove from socket subscriptions
      if (this.socketSubscriptions.has(socket.id)) {
        this.socketSubscriptions.get(socket.id).delete(symbol);
      }

      console.log(`📊 Forecast unsubscription: Socket ${socket.id} unsubscribed from ${symbol}`);
      
      socket.emit('unsubscription-confirmed', {
        symbol,
        timestamp: new Date().toISOString()
      });

    } catch (error) {
      console.error('Error handling symbol unsubscription:', error);
      socket.emit('error', { message: 'Failed to unsubscribe from symbol updates' });
    }
  }

  /**
   * Handle forecast request
   * @param {Object} socket - Socket.IO socket instance
   * @param {Object} data - Request data { symbol, timeframe? }
   */
  async handleForecastRequest(socket, data) {
    try {
      const { symbol, timeframe } = data;
      
      if (!symbol) {
        socket.emit('error', { message: 'Symbol is required' });
        return;
      }

      // Try to get forecast from Redis cache
      const redis = require('../../config/redisConfig');
      const cacheKey = timeframe 
        ? `forecast:${symbol}:${timeframe}`
        : `forecast:${symbol}`;
      
      const cached = await redis.get(cacheKey);
      
      if (cached) {
        const forecast = JSON.parse(cached);
        socket.emit('forecast-response', {
          symbol,
          timeframe,
          data: forecast,
          timestamp: new Date().toISOString()
        });
      } else {
        socket.emit('forecast-response', {
          symbol,
          timeframe,
          data: null,
          message: 'Forecast not available',
          timestamp: new Date().toISOString()
        });
      }

    } catch (error) {
      console.error('Error handling forecast request:', error);
      socket.emit('error', { message: 'Failed to get forecast' });
    }
  }

  /**
   * Broadcast forecast update to subscribed clients
   * @param {Object} forecast - Forecast object { symbol, timeframe, regime, adx, atrRatio, vix, confidence, ... }
   */
  broadcastForecastUpdate(forecast) {
    if (!this.forecastNamespace) return;
    
    const { symbol } = forecast;
    
    // Broadcast to all clients in forecast-updates room
    this.forecastNamespace.to('forecast-updates').emit('forecast-update', {
      ...forecast,
      timestamp: new Date().toISOString()
    });
    
    // Also broadcast to symbol-specific subscribers
    if (symbol && this.symbolSubscriptions.has(symbol)) {
      const sockets = this.symbolSubscriptions.get(symbol);
      sockets.forEach(socketId => {
        const socket = this.forecastNamespace.sockets.get(socketId);
        if (socket && socket.connected) {
          socket.emit('forecast-update', {
            ...forecast,
            timestamp: new Date().toISOString()
          });
        } else {
          // Clean up disconnected sockets
          sockets.delete(socketId);
        }
      });
    }

    console.log(`📊 Forecast update broadcast: ${symbol}/${forecast.timeframe || 'all'} → ${forecast.regime || 'N/A'}`);
  }

  /**
   * Broadcast multiple forecast updates
   * @param {Array} forecasts - Array of forecast objects
   */
  broadcastForecastUpdates(forecasts) {
    if (!this.forecastNamespace) return;
    
    if (!Array.isArray(forecasts)) {
      // Non-critical - log debug but don't warn (may be called with null/undefined)
      return;
    }
    
    forecasts.forEach(forecast => {
      this.broadcastForecastUpdate(forecast);
    });
  }

  /**
   * Broadcast regime change event (TIER-2 FIX #6)
   * Only broadcasts significant regime changes
   * @param {Object} change - Regime change object { symbol, timeframe, previousRegime, newRegime, confidence, timestamp }
   */
  broadcastRegimeChange(change) {
    if (!this.forecastNamespace) return;
    
    const { symbol } = change;
    
    // Broadcast to all clients in forecast-updates room
    this.forecastNamespace.to('forecast-updates').emit('regime-change', {
      ...change,
      timestamp: change.timestamp || new Date().toISOString()
    });
    
    // Also broadcast to symbol-specific subscribers
    if (symbol && this.symbolSubscriptions.has(symbol)) {
      const sockets = this.symbolSubscriptions.get(symbol);
      sockets.forEach(socketId => {
        const socket = this.forecastNamespace.sockets.get(socketId);
        if (socket && socket.connected) {
          socket.emit('regime-change', {
            ...change,
            timestamp: change.timestamp || new Date().toISOString()
          });
        } else {
          // Clean up disconnected sockets
          sockets.delete(socketId);
        }
      });
    }

    console.log(`📊 Regime change broadcast: ${symbol}/${change.timeframe} ${change.previousRegime} → ${change.newRegime} (confidence: ${change.confidence || 'N/A'})`);
  }

  /**
   * Clean up socket subscriptions on disconnect
   * @param {string} socketId - Socket ID
   */
  cleanupSocketSubscriptions(socketId) {
    const symbolSubs = this.socketSubscriptions.get(socketId);
    
    if (symbolSubs) {
      symbolSubs.forEach(symbol => {
        const subscribers = this.symbolSubscriptions.get(symbol);
        if (subscribers) {
          subscribers.delete(socketId);
          
          if (subscribers.size === 0) {
            this.symbolSubscriptions.delete(symbol);
          }
        }
      });
      
      this.socketSubscriptions.delete(socketId);
    }
  }

  /**
   * Get server statistics
   * @returns {Object} Server statistics
   */
  getStats() {
    return {
      connectedClients: this.forecastNamespace.sockets.size,
      activeSymbolSubscriptions: this.symbolSubscriptions.size,
      totalSubscriptions: Array.from(this.symbolSubscriptions.values())
        .reduce((sum, subscribers) => sum + subscribers.size, 0)
    };
  }
}

module.exports = { ForecastWebSocketServer };

