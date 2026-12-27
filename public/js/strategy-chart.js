'use strict';

/**
 * Strategy Chart - Phase 11.1
 *
 * TradingView Lightweight Charts integration for strategy dashboards.
 * Displays candlestick charts with bar data from the bar store.
 */

class StrategyChart {
  constructor(containerId, options = {}) {
    this.containerId = containerId;
    this.container = document.getElementById(containerId);
    this.options = {
      timeframe: options.timeframe || '5m',
      barCount: options.barCount || 200,
      ...options
    };

    this.chart = null;
    this.candleSeries = null;
    this.volumeSeries = null;
    this.markers = [];
    this.pricelines = [];

    // Current state
    this.symbol = null;
    this.instanceId = null;
    this.accountType = null;

    // Marker series (using price line markers built into lightweight-charts)
    this.markerData = [];

    // SSE connection for live updates
    this.eventSource = null;

    this._init();
  }

  /**
   * Initialize the chart.
   */
  _init() {
    if (!this.container) {
      console.error(`[StrategyChart] Container #${this.containerId} not found`);
      return;
    }

    // Create chart with responsive sizing
    this.chart = LightweightCharts.createChart(this.container, {
      layout: {
        background: { type: 'solid', color: '#ffffff' },
        textColor: '#333333',
      },
      grid: {
        vertLines: { color: '#f0f0f0' },
        horzLines: { color: '#f0f0f0' },
      },
      crosshair: {
        mode: LightweightCharts.CrosshairMode.Normal,
      },
      rightPriceScale: {
        borderColor: '#d1d4dc',
        scaleMargins: {
          top: 0.1,
          bottom: 0.2,
        },
      },
      timeScale: {
        borderColor: '#d1d4dc',
        timeVisible: true,
        secondsVisible: false,
      },
      localization: {
        // Format times in ET (US market hours)
        timeFormatter: (timestamp) => {
          const date = new Date(timestamp * 1000);
          return date.toLocaleTimeString('en-US', {
            timeZone: 'America/New_York',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
          });
        },
        dateFormatter: (timestamp) => {
          const date = new Date(timestamp * 1000);
          return date.toLocaleDateString('en-US', {
            timeZone: 'America/New_York',
            month: 'short',
            day: 'numeric'
          });
        },
      },
      handleScale: {
        axisPressedMouseMove: true,
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
      },
    });

    // Create candlestick series
    this.candleSeries = this.chart.addCandlestickSeries({
      upColor: '#26a69a',
      downColor: '#ef5350',
      borderUpColor: '#26a69a',
      borderDownColor: '#ef5350',
      wickUpColor: '#26a69a',
      wickDownColor: '#ef5350',
    });

    // Create volume series with its own price scale
    this.volumeSeries = this.chart.addHistogramSeries({
      color: '#26a69a',
      priceFormat: {
        type: 'volume',
      },
      priceScaleId: 'volume',  // Separate scale for volume
    });

    // Configure the volume price scale
    this.chart.priceScale('volume').applyOptions({
      scaleMargins: {
        top: 0.8,  // Volume takes bottom 20% of chart
        bottom: 0,
      },
    });

    // Handle resize
    this._setupResizeObserver();

    // Initial size
    this._updateSize();
  }

