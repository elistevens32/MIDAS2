/**
 * Trust Meter Chart - Live vs Backtest Equity Overlay
 * Phase 4.2: D3.js Visualization Implementation
 * 
 * Tab 7: Trust Meter - Dual line chart comparing live vs backtest equity
 * D3 Chart Type: Dual line chart with deviation tracking
 * 
 * Why It's Elite: Real-time validation that live trading matches backtest expectations.
 */

class TrustMeterChart extends BaseChart {
  constructor(options = {}) {
    super(options);
    this.xScale = null;
    this.yScale = null;
    this.backtestLine = null;
    this.liveLine = null;
    this.deviation = null;
  }

  /**
   * Update chart with new data
   */
  update() {
    if (!this.data) {
      this.clear();
      this.showEmptyState();
      return;
    }

    this.clear();
    this.render();
  }

  /**
   * Render the Trust Meter chart
   */
  render() {
    if (!this.g) return;

    const backtestEquity = this.data.equityCurve || [];
    const liveEquity = this.data.liveEquity || this.data.shadowMode?.liveEquity || [];

    if (backtestEquity.length === 0) {
      this.showEmptyState();
      return;
    }

    // Calculate dimensions
    const chartWidth = this.width - this.margin.left - this.margin.right;
    const chartHeight = this.height - this.margin.top - this.margin.bottom;

    // Combine dates from both series
    const allDates = [
      ...backtestEquity.map(d => new Date(d.date)),
      ...liveEquity.map(d => new Date(d.date))
    ];
    const dateExtent = d3.extent(allDates);

    // Combine equity values
    const allEquity = [
      ...backtestEquity.map(d => d.equity || d.value || 0),
      ...liveEquity.map(d => d.equity || d.value || 0)
    ];
    const equityExtent = d3.extent(allEquity);
    const equityPadding = (equityExtent[1] - equityExtent[0]) * 0.1 || Math.abs(equityExtent[0]) * 0.1 || 1000;

    // Create scales
    this.xScale = d3.scaleTime()
      .domain(dateExtent)
      .range([0, chartWidth]);

    this.yScale = d3.scaleLinear()
      .domain([equityExtent[0] - equityPadding, equityExtent[1] + equityPadding])
      .range([chartHeight, 0])
      .nice();

    // Create line generators
    const line = d3.line()
      .x(d => this.xScale(new Date(d.date)))
      .y(d => this.yScale(d.equity || d.value || 0))
      .curve(d3.curveMonotoneX);

    // Draw backtest equity line
    if (backtestEquity.length > 0) {
      this.backtestLine = this.g.append('path')
        .datum(backtestEquity)
        .attr('class', 'backtest-line')
        .attr('fill', 'none')
        .attr('stroke', '#4a90e2')
        .attr('stroke-width', 2)
        .attr('d', line);
    }

    // Draw live equity line
    if (liveEquity.length > 0) {
      this.liveLine = this.g.append('path')
        .datum(liveEquity)
        .attr('class', 'live-line')
        .attr('fill', 'none')
        .attr('stroke', '#ff6b6b')
        .attr('stroke-width', 2)
        .attr('stroke-dasharray', '5,5')
        .attr('d', line);
    }

    // Calculate and display deviation
    this.calculateDeviation(backtestEquity, liveEquity);

    // Add deviation shading
    this.addDeviationShading(backtestEquity, liveEquity, chartWidth, chartHeight);

    // Add axes
    this.addAxes(chartWidth, chartHeight);

    // Add legend
    this.addLegend(chartWidth);

    // Add watermark
    this.addWatermark();
  }

  /**
   * Calculate deviation between backtest and live
   */
  calculateDeviation(backtestEquity, liveEquity) {
    if (liveEquity.length === 0) {
      this.deviation = null;
      return;
    }

    // Find matching dates and calculate deviation
    const deviations = [];
    liveEquity.forEach(livePoint => {
      const liveDate = new Date(livePoint.date);
      const backtestPoint = backtestEquity.find(bt => {
        const btDate = new Date(bt.date);
        return Math.abs(btDate - liveDate) < 86400000; // Within 1 day
      });

      if (backtestPoint) {
        const backtestValue = backtestPoint.equity || backtestPoint.value || 0;
        const liveValue = livePoint.equity || livePoint.value || 0;
        const deviation = ((liveValue - backtestValue) / backtestValue) * 100;
        deviations.push(deviation);
      }
    });

    if (deviations.length > 0) {
      this.deviation = {
        mean: d3.mean(deviations),
        max: d3.max(deviations),
        min: d3.min(deviations),
        current: deviations[deviations.length - 1]
      };
    } else {
      this.deviation = null;
    }

    // Update trust meter banner
    this.updateTrustMeterBanner();
  }

