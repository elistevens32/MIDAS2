/**
 * BaseChart Component
 * Phase 4.2: D3.js Visualization Implementation
 * 
 * Master component that all charts inherit from for consistent look & feel.
 * Provides common functionality: regime shading, live overlay, tooltip, watermark.
 */

class BaseChart {
  constructor(options = {}) {
    this.containerId = options.containerId;
    this.width = options.width || 800;
    this.height = options.height || 400;
    this.margin = options.margin || { top: 20, right: 20, bottom: 40, left: 60 };
    this.strategyId = null;
    this.data = null;
    this.svg = null;
    this.g = null;
    this.tooltip = null;
    
    // Initialize
    this.init();
  }

  /**
   * Initialize the chart
   */
  init() {
    if (!this.containerId) {
      console.error('BaseChart: containerId is required');
      return;
    }

    const container = document.getElementById(this.containerId);
    if (!container) {
      console.error(`BaseChart: Container #${this.containerId} not found`);
      return;
    }

    // Clear container
    container.innerHTML = '';

    // Calculate dimensions
    const containerWidth = container.clientWidth || this.width;
    const chartWidth = containerWidth - this.margin.left - this.margin.right;
    const chartHeight = this.height - this.margin.top - this.margin.bottom;

    // Create SVG
    this.svg = d3.select(`#${this.containerId}`)
      .append('svg')
      .attr('width', containerWidth)
      .attr('height', this.height)
      .attr('viewBox', `0 0 ${containerWidth} ${this.height}`)
      .attr('preserveAspectRatio', 'xMidYMid meet')
      .style('background', '#fff');

    // Create main group
    this.g = this.svg.append('g')
      .attr('transform', `translate(${this.margin.left},${this.margin.top})`);

    // Create tooltip
    this.tooltip = d3.select('body')
      .append('div')
      .attr('class', 'backtest-tooltip')
      .style('opacity', 0)
      .style('position', 'absolute')
      .style('background', 'rgba(0, 0, 0, 0.8)')
      .style('color', '#fff')
      .style('padding', '8px')
      .style('border-radius', '4px')
      .style('font-size', '12px')
      .style('pointer-events', 'none')
      .style('z-index', 1000);

    // Subscribe to strategy selection changes
    $(document).on('backtest-data-loaded', (event, data) => {
      this.data = data;
      this.update();
    });
  }

  /**
   * Set strategy ID and load data
   */
  setStrategy(strategyId) {
    this.strategyId = strategyId;
    // Data will be loaded via event system
  }

  /**
   * Load strategy-specific data
   */
  loadStrategyData(strategyId) {
    this.strategyId = strategyId;
    // Data loading is handled by DataLoader, which emits events
  }

  /**
   * Update chart when strategy changes
   */
  updateOnStrategyChange() {
    if (this.data) {
      this.update();
    }
  }

  /**
   * Add regime background shading
   * @param {Array} regimes - Array of regime objects with {date, regime}
   */
  addRegimeShading(regimes) {
    if (!this.g || !regimes || regimes.length === 0) return;

    const xScale = this.getXScale();
    if (!xScale) return;

    const regimeColors = {
      'STRONG_BULL': 'rgba(0, 255, 0, 0.1)',
      'STRONG_BEAR': 'rgba(255, 0, 0, 0.1)',
      'CRASH_MODE': 'rgba(255, 0, 0, 0.2)',
      'HIGH_VOL': 'rgba(255, 165, 0, 0.15)',
      'RANGING': 'rgba(128, 128, 128, 0.1)',
      'TRENDING': 'rgba(0, 0, 255, 0.1)'
    };

    const chartHeight = this.height - this.margin.top - this.margin.bottom;

    // Group regimes by consecutive dates
    let currentRegime = null;
    let startDate = null;

    regimes.forEach((regime, index) => {
      const date = new Date(regime.date);
      const regimeType = regime.regime;

      if (currentRegime !== regimeType) {
        // Draw previous regime block
        if (currentRegime && startDate) {
          const endDate = index > 0 ? new Date(regimes[index - 1].date) : date;
          const color = regimeColors[currentRegime] || 'rgba(128, 128, 128, 0.1)';

          this.g.append('rect')
            .attr('x', xScale(startDate))
            .attr('width', xScale(endDate) - xScale(startDate))
            .attr('y', 0)
            .attr('height', chartHeight)
            .attr('fill', color)
            .attr('opacity', 0.3)
            .lower(); // Send to back
        }

        // Start new regime block
        currentRegime = regimeType;
        startDate = date;
      }
    });

    // Draw final regime block
    if (currentRegime && startDate && regimes.length > 0) {
      const endDate = new Date(regimes[regimes.length - 1].date);
      const color = regimeColors[currentRegime] || 'rgba(128, 128, 128, 0.1)';

      this.g.append('rect')
        .attr('x', xScale(startDate))
        .attr('width', xScale(endDate) - xScale(startDate))
        .attr('y', 0)
        .attr('height', chartHeight)
        .attr('fill', color)
        .attr('opacity', 0.3)
        .lower(); // Send to back
    }
  }

