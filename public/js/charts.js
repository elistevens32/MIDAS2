/**
 * MIDAS Charts - Phase 16.1/16.2
 *
 * TradingView Lightweight Charts rendered in OUR dashboard.
 * NO external API. NO data leaves the system.
 *
 * Features:
 * - Candlestick chart from bar store
 * - Fill markers with direction coding
 * - Tooltips with instance, price, size, slippage, signal reason
 * - Real-time updates via SSE
 * - Timeframe selector
 * - Mobile-friendly
 */

class MidasChart {
  constructor(containerId, options = {}) {
    this.containerId = containerId;
    this.container = document.getElementById(containerId);
    this.symbol = options.symbol || 'AAPL';
    this.timeframe = options.timeframe || '5m';
    this.chart = null;
    this.candleSeries = null;
    this.volumeSeries = null;
    this.markers = [];
    this.priceLines = [];
    this.eventSource = null;
    this.updateInterval = null;

    if (!this.container) {
      console.error(`Container ${containerId} not found`);
      return;
    }

    this.init();
  }

  async init() {
    // Wait for LightweightCharts to be available
    if (typeof LightweightCharts === 'undefined') {
      console.error('LightweightCharts not loaded');
      return;
    }

    this.createChart();
    await this.loadData();
    this.connectSSE();
    this.setupAutoRefresh();
  }

  createChart() {
    // Chart options optimized for mobile
    const chartOptions = {
      layout: {
        background: { type: 'solid', color: '#1e1e1e' },
        textColor: '#d1d4dc',
      },
      grid: {
        vertLines: { color: '#2B2B43' },
        horzLines: { color: '#2B2B43' },
      },
      crosshair: {
        mode: LightweightCharts.CrosshairMode.Normal,
      },
      rightPriceScale: {
        borderColor: '#2B2B43',
        scaleMargins: {
          top: 0.1,
          bottom: 0.2,
        },
      },
      timeScale: {
        borderColor: '#2B2B43',
        timeVisible: true,
        secondsVisible: false,
      },
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: true,
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: false,
      },
    };

    this.chart = LightweightCharts.createChart(this.container, chartOptions);

    // Candlestick series
    this.candleSeries = this.chart.addCandlestickSeries({
      upColor: '#26a69a',
      downColor: '#ef5350',
      borderDownColor: '#ef5350',
      borderUpColor: '#26a69a',
      wickDownColor: '#ef5350',
      wickUpColor: '#26a69a',
    });

    // Volume series
    this.volumeSeries = this.chart.addHistogramSeries({
      color: '#26a69a',
      priceFormat: {
        type: 'volume',
      },
      priceScaleId: '',
      scaleMargins: {
        top: 0.8,
        bottom: 0,
      },
    });