  /**
   * Add deviation shading
   */
  addDeviationShading(backtestEquity, liveEquity, chartWidth, chartHeight) {
    if (liveEquity.length === 0) return;

    // Create area between lines
    const area = d3.area()
      .x(d => this.xScale(new Date(d.date)))
      .y0(d => {
        const livePoint = liveEquity.find(lp => {
          const lpDate = new Date(lp.date);
          const dDate = new Date(d.date);
          return Math.abs(lpDate - dDate) < 86400000;
        });
        if (livePoint) {
          return this.yScale(livePoint.equity || livePoint.value || 0);
        }
        return this.yScale(d.equity || d.value || 0);
      })
      .y1(d => this.yScale(d.equity || d.value || 0))
      .curve(d3.curveMonotoneX);

    // Only shade where we have live data
    const shadedData = backtestEquity.filter(bt => {
      const btDate = new Date(bt.date);
      return liveEquity.some(lp => {
        const lpDate = new Date(lp.date);
        return Math.abs(lpDate - btDate) < 86400000;
      });
    });

    if (shadedData.length > 0) {
      this.g.append('path')
        .datum(shadedData)
        .attr('class', 'deviation-area')
        .attr('fill', 'rgba(255, 107, 107, 0.2)')
        .attr('d', area)
        .lower();
    }
  }

  /**
   * Add axes
   */
  addAxes(chartWidth, chartHeight) {
    // X-axis (date)
    this.g.append('g')
      .attr('transform', `translate(0, ${chartHeight})`)
      .call(d3.axisBottom(this.xScale).ticks(6))
      .selectAll('text')
      .style('font-size', '10px');

    // Y-axis (equity)
    this.g.append('g')
      .call(d3.axisLeft(this.yScale).tickFormat(d3.format('$,.0f')))
      .selectAll('text')
      .style('font-size', '10px');

    // Axis labels
    this.g.append('text')
      .attr('transform', `translate(${chartWidth / 2}, ${chartHeight + 40})`)
      .style('text-anchor', 'middle')
      .style('font-size', '12px')
      .text('Date');

    this.g.append('text')
      .attr('transform', 'rotate(-90)')
      .attr('y', 0 - this.margin.left)
      .attr('x', 0 - (chartHeight / 2))
      .attr('dy', '1em')
      .style('text-anchor', 'middle')
      .style('font-size', '12px')
      .text('Equity ($)');
  }

  /**
   * Add legend
   */
  addLegend(chartWidth) {
    const legendX = chartWidth - 150;
    const legendY = 20;

    // Backtest line
    this.g.append('line')
      .attr('x1', legendX)
      .attr('x2', legendX + 30)
      .attr('y1', legendY)
      .attr('y2', legendY)
      .attr('stroke', '#4a90e2')
      .attr('stroke-width', 2);

    this.g.append('text')
      .attr('x', legendX + 35)
      .attr('y', legendY + 4)
      .attr('font-size', '11px')
      .text('Backtest');

    // Live line
    this.g.append('line')
      .attr('x1', legendX)
      .attr('x2', legendX + 30)
      .attr('y1', legendY + 20)
      .attr('y2', legendY + 20)
      .attr('stroke', '#ff6b6b')
      .attr('stroke-width', 2)
      .attr('stroke-dasharray', '5,5');

    this.g.append('text')
      .attr('x', legendX + 35)
      .attr('y', legendY + 24)
      .attr('font-size', '11px')
      .text('Live');
  }

  /**
   * Update Trust Meter banner
   */
  updateTrustMeterBanner() {
    const banner = document.getElementById('trust-meter-banner');
    if (!banner) return;

    if (!this.deviation) {
      banner.innerHTML = `
        <div class="alert alert-info mb-0">
          <i class="fas fa-info-circle"></i>
          <strong>Trust Meter:</strong> No live trading data available for comparison.
        </div>
      `;
      return;
    }

    const currentDev = this.deviation.current;
    const meanDev = this.deviation.mean;
    const alertLevel = Math.abs(currentDev) > 15 ? 'danger' : Math.abs(currentDev) > 10 ? 'warning' : 'success';

    banner.innerHTML = `
      <div class="alert alert-${alertLevel} mb-0">
        <i class="fas fa-${alertLevel === 'danger' ? 'exclamation-triangle' : alertLevel === 'warning' ? 'exclamation-circle' : 'check-circle'}"></i>
        <strong>Trust Meter:</strong> 
        Current Deviation: <strong>${currentDev >= 0 ? '+' : ''}${currentDev.toFixed(2)}%</strong> | 
        Mean Deviation: <strong>${meanDev >= 0 ? '+' : ''}${meanDev.toFixed(2)}%</strong> | 
        Max Deviation: <strong>${this.deviation.max >= 0 ? '+' : ''}${this.deviation.max.toFixed(2)}%</strong>
        ${Math.abs(currentDev) > 15 ? ' <span class="badge badge-danger">ALERT: Significant Deviation Detected</span>' : ''}
      </div>
    `;
  }

  /**
   * Show empty state
   */
  showEmptyState() {
    if (!this.g) return;

    this.g.append('text')
      .attr('x', (this.width - this.margin.left - this.margin.right) / 2)
      .attr('y', (this.height - this.margin.top - this.margin.bottom) / 2)
      .attr('text-anchor', 'middle')
      .attr('dominant-baseline', 'middle')
      .attr('fill', '#999')
      .attr('font-size', '14px')
      .text('No equity curve data available');
  }

  /**
   * Get X scale
   */
  getXScale() {
    return this.xScale;
  }

  /**
   * Get Y scale
   */
  getYScale() {
    return this.yScale;
  }
}

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
  module.exports = TrustMeterChart;
}

