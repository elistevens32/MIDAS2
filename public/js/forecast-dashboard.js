/**
 * Forecast Dashboard JavaScript
 * 
 * Base class for real-time forecast display.
 * Used by Forecast Dashboard page and can be extended for Trade Hub integration.
 * 
 * Phase 10.1: Create Forecast Dashboard JavaScript
 */

class ForecastDashboard {
  constructor() {
    this.socket = null;
    this.forecasts = new Map(); // Map<symbol_timeframe, forecast>
    this.subscribedSymbols = new Set();
    this.pollingInterval = null;
    this.isInitialized = false;
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = 5;
  }

  /**
   * Initialize forecast dashboard
   */
  init() {
    if (this.isInitialized) {
      console.log('ForecastDashboard already initialized');
      return;
    }

    this.isInitialized = true;
    console.log('🔧 Initializing Forecast Dashboard...');
    
    // Check if socket.io is available
    if (typeof io === 'undefined') {
      console.warn('Socket.IO not loaded, using polling fallback only');
      this.loadInitialForecasts();
      this.setupPolling();
      // Phase 9: Start health monitoring even without WebSocket
      this.startHealthMonitoring();
      return;
    }

    this.connectWebSocket();
    this.loadInitialForecasts();
    this.setupPolling(); // Fallback polling if WebSocket fails
    this.setupUI(); // Phase 10.1: Setup Trade Hub integration if needed
    // Phase 9: Start health monitoring
    this.startHealthMonitoring();
  }

  /**
   * Connect to WebSocket server
   */
  connectWebSocket() {
    try {
      const token = localStorage.getItem('jwt_token') || sessionStorage.getItem('jwt_token');
      
      if (!token) {
        console.warn('No JWT token found for Forecast WebSocket');
        return;
      }

      this.socket = io('/forecast', {
        auth: { token },
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionDelay: 1000,
        reconnectionAttempts: this.maxReconnectAttempts
      });

      this.socket.on('connect', () => {
        console.log('✅ Forecast WebSocket connected');
        this.reconnectAttempts = 0;
        
        // Subscribe to all symbols
        ['ES', 'NQ', 'RTY', 'CL', 'GC'].forEach(symbol => {
          this.subscribeSymbol(symbol);
        });
      });

      this.socket.on('disconnect', (reason) => {
        console.log('⚠️ Forecast WebSocket disconnected:', reason);
      });

      this.socket.on('connect_error', (error) => {
        console.error('❌ Forecast WebSocket connection error:', error.message);
        this.reconnectAttempts++;
        
        if (this.reconnectAttempts >= this.maxReconnectAttempts) {
          console.warn('Max reconnection attempts reached, falling back to polling');
        }
      });

      this.socket.on('forecast-update', (forecast) => {
        this.handleForecastUpdate(forecast);
      });

      // Handle regime change events
      this.socket.on('regime-change', (change) => {
        this.handleRegimeChange(change);
      });

      // Phase 9: Handle forecast health updates (if broadcasted)
      this.socket.on('forecast-health-update', (health) => {
        this.updateHealthIndicator(health);
      });

      this.socket.on('error', (error) => {
        console.error('❌ Forecast WebSocket error:', error);
      });
    } catch (error) {
      console.error('Error connecting to Forecast WebSocket:', error);
    }
  }

  /**
   * Subscribe to symbol updates
   */
  subscribeSymbol(symbol) {
    if (this.socket && this.socket.connected) {
      this.socket.emit('subscribe-symbol', { symbol });
      this.subscribedSymbols.add(symbol);
      console.log(`📡 Subscribed to ${symbol} forecast updates`);
    }
  }

