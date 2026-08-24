/**
 * Regime Bar Chart
 * Phase 4.2: D3.js Visualization Implementation
 * 
 * Tab 3: Regime Report - Returns by Regime (grouped bar chart)
 * D3 Chart Type: Grouped bar chart
 * 
 * Why It's Elite: See exactly when strategy dies by regime.
 */

class RegimeBarChart extends BaseChart {
  constructor(options = {}) {
    super(options);
    this.xScale = null;
    this.yScale = null;
    this.metricType = options.metricType || 'totalPnl'; // 'totalPnl', 'winRate', 'tradeCount', 'avgPnl'
  }

  /**
   * Update chart with new data
   */
  update() {
    if (!this.data || !this.data.regimeBreakdown) {
      this.clear();
      this.showEmptyState();
      return;
    }

    this.clear();
    this.render();
  }

  /**
   * Render the regime bar chart
   */
  render() {
    if (!this.g || !this.data.regimeBreakdown) return;

    const regimeData = this.data.regimeBreakdown;
    if (regimeData.length === 0) {
      this.showEmptyState();
      return;
    }

    // Calculate dimensions
    const chartWidth = this.width - this.margin.left - this.margin.right;
    const chartHeight = this.height - this.margin.top - this.margin.bottom;

    // Create scales
    this.xScale = d3.scaleBand()
      .domain(regimeData.map(d => d.regime))
      .range([0, chartWidth])
      .padding(0.2);

    // Determine metric to display
    const metricValues = regimeData.map(d => {
      switch (this.metricType) {
        case 'totalPnl':
          return d.totalPnl || 0;
        case 'winRate':
          return (d.winRate || 0) * 100; // Convert to percentage
        case 'tradeCount':
          return d.tradeCount || 0;
        case 'avgPnl':
          return d.avgPnl || 0;
        default:
          return d.totalPnl || 0;
      }
    });

    const metricExtent = d3.extent(metricValues);
    const metricPadding = (metricExtent[1] - metricExtent[0]) * 0.1 || Math.abs(metricExtent[0]) * 0.1 || 1;

    this.yScale = d3.scaleLinear()
      .domain([Math.min(0, metricExtent[0] - metricPadding), metricExtent[1] + metricPadding])
      .range([chartHeight, 0]);

    // Create color scale (green for positive, red for negative)
    const colorScale = d3.scaleSequential(d3.interpolateRdYlGn)
      .domain([metricExtent[0], metricExtent[1]]);

    // Draw bars
    const bars = this.g.selectAll('.regime-bar')
      .data(regimeData)
      .enter()
      .append('rect')
      .attr('class', 'regime-bar')
      .attr('x', d => this.xScale(d.regime))
      .attr('y', d => {
        const value = this.getMetricValue(d);
        return value >= 0 ? this.yScale(value) : this.yScale(0);
      })
      .attr('width', this.xScale.bandwidth())
      .attr('height', d => {
        const value = this.getMetricValue(d);
        return Math.abs(this.yScale(value) - this.yScale(0));
      })
      .attr('fill', d => {
        const value = this.getMetricValue(d);
        return colorScale(value);
      })
      .attr('stroke', '#fff')
      .attr('stroke-width', 1)
      .style('cursor', 'pointer')
      .on('mouseover', (event, d) => {
        this.showBarTooltip(event, d);
        d3.select(event.currentTarget).attr('stroke-width', 2).attr('stroke', '#000');
      })
      .on('mousemove', (event) => {
        BaseChart.moveTooltip(event);
      })
      .on('mouseout', (event) => {
        BaseChart.hideTooltip();
        d3.select(event.currentTarget).attr('stroke-width', 1).attr('stroke', '#fff');
      });

    // Add value labels on bars
    this.g.selectAll('.bar-label')
      .data(regimeData)
      .enter()
      .append('text')
      .attr('class', 'bar-label')
      .attr('x', d => this.xScale(d.regime) + this.xScale.bandwidth() / 2)
      .attr('y', d => {
        const value = this.getMetricValue(d);
        return value >= 0 ? this.yScale(value) - 5 : this.yScale(value) + 15;
      })
      .attr('text-anchor', 'middle')
      .attr('font-size', '10px')
      .attr('font-weight', 'bold')
      .attr('fill', d => {
        const value = this.getMetricValue(d);
        return Math.abs(value) > Math.abs(metricExtent[1] * 0.5) ? '#fff' : '#000';
      })
      .text(d => this.formatMetricValue(d));

    // Add zero line
    this.g.append('line')
      .attr('x1', 0)
      .attr('x2', chartWidth)
      .attr('y1', this.yScale(0))
      .attr('y2', this.yScale(0))
      .attr('stroke', '#666')
      .attr('stroke-width', 1)
      .attr('stroke-dasharray', '3,3')
      .attr('opacity', 0.5);

    // Add axes
    this.addAxes(chartWidth, chartHeight);

    // Add metric selector (if multiple metrics available)
    this.addMetricSelector();

    // Add watermark
    this.addWatermark();
  }

