/**
 * What-If Lab Chart - Equity Curve Comparison
 * Phase 4.2: D3.js Visualization Implementation
 * 
 * Tab 9: What-If Lab - Multiple equity curves comparison
 * D3 Chart Type: Multi-line chart with parameter modification
 * 
 * Why It's Elite: Instantly see how parameter changes affect performance.
 */

class WhatIfChart extends BaseChart {
  constructor(options = {}) {
    super(options);
    this.xScale = null;
    this.yScale = null;
    this.equityCurves = []; // Array of {name, data, color}
    this.baseCurve = null;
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

    // Initialize with base curve
    if (this.data.equityCurve && this.data.equityCurve.length > 0) {
      this.baseCurve = {
        name: 'Base Case',
        data: this.data.equityCurve,
        color: '#4a90e2'
      };
      if (this.equityCurves.length === 0) {
        this.equityCurves = [this.baseCurve];
      }
    }

    this.clear();
    this.render();
  }

  /**
   * Render the What-If chart
   */
  render() {
    if (!this.g || this.equityCurves.length === 0) {
      this.showEmptyState();
      return;
    }

    // Calculate dimensions
    const chartWidth = this.width - this.margin.left - this.margin.right;
    const chartHeight = this.height - this.margin.top - this.margin.bottom;

    // Get all dates and equity values
    const allDates = [];
    const allEquity = [];

    this.equityCurves.forEach(curve => {
      curve.data.forEach(point => {
        allDates.push(new Date(point.date));
        allEquity.push(point.equity || point.value || 0);
      });
    });

    const dateExtent = d3.extent(allDates);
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

    // Create line generator
    const line = d3.line()
      .x(d => this.xScale(new Date(d.date)))
      .y(d => this.yScale(d.equity || d.value || 0))
      .curve(d3.curveMonotoneX);

    // Draw equity curves
    this.equityCurves.forEach((curve, index) => {
      const path = this.g.append('path')
        .datum(curve.data)
        .attr('class', `equity-curve-${index}`)
        .attr('fill', 'none')
        .attr('stroke', curve.color)
        .attr('stroke-width', index === 0 ? 2 : 1.5) // Base case is thicker
        .attr('stroke-dasharray', index === 0 ? 'none' : '5,5') // Base case is solid
        .attr('opacity', 0.8)
        .attr('d', line);

      // Add hover interaction
      path.on('mouseover', (event) => {
        d3.select(event.currentTarget)
          .attr('stroke-width', 3)
          .attr('opacity', 1);
      })
      .on('mouseout', (event) => {
        d3.select(event.currentTarget)
          .attr('stroke-width', index === 0 ? 2 : 1.5)
          .attr('opacity', 0.8);
      });
    });

    // Add axes
    this.addAxes(chartWidth, chartHeight);

    // Add legend
    this.addLegend(chartWidth);

    // Add watermark
    this.addWatermark();
  }

  /**
   * Add a new equity curve (from What-If scenario)
   */
  addEquityCurve(name, data, color = null) {
    if (!color) {
      // Generate color from palette
      const colors = ['#ff6b6b', '#4ecdc4', '#ffe66d', '#95e1d3', '#f38181', '#aa96da'];
      color = colors[this.equityCurves.length % colors.length];
    }

    const newCurve = {
      name: name,
      data: data,
      color: color
    };

    this.equityCurves.push(newCurve);
    this.update();
  }

  /**
   * Remove an equity curve
   */
  removeEquityCurve(name) {
    this.equityCurves = this.equityCurves.filter(curve => curve.name !== name);
    this.update();
  }

  /**
   * Clear all curves except base
   */
  clearScenarios() {
    if (this.baseCurve) {
      this.equityCurves = [this.baseCurve];
    } else {
      this.equityCurves = [];
    }
    this.update();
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
    const legendX = chartWidth - 200;
    const legendY = 20;

    this.equityCurves.forEach((curve, index) => {
      const yPos = legendY + (index * 25);

      // Line
      this.g.append('line')
        .attr('x1', legendX)
        .attr('x2', legendX + 30)
        .attr('y1', yPos)
        .attr('y2', yPos)
        .attr('stroke', curve.color)
        .attr('stroke-width', index === 0 ? 2 : 1.5)
        .attr('stroke-dasharray', index === 0 ? 'none' : '5,5');

      // Label
      this.g.append('text')
        .attr('x', legendX + 35)
        .attr('y', yPos + 4)
        .attr('font-size', '11px')
        .text(curve.name);
    });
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
      .text('No equity curve data available. Run a What-If scenario to compare.');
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
  module.exports = WhatIfChart;
}