  /**
   * Load initial forecasts from API
   */
  async loadInitialForecasts() {
    try {
      const token = localStorage.getItem('jwt_token') || sessionStorage.getItem('jwt_token');
      const headers = {
        'Content-Type': 'application/json'
      };
      
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const response = await fetch('/api/forecast', {
        method: 'GET',
        headers: headers
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();
      
      if (data.forecasts && Array.isArray(data.forecasts)) {
        data.forecasts.forEach(forecast => {
          this.updateForecast(forecast);
        });
        this.updateUI();
        console.log(`✅ Loaded ${data.forecasts.length} initial forecasts`);
      }
    } catch (error) {
      console.error('Error loading initial forecasts:', error);
      this.showLoadingState();
    }
  }

  /**
   * Handle forecast update from WebSocket
   */
  handleForecastUpdate(forecast) {
    if (!forecast || !forecast.symbol || !forecast.timeframe) {
      console.warn('Invalid forecast update received:', forecast);
      return;
    }

    this.updateForecast(forecast);
    this.updateUI();
  }

  /**
   * Handle regime change event
   */
  handleRegimeChange(change) {
    if (!change || !change.symbol || !change.timeframe) {
      return;
    }

    const key = `${change.symbol}_${change.timeframe}`;
    const oldForecast = this.forecasts.get(key);
    
    if (oldForecast && oldForecast.regime !== change.newRegime) {
      console.log(`🔄 Regime change detected: ${change.symbol} ${change.timeframe} ${oldForecast.regime} → ${change.newRegime}`);
      
      // Update forecast
      if (change.forecast) {
        this.updateForecast(change.forecast);
      }
      
      // Show visual indicator
      this.showRegimeChangeIndicator(change);
      
      // Phase 10.1: Show Trade Hub alert if on Trade Hub page
      if (document.getElementById('alert-container')) {
        this.showTradeHubRegimeChangeAlert(change);
      }
      
      // Update UI
      this.updateUI();
    }
  }

  /**
   * Show visual indicator for regime change
   */
  showRegimeChangeIndicator(change) {
    // Create a temporary flash effect
    const elementId = `forecast-${change.symbol}-${change.timeframe}`;
    const element = document.getElementById(elementId);
    
    if (element) {
      element.classList.add('regime-change-flash');
      setTimeout(() => {
        element.classList.remove('regime-change-flash');
      }, 1000);
    }
  }

  /**
   * Update forecast in memory
   */
  updateForecast(forecast) {
    const key = `${forecast.symbol}_${forecast.timeframe}`;
    this.forecasts.set(key, forecast);
  }

  /**
   * Get forecast for symbol/timeframe
   */
  getForecast(symbol, timeframe) {
    const key = `${symbol}_${timeframe}`;
    return this.forecasts.get(key);
  }

  /**
   * Update UI with current forecasts
   * Override this method in subclasses for custom UI updates
   */
  updateUI() {
    // Base implementation - update regime indicators for each symbol/timeframe
    this.forecasts.forEach((forecast, key) => {
      const elementId = `forecast-${forecast.symbol}-${forecast.timeframe}`;
      const element = document.getElementById(elementId);
      
      if (element) {
        element.textContent = forecast.regime || 'N/A';
        element.className = `badge ${this.getRegimeColorClass(forecast.regime)}`;
        
        // Add tooltip
        element.title = this.buildTooltip(forecast);
      }
    });

    // Phase 10.1: Trade Hub specific updates
    if (document.getElementById('trade-hub-forecast-container')) {
      this.updateTradeHubForecastDisplay();
    }
  }

  /**
   * Get Bootstrap color class for regime
   */
  getRegimeColorClass(regime) {
    if (!regime) return 'badge-secondary';
    
    const colorMap = {
      'STRONG_BULL': 'badge-success',
      'BULL_TREND': 'badge-success',
      'WEAK_BULL': 'badge-info',
      'STRONG_BEAR': 'badge-danger',
      'BEAR_TREND': 'badge-danger',
      'WEAK_BEAR': 'badge-warning',
      'RANGING': 'badge-secondary',
      'CHOPPY': 'badge-warning',
      'HIGH_VOL': 'badge-danger',
      'CRASH_MODE': 'badge-dark',
      'LOW_VOL': 'badge-secondary',
      'INSUFFICIENT_DATA': 'badge-secondary'
    };
    
    return colorMap[regime] || 'badge-secondary';
  }

  /**
   * Get Bootstrap border color for regime (for cards)
   */
  getRegimeBorderColor(regime) {
    const colorMap = {
      'STRONG_BULL': 'success',
      'BULL_TREND': 'success',
      'WEAK_BULL': 'info',
      'STRONG_BEAR': 'danger',
      'BEAR_TREND': 'danger',
      'WEAK_BEAR': 'warning',
      'RANGING': 'secondary',
      'CHOPPY': 'warning',
      'HIGH_VOL': 'danger',
      'CRASH_MODE': 'dark',
      'LOW_VOL': 'secondary'
    };
    return colorMap[regime] || 'secondary';
  }

  /**
   * Format regime for display
   */
  formatRegimeDisplay(regime) {
    if (!regime) return 'N/A';
    
    const displayMap = {
      'STRONG_BULL': 'STRONG↑',
      'BULL_TREND': 'BULL↑',
      'WEAK_BULL': 'WEAK↑',
      'STRONG_BEAR': 'STRONG↓',
      'BEAR_TREND': 'BEAR↓',
      'WEAK_BEAR': 'WEAK↓',
      'RANGING': 'RANGE',
      'CHOPPY': 'CHOPPY',
      'HIGH_VOL': 'HIGH VOL',
      'CRASH_MODE': 'CRASH',
      'LOW_VOL': 'LOW VOL',
      'INSUFFICIENT_DATA': 'N/A'
    };
    
    return displayMap[regime] || regime;
  }

  /**
   * Build tooltip text for forecast
   */
  buildTooltip(forecast) {
    if (!forecast) return '';
    
    const parts = [];
    
    if (forecast.regime) {
      parts.push(`Regime: ${forecast.regime}`);
    }
    
    if (typeof forecast.adx === 'number') {
      parts.push(`ADX: ${forecast.adx.toFixed(1)}`);
    }
    
    if (typeof forecast.confidence === 'number') {
      parts.push(`Confidence: ${forecast.confidence.toFixed(0)}%`);
    }
    
    if (forecast.symbol) {
      parts.push(`Symbol: ${forecast.symbol}`);
    }
    
    if (forecast.timeframe) {
      parts.push(`Timeframe: ${forecast.timeframe}`);
    }
    
    if (forecast.updatedAt) {
      const date = new Date(forecast.updatedAt);
      parts.push(`Updated: ${date.toLocaleTimeString()}`);
    }
    
    return parts.join(' | ');
  }

  /**
   * Show loading state
   */
  showLoadingState() {
    // Override in subclasses for custom loading states
    console.log('Showing loading state...');
  }

  /**
   * Setup UI elements
   * Phase 10.1: Trade Hub UI Integration
   */
  setupUI() {
    // Check if we're on Trade Hub page
    if (document.getElementById('trade-hub-forecast-container') || 
        window.location.pathname.includes('trade-hub')) {
      this.setupTradeHubIntegration();
    }
  }

  /**
   * Setup Trade Hub specific integration
   * Phase 10.1: Trade Hub UI Integration
   */
  setupTradeHubIntegration() {
    console.log('🔧 Setting up Trade Hub forecast integration...');
    
    // Create forecast display container if it doesn't exist
    this.createForecastContainer();
    
    // Setup Trade Hub specific UI updates
    this.setupTradeHubUIUpdates();
    
    // Subscribe to current symbol if available
    const currentSymbol = this.getCurrentTradeHubSymbol();
    if (currentSymbol) {
      this.currentSymbol = currentSymbol;
      this.subscribeSymbol(currentSymbol);
    }
  }

  /**
   * Create forecast display container in Trade Hub
   * Phase 10.1: Trade Hub UI Integration
   * Phase 10.2: Updated to use existing static HTML if available
   */
  createForecastContainer() {
    // Check if container already exists (from static HTML in Phase 10.2)
    let container = document.getElementById('trade-hub-forecast-container');
    
    if (!container) {
      // Container doesn't exist, create it dynamically (fallback for older pages)
      const connectionCard = document.querySelector('.card.shadow');
      const parent = connectionCard ? connectionCard.parentElement : document.querySelector('.container-fluid');
      
      if (parent) {
        container = document.createElement('div');
        container.id = 'trade-hub-forecast-container';
        container.className = 'row mb-4';
        container.innerHTML = `
          <div class="col-12">
            <div class="card shadow">
              <div class="card-header py-3">
                <h6 class="m-0 font-weight-bold text-primary">
                  <i class="fas fa-chart-line mr-2"></i>Market Regime Forecast
                </h6>
              </div>
              <div class="card-body">
                <div class="row" id="forecast-timeframes-container">
                  <!-- Forecast cards will be inserted here -->
                </div>
              </div>
            </div>
          </div>
        `;
        
        // Insert after connection status card or at beginning
        if (connectionCard && connectionCard.parentElement) {
          connectionCard.parentElement.insertBefore(container, connectionCard.nextSibling);
        } else {
          parent.insertBefore(container, parent.firstChild);
        }
      }
    }
    
    return container;
  }

  /**
   * Setup Trade Hub specific UI updates
   * Phase 10.1: Trade Hub UI Integration
   */
  setupTradeHubUIUpdates() {
    // Check if forecast cards already exist (from static HTML in Phase 10.2)
    const container = document.getElementById('forecast-timeframes-container');
    
    if (!container) return;
    
    // If cards already exist (from static HTML), just verify they're set up correctly
    const existingCards = container.querySelectorAll('[id^="forecast-regime-"]');
    
    if (existingCards.length === 0) {
      // Cards don't exist, create them dynamically
      const keyTimeframes = ['5min', '1hour', 'daily'];
      
      keyTimeframes.forEach(timeframe => {
        const card = document.createElement('div');
        card.className = 'col-md-4 mb-3';
        card.id = `forecast-card-${timeframe}`;
        card.innerHTML = `
          <div class="card border-left-primary shadow h-100">
            <div class="card-body">
              <div class="row no-gutters align-items-center">
                <div class="col mr-2">
                  <div class="text-xs font-weight-bold text-primary text-uppercase mb-1">
                    ${timeframe.toUpperCase()}
                  </div>
                  <div class="h6 mb-0 font-weight-bold text-gray-800" id="forecast-regime-${timeframe}">
                    <span class="badge badge-secondary">Loading...</span>
                  </div>
                  <div class="small text-muted mt-1" id="forecast-updated-${timeframe}">-</div>
                </div>
                <div class="col-auto">
                  <i class="fas fa-chart-line fa-2x text-gray-300"></i>
                </div>
              </div>
              <div class="mt-2 small" id="forecast-details-${timeframe}" style="display: none;">
                <div>ADX: <span id="forecast-adx-${timeframe}">-</span></div>
                <div>Confidence: <span id="forecast-confidence-${timeframe}">-</span>%</div>
              </div>
            </div>
          </div>
        `;
        
        container.appendChild(card);
      });
    } else {
      // Cards exist, ensure they have the correct IDs for card elements
      const keyTimeframes = ['5min', '1hour', 'daily'];
      keyTimeframes.forEach(timeframe => {
        const regimeElement = document.getElementById(`forecast-regime-${timeframe}`);
        if (regimeElement) {
          // Find parent card and ensure it has the correct ID
          const cardElement = regimeElement.closest('.card').parentElement;
          if (cardElement && !cardElement.id) {
            cardElement.id = `forecast-card-${timeframe}`;
          }
        }
      });
    }
  }

  /**
   * Get current symbol from Trade Hub (if available)
   * Phase 10.1: Trade Hub UI Integration
   */
  getCurrentTradeHubSymbol() {
    // Try to detect current symbol from Trade Hub UI
    // Check positions table or other Trade Hub elements
    const positionSymbols = document.querySelectorAll('[data-symbol]');
    if (positionSymbols.length > 0) {
      return positionSymbols[0].dataset.symbol;
    }
    
    // Default to ES if no symbol detected
    return 'ES';
  }

  /**
   * Update Trade Hub forecast display
   * Phase 10.1: Trade Hub UI Integration
   */
  updateTradeHubForecastDisplay() {
    const keyTimeframes = ['5min', '1hour', 'daily'];
    const currentSymbol = this.currentSymbol || 'ES';
    
    keyTimeframes.forEach(timeframe => {
      const forecast = this.getForecast(currentSymbol, timeframe);
      
      if (forecast) {
        this.updateTradeHubForecastCard(forecast);
      } else {
        // Show loading state
        const regimeElement = document.getElementById(`forecast-regime-${timeframe}`);
        if (regimeElement) {
          regimeElement.innerHTML = '<span class="badge badge-secondary">Loading...</span>';
        }
      }
    });
  }

  /**
   * Update individual Trade Hub forecast card
   * Phase 10.1: Trade Hub UI Integration
   */
  updateTradeHubForecastCard(forecast) {
    const { timeframe, regime, adx, confidence, updatedAt } = forecast;
    
    // Update regime badge
    const regimeElement = document.getElementById(`forecast-regime-${timeframe}`);
    if (regimeElement) {
      regimeElement.innerHTML = `<span class="badge ${this.getRegimeColorClass(regime)}">${this.formatRegimeDisplay(regime)}</span>`;
    }

    // Update timestamp
    const updatedElement = document.getElementById(`forecast-updated-${timeframe}`);
    if (updatedElement && updatedAt) {
      const date = new Date(updatedAt);
      updatedElement.textContent = `Updated: ${date.toLocaleTimeString()}`;
    }

    // Update details
    const detailsContainer = document.getElementById(`forecast-details-${timeframe}`);
    if (detailsContainer) {
      if (typeof adx === 'number') {
        const adxElement = document.getElementById(`forecast-adx-${timeframe}`);
        if (adxElement) {
          adxElement.textContent = adx.toFixed(2);
        }
      }
      
      if (typeof confidence === 'number') {
        const confidenceElement = document.getElementById(`forecast-confidence-${timeframe}`);
        if (confidenceElement) {
          confidenceElement.textContent = confidence;
        }
      }
      
      detailsContainer.style.display = 'block';
    }

    // Update card border color based on regime
    // Try to find card element - could be direct ID or nested
    let cardElement = document.getElementById(`forecast-card-${timeframe}`);
    if (!cardElement) {
      // Try to find card by regime element's parent
      const regimeElement = document.getElementById(`forecast-regime-${timeframe}`);
      if (regimeElement) {
        cardElement = regimeElement.closest('.card');
      }
    }
    
    if (cardElement) {
      // Update card border color class
      cardElement.classList.remove('border-left-primary', 'border-left-success', 'border-left-danger', 
                                   'border-left-warning', 'border-left-info', 'border-left-secondary', 
                                   'border-left-dark');
      const borderColor = this.getRegimeBorderColor(regime);
      cardElement.classList.add(`border-left-${borderColor}`);
    }
  }

  /**
   * Show regime change alert in Trade Hub
   * Phase 10.1: Trade Hub UI Integration
   */
  showTradeHubRegimeChangeAlert(change) {
    const alertContainer = document.getElementById('alert-container');
    if (!alertContainer) return;

    // Check if alerts are enabled
    const alertSettings = JSON.parse(localStorage.getItem('forecast_alert_settings') || '{}');
    if (alertSettings[change.timeframe] === false) {
      return;
    }

    const alertDiv = document.createElement('div');
    alertDiv.className = 'col-12';
    alertDiv.innerHTML = `
      <div class="alert alert-info alert-dismissible fade show" role="alert">
        <strong><i class="fas fa-chart-line mr-2"></i>Regime Change:</strong> 
        ${change.symbol}/${change.timeframe} changed from 
        <span class="badge badge-secondary">${change.previousRegime || 'N/A'}</span> to 
        <span class="badge ${this.getRegimeColorClass(change.newRegime)}">${change.newRegime}</span>
        <button type="button" class="close" data-dismiss="alert" aria-label="Close">
          <span aria-hidden="true">&times;</span>
        </button>
      </div>
    `;
    
    alertContainer.appendChild(alertDiv);
    
    // Auto-dismiss after 10 seconds
    setTimeout(() => {
      if (alertDiv.parentElement) {
        alertDiv.remove();
      }
    }, 10000);
  }

  /**
   * Setup polling fallback (if WebSocket unavailable)
   */
  setupPolling() {
    // Clear any existing interval
    if (this.pollingInterval) {
      clearInterval(this.pollingInterval);
    }
    
    // Poll every 60 seconds as fallback
    this.pollingInterval = setInterval(() => {
      if (!this.socket || !this.socket.connected) {
        console.log('🔄 Polling for forecast updates (WebSocket unavailable)');
        this.loadInitialForecasts();
      }
    }, 60000); // 60 seconds
  }

  /**
   * Refresh forecasts manually
   */
  async refresh() {
    console.log('🔄 Manually refreshing forecasts...');
    await this.loadInitialForecasts();
  }

  /**
   * Cleanup and disconnect
   */
  destroy() {
    if (this.pollingInterval) {
      clearInterval(this.pollingInterval);
      this.pollingInterval = null;
    }
    
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }
    
    this.isInitialized = false;
    console.log('ForecastDashboard destroyed');
  }
}

// Export for global access
window.ForecastDashboard = ForecastDashboard;

/**
 * Forecast Dashboard Page Class
 * 
 * Phase 9.3: Comprehensive forecast display for Forecast Dashboard page.
 * Extends base ForecastDashboard functionality with symbol selector,
 * card updates for all timeframes, detailed metrics display, and expandable table.
 */
class ForecastDashboardPage extends ForecastDashboard {
  constructor() {
    super();
    this.currentSymbol = localStorage.getItem('forecast_last_symbol') || 'ES';
    this.allForecasts = new Map(); // Store all symbol/timeframe combinations
    this.regimeHistory = []; // Phase 9.5: Store regime history for chart
    this.historicalChart = null; // Phase 9.5: Chart.js instance
    this.maxHistoryLength = 100; // Phase 9.5: Max history points for chart
  }

