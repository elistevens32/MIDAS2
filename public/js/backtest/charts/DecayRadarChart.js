/**
 * Decay Radar Chart - 90-Day Rolling Metrics vs Original
 * Phase 4.2: D3.js Visualization Implementation
 * 
 * Tab 8: Decay Radar - Dual line chart showing metric decay over time
 * D3 Chart Type: Dual line chart with decay alerts
 * 
 * Why It's Elite: Catch edge decay before it kills your account.
 */

class DecayRadarChart extends BaseChart {
  constructor(options = {}) {
    super(options);
    this.xScale = null;
    this.yScale = null;
    this.metricType = options.metricType || 'sharpe'; // 'sharpe', 'cagr', 'winRate'
    this.originalValue = null;
    this.decayAlerts = [];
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
   * Render the Decay Radar chart
   */
  render() {
    if (!this.g) return;

    // Get rolling metrics data
    const rollingSharpe = this.data.rollingSharpe || [];
    const rollingCAGR = this.data.rollingCAGR || [];
    
    let rollingData = [];
    let originalValue = null;

    switch (this.metricType) {
      case 'sharpe':
        rollingData = rollingSharpe.map(d => ({
          date: d.date,
          value: d.sharpe || d.value || 0
        }));
        originalValue = rollingData.length > 0 ? rollingData[0].value : null;
        break;
      case 'cagr':
        rollingData = rollingCAGR.map(d => ({
          date: d.date,
          value: d.cagr || d.value || 0
        }));
        originalValue = rollingData.length > 0 ? rollingData[0].value : null;
        break;
      default:
        rollingData = rollingSharpe.map(d => ({
          date: d.date,
          value: d.sharpe || d.value || 0
        }));
        originalValue = rollingData.length > 0 ? rollingData[0].value : null;
    }

    if (rollingData.length === 0) {
      this.showEmptyState();
      return;
    }

    this.originalValue = originalValue;

    // Calculate dimensions
    const chartWidth = this.width - this.margin.left - this.margin.right;
    const chartHeight = this.height - this.margin.top - this.margin.bottom;

    // Create scales
    const dateExtent = d3.extent(rollingData, d => new Date(d.date));
    this.xScale = d3.scaleTime()
      .domain(dateExtent)
      .range([0, chartWidth]);

    const valueExtent = d3.extent(rollingData, d => d.value);
    const valuePadding = (valueExtent[1] - valueExtent[0]) * 0.1 || Math.abs(valueExtent[0]) * 0.1 || 0.1;
    this.yScale = d3.scaleLinear()
      .domain([valueExtent[0] - valuePadding, valueExtent[1] + valuePadding])
      .range([chartHeight, 0])
      .nice();

    // Draw original value reference line
    if (originalValue !== null) {
      this.g.append('line')
        .attr('x1', 0)
        .attr('x2', chartWidth)
        .attr('y1', this.yScale(originalValue))
        .attr('y2', this.yScale(originalValue))
        .attr('stroke', '#28a745')
        .attr('stroke-width', 2)
        .attr('stroke-dasharray', '5,5')
        .attr('opacity', 0.7);

      this.g.append('text')
        .attr('x', chartWidth - 10)
        .attr('y', this.yScale(originalValue) - 5)
        .attr('text-anchor', 'end')
        .attr('font-size', '11px')
        .attr('font-weight', 'bold')
        .attr('fill', '#28a745')
        .text(`Original: ${this.formatValue(originalValue)}`);
    }

    // Draw 25% decay threshold line
    if (originalValue !== null) {
      const decay25Threshold = originalValue * 0.75; // 25% decay
      this.g.append('line')
        .attr('x1', 0)
        .attr('x2', chartWidth)
        .attr('y1', this.yScale(decay25Threshold))
        .attr('y2', this.yScale(decay25Threshold))
        .attr('stroke', '#dc3545')
        .attr('stroke-width', 1)
        .attr('stroke-dasharray', '3,3')
        .attr('opacity', 0.5);

      this.g.append('text')
        .attr('x', chartWidth - 10)
        .attr('y', this.yScale(decay25Threshold) - 5)
        .attr('text-anchor', 'end')
        .attr('font-size', '10px')
        .attr('fill', '#dc3545')
        .text('25% Decay Threshold');
    }

    // Create line generator
    const line = d3.line()
      .x(d => this.xScale(new Date(d.date)))
      .y(d => this.yScale(d.value))
      .curve(d3.curveMonotoneX);

    // Draw rolling metric line
    this.g.append('path')
      .datum(rollingData)
      .attr('class', 'rolling-metric-line')
      .attr('fill', 'none')
      .attr('stroke', '#4a90e2')
      .attr('stroke-width', 2)
      .attr('d', line);

    // Draw decay alerts
    this.detectDecayAlerts(rollingData, originalValue);

    // Add axes
    this.addAxes(chartWidth, chartHeight);

    // Add metric selector
    this.addMetricSelector();

    // Add watermark
    this.addWatermark();
  }

  /**
   * Detect decay alerts (drops exceeding 25%)
   */
  detectDecayAlerts(rollingData, originalValue) {
    if (!originalValue || originalValue === 0) return;

    this.decayAlerts = [];
    const decay25Threshold = originalValue * 0.75;

    rollingData.forEach((point, index) => {
      const decay = ((originalValue - point.value) / originalValue) * 100;
      if (decay > 25) {
        this.decayAlerts.push({
          date: point.date,
          value: point.value,
          decay: decay
        });

        // Draw alert marker
        this.g.append('circle')
          .attr('cx', this.xScale(new Date(point.date)))
          .attr('cy', this.yScale(point.value))
          .attr('r', 5)
          .attr('fill', '#dc3545')
          .attr('stroke', '#fff')
          .attr('stroke-width', 2);
      }
    });

    // Update alert display
    this.updateDecayAlerts();
  }

  /**
   * Update decay alerts display
   */
  updateDecayAlerts() {
    const alertsContainer = document.getElementById('decay-alerts');
    if (!alertsContainer) return;

    if (this.decayAlerts.length === 0) {
      alertsContainer.innerHTML = `
        <div class="alert alert-success mb-0">
          <i class="fas fa-check-circle"></i>
          <strong>No Decay Alerts:</strong> All rolling metrics are within acceptable range (>75% of original).
        </div>
      `;
      return;
    }

    const latestAlert = this.decayAlerts[this.decayAlerts.length - 1];
    const alertLevel = latestAlert.decay > 50 ? 'danger' : 'warning';

    alertsContainer.innerHTML = `
      <div class="alert alert-${alertLevel} mb-0">
        <i class="fas fa-exclamation-triangle"></i>
        <strong>Decay Alert:</strong> 
        ${this.decayAlerts.length} period(s) detected with >25% decay from original value.
        Latest: <strong>${latestAlert.decay.toFixed(1)}%</strong> decay on ${new Date(latestAlert.date).toLocaleDateString()}.
        ${latestAlert.decay > 50 ? ' <span class="badge badge-danger">CRITICAL: >50% Decay</span>' : ''}
      </div>
    `;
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

    // Y-axis (metric value)
    this.g.append('g')
      .call(d3.axisLeft(this.yScale).tickFormat(d => this.formatValue(d)))
      .selectAll('text')
      .style('font-size', '10px');

    // Axis labels
    this.g.append('text')
      .attr('transform', `translate(${chartWidth / 2}, ${chartHeight + 40})`)
      .style('text-anchor', 'middle')
      .style('font-size', '12px')
      .text('Date (90-Day Rolling Window)');

    this.g.append('text')
      .attr('transform', 'rotate(-90)')
      .attr('y', 0 - this.margin.left)
      .attr('x', 0 - (chartHeight / 2))
      .attr('dy', '1em')
      .style('text-anchor', 'middle')
      .style('font-size', '12px')
      .text(this.getYAxisLabel());
  }

  /**
   * Get Y-axis label
   */
  getYAxisLabel() {
    switch (this.metricType) {
      case 'sharpe':
        return 'Rolling Sharpe Ratio';
      case 'cagr':
        return 'Rolling CAGR (%)';
      case 'winRate':
        return 'Rolling Win Rate (%)';
      default:
        return 'Metric Value';
    }
  }

  /**
   * Format value for display
   */
  formatValue(value) {
    switch (this.metricType) {
      case 'sharpe':
        return value.toFixed(2);
      case 'cagr':
        return (value * 100).toFixed(2) + '%';
      case 'winRate':
        return (value * 100).toFixed(1) + '%';
      default:
        return value.toFixed(2);
    }
  }

  /**
   * Add metric selector
   */
  addMetricSelector() {
    // Metric selector is handled in the UI
  }

  /**
   * Set metric type and re-render
   */
  setMetricType(metricType) {
    this.metricType = metricType;
    if (this.data) {
      this.update();
    }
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
      .text('No rolling metrics data available');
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
  module.exports = DecayRadarChart;
}

