/**
 * Top-Bar Forecast Display
 * 
 * Displays Year, Quarter, and Month forecasts in the top navigation bar.
 * Shows ES (primary symbol) forecasts for these timeframes.
 * 
 * Phase 8.1: Top-Bar Forecast JavaScript
 */

class TopBarForecast {
  constructor() {
    this.socket = null;
    this.forecasts = {
      yearly: null,
      quarterly: null,
      monthly: null
    };
    this.primarySymbol = 'ES'; // Primary symbol to display
    this.pollingInterval = null;
    this.isInitialized = false;
  }

  /**
   * Initialize top-bar forecast display
   */
  init() {
    if (this.isInitialized) {
      console.log('TopBarForecast already initialized');
      return;
    }

    this.isInitialized = true;
    console.log('🔧 Initializing Top-Bar Forecast Display...');
    
    // Check if socket.io is available
    if (typeof io === 'undefined') {
      console.warn('Socket.IO not loaded, using polling fallback only');
      this.loadInitialForecasts();
      this.setupPolling();
      return;
    }

    this.connectWebSocket();
    this.loadInitialForecasts();
    this.setupPolling(); // Fallback polling if WebSocket fails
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

      // Connect to forecast namespace
      this.socket = io('/forecast', {
        auth: { token },
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionDelay: 1000,
        reconnectionAttempts: 5
      });

      this.socket.on('connect', () => {
        console.log('✅ Top-bar Forecast WebSocket connected');
        // Subscribe to ES symbol
        this.socket.emit('subscribe-symbol', { symbol: this.primarySymbol });
      });

      this.socket.on('disconnect', (reason) => {
        console.log('⚠️ Top-bar Forecast WebSocket disconnected:', reason);
      });

      this.socket.on('connect_error', (error) => {
        console.error('❌ Top-bar Forecast WebSocket connection error:', error.message);
      });

      this.socket.on('forecast-update', (forecast) => {
        if (forecast.symbol === this.primarySymbol) {
          this.handleForecastUpdate(forecast);
        }
      });

      this.socket.on('error', (error) => {
        console.error('❌ Top-bar Forecast WebSocket error:', error);
      });
    } catch (error) {
      console.error('Error connecting to Forecast WebSocket:', error);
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

      const response = await fetch(`/api/forecast/${this.primarySymbol}`, {
        method: 'GET',
        headers: headers
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();
      
      if (data.forecasts && Array.isArray(data.forecasts)) {
        data.forecasts.forEach(forecast => {
          if (forecast && ['yearly', 'quarterly', 'monthly'].includes(forecast.timeframe)) {
            this.handleForecastUpdate(forecast);
          }
        });
        this.updateUI();
      } else if (data.forecast) {
        // Handle single forecast object
        const forecast = data.forecast;
        if (['yearly', 'quarterly', 'monthly'].includes(forecast.timeframe)) {
          this.handleForecastUpdate(forecast);
          this.updateUI();
        }
      }
    } catch (error) {
      console.error('Error loading initial forecasts:', error);
      // Show placeholder/loading state
      this.showLoadingState();
    }
  }

  /**
   * Handle forecast update
   */
  handleForecastUpdate(forecast) {
    if (!forecast || forecast.symbol !== this.primarySymbol) {
      return;
    }

    const timeframe = forecast.timeframe;
    if (timeframe === 'yearly' || timeframe === 'quarterly' || timeframe === 'monthly') {
      this.forecasts[timeframe] = forecast;
      this.updateUI();
    }
  }

  /**
   * Update UI with current forecasts
   */
  updateUI() {
    // Update Year forecast
    const yearElement = document.getElementById('topbar-forecast-yearly');
    const yearDetailElement = document.getElementById('forecast-detail-yearly');
    if (yearElement && this.forecasts.yearly) {
      const forecast = this.forecasts.yearly;
      yearElement.textContent = this.formatRegimeDisplay(forecast.regime);
      yearElement.className = `badge ${this.getRegimeColorClass(forecast.regime)}`;
      yearElement.title = this.buildTooltip(forecast);
      
      // Update dropdown detail
      if (yearDetailElement) {
        yearDetailElement.textContent = forecast.regime || '-';
        yearDetailElement.className = `badge ${this.getRegimeColorClass(forecast.regime)}`;
      }
    } else if (yearElement && !this.forecasts.yearly) {
      yearElement.textContent = '--';
      yearElement.className = 'badge badge-secondary';
      yearElement.title = 'No yearly forecast available';
      if (yearDetailElement) {
        yearDetailElement.textContent = '-';
        yearDetailElement.className = 'badge badge-secondary';
      }
    }

    // Update Quarter forecast
    const quarterElement = document.getElementById('topbar-forecast-quarterly');
    const quarterDetailElement = document.getElementById('forecast-detail-quarterly');
    if (quarterElement && this.forecasts.quarterly) {
      const forecast = this.forecasts.quarterly;
      quarterElement.textContent = this.formatRegimeDisplay(forecast.regime);
      quarterElement.className = `badge ${this.getRegimeColorClass(forecast.regime)}`;
      quarterElement.title = this.buildTooltip(forecast);
      
      // Update dropdown detail
      if (quarterDetailElement) {
        quarterDetailElement.textContent = forecast.regime || '-';
        quarterDetailElement.className = `badge ${this.getRegimeColorClass(forecast.regime)}`;
      }
    } else if (quarterElement && !this.forecasts.quarterly) {
      quarterElement.textContent = '--';
      quarterElement.className = 'badge badge-secondary';
      quarterElement.title = 'No quarterly forecast available';
      if (quarterDetailElement) {
        quarterDetailElement.textContent = '-';
        quarterDetailElement.className = 'badge badge-secondary';
      }
    }

    // Update Month forecast
    const monthElement = document.getElementById('topbar-forecast-monthly');
    const monthDetailElement = document.getElementById('forecast-detail-monthly');
    if (monthElement && this.forecasts.monthly) {
      const forecast = this.forecasts.monthly;
      monthElement.textContent = this.formatRegimeDisplay(forecast.regime);
      monthElement.className = `badge ${this.getRegimeColorClass(forecast.regime)}`;
      monthElement.title = this.buildTooltip(forecast);
      
      // Update dropdown detail
      if (monthDetailElement) {
        monthDetailElement.textContent = forecast.regime || '-';
        monthDetailElement.className = `badge ${this.getRegimeColorClass(forecast.regime)}`;
      }
    } else if (monthElement && !this.forecasts.monthly) {
      monthElement.textContent = '--';
      monthElement.className = 'badge badge-secondary';
      monthElement.title = 'No monthly forecast available';
      if (monthDetailElement) {
        monthDetailElement.textContent = '-';
        monthDetailElement.className = 'badge badge-secondary';
      }
    }

    // Phase 8.4: Update Regime Strength Gauge (TIER-2 Enhancement)
    // Use monthly forecast confidence as the strength indicator
    this.updateRegimeStrengthGauge();
  }

  /**
   * Update Regime Strength Gauge (TIER-2 Enhancement)
   * Visual confidence indicator (0-100) - shows monthly forecast confidence
   */
  updateRegimeStrengthGauge() {
    const gaugeFill = document.getElementById('topbar-regime-strength-fill');
    const gaugeValue = document.getElementById('topbar-regime-strength-value');
    
    if (!gaugeFill || !gaugeValue) {
      return; // Gauge elements not found
    }

    // Use monthly forecast confidence as strength indicator
    const monthlyForecast = this.forecasts.monthly;
    let strength = 0;

    if (monthlyForecast && typeof monthlyForecast.confidence === 'number') {
      strength = Math.max(0, Math.min(100, monthlyForecast.confidence));
    } else if (monthlyForecast && typeof monthlyForecast.adx === 'number') {
      // Fallback: use ADX as strength indicator (scale 0-50 to 0-100)
      strength = Math.min(100, (monthlyForecast.adx / 50) * 100);
    }

    // Update gauge value
    gaugeValue.textContent = Math.round(strength);

    // Update gauge fill width
    gaugeFill.style.width = `${strength}%`;

    // Update gauge color based on strength
    gaugeFill.classList.remove('bg-success', 'bg-warning', 'bg-danger', 'bg-secondary');
    if (strength >= 70) {
      gaugeFill.classList.add('bg-success');
    } else if (strength >= 40) {
      gaugeFill.classList.add('bg-warning');
    } else if (strength > 0) {
      gaugeFill.classList.add('bg-danger');
    } else {
      gaugeFill.classList.add('bg-secondary');
    }
  }

  /**
   * Format regime for display (shortened version)
   */
  formatRegimeDisplay(regime) {
    if (!regime) return '--';
    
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
    
    return parts.join(' | ');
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
   * Show loading state
   */
  showLoadingState() {
    const elements = [
      document.getElementById('topbar-forecast-yearly'),
      document.getElementById('topbar-forecast-quarterly'),
      document.getElementById('topbar-forecast-monthly')
    ];
    
    elements.forEach(element => {
      if (element) {
        element.textContent = '...';
        element.className = 'badge badge-secondary';
        element.title = 'Loading forecast...';
      }
    });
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
  }
}

// Initialize on page load
document.addEventListener('DOMContentLoaded', () => {
  // Check if forecast elements exist on the page
  const hasForecastElements = 
    document.getElementById('topbar-forecast-yearly') ||
    document.getElementById('topbar-forecast-quarterly') ||
    document.getElementById('topbar-forecast-monthly');
  
  if (hasForecastElements) {
    if (window.topBarForecast) {
      window.topBarForecast.init();
    } else {
      window.topBarForecast = new TopBarForecast();
      window.topBarForecast.init();
    }
  } else {
    console.log('Top-bar forecast elements not found, skipping initialization');
  }
});

// Export for global access
window.TopBarForecast = TopBarForecast;