  /**
   * Initialize forecast dashboard page
   */
  init() {
    super.init();
    this.setupSymbolSelector();
    this.setupDetailsToggle();
    this.setupQuickActions(); // Phase 9.5: Quick Actions
    this.loadAllSymbols();
    this.updateConnectionStatus();
    this.updateRegimeConsistency(); // Phase 9.5: Regime Consistency Meter
    this.initHistoricalChart(); // Phase 9.5: Historical Regime Chart
    this.updateMultiSymbolComparison(); // Phase 9.5: Multi-Symbol Comparison
    this.updateConfidenceHeatmap(); // Phase 9.5: Confidence Heatmap
    // Phase 9: Start health monitoring
    this.startHealthMonitoring();
  }

  /**
   * Setup symbol selector
   */
  setupSymbolSelector() {
    const selector = document.getElementById('symbolSelector');
    if (!selector) return;

    // Restore last selected symbol
    const lastSymbol = localStorage.getItem('forecast_last_symbol');
    if (lastSymbol) {
      selector.querySelectorAll('button').forEach(btn => {
        btn.classList.remove('active');
        if (btn.dataset.symbol === lastSymbol) {
          btn.classList.add('active');
        }
      });
      this.currentSymbol = lastSymbol;
    }

    selector.addEventListener('click', (e) => {
      if (e.target.dataset.symbol) {
        // Update active button
        selector.querySelectorAll('button').forEach(btn => {
          btn.classList.remove('active');
        });
        e.target.classList.add('active');

        // Update current symbol
        this.currentSymbol = e.target.dataset.symbol;
        
        // PRODUCTION-GRADE: Save to localStorage
        localStorage.setItem('forecast_last_symbol', this.currentSymbol);
        
        this.updateDisplayForSymbol(this.currentSymbol);
      }
    });
  }