    // Handle resize
    window.addEventListener('resize', () => this.handleResize());
    this.handleResize();
  }

  handleResize() {
    if (!this.chart || !this.container) return;
    const width = this.container.clientWidth;
    const height = this.container.clientHeight || 400;
    this.chart.resize(width, height);
  }

  async loadData() {
    try {
      // Load candles
      const barsResponse = await fetch(`/chart-data/bars/${this.symbol}?timeframe=${this.timeframe}&count=200`);
      const barsData = await barsResponse.json();

      if (barsData.bars && barsData.bars.length > 0) {
        this.candleSeries.setData(barsData.bars);

        // Set volume data
        const volumeData = barsData.bars.map(bar => ({
          time: bar.time,
          value: bar.volume,
          color: bar.close >= bar.open ? '#26a69a80' : '#ef535080',
        }));
        this.volumeSeries.setData(volumeData);
      }

      // Load fills for markers
      await this.loadMarkers();

      // Load positions for overlays
      await this.loadPositions();

      // Fit content
      this.chart.timeScale().fitContent();
    } catch (err) {
      console.error('Error loading chart data:', err);
    }
  }

  async loadMarkers() {
    try {
      const fillsResponse = await fetch(`/chart-data/fills/${this.symbol}`);
      const fillsData = await fillsResponse.json();

      if (fillsData.markers && fillsData.markers.length > 0) {
        this.markers = fillsData.markers;
        this.candleSeries.setMarkers(this.markers);
      }
    } catch (err) {
      console.error('Error loading markers:', err);
    }
  }

  async loadPositions() {
    try {
      const posResponse = await fetch(`/chart-data/positions/${this.symbol}`);
      const posData = await posResponse.json();

      // Clear existing price lines
      this.priceLines.forEach(line => this.candleSeries.removePriceLine(line));
      this.priceLines = [];

      if (posData.positions) {
        posData.positions.forEach(pos => {
          // Entry price line
          if (pos.avgPrice) {
            const entryLine = this.candleSeries.createPriceLine({
              price: pos.avgPrice,
              color: pos.side === 'long' ? '#26a69a' : '#ef5350',
              lineWidth: 2,
              lineStyle: LightweightCharts.LineStyle.Solid,
              axisLabelVisible: true,
              title: `${pos.instanceId} Entry`,
            });
            this.priceLines.push(entryLine);
          }

          // Stop price line
          if (pos.stopPrice) {
            const stopLine = this.candleSeries.createPriceLine({
              price: pos.stopPrice,
              color: '#ef5350',
              lineWidth: 1,
              lineStyle: LightweightCharts.LineStyle.Dashed,
              axisLabelVisible: true,
              title: 'Stop',
            });
            this.priceLines.push(stopLine);
          }

          // Target price line
          if (pos.targetPrice) {
            const targetLine = this.candleSeries.createPriceLine({
              price: pos.targetPrice,
              color: '#26a69a',
              lineWidth: 1,
              lineStyle: LightweightCharts.LineStyle.Dashed,
              axisLabelVisible: true,
              title: 'Target',
            });
            this.priceLines.push(targetLine);
          }
        });
      }
    } catch (err) {
      console.error('Error loading positions:', err);
    }
  }

  connectSSE() {
    if (this.eventSource) {
      this.eventSource.close();
    }

    this.eventSource = new EventSource('/health/sse');

    // Listen for fill events - NEW FILL APPEARS ON CHART WITHIN SECONDS
    this.eventSource.addEventListener('fill', (event) => {
      try {
        const fill = JSON.parse(event.data);
        if (fill.symbol === this.symbol) {
          this.addFillMarker(fill);
        }
      } catch (err) {
        console.error('Error processing fill event:', err);
      }
    });

    // Listen for bar updates
    this.eventSource.addEventListener('bar', (event) => {
      try {
        const bar = JSON.parse(event.data);
        if (bar.symbol === this.symbol && bar.timeframe === this.timeframe) {
          this.updateBar(bar);
        }
      } catch (err) {
        console.error('Error processing bar event:', err);
      }
    });

    // Listen for position updates
    this.eventSource.addEventListener('position', (event) => {
      try {
        const pos = JSON.parse(event.data);
        if (pos.symbol === this.symbol) {
          this.loadPositions();
        }
      } catch (err) {
        console.error('Error processing position event:', err);
      }
    });

    this.eventSource.onerror = () => {
      console.warn('SSE connection error, will retry...');
    };
  }

  addFillMarker(fill) {
    const isLong = fill.direction === 'long';
    const isEntry = fill.isEntry;

    const marker = {
      time: Math.floor(fill.timestamp / 1000),
      position: isEntry
        ? (isLong ? 'belowBar' : 'aboveBar')
        : (isLong ? 'aboveBar' : 'belowBar'),
      color: isEntry
        ? (isLong ? '#26a69a' : '#ef5350')
        : (isLong ? '#80cbc4' : '#ef9a9a'),
      shape: isEntry
        ? (isLong ? 'arrowUp' : 'arrowDown')
        : (isLong ? 'arrowDown' : 'arrowUp'),
      text: isEntry ? (isLong ? 'L' : 'S') : 'X',
      size: 2,
    };

    this.markers.push(marker);
    this.candleSeries.setMarkers(this.markers);

    // Show toast notification
    this.showFillToast(fill);
  }

  showFillToast(fill) {
    const isEntry = fill.isEntry;
    const message = `${isEntry ? 'Entry' : 'Exit'} ${fill.direction} ${fill.symbol} @ $${(fill.fillPrice / 100).toFixed(2)}`;

    // Create toast element
    const toast = document.createElement('div');
    toast.className = 'chart-toast';
    toast.innerHTML = `
      <div class="toast-icon">${isEntry ? '📈' : '📉'}</div>
      <div class="toast-message">${message}</div>
    `;
    toast.style.cssText = `
      position: fixed;
      bottom: 80px;
      right: 20px;
      background: ${fill.direction === 'long' ? '#26a69a' : '#ef5350'};
      color: white;
      padding: 12px 20px;
      border-radius: 8px;
      display: flex;
      align-items: center;
      gap: 10px;
      z-index: 1000;
      animation: slideIn 0.3s ease;
      box-shadow: 0 4px 12px rgba(0,0,0,0.3);
    `;

    document.body.appendChild(toast);

    // Remove after 3 seconds
    setTimeout(() => {
      toast.style.animation = 'slideOut 0.3s ease';
      setTimeout(() => toast.remove(), 300);
    }, 3000);
  }

  updateBar(bar) {
    const tvBar = {
      time: Math.floor(bar.openTime / 1000),
      open: bar.open / 100,
      high: bar.high / 100,
      low: bar.low / 100,
      close: bar.close / 100,
    };

    this.candleSeries.update(tvBar);

    // Update volume
    this.volumeSeries.update({
      time: tvBar.time,
      value: bar.volume,
      color: bar.close >= bar.open ? '#26a69a80' : '#ef535080',
    });
  }

  setupAutoRefresh() {
    // Refresh data every 30 seconds
    this.updateInterval = setInterval(() => {
      this.loadData();
    }, 30000);
  }

  setSymbol(symbol) {
    this.symbol = symbol;
    this.markers = [];
    this.loadData();
  }

  setTimeframe(timeframe) {
    this.timeframe = timeframe;
    this.loadData();
  }

  destroy() {
    if (this.eventSource) {
      this.eventSource.close();
    }
    if (this.updateInterval) {
      clearInterval(this.updateInterval);
    }
    if (this.chart) {
      this.chart.remove();
    }
  }
}