  /**
   * Get metric value for a regime
   */
  getMetricValue(d) {
    switch (this.metricType) {
      case 'totalPnl':
        return d.totalPnl || 0;
      case 'winRate':
        return (d.winRate || 0) * 100;
      case 'tradeCount':
        return d.tradeCount || 0;
      case 'avgPnl':
        return d.avgPnl || 0;
      default:
        return d.totalPnl || 0;
    }
  }

  /**
   * Format metric value for display
   */
  formatMetricValue(d) {
    const value = this.getMetricValue(d);
    switch (this.metricType) {
      case 'totalPnl':
      case 'avgPnl':
        return value >= 0 ? `+$${value.toFixed(0)}` : `-$${Math.abs(value).toFixed(0)}`;
      case 'winRate':
        return `${value.toFixed(1)}%`;
      case 'tradeCount':
        return value.toString();
      default:
        return value.toFixed(2);
    }
  }

  /**
   * Add axes
   */
  addAxes(chartWidth, chartHeight) {
    // X-axis (regimes)
    this.g.append('g')
      .attr('transform', `translate(0, ${chartHeight})`)
      .call(d3.axisBottom(this.xScale))
      .selectAll('text')
      .style('font-size', '10px')
      .attr('transform', 'rotate(-45)')
      .style('text-anchor', 'end');

    // Y-axis (metric values)
    const yAxisFormat = this.metricType === 'totalPnl' || this.metricType === 'avgPnl' 
      ? d3.format('$,.0f')
      : this.metricType === 'winRate'
      ? d => d + '%'
      : d3.format('d');

    this.g.append('g')
      .call(d3.axisLeft(this.yScale).tickFormat(yAxisFormat))
      .selectAll('text')
      .style('font-size', '10px');

    // Axis labels
    const yAxisLabel = this.getYAxisLabel();
    this.g.append('text')
      .attr('transform', 'rotate(-90)')
      .attr('y', 0 - this.margin.left)
      .attr('x', 0 - (chartHeight / 2))
      .attr('dy', '1em')
      .style('text-anchor', 'middle')
      .style('font-size', '12px')
      .text(yAxisLabel);
  }

  /**
   * Get Y-axis label based on metric type
   */
  getYAxisLabel() {
    switch (this.metricType) {
      case 'totalPnl':
        return 'Total P&L ($)';
      case 'winRate':
        return 'Win Rate (%)';
      case 'tradeCount':
        return 'Trade Count';
      case 'avgPnl':
        return 'Average P&L ($)';
      default:
        return 'Value';
    }
  }

  /**
   * Add metric selector
   */
  addMetricSelector() {
    // Create selector UI (can be enhanced with dropdown)
    // For now, we'll use the default metric type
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
   * Show tooltip for bar
   */
  showBarTooltip(event, d) {
    const content = `
      <div><strong>${d.regime}</strong></div>
      <div>Total P&L: $${(d.totalPnl || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
      <div>Average P&L: $${(d.avgPnl || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
      <div>Win Rate: ${((d.winRate || 0) * 100).toFixed(1)}%</div>
      <div>Trade Count: ${d.tradeCount || 0}</div>
    `;

    BaseChart.showTooltip(event, content);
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
      .text('No regime breakdown data available');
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
  module.exports = RegimeBarChart;
}