  /**
   * Update display for selected symbol
   */
  updateDisplayForSymbol(symbol) {
    const timeframes = ['5min', '15min', '1hour', '4hour', 'daily', 'weekly', 'monthly', 'quarterly', 'yearly'];
    
    timeframes.forEach(timeframe => {
      const key = `${symbol}_${timeframe}`;
      const forecast = this.allForecasts.get(key);
      
      if (forecast) {
        this.updateForecastCard(forecast);
      } else {
        // Show loading state
        this.showLoadingState(timeframe);
      }
    });

    // Update details table
    this.updateDetailsTable(symbol);
    
    // Phase 9.5: Update regime consistency meter
    this.updateRegimeConsistency();
  }

  /**
   * Update forecast card
   */
  updateForecastCard(forecast) {
    const { symbol, timeframe, regime, adx, plusDI, minusDI, atrRatio, confidence, updatedAt, regimeChanged, previousRegime } = forecast;
    
    // Only update if it's the current symbol
    if (symbol !== this.currentSymbol) {
      return;
    }
    
    // Update regime badge
    const regimeElement = document.getElementById(`forecast-regime-${timeframe}`);
    if (regimeElement) {
      regimeElement.innerHTML = `<span class="badge ${this.getRegimeColorClass(regime)}">${regime}</span>`;
    }
    
    // Phase 9.5: Show trend indicator
    const trendElement = document.getElementById(`forecast-trend-${timeframe}`);
    if (trendElement) {
      const trendIndicator = this.getTrendIndicator(regime, previousRegime);
      trendElement.innerHTML = trendIndicator;
      trendElement.style.display = 'inline';
    }
    
    // Phase 9.5: Update "Last Changed" timestamp if regime changed
    if (regimeChanged && updatedAt) {
      const changedElement = document.getElementById(`forecast-changed-${timeframe}`);
      if (changedElement) {
        const date = new Date(updatedAt);
        changedElement.textContent = `Changed: ${date.toLocaleTimeString()}`;
        changedElement.style.display = 'inline';
      }
    }

    // Update updated timestamp
    const updatedElement = document.getElementById(`forecast-updated-${timeframe}`);
    if (updatedElement && updatedAt) {
      const date = new Date(updatedAt);
      updatedElement.textContent = `Updated: ${date.toLocaleTimeString()}`;
    }

    // Update details
    const detailsContainer = document.getElementById(`forecast-details-${timeframe}`);
    if (detailsContainer) {
      if (typeof adx === 'number') {
        const adxElement = document.getElementById(`forecast-adx-${timeframe}`);
        if (adxElement) {
          adxElement.textContent = adx.toFixed(2);
        }
      }
      
      if (typeof confidence === 'number') {
        const confidenceElement = document.getElementById(`forecast-confidence-${timeframe}`);
        if (confidenceElement) {
          confidenceElement.textContent = confidence;
        }
      }
      
      if (typeof atrRatio === 'number') {
        const atrElement = document.getElementById(`forecast-atr-${timeframe}`);
        if (atrElement) {
          atrElement.textContent = atrRatio.toFixed(2);
        }
      }
      
      // Update yearly specific fields
      if (timeframe === 'yearly') {
        if (typeof plusDI === 'number') {
          const plusDIElement = document.getElementById(`forecast-plusdi-yearly`);
          if (plusDIElement) {
            plusDIElement.textContent = plusDI.toFixed(2);
          }
        }
        
        if (typeof minusDI === 'number') {
          const minusDIElement = document.getElementById(`forecast-minusdi-yearly`);
          if (minusDIElement) {
            minusDIElement.textContent = minusDI.toFixed(2);
          }
        }
      }
      
      detailsContainer.style.display = 'block';
    }

    // TIER-2 FIX #8: Update Regime Strength gauge (0-100) for 5min timeframe
    if (timeframe === '5min' && typeof confidence === 'number') {
      this.updateRegimeStrengthGauge(timeframe, confidence);
    }

    // Update card border color based on regime
    const cardElement = document.getElementById(`forecast-card-${timeframe}`);
    if (cardElement) {
      cardElement.className = `card border-left-${this.getRegimeBorderColor(regime)} shadow h-100`;
    }
  }

  /**
   * Update Regime Strength gauge (TIER-2 FIX #8)
   * Visual confidence indicator (0-100) - pros love this
   * @param {string} timeframe - Timeframe
   * @param {number} strength - Strength value (0-100)
   */
  updateRegimeStrengthGauge(timeframe, strength) {
    const gaugeElement = document.getElementById(`regime-strength-gauge-${timeframe}`);
    if (!gaugeElement) return;

    // Update gauge value
    const gaugeValue = gaugeElement.querySelector('.gauge-value');
    if (gaugeValue) {
      gaugeValue.textContent = strength;
    }

    // Update gauge fill (0-100%)
    const gaugeFill = gaugeElement.querySelector('.gauge-fill');
    if (gaugeFill) {
      gaugeFill.style.width = `${strength}%`;
      
      // Color based on strength
      if (strength >= 70) {
        gaugeFill.className = 'gauge-fill progress-bar bg-success';
      } else if (strength >= 40) {
        gaugeFill.className = 'gauge-fill progress-bar bg-warning';
      } else {
        gaugeFill.className = 'gauge-fill progress-bar bg-danger';
      }
    }
  }

  /**
   * Show loading state for timeframe
   */
  showLoadingState(timeframe) {
    const regimeElement = document.getElementById(`forecast-regime-${timeframe}`);
    if (regimeElement) {
      regimeElement.innerHTML = '<span class="badge badge-secondary">Loading...</span>';
    }
    
    const updatedElement = document.getElementById(`forecast-updated-${timeframe}`);
    if (updatedElement) {
      updatedElement.textContent = '-';
    }
  }

  /**
   * Update details table
   */
  updateDetailsTable(symbol) {
    const tbody = document.getElementById('forecastTableBody');
    if (!tbody) return;

    tbody.innerHTML = '';
    const timeframes = ['5min', '15min', '1hour', '4hour', 'daily', 'weekly', 'monthly', 'quarterly', 'yearly'];

    timeframes.forEach(timeframe => {
      const key = `${symbol}_${timeframe}`;
      const forecast = this.allForecasts.get(key);
      
      const row = document.createElement('tr');
      if (forecast) {
        const date = new Date(forecast.updatedAt);
        row.innerHTML = `
          <td>${timeframe}</td>
          <td><span class="badge ${this.getRegimeColorClass(forecast.regime)}">${forecast.regime}</span></td>
          <td>${typeof forecast.adx === 'number' ? forecast.adx.toFixed(2) : '-'}</td>
          <td>${typeof forecast.plusDI === 'number' ? forecast.plusDI.toFixed(2) : '-'}</td>
          <td>${typeof forecast.minusDI === 'number' ? forecast.minusDI.toFixed(2) : '-'}</td>
          <td>${typeof forecast.atrRatio === 'number' ? forecast.atrRatio.toFixed(2) : '-'}</td>
          <td>${typeof forecast.confidence === 'number' ? forecast.confidence + '%' : '-'}</td>
          <td>${date.toLocaleString()}</td>
        `;
      } else {
        row.innerHTML = `
          <td>${timeframe}</td>
          <td colspan="7" class="text-muted">No data available</td>
        `;
      }
      tbody.appendChild(row);
    });
  }

  /**
   * Setup details toggle
   */
  setupDetailsToggle() {
    const toggleBtn = document.getElementById('toggleDetailsBtn');
    const detailsTable = document.getElementById('forecastDetailsTable');
    
    if (toggleBtn && detailsTable) {
      toggleBtn.addEventListener('click', () => {
        const isVisible = detailsTable.style.display !== 'none';
        detailsTable.style.display = isVisible ? 'none' : 'block';
        toggleBtn.innerHTML = isVisible 
          ? '<i class="fas fa-chevron-down"></i> Show Details'
          : '<i class="fas fa-chevron-up"></i> Hide Details';
      });
    }
  }