  /**
   * Add live trading overlay
   * @param {Array} liveData - Array of live equity points
   */
  addLiveOverlay(liveData) {
    if (!this.g || !liveData || liveData.length === 0) return;

    const xScale = this.getXScale();
    const yScale = this.getYScale();
    if (!xScale || !yScale) return;

    const line = d3.line()
      .x(d => xScale(new Date(d.date)))
      .y(d => yScale(d.equity))
      .curve(d3.curveMonotoneX);

    this.g.append('path')
      .datum(liveData)
      .attr('fill', 'none')
      .attr('stroke', '#ff6b6b')
      .attr('stroke-width', 2)
      .attr('stroke-dasharray', '5,5')
      .attr('d', line)
      .attr('class', 'live-overlay');
  }

  /**
   * Add hover tooltip
   * @param {Function} formatter - Function to format tooltip content
   */
  addHoverTooltip(formatter) {
    if (!this.g || !formatter) return;

    // This is a base implementation - subclasses should override
    this.g.selectAll('.data-point')
      .on('mouseover', function(event, d) {
        const content = formatter(d);
        BaseChart.showTooltip(event, content);
      })
      .on('mousemove', function(event) {
        BaseChart.moveTooltip(event);
      })
      .on('mouseout', function() {
        BaseChart.hideTooltip();
      });
  }

  /**
   * Show tooltip
   */
  static showTooltip(event, content) {
    const tooltip = d3.select('.backtest-tooltip');
    tooltip
      .html(content)
      .style('opacity', 1)
      .style('left', (event.pageX + 10) + 'px')
      .style('top', (event.pageY - 10) + 'px');
  }

  /**
   * Move tooltip
   */
  static moveTooltip(event) {
    const tooltip = d3.select('.backtest-tooltip');
    tooltip
      .style('left', (event.pageX + 10) + 'px')
      .style('top', (event.pageY - 10) + 'px');
  }

  /**
   * Hide tooltip
   */
  static hideTooltip() {
    const tooltip = d3.select('.backtest-tooltip');
    tooltip.style('opacity', 0);
  }

  /**
   * Add watermark
   * @param {string} text - Watermark text
   */
  addWatermark(text = 'MIDAS Ultimate Backtester 2025') {
    if (!this.svg) return;

    this.svg.append('text')
      .attr('x', this.width - 10)
      .attr('y', this.height - 10)
      .attr('text-anchor', 'end')
      .attr('font-size', '10px')
      .attr('fill', '#ccc')
      .attr('opacity', 0.5)
      .text(text);
  }

  /**
   * Get X scale (to be implemented by subclasses)
   */
  getXScale() {
    // Subclasses should implement
    return null;
  }

  /**
   * Get Y scale (to be implemented by subclasses)
   */
  getYScale() {
    // Subclasses should implement
    return null;
  }

  /**
   * Update chart (to be implemented by subclasses)
   */
  update() {
    // Subclasses should implement
    console.warn('BaseChart.update() called but not implemented in subclass');
  }

  /**
   * Clear chart
   */
  clear() {
    if (this.g) {
      this.g.selectAll('*').remove();
    }
  }

  /**
   * Destroy chart
   */
  destroy() {
    this.clear();
    if (this.tooltip) {
      this.tooltip.remove();
    }
    if (this.svg) {
      this.svg.remove();
    }
  }
}

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
  module.exports = BaseChart;
}