  /**
   * Setup resize observer for responsive chart.
   */
  _setupResizeObserver() {
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this._updateSize();
      });
      this.resizeObserver.observe(this.container);
    } else {
      // Fallback for older browsers
      window.addEventListener('resize', () => this._updateSize());
    }
  }

  /**
   * Update chart size to match container.
   */
  _updateSize() {
    if (this.chart && this.container) {
      const rect = this.container.getBoundingClientRect();
      this.chart.applyOptions({
        width: rect.width,
        height: rect.height || 400,
      });
    }
  }

  /**
   * Load chart data for a symbol.
   */
  async loadSymbol(symbol, options = {}) {
    this.symbol = symbol;
    this.instanceId = options.instanceId || null;
    this.accountType = options.accountType || 'paper';

    const timeframe = options.timeframe || this.options.timeframe;
    this.options.timeframe = timeframe;
    const count = options.count || this.options.barCount;

    try {
      // Fetch bar data
      const barsResponse = await fetch(
        `/chart-data/bars/${encodeURIComponent(symbol)}?timeframe=${timeframe}&count=${count}`
      );

      if (!barsResponse.ok) {
        throw new Error(`Failed to load bars: ${barsResponse.statusText}`);
      }

      const barsData = await barsResponse.json();
      this._setBars(barsData);

      // Fit content on a new symbol or timeframe; a refresh keeps the zoom
      if (!options.keepView) this.chart.timeScale().fitContent();

      // Load fills/markers if instanceId provided
      if (this.instanceId) {
        await this.loadMarkers(symbol, this.instanceId);
        await this.loadPositionOverlays(symbol, this.instanceId);
      } else {
        await this.loadMarkers(symbol);
        await this.loadPositionOverlays(symbol);
      }

      // Emit event
      this._emit('symbolLoaded', { symbol, timeframe, barCount: barsData.count });

    } catch (err) {
      console.error('[StrategyChart] Error loading symbol:', err);
      this._emit('error', { message: err.message });
    }
  }

  /**
   * Draw bars and keep the state of the history load (chart-data `history`).
   */
  _setBars(barsData) {
    this.history = barsData.history || null;
    this.barCount = barsData.bars.length;
    this.candleSeries.setData(barsData.bars);
    this.volumeSeries.setData(barsData.bars.map((bar, i, arr) => {
      const prevClose = i > 0 ? arr[i - 1].close : bar.open;
      return {
        time: bar.time,
        value: bar.volume,
        color: bar.close >= prevClose ? 'rgba(38, 166, 154, 0.5)' : 'rgba(239, 83, 80, 0.5)',
      };
    }));
  }

  /**
   * Reload bars, markers and lines for the symbol on screen, keeping the zoom.
   */
  async refresh() {
    if (!this.symbol || this._refreshing) return;
    this._refreshing = true;
    try {
      const wasEmpty = !this.barCount;
      await this.loadSymbol(this.symbol, {
        instanceId: this.instanceId,
        accountType: this.accountType,
        timeframe: this.options.timeframe,
        keepView: !wasEmpty
      });
    } finally {
      this._refreshing = false;
    }
  }

  /** Stop and target of an instance's open position on this chart, or null. */
  levelsFor(instanceId) {
    return (this.positions || []).find(p => p.instanceId === instanceId) || null;
  }

  /**
   * Load fill markers for the chart.
   */
  async loadMarkers(symbol, instanceId = null) {
    try {
      // Load fills
      // Markers as far back as the chart usually reaches, on the bars of this timeframe
      const query = new URLSearchParams({ timeframe: this.options.timeframe, since: Date.now() - 45 * 86400000 });
      if (instanceId) query.set('instanceId', instanceId);
      const fillUrl = `/chart-data/fills/${encodeURIComponent(symbol)}?${query}`;

      const fillResponse = await fetch(fillUrl);
      let fillMarkers = [];
      if (fillResponse.ok) {
        const fillData = await fillResponse.json();
        fillMarkers = fillData.markers.map(m => ({
          time: m.time,
          position: m.position,
          color: m.color,
          shape: m.shape === 'arrowUp' ? 'arrowUp' : 'arrowDown',
          text: m.text,
          size: m.size || 2,
          _data: m
        }));
      }

      // Load vetoed signals
      const vetoedUrl = `/chart-data/vetoed/${encodeURIComponent(symbol)}?${query}`;

      let vetoedMarkers = [];
      try {
        const vetoedResponse = await fetch(vetoedUrl);
        if (vetoedResponse.ok) {
          const vetoedData = await vetoedResponse.json();
          vetoedMarkers = vetoedData.markers.map(m => ({
            time: m.time,
            position: m.position,
            color: m.color,
            shape: 'circle',
            text: m.text,
            size: m.size || 1,
            _data: m
          }));
        }
      } catch (e) {
        // Vetoed signals endpoint may not be available
        console.warn('[StrategyChart] Could not load vetoed signals:', e.message);
      }

      // Combine and sort markers
      this.markerData = [...fillMarkers, ...vetoedMarkers].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));

      this.candleSeries.setMarkers(this.markerData);

    } catch (err) {
      console.error('[StrategyChart] Error loading markers:', err);
    }
  }

  /**
   * Load position overlays (entry price, stop, target lines).
   */
  async loadPositionOverlays(symbol, instanceId = null) {
    try {
      const response = await fetch(`/chart-data/positions/${encodeURIComponent(symbol)}`);
      if (!response.ok) return;

      const data = await response.json();
      this.positions = data.positions;

      // Clear existing price lines
      this.pricelines.forEach(line => {
        try {
          this.candleSeries.removePriceLine(line);
        } catch (e) { /* ignore */ }
      });
      this.pricelines = [];

      // Filter by instanceId if provided
      let positions = data.positions;
      if (instanceId) {
        positions = positions.filter(p => p.instanceId === instanceId);
      }

      // Add price lines for each position
      positions.forEach(pos => {
        // Entry/average price line
        const entryLine = this.candleSeries.createPriceLine({
          price: pos.avgPrice,
          color: pos.side === 'long' ? '#26a69a' : '#ef5350',
          lineWidth: 2,
          lineStyle: LightweightCharts.LineStyle.Solid,
          axisLabelVisible: true,
          title: `Entry ${pos.quantity}`,
        });
        this.pricelines.push(entryLine);

        // Stop price line
        if (pos.stopPrice) {
          const stopLine = this.candleSeries.createPriceLine({
            price: pos.stopPrice,
            color: '#ff5252',
            lineWidth: 1,
            lineStyle: LightweightCharts.LineStyle.Dashed,
            axisLabelVisible: true,
            title: 'Stop',
          });
          this.pricelines.push(stopLine);
        }

        // Target price line
        if (pos.targetPrice) {
          const targetLine = this.candleSeries.createPriceLine({
            price: pos.targetPrice,
            color: '#4caf50',
            lineWidth: 1,
            lineStyle: LightweightCharts.LineStyle.Dashed,
            axisLabelVisible: true,
            title: 'Target',
          });
          this.pricelines.push(targetLine);
        }
      });

    } catch (err) {
      console.error('[StrategyChart] Error loading positions:', err);
    }
  }

  /**
   * Change timeframe and reload.
   */
  async setTimeframe(timeframe) {
    this.options.timeframe = timeframe;
    if (this.symbol) {
      await this.loadSymbol(this.symbol, {
        timeframe,
        instanceId: this.instanceId,
        accountType: this.accountType
      });
    }
  }

  /**
   * Get marker data at a specific time (for tooltips).
   */
  getMarkerAt(time) {
    // Daily bars: the library hands the date back as { year, month, day }
    const at = time && typeof time === 'object'
      ? `${time.year}-${String(time.month).padStart(2, '0')}-${String(time.day).padStart(2, '0')}`
      : time;
    const here = this.markerData.filter(m => m.time === at);
    if (here.length < 2) return here[0];
    // Several fills on one bar: one tooltip with all of them
    const shown = here.slice(0, 6).map(m => m._data.tooltip);
    if (here.length > 6) shown.push(`and ${here.length - 6} more`);
    return { ...here[0], _data: { ...here[0]._data, tooltip: shown.join('\n\n') } };
  }

  /**
   * Subscribe to crosshair move for marker tooltips.
   */
  onCrosshairMove(callback) {
    if (this.chart) {
      this.chart.subscribeCrosshairMove(callback);
    }
  }

  /**
   * Subscribe to chart clicks.
   */
  onClick(callback) {
    if (this.chart) {
      this.chart.subscribeClick(callback);
    }
  }

  /**
   * Event emitter helper.
   */
  _emit(event, data) {
    const customEvent = new CustomEvent(`strategyChart:${event}`, { detail: data });
    this.container.dispatchEvent(customEvent);
  }

  /**
   * Cleanup.
   */
  destroy() {
    if (this.eventSource) {
      this.eventSource.close();
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
    }
    if (this.chart) {
      this.chart.remove();
    }
  }
}

// Export for use
window.StrategyChart = StrategyChart;
