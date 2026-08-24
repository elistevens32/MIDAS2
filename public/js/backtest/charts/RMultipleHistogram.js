/**
 * R-Multiple Distribution Histogram
 * Phase 4.2: D3.js Visualization Implementation
 * 
 * Tab 10: R-Multiple Analysis - R-Multiple distribution visualization
 * D3 Chart Type: Histogram with category breakdown
 * 
 * Why It's Elite: See the true risk-reward profile of your strategy.
 */

class RMultipleHistogram extends BaseChart {
  constructor(options = {}) {
    super(options);
    this.xScale = null;
    this.yScale = null;
    this.rMultiples = [];
  }

  /**
   * Update chart with new data
   */
  update() {
    if (!this.data || !this.data.trades) {
      this.clear();
      this.showEmptyState();
      return;
    }

    // Extract R-Multiples from trades
    this.rMultiples = this.data.trades
      .filter(t => t.rMultiple !== null && t.rMultiple !== undefined)
      .map(t => t.rMultiple);

    if (this.rMultiples.length === 0) {
      this.clear();
      this.showEmptyState();
      return;
    }

    this.clear();
    this.render();
  }

  /**
   * Render the R-Multiple histogram
   */
  render() {
    if (!this.g || this.rMultiples.length === 0) return;

    // Calculate dimensions
    const chartWidth = this.width - this.margin.left - this.margin.right;
    const chartHeight = this.height - this.margin.top - this.margin.bottom;

    // Create histogram bins
    const bins = d3.histogram()
      .domain(d3.extent(this.rMultiples))
      .thresholds(30)(this.rMultiples);

    // Create scales
    this.xScale = d3.scaleLinear()
      .domain(d3.extent(this.rMultiples))
      .range([0, chartWidth])
      .nice();

    const maxBinCount = d3.max(bins, d => d.length);
    this.yScale = d3.scaleLinear()
      .domain([0, maxBinCount])
      .range([chartHeight, 0])
      .nice();

    // Color scale based on R-Multiple value
    const colorScale = d3.scaleSequential(d3.interpolateRdYlGn)
      .domain([d3.min(this.rMultiples), d3.max(this.rMultiples)]);

    // Draw histogram bars
    const bars = this.g.selectAll('.r-multiple-bar')
      .data(bins)
      .enter()
      .append('rect')
      .attr('class', 'r-multiple-bar')
      .attr('x', d => this.xScale(d.x0))
      .attr('width', d => Math.max(0, this.xScale(d.x1) - this.xScale(d.x0) - 1))
      .attr('y', d => this.yScale(d.length))
      .attr('height', d => chartHeight - this.yScale(d.length))
      .attr('fill', d => {
        const avgR = (d.x0 + d.x1) / 2;
        return colorScale(avgR);
      })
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

    // Draw reference lines
    this.drawReferenceLines(chartWidth, chartHeight);

    // Add axes
    this.addAxes(chartWidth, chartHeight);

    // Add statistics
    this.addStatistics(chartWidth);

    // Add watermark
    this.addWatermark();
  }

  /**
   * Draw reference lines (R = 0, R = 1, R = 2, etc.)
   */
  drawReferenceLines(chartWidth, chartHeight) {
    const referenceValues = [0, 1, 2, 3, 5];

    referenceValues.forEach(r => {
      if (this.xScale.domain()[0] <= r && r <= this.xScale.domain()[1]) {
        this.g.append('line')
          .attr('x1', this.xScale(r))
          .attr('x2', this.xScale(r))
          .attr('y1', 0)
          .attr('y2', chartHeight)
          .attr('stroke', r === 0 ? '#666' : '#999')
          .attr('stroke-width', r === 0 ? 2 : 1)
          .attr('stroke-dasharray', r === 0 ? 'none' : '3,3')
          .attr('opacity', 0.5);

        if (r > 0) {
          this.g.append('text')
            .attr('x', this.xScale(r))
            .attr('y', chartHeight + 15)
            .attr('text-anchor', 'middle')
            .attr('font-size', '9px')
            .attr('fill', '#666')
            .text(`R=${r}`);
        }
      }
    });
  }

  /**
   * Add axes
   */
  addAxes(chartWidth, chartHeight) {
    // X-axis (R-Multiple)
    this.g.append('g')
      .attr('transform', `translate(0, ${chartHeight})`)
      .call(d3.axisBottom(this.xScale).tickFormat(d => d.toFixed(1)))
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
      .text('R-Multiple');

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
   * Add statistics
   */
  addStatistics(chartWidth) {
    const mean = d3.mean(this.rMultiples);
    const median = d3.median(this.rMultiples);
    const stdDev = d3.deviation(this.rMultiples);

    // Draw mean line
    this.g.append('line')
      .attr('x1', this.xScale(mean))
      .attr('x2', this.xScale(mean))
      .attr('y1', 0)
      .attr('y2', this.height - this.margin.top - this.margin.bottom)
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
      .text(`Mean: ${mean.toFixed(2)}R`);

    // Update statistics display
    const statsContainer = document.getElementById('r-multiple-stats');
    if (statsContainer) {
      statsContainer.innerHTML = `
        <div class="row">
          <div class="col-md-3">
            <div class="metric-card text-center">
              <div class="metric-label text-muted small">Average R-Multiple</div>
              <div class="metric-value h5">${mean.toFixed(2)}R</div>
            </div>
          </div>
          <div class="col-md-3">
            <div class="metric-card text-center">
              <div class="metric-label text-muted small">Median</div>
              <div class="metric-value h5">${median.toFixed(2)}R</div>
            </div>
          </div>
          <div class="col-md-3">
            <div class="metric-card text-center">
              <div class="metric-label text-muted small">Std Deviation</div>
              <div class="metric-value h5">${stdDev.toFixed(2)}R</div>
            </div>
          </div>
          <div class="col-md-3">
            <div class="metric-card text-center">
              <div class="metric-label text-muted small">Total Trades</div>
              <div class="metric-value h5">${this.rMultiples.length}</div>
            </div>
          </div>
        </div>
      `;
    }
  }

  /**
   * Show tooltip for histogram bin
   */
  showBinTooltip(event, d) {
    const range = `${d.x0.toFixed(2)}R - ${d.x1.toFixed(2)}R`;
    const percentage = ((d.length / this.rMultiples.length) * 100).toFixed(2);
    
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
      .text('No R-Multiple data available');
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
  module.exports = RMultipleHistogram;
}
