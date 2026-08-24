/**
 * Monte Carlo Simulation Chart
 * Phase 4.2: D3.js Visualization Implementation
 * 
 * Tab 6: Monte Carlo Lab - 10,000 simulations visualization
 * D3 Chart Type: Distribution histogram + confidence intervals
 * 
 * Why It's Elite: See the full distribution of possible outcomes, not just one backtest.
 */

class MonteCarloChart extends BaseChart {
  constructor(options = {}) {
    super(options);
    this.xScale = null;
    this.yScale = null;
    this.simulations = [];
    this.confidenceIntervals = null;
  }

  /**
   * Update chart with new data
   */
  update() {
    if (!this.data || !this.data.monteCarlo) {
      this.clear();
      this.showEmptyState();
      return;
    }

    this.clear();
    this.render();
  }

  /**
   * Render the Monte Carlo simulation chart
   */
  render() {
    if (!this.g || !this.data.monteCarlo) return;

    const monteCarloData = this.data.monteCarlo;
    this.simulations = monteCarloData.simulations || [];
    
    if (this.simulations.length === 0) {
      this.showEmptyState();
      return;
    }

    // Calculate dimensions
    const chartWidth = this.width - this.margin.left - this.margin.right;
    const chartHeight = this.height - this.margin.top - this.margin.bottom;

    // Create histogram bins
    const finalValues = this.simulations.map(s => s.finalEquity || s.finalValue || 0);
    const bins = d3.histogram()
      .domain(d3.extent(finalValues))
      .thresholds(30)(finalValues);

    // Create scales
    this.xScale = d3.scaleLinear()
      .domain(d3.extent(finalValues))
      .range([0, chartWidth])
      .nice();

    const maxBinCount = d3.max(bins, d => d.length);
    this.yScale = d3.scaleLinear()
      .domain([0, maxBinCount])
      .range([chartHeight, 0])
      .nice();

    // Draw histogram bars
    const bars = this.g.selectAll('.mc-bar')
      .data(bins)
      .enter()
      .append('rect')
      .attr('class', 'mc-bar')
      .attr('x', d => this.xScale(d.x0))
      .attr('width', d => this.xScale(d.x1) - this.xScale(d.x0) - 1)
      .attr('y', d => this.yScale(d.length))
      .attr('height', d => chartHeight - this.yScale(d.length))
      .attr('fill', '#4a90e2')
      .attr('opacity', 0.7)
      .on('mouseover', (event, d) => {
        this.showBinTooltip(event, d);
      })
      .on('mousemove', (event) => {
        BaseChart.moveTooltip(event);
      })
      .on('mouseout', () => {
        BaseChart.hideTooltip();
      });

    // Calculate and draw confidence intervals
    this.drawConfidenceIntervals(finalValues, chartWidth, chartHeight);

    // Draw mean line
    const mean = d3.mean(finalValues);
    this.g.append('line')
      .attr('x1', this.xScale(mean))
      .attr('x2', this.xScale(mean))
      .attr('y1', 0)
      .attr('y2', chartHeight)
      .attr('stroke', '#28a745')
      .attr('stroke-width', 2)
      .attr('stroke-dasharray', '5,5');

    this.g.append('text')
      .attr('x', this.xScale(mean))
      .attr('y', -5)
      .attr('text-anchor', 'middle')
      .attr('font-size', '11px')
      .attr('font-weight', 'bold')
      .attr('fill', '#28a745')
      .text(`Mean: $${mean.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`);

    // Draw median line
    const median = d3.median(finalValues);
    this.g.append('line')
      .attr('x1', this.xScale(median))
      .attr('x2', this.xScale(median))
      .attr('y1', 0)
      .attr('y2', chartHeight)
      .attr('stroke', '#ffc107')
      .attr('stroke-width', 2)
      .attr('stroke-dasharray', '3,3');

    this.g.append('text')
      .attr('x', this.xScale(median))
      .attr('y', chartHeight + 15)
      .attr('text-anchor', 'middle')
      .attr('font-size', '11px')
      .attr('font-weight', 'bold')
      .attr('fill', '#ffc107')
      .text(`Median: $${median.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`);

    // Add axes
    this.addAxes(chartWidth, chartHeight);

    // Add statistics panel
    this.addStatisticsPanel(monteCarloData, finalValues);

    // Add watermark
    this.addWatermark();
  }

  /**
   * Draw confidence intervals
   */
  drawConfidenceIntervals(finalValues, chartWidth, chartHeight) {
    const sorted = finalValues.slice().sort((a, b) => a - b);
    
    // Calculate percentiles
    const percentiles = {
      p5: d3.quantile(sorted, 0.05),
      p25: d3.quantile(sorted, 0.25),
      p75: d3.quantile(sorted, 0.75),
      p95: d3.quantile(sorted, 0.95)
    };

    // Draw 90% confidence interval (5th to 95th percentile)
    this.g.append('rect')
      .attr('x', this.xScale(percentiles.p5))
      .attr('width', this.xScale(percentiles.p95) - this.xScale(percentiles.p5))
      .attr('y', 0)
      .attr('height', chartHeight)
      .attr('fill', 'rgba(255, 193, 7, 0.2)')
      .attr('stroke', '#ffc107')
      .attr('stroke-width', 1)
      .attr('stroke-dasharray', '3,3')
      .lower();

    // Draw 50% confidence interval (25th to 75th percentile)
    this.g.append('rect')
      .attr('x', this.xScale(percentiles.p25))
      .attr('width', this.xScale(percentiles.p75) - this.xScale(percentiles.p25))
      .attr('y', 0)
      .attr('height', chartHeight)
      .attr('fill', 'rgba(40, 167, 69, 0.3)')
      .attr('stroke', '#28a745')
      .attr('stroke-width', 1)
      .lower();

    // Add percentile labels
    this.g.append('text')
      .attr('x', this.xScale(percentiles.p5))
      .attr('y', chartHeight + 30)
      .attr('text-anchor', 'middle')
      .attr('font-size', '9px')
      .attr('fill', '#666')
      .text('5%');

    this.g.append('text')
      .attr('x', this.xScale(percentiles.p95))
      .attr('y', chartHeight + 30)
      .attr('text-anchor', 'middle')
      .attr('font-size', '9px')
      .attr('fill', '#666')
      .text('95%');
  }