  /**
   * Load forecasts for all symbols
   */
  async loadAllSymbols() {
    const symbols = ['ES', 'NQ', 'RTY', 'CL', 'GC'];
    
    for (const symbol of symbols) {
      try {
        const token = localStorage.getItem('jwt_token') || sessionStorage.getItem('jwt_token');
        const headers = {
          'Content-Type': 'application/json'
        };
        
        if (token) {
          headers['Authorization'] = `Bearer ${token}`;
        }

        const response = await fetch(`/api/forecast/${symbol}`, {
          method: 'GET',
          headers: headers
        });
        
        if (!response.ok) {
          throw new Error(`HTTP error! status: ${response.status}`);
        }
        
        const data = await response.json();
        
        if (data.forecasts && Array.isArray(data.forecasts)) {
          data.forecasts.forEach(forecast => {
            const key = `${forecast.symbol}_${forecast.timeframe}`;
            this.allForecasts.set(key, forecast);
          });
        }
      } catch (error) {
        console.error(`Error loading forecasts for ${symbol}:`, error);
      }
    }

    // Update display for current symbol
    this.updateDisplayForSymbol(this.currentSymbol);
    
    // Phase 9.5: Update comparison and heatmap
    this.updateMultiSymbolComparison();
    this.updateConfidenceHeatmap();
    
    // Update last updated timestamp
    this.updateLastUpdated();
  }

  /**
   * Update last updated timestamp
   */
  updateLastUpdated() {
    const lastUpdatedElement = document.getElementById('forecast-last-updated');
    if (lastUpdatedElement) {
      lastUpdatedElement.textContent = `Last updated: ${new Date().toLocaleTimeString()}`;
    }
  }

  /**
   * Update connection status badge
   */
  updateConnectionStatus() {
    const statusElement = document.getElementById('forecast-connection-status');
    if (!statusElement) return;

    if (this.socket && this.socket.connected) {
      statusElement.className = 'badge badge-success ml-2';
      statusElement.textContent = 'Connected';
      statusElement.title = 'WebSocket connected';
    } else {
      statusElement.className = 'badge badge-warning ml-2';
      statusElement.textContent = 'Polling';
      statusElement.title = 'Using polling fallback';
    }
  }

  /**
   * Override handleForecastUpdate to store all forecasts
   */
  handleForecastUpdate(forecast) {
    super.handleForecastUpdate(forecast);
    
    // Store in allForecasts map
    const key = `${forecast.symbol}_${forecast.timeframe}`;
    this.allForecasts.set(key, forecast);
    
    // Update display if it's the current symbol
    if (forecast.symbol === this.currentSymbol) {
      this.updateForecastCard(forecast);
      this.updateDetailsTable(forecast.symbol);
      this.updateRegimeConsistency(); // Phase 9.5: Update consistency meter
      this.updateHistoricalChart(); // Phase 9.5: Update historical chart
    }
    
    // Phase 9.5: Always update comparison and heatmap (all symbols)
    this.updateMultiSymbolComparison();
    this.updateConfidenceHeatmap();
    
    // Phase 9: Show regime change alerts (enhanced)
    if (forecast.regimeChanged) {
      this.showRegimeChangeAlert({
        symbol: forecast.symbol,
        timeframe: forecast.timeframe,
        previousRegime: forecast.previousRegime,
        newRegime: forecast.regime,
        confidence: forecast.confidence
      });
    }
    
    // Update connection status
    this.updateConnectionStatus();
    this.updateLastUpdated();
  }

  /**
   * Phase 9.5: Get trend indicator based on regime change
   * @param {string} regime - Current regime
   * @param {string} previousRegime - Previous regime
   * @returns {string} HTML for trend indicator
   */
  getTrendIndicator(regime, previousRegime) {
    if (!previousRegime || regime === previousRegime) {
      return '<span class="text-muted" title="Stable"><i class="fas fa-arrow-right"></i></span>';
    }
    
    const bullishRegimes = ['STRONG_BULL', 'BULL_TREND', 'WEAK_BULL'];
    const bearishRegimes = ['STRONG_BEAR', 'BEAR_TREND', 'WEAK_BEAR'];
    
    const wasBullish = bullishRegimes.includes(previousRegime);
    const isBullish = bullishRegimes.includes(regime);
    const wasBearish = bearishRegimes.includes(previousRegime);
    const isBearish = bearishRegimes.includes(regime);
    
    if (wasBearish && isBullish) {
      return '<span class="text-success" title="Trending Up"><i class="fas fa-arrow-up"></i></span>';
    } else if (wasBullish && isBearish) {
      return '<span class="text-danger" title="Trending Down"><i class="fas fa-arrow-down"></i></span>';
    } else if (isBullish && !wasBullish) {
      return '<span class="text-success" title="Trending Up"><i class="fas fa-arrow-up"></i></span>';
    } else if (isBearish && !wasBearish) {
      return '<span class="text-danger" title="Trending Down"><i class="fas fa-arrow-down"></i></span>';
    }
    
    return '<span class="text-muted" title="Stable"><i class="fas fa-arrow-right"></i></span>';
  }

  /**
   * Phase 9.5: Update Regime Consistency Meter
   * Shows alignment across all timeframes
   */
  updateRegimeConsistency() {
    const timeframes = ['5min', '15min', '1hour', '4hour', 'daily', 'weekly', 'monthly', 'quarterly', 'yearly'];
    const bullishRegimes = ['STRONG_BULL', 'BULL_TREND', 'WEAK_BULL'];
    const bearishRegimes = ['STRONG_BEAR', 'BEAR_TREND', 'WEAK_BEAR'];
    
    let bullishCount = 0;
    let bearishCount = 0;
    let neutralCount = 0;
    let totalCount = 0;
    
    timeframes.forEach(timeframe => {
      const key = `${this.currentSymbol}_${timeframe}`;
      const forecast = this.allForecasts.get(key);
      
      if (forecast && forecast.regime) {
        totalCount++;
        if (bullishRegimes.includes(forecast.regime)) {
          bullishCount++;
        } else if (bearishRegimes.includes(forecast.regime)) {
          bearishCount++;
        } else {
          neutralCount++;
        }
      }
    });
    
    const consistencyBar = document.getElementById('regime-consistency-bar');
    const consistencyText = document.getElementById('regime-consistency-text');
    const consistencyBadge = document.getElementById('regime-consistency-badge');
    const consistencyDetails = document.getElementById('regime-consistency-details');
    
    if (!consistencyBar || totalCount === 0) {
      return;
    }
    
    // Calculate consistency percentage
    const maxAlignment = Math.max(bullishCount, bearishCount, neutralCount);
    const consistency = totalCount > 0 ? Math.round((maxAlignment / totalCount) * 100) : 0;
    
    // Determine color and status
    let barColor = 'bg-secondary';
    let badgeClass = 'badge-secondary';
    let statusText = 'Mixed Signals';
    let detailsText = '';
    
    if (consistency >= 70) {
      if (bullishCount === maxAlignment) {
        barColor = 'bg-success';
        badgeClass = 'badge-success';
        statusText = 'Bullish Alignment';
        detailsText = `${bullishCount}/${totalCount} timeframes bullish`;
      } else if (bearishCount === maxAlignment) {
        barColor = 'bg-danger';
        badgeClass = 'badge-danger';
        statusText = 'Bearish Alignment';
        detailsText = `${bearishCount}/${totalCount} timeframes bearish`;
      } else {
        barColor = 'bg-info';
        badgeClass = 'badge-info';
        statusText = 'Neutral Alignment';
        detailsText = `${neutralCount}/${totalCount} timeframes neutral`;
      }
    } else if (consistency >= 50) {
      barColor = 'bg-warning';
      badgeClass = 'badge-warning';
      statusText = 'Mixed Signals';
      detailsText = `${bullishCount} bullish, ${bearishCount} bearish, ${neutralCount} neutral`;
    } else {
      barColor = 'bg-danger';
      badgeClass = 'badge-danger';
      statusText = 'Conflicting Signals';
      detailsText = `${bullishCount} bullish, ${bearishCount} bearish, ${neutralCount} neutral`;
    }
    
    // Update UI
    consistencyBar.style.width = `${consistency}%`;
    consistencyBar.className = `progress-bar ${barColor}`;
    consistencyBar.setAttribute('aria-valuenow', consistency);
    consistencyText.textContent = `${consistency}% ${statusText}`;
    
    if (consistencyBadge) {
      consistencyBadge.className = `badge ${badgeClass} ml-2`;
      consistencyBadge.textContent = statusText;
    }
    
    if (consistencyDetails) {
      consistencyDetails.textContent = detailsText || `Checking alignment across all timeframes...`;
    }
  }