/**
 * Tooltip handler for markers.
 */
class MarkerTooltip {
  constructor(chart, candleSeries, container) {
    this.chart = chart;
    this.candleSeries = candleSeries;
    this.container = container;
    this.tooltipEl = null;
    this.markers = [];

    this.createTooltipElement();
    this.setupEventListeners();
  }

  createTooltipElement() {
    this.tooltipEl = document.createElement('div');
    this.tooltipEl.className = 'marker-tooltip';
    this.tooltipEl.style.cssText = `
      position: absolute;
      display: none;
      background: #1e1e1e;
      border: 1px solid #2B2B43;
      border-radius: 4px;
      padding: 12px;
      font-size: 12px;
      color: #d1d4dc;
      z-index: 1000;
      pointer-events: none;
      max-width: 250px;
      box-shadow: 0 4px 12px rgba(0,0,0,0.3);
    `;
    this.container.appendChild(this.tooltipEl);
  }

  setMarkers(markers) {
    this.markers = markers;
  }

  setupEventListeners() {
    this.chart.subscribeCrosshairMove((param) => {
      if (!param.point || !param.time || this.markers.length === 0) {
        this.tooltipEl.style.display = 'none';
        return;
      }

      // Find marker at this time
      const marker = this.markers.find(m => m.time === param.time);
      if (!marker || !marker.tooltip) {
        this.tooltipEl.style.display = 'none';
        return;
      }

      // Show tooltip
      const tooltipHtml = `
        <div style="font-weight: bold; margin-bottom: 8px;">
          ${marker.isEntry ? '📈' : '📉'} ${marker.isEntry ? 'Entry' : 'Exit'} ${marker.direction}
        </div>
        <div>Instance: <b>${marker.instanceId}</b></div>
        <div>Price: <b>$${marker.fillPrice.toFixed(2)}</b></div>
        <div>Size: <b>${marker.quantity}</b></div>
        <div>Slippage: <b>$${marker.slippage.toFixed(2)}</b></div>
        ${marker.signalReason ? `<div>Reason: <b>${marker.signalReason}</b></div>` : ''}
        ${marker.stopPrice ? `<div>Stop: <b>$${marker.stopPrice.toFixed(2)}</b></div>` : ''}
        ${marker.targetPrice ? `<div>Target: <b>$${marker.targetPrice.toFixed(2)}</b></div>` : ''}
      `;

      this.tooltipEl.innerHTML = tooltipHtml;
      this.tooltipEl.style.display = 'block';

      // Position tooltip
      const x = param.point.x;
      const y = param.point.y;
      const containerRect = this.container.getBoundingClientRect();

      let left = x + 20;
      let top = y - 20;

      // Keep within bounds
      if (left + 250 > containerRect.width) {
        left = x - 270;
      }
      if (top < 0) {
        top = 20;
      }

      this.tooltipEl.style.left = `${left}px`;
      this.tooltipEl.style.top = `${top}px`;
    });
  }
}

// Add CSS animations
const style = document.createElement('style');
style.textContent = `
  @keyframes slideIn {
    from { transform: translateX(100%); opacity: 0; }
    to { transform: translateX(0); opacity: 1; }
  }
  @keyframes slideOut {
    from { transform: translateX(0); opacity: 1; }
    to { transform: translateX(100%); opacity: 0; }
  }
`;
document.head.appendChild(style);

// Export for use
window.MidasChart = MidasChart;
window.MarkerTooltip = MarkerTooltip;