  /**
   * Add statistics panel
   */
  addStatisticsPanel(monteCarloData, finalValues) {
    const sorted = finalValues.slice().sort((a, b) => a - b);
    const mean = d3.mean(finalValues);
    const median = d3.median(finalValues);
    const stdDev = d3.deviation(finalValues);
    const min = d3.min(finalValues);
    const max = d3.max(finalValues);
    
    // Calculate VaR (Value at Risk) - 5th percentile
    const var5 = d3.quantile(sorted, 0.05);
    const var1 = d3.quantile(sorted, 0.01);
    
    // Calculate ruin probability (probability of ending below starting equity)
    const startingEquity = monteCarloData.startingEquity || this.data.backtest?.startingEquity || 100000;
    const ruinCount = finalValues.filter(v => v < startingEquity * 0.5).length; // Ruin = below 50% of starting
    const ruinProbability = (ruinCount / finalValues.length) * 100;

    // Update statistics display (if container exists)
    const statsContainer = document.getElementById('monte-carlo-stats');
    if (statsContainer) {
      statsContainer.innerHTML = `
        <div class="row">
          <div class="col-md-3">
            <div class="metric-card text-center">
              <div class="metric-label text-muted small">Mean</div>
              <div class="metric-value h5">$${mean.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</div>
            </div>
          </div>
          <div class="col-md-3">
            <div class="metric-card text-center">
              <div class="metric-label text-muted small">Median</div>
              <div class="metric-value h5">$${median.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</div>
            </div>
          </div>
          <div class="col-md-3">
            <div class="metric-card text-center">
              <div class="metric-label text-muted small">VaR (5%)</div>
              <div class="metric-value h5 text-danger">$${var5.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</div>
            </div>
          </div>
          <div class="col-md-3">
            <div class="metric-card text-center">
              <div class="metric-label text-muted small">Ruin Probability</div>
              <div class="metric-value h5 ${ruinProbability > 10 ? 'text-danger' : ruinProbability > 5 ? 'text-warning' : 'text-success'}">
                ${ruinProbability.toFixed(2)}%
              </div>
            </div>
          </div>
        </div>
        <div class="row mt-3">
          <div class="col-md-3">
            <div class="metric-card text-center">
              <div class="metric-label text-muted small">Std Dev</div>
              <div class="metric-value h6">$${stdDev.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</div>
            </div>
          </div>
          <div class="col-md-3">
            <div class="metric-card text-center">
              <div class="metric-label text-muted small">Min</div>
              <div class="metric-value h6 text-danger">$${min.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</div>
            </div>
          </div>
          <div class="col-md-3">
            <div class="metric-card text-center">
              <div class="metric-label text-muted small">Max</div>
              <div class="metric-value h6 text-success">$${max.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</div>
            </div>
          </div>
          <div class="col-md-3">
            <div class="metric-card text-center">
              <div class="metric-label text-muted small">Simulations</div>
              <div class="metric-value h6">${finalValues.length.toLocaleString()}</div>
            </div>
          </div>
        </div>
      `;
    }
  }

  /**
   * Add axes
   */
  addAxes(chartWidth, chartHeight) {
    // X-axis (final equity)
    this.g.append('g')
      .attr('transform', `translate(0, ${chartHeight})`)
      .call(d3.axisBottom(this.xScale).tickFormat(d3.format('$,.0f')))
      .selectAll('text')
      .style('font-size', '10px');

    // Y-axis (frequency)
    this.g.append('g')
      .call(d3.axisLeft(this.yScale))
      .selectAll('text')
      .style('font-size', '10px');

    // Axis labels
    this.g.append('text')
      .attr('transform', `translate(${chartWidth / 2}, ${chartHeight + 40})`)
      .style('text-anchor', 'middle')
      .style('font-size', '12px')
      .text('Final Equity ($)');

    this.g.append('text')
      .attr('transform', 'rotate(-90)')
      .attr('y', 0 - this.margin.left)
      .attr('x', 0 - (chartHeight / 2))
      .attr('dy', '1em')
      .style('text-anchor', 'middle')
      .style('font-size', '12px')
      .text('Frequency');
  }

  /**
   * Show tooltip for histogram bin
   */
  showBinTooltip(event, d) {
    const range = `$${d.x0.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })} - $${d.x1.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
    const percentage = ((d.length / this.simulations.length) * 100).toFixed(2);
    
    const content = `
      <div><strong>Range: ${range}</strong></div>
      <div>Count: ${d.length}</div>
      <div>Percentage: ${percentage}%</div>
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
      .text('No Monte Carlo simulation data available. Run Monte Carlo analysis to generate results.');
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
  module.exports = MonteCarloChart;
}