  /**
   * Phase 9.5: Setup Quick Actions
   */
  setupQuickActions() {
    // Export Forecast Data
    const exportBtn = document.getElementById('exportForecastBtn');
    if (exportBtn) {
      exportBtn.addEventListener('click', (e) => {
        e.preventDefault();
        this.exportForecastData();
      });
    }
    
    // Set Alert
    const alertBtn = document.getElementById('setAlertBtn');
    if (alertBtn) {
      alertBtn.addEventListener('click', (e) => {
        e.preventDefault();
        this.showSetAlertDialog();
      });
    }
    
    // Share Forecast
    const shareBtn = document.getElementById('shareForecastBtn');
    if (shareBtn) {
      shareBtn.addEventListener('click', (e) => {
        e.preventDefault();
        this.shareForecast();
      });
    }
  }

  /**
   * Phase 9.5: Export Forecast Data (CSV)
   */
  exportForecastData() {
    const timeframes = ['5min', '15min', '1hour', '4hour', 'daily', 'weekly', 'monthly', 'quarterly', 'yearly'];
    const csvRows = [];
    
    // CSV Header
    csvRows.push('Symbol,Timeframe,Regime,ADX,+DI,-DI,ATR Ratio,Confidence,Updated At');
    
    // CSV Data
    timeframes.forEach(timeframe => {
      const key = `${this.currentSymbol}_${timeframe}`;
      const forecast = this.allForecasts.get(key);
      
      if (forecast) {
        const date = new Date(forecast.updatedAt);
        csvRows.push([
          forecast.symbol || this.currentSymbol,
          timeframe,
          forecast.regime || 'N/A',
          typeof forecast.adx === 'number' ? forecast.adx.toFixed(2) : 'N/A',
          typeof forecast.plusDI === 'number' ? forecast.plusDI.toFixed(2) : 'N/A',
          typeof forecast.minusDI === 'number' ? forecast.minusDI.toFixed(2) : 'N/A',
          typeof forecast.atrRatio === 'number' ? forecast.atrRatio.toFixed(2) : 'N/A',
          typeof forecast.confidence === 'number' ? forecast.confidence : 'N/A',
          date.toISOString()
        ].join(','));
      }
    });
    
    // Create and download CSV
    const csvContent = csvRows.join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `forecast-${this.currentSymbol}-${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
    
    // Show success message
    this.showAlert('success', `Forecast data exported for ${this.currentSymbol}`);
  }

  /**
   * Phase 9.5: Show Set Alert Dialog
   */
  showSetAlertDialog() {
    const alertSettings = JSON.parse(localStorage.getItem('forecast_alert_settings') || '{}');
    
    // Simple prompt for now (can be enhanced with modal)
    const timeframe = prompt('Enter timeframe to monitor (5min, 15min, 1hour, 4hour, daily, weekly, monthly, quarterly, yearly):');
    if (!timeframe) return;
    
    const regime = prompt('Enter regime to alert on (or leave empty for any change):');
    
    alertSettings[timeframe] = {
      enabled: true,
      regime: regime || null,
      timestamp: Date.now()
    };
    
    localStorage.setItem('forecast_alert_settings', JSON.stringify(alertSettings));
    this.showAlert('success', `Alert set for ${timeframe}${regime ? ` (${regime})` : ' (any change)'}`);
  }

  /**
   * Phase 9.5: Share Forecast
   */
  shareForecast() {
    const url = `${window.location.origin}/forecast?symbol=${this.currentSymbol}`;
    
    if (navigator.share) {
      navigator.share({
        title: `Forecast Dashboard - ${this.currentSymbol}`,
        text: `Check out the forecast for ${this.currentSymbol}`,
        url: url
      }).catch(err => {
        console.log('Error sharing:', err);
        this.copyToClipboard(url);
      });
    } else {
      this.copyToClipboard(url);
    }
  }

  /**
   * Phase 9.5: Copy to Clipboard
   */
  copyToClipboard(text) {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(() => {
        this.showAlert('success', 'Forecast link copied to clipboard!');
      }).catch(err => {
        console.error('Failed to copy:', err);
        this.showAlert('warning', 'Failed to copy link');
      });
    } else {
      // Fallback for older browsers
      const textarea = document.createElement('textarea');
      textarea.value = text;
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
        this.showAlert('success', 'Forecast link copied to clipboard!');
      } catch (err) {
        this.showAlert('warning', 'Failed to copy link');
      }
      document.body.removeChild(textarea);
    }
  }

  /**
   * Phase 9.5: Show Alert
   */
  showAlert(type, message) {
    const alertContainer = document.getElementById('alert-container');
    if (!alertContainer) return;
    
    const alertDiv = document.createElement('div');
    alertDiv.className = 'col-12';
    alertDiv.innerHTML = `
      <div class="alert alert-${type} alert-dismissible fade show" role="alert">
        ${message}
        <button type="button" class="close" data-dismiss="alert" aria-label="Close">
          <span aria-hidden="true">&times;</span>
        </button>
      </div>
    `;
    
    alertContainer.appendChild(alertDiv);
    
    // Auto-dismiss after 5 seconds
    setTimeout(() => {
      if (alertDiv.parentElement) {
        alertDiv.remove();
      }
    }, 5000);
  }

  /**
   * Phase 9: Show Regime Change Alert (Enhanced)
   */
  showRegimeChangeAlert(change) {
    // Handle both old format (forecast object) and new format (change object)
    if (change.regimeChanged !== undefined && !change.symbol) {
      // Old format - convert to new format
      change = {
        symbol: change.symbol || this.currentSymbol,
        timeframe: change.timeframe,
        previousRegime: change.previousRegime,
        newRegime: change.regime,
        confidence: change.confidence
      };
    }
    
    // Check alert settings
    const alertSettings = JSON.parse(localStorage.getItem('forecast_alert_settings') || '{}');
    const timeframeSettings = alertSettings[change.timeframe];
    
    // Default to enabled if not configured
    const alertEnabled = timeframeSettings === undefined || timeframeSettings.enabled !== false;
    
    if (!alertEnabled) {
      return; // User disabled alerts for this timeframe
    }
    
    if (timeframeSettings && timeframeSettings.regime && change.newRegime !== timeframeSettings.regime) {
      return; // Alert is set for specific regime, but current regime doesn't match
    }
    
    // Determine alert type based on regime change severity
    let alertType = 'info';
    if (change.newRegime === 'CRASH_MODE') {
      alertType = 'danger';
    } else if (change.newRegime === 'HIGH_VOL' || change.newRegime === 'CHOPPY') {
      alertType = 'warning';
    }
    
    const alertContainer = document.getElementById('alert-container');
    if (!alertContainer) return;
    
    const alertDiv = document.createElement('div');
    alertDiv.className = 'col-12';
    alertDiv.innerHTML = `
      <div class="alert alert-${alertType} alert-dismissible fade show" role="alert">
        <strong>📊 Regime Change:</strong> ${change.symbol}/${change.timeframe} changed from 
        <span class="badge badge-secondary">${change.previousRegime}</span> to 
        <span class="badge ${this.getRegimeColorClass(change.newRegime)}">${change.newRegime}</span>
        ${change.confidence ? ` (Confidence: ${change.confidence}%)` : ''}
        <button type="button" class="close" data-dismiss="alert" aria-label="Close">
          <span aria-hidden="true">&times;</span>
        </button>
      </div>
    `;
    
    alertContainer.appendChild(alertDiv);
    
    // Auto-dismiss after 10 seconds (or 30 seconds for critical changes)
    const dismissTime = alertType === 'danger' ? 30000 : 10000;
    setTimeout(() => {
      if (alertDiv.parentElement) {
        alertDiv.remove();
      }
    }, dismissTime);
  }

  /**
   * Phase 9: Forecast Health Monitor
   * Check health status and display warnings
   */
  async checkHealthStatus() {
    try {
      const response = await fetch('/api/forecast/health');
      const data = await response.json();
      
      if (!data.success) {
        console.error('Failed to fetch health status:', data.error);
        return;
      }
      
      const health = data;
      
      // Update health indicator in UI
      this.updateHealthIndicator(health);
      
      // Show warnings for stale forecasts
      if (health.staleCount > 0) {
        this.showHealthWarning(health);
      }
      
      // Store health status for display
      this.healthStatus = health;
      
      return health;
    } catch (error) {
      console.error('Error checking health status:', error);
      return null;
    }
  }

  /**
   * Phase 9: Update Health Indicator
   */
  updateHealthIndicator(health) {
    const statusElement = document.getElementById('forecast-connection-status');
    if (!statusElement) return;
    
    if (health.healthy) {
      statusElement.textContent = 'Healthy';
      statusElement.className = 'badge badge-success ml-2';
      statusElement.title = `All forecasts healthy (${health.totalForecasts} forecasts)`;
    } else {
      const issues = [];
      if (health.staleCount > 0) issues.push(`${health.staleCount} stale`);
      if (health.missingCount > 0) issues.push(`${health.missingCount} missing`);
      
      statusElement.textContent = `Issues: ${issues.join(', ')}`;
      statusElement.className = 'badge badge-warning ml-2';
      statusElement.title = `Forecast health issues detected. Stale: ${health.staleCount}, Missing: ${health.missingCount}`;
    }
    
    // Phase 9: Update health status card
    this.updateHealthStatusCard(health);
  }

  /**
   * Phase 9: Update Health Status Card
   */
  updateHealthStatusCard(health) {
    // Update badge
    const badge = document.getElementById('forecast-health-badge');
    if (badge) {
      if (health.healthy) {
        badge.textContent = 'Healthy';
        badge.className = 'badge badge-success';
      } else {
        badge.textContent = 'Issues Detected';
        badge.className = 'badge badge-warning';
      }
    }
    
    // Update counts
    const totalEl = document.getElementById('health-total-forecasts');
    if (totalEl) totalEl.textContent = health.totalForecasts || 0;
    
    const healthyEl = document.getElementById('health-healthy-count');
    if (healthyEl) {
      const healthyCount = health.totalForecasts - health.staleCount - health.missingCount;
      healthyEl.textContent = healthyCount || 0;
    }
    
    const staleEl = document.getElementById('health-stale-count');
    if (staleEl) staleEl.textContent = health.staleCount || 0;
    
    const missingEl = document.getElementById('health-missing-count');
    if (missingEl) missingEl.textContent = health.missingCount || 0;
    
    // Update coverage bar
    const coverageBar = document.getElementById('health-coverage-bar');
    const coverageText = document.getElementById('health-coverage-text');
    if (coverageBar && coverageText) {
      const coverage = health.coverage || 0;
      coverageBar.style.width = `${coverage}%`;
      coverageBar.setAttribute('aria-valuenow', coverage);
      coverageText.textContent = `${coverage.toFixed(1)}%`;
      
      // Color based on coverage
      if (coverage >= 90) {
        coverageBar.className = 'progress-bar bg-success';
      } else if (coverage >= 70) {
        coverageBar.className = 'progress-bar bg-warning';
      } else {
        coverageBar.className = 'progress-bar bg-danger';
      }
    }
    
    // Update details
    const detailsEl = document.getElementById('health-details');
    const detailsTextEl = document.getElementById('health-details-text');
    if (detailsEl && detailsTextEl) {
      if (health.staleForecasts && health.staleForecasts.length > 0) {
        const staleList = health.staleForecasts.map(f => 
          `${f.symbol}/${f.timeframe} (${f.age} min)`
        ).join(', ');
        const moreCount = health.staleCount > health.staleForecasts.length 
          ? ` and ${health.staleCount - health.staleForecasts.length} more` 
          : '';
        detailsTextEl.textContent = `Stale forecasts: ${staleList}${moreCount}`;
        detailsEl.style.display = 'block';
      } else if (health.missingForecasts && health.missingForecasts.length > 0) {
        const missingList = health.missingForecasts.map(f => 
          `${f.symbol}/${f.timeframe}`
        ).join(', ');
        const moreCount = health.missingCount > health.missingForecasts.length 
          ? ` and ${health.missingCount - health.missingForecasts.length} more` 
          : '';
        detailsTextEl.textContent = `Missing forecasts: ${missingList}${moreCount}`;
        detailsEl.style.display = 'block';
      } else {
        detailsEl.style.display = 'none';
      }
    }
  }

  /**
   * Phase 9: Show Health Warning
   */
  showHealthWarning(health) {
    const alertContainer = document.getElementById('alert-container');
    if (!alertContainer) return;
    
    // Check if warning already shown
    if (document.getElementById('health-warning-alert')) return;
    
    const staleList = health.staleForecasts.slice(0, 5).map(f => 
      `${f.symbol}/${f.timeframe} (${f.age} min old)`
    ).join(', ');
    
    const moreCount = health.staleCount > 5 ? ` and ${health.staleCount - 5} more` : '';
    
    const alertDiv = document.createElement('div');
    alertDiv.id = 'health-warning-alert';
    alertDiv.className = 'col-12';
    alertDiv.innerHTML = `
      <div class="alert alert-warning alert-dismissible fade show" role="alert">
        <strong>⚠️ Forecast Health Warning:</strong> ${health.staleCount} forecast(s) are stale (>10 min old).
        ${staleList}${moreCount}
        <button type="button" class="close" data-dismiss="alert" aria-label="Close">
          <span aria-hidden="true">&times;</span>
        </button>
      </div>
    `;
    
    alertContainer.insertBefore(alertDiv, alertContainer.firstChild);
    
    // Auto-dismiss after 30 seconds
    setTimeout(() => {
      if (alertDiv.parentElement) {
        alertDiv.remove();
      }
    }, 30000);
  }

  /**
   * Phase 9: Start Health Monitoring
   */
  startHealthMonitoring() {
    // Check health immediately
    this.checkHealthStatus();
    
    // Check health every 60 seconds
    this.healthCheckInterval = setInterval(() => {
      this.checkHealthStatus();
    }, 60000);
  }

  /**
   * Phase 9: Stop Health Monitoring
   */
  stopHealthMonitoring() {
    if (this.healthCheckInterval) {
      clearInterval(this.healthCheckInterval);
      this.healthCheckInterval = null;
    }
  }

  /**
   * Override connectWebSocket to update connection status
   */
  connectWebSocket() {
    super.connectWebSocket();
    
    // Update connection status after socket setup
    setTimeout(() => {
      this.updateConnectionStatus();
    }, 100);
    
    // Also update on connect/disconnect events
    if (this.socket) {
      this.socket.on('connect', () => {
        this.updateConnectionStatus();
      });
      
      this.socket.on('disconnect', () => {
        this.updateConnectionStatus();
      });
    }
  }

  /**
   * Phase 9.5: Initialize Historical Regime Chart
   */
  initHistoricalChart() {
    const canvas = document.getElementById('historicalRegimeChart');
    if (!canvas || typeof Chart === 'undefined') {
      console.warn('Chart.js not available or canvas not found');
      return;
    }

    const ctx = canvas.getContext('2d');
    
    // Regime value mapping for chart
    const regimeValues = {
      'STRONG_BULL': 5,
      'BULL_TREND': 4,
      'WEAK_BULL': 3,
      'RANGING': 2,
      'CHOPPY': 2,
      'WEAK_BEAR': 1,
      'BEAR_TREND': 0,
      'STRONG_BEAR': -1,
      'HIGH_VOL': -2,
      'CRASH_MODE': -3,
      'LOW_VOL': 2,
      'INSUFFICIENT_DATA': null
    };

    this.historicalChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: [],
        datasets: [{
          label: 'Regime Value',
          data: [],
          borderColor: 'rgb(75, 192, 192)',
          backgroundColor: 'rgba(75, 192, 192, 0.2)',
          tension: 0.1,
          fill: true
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            display: false
          },
          tooltip: {
            callbacks: {
              label: (context) => {
                const value = context.parsed.y;
                const regime = Object.keys(regimeValues).find(k => regimeValues[k] === value);
                return regime || `Value: ${value}`;
              }
            }
          }
        },
        scales: {
          y: {
            beginAtZero: false,
            ticks: {
              callback: (value) => {
                const regime = Object.keys(regimeValues).find(k => regimeValues[k] === value);
                return regime ? regime.replace('_', ' ') : value;
              }
            }
          },
          x: {
            ticks: {
              maxTicksLimit: 12
            }
          }
        }
      }
    });
  }

  /**
   * Phase 9.5: Update Historical Regime Chart
   */
  updateHistoricalChart() {
    if (!this.historicalChart) return;

    const timeframe = '5min'; // Use 5min for historical chart
    const key = `${this.currentSymbol}_${timeframe}`;
    const forecast = this.allForecasts.get(key);
    
    if (!forecast || !forecast.updatedAt) return;

    const regimeValues = {
      'STRONG_BULL': 5,
      'BULL_TREND': 4,
      'WEAK_BULL': 3,
      'RANGING': 2,
      'CHOPPY': 2,
      'WEAK_BEAR': 1,
      'BEAR_TREND': 0,
      'STRONG_BEAR': -1,
      'HIGH_VOL': -2,
      'CRASH_MODE': -3,
      'LOW_VOL': 2
    };

    const value = regimeValues[forecast.regime];
    if (value === undefined || value === null) return;

    const now = new Date();
    const timestamp = new Date(forecast.updatedAt);
    
    // Add to history
    this.regimeHistory.push({
      timestamp: timestamp,
      value: value,
      regime: forecast.regime
    });

    // Keep only last 24 hours
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    this.regimeHistory = this.regimeHistory.filter(h => h.timestamp >= oneDayAgo);

    // Limit to maxHistoryLength
    if (this.regimeHistory.length > this.maxHistoryLength) {
      this.regimeHistory = this.regimeHistory.slice(-this.maxHistoryLength);
    }

    // Update chart
    const labels = this.regimeHistory.map(h => {
      const date = new Date(h.timestamp);
      return date.toLocaleTimeString();
    });
    const data = this.regimeHistory.map(h => h.value);

    this.historicalChart.data.labels = labels;
    this.historicalChart.data.datasets[0].data = data;
    this.historicalChart.update('none'); // No animation for real-time updates
  }

  /**
   * Phase 9.5: Update Multi-Symbol Comparison
   */
  updateMultiSymbolComparison() {
    const tbody = document.getElementById('symbolComparisonBody');
    if (!tbody) return;

    const symbols = ['ES', 'NQ', 'RTY'];
    const timeframes = ['5min', '15min', '1hour', '4hour', 'daily', 'weekly', 'monthly'];
    const primarySymbol = 'ES';

    tbody.innerHTML = '';

    symbols.forEach(symbol => {
      const row = document.createElement('tr');
      const cells = [document.createElement('td')];
      cells[0].textContent = symbol;
      cells[0].className = symbol === primarySymbol ? 'font-weight-bold' : '';

      let alignmentCount = 0;
      let totalCount = 0;

      timeframes.forEach(timeframe => {
        const cell = document.createElement('td');
        const key = `${symbol}_${timeframe}`;
        const forecast = this.allForecasts.get(key);
        const primaryKey = `${primarySymbol}_${timeframe}`;
        const primaryForecast = this.allForecasts.get(primaryKey);

        if (forecast && forecast.regime) {
          const badge = document.createElement('span');
          badge.className = `badge ${this.getRegimeColorClass(forecast.regime)}`;
          badge.textContent = this.formatRegimeDisplay(forecast.regime);
          cell.appendChild(badge);

          // Highlight divergence
          if (primaryForecast && primaryForecast.regime !== forecast.regime) {
            cell.className = 'bg-warning';
            cell.title = `Diverges from ${primarySymbol} (${primaryForecast.regime})`;
          }

          totalCount++;
          if (primaryForecast && primaryForecast.regime === forecast.regime) {
            alignmentCount++;
          }
        } else {
          cell.textContent = '-';
          cell.className = 'text-muted';
        }

        cells.push(cell);
      });

      // Alignment percentage
      const alignmentCell = document.createElement('td');
      if (totalCount > 0) {
        const alignmentPercent = Math.round((alignmentCount / totalCount) * 100);
        alignmentCell.textContent = `${alignmentPercent}%`;
        alignmentCell.className = alignmentPercent >= 70 ? 'text-success font-weight-bold' : 
                                  alignmentPercent >= 50 ? 'text-warning' : 'text-danger';
      } else {
        alignmentCell.textContent = '-';
        alignmentCell.className = 'text-muted';
      }
      cells.push(alignmentCell);

      cells.forEach(cell => row.appendChild(cell));
      tbody.appendChild(row);
    });
  }

  /**
   * Phase 9.5: Update Confidence Heatmap
   */
  updateConfidenceHeatmap() {
    const tbody = document.getElementById('confidenceHeatmapBody');
    if (!tbody) return;

    const symbols = ['ES', 'NQ', 'RTY', 'CL', 'GC'];
    const timeframes = ['5min', '15min', '1hour', '4hour', 'daily', 'weekly', 'monthly', 'quarterly', 'yearly'];

    tbody.innerHTML = '';

    symbols.forEach(symbol => {
      const row = document.createElement('tr');
      const symbolCell = document.createElement('td');
      symbolCell.textContent = symbol;
      symbolCell.className = 'font-weight-bold';
      row.appendChild(symbolCell);

      timeframes.forEach(timeframe => {
        const cell = document.createElement('td');
        const key = `${symbol}_${timeframe}`;
        const forecast = this.allForecasts.get(key);

        if (forecast && typeof forecast.confidence === 'number') {
          const confidence = forecast.confidence;
          cell.textContent = confidence;
          
          // Color coding
          if (confidence >= 70) {
            cell.className = 'bg-success text-white font-weight-bold';
          } else if (confidence >= 40) {
            cell.className = 'bg-warning text-dark';
          } else {
            cell.className = 'bg-danger text-white';
          }

          cell.title = `${symbol}/${timeframe}: ${confidence}% confidence`;
        } else {
          cell.textContent = '-';
          cell.className = 'bg-light text-muted';
        }

        row.appendChild(cell);
      });

      tbody.appendChild(row);
    });
  }
}

// Export for global access
window.ForecastDashboardPage = ForecastDashboardPage;

// Auto-initialize if forecast dashboard page elements exist
document.addEventListener('DOMContentLoaded', () => {
  // Check if we're on the forecast dashboard page
  const isForecastDashboardPage = 
    document.getElementById('symbolSelector') ||
    document.querySelector('[id^="forecast-card-"]') ||
    window.location.pathname.includes('/forecast');
  
  if (isForecastDashboardPage) {
    // Use ForecastDashboardPage for dashboard page
    if (!window.forecastDashboardPage) {
      window.forecastDashboardPage = new ForecastDashboardPage();
      window.forecastDashboardPage.init();
    }
  } else {
    // Use base ForecastDashboard for other pages (Trade Hub, etc.)
    const hasForecastElements = 
      document.querySelector('[id^="forecast-"]') ||
      document.getElementById('forecastDashboard') ||
      window.location.pathname.includes('trade-hub');
    
    if (hasForecastElements && !window.forecastDashboard) {
      window.forecastDashboard = new ForecastDashboard();
      window.forecastDashboard.init();
    }
  }
});

