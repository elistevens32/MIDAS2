/**
 * Parameter Stability Heatmap Chart
 * Phase 4.2: D3.js Visualization Implementation
 * 
 * Tab 2: Strategy DNA - Parameter Stability Heatmap
 * D3 Chart Type: 2D heatmap using d3.contour
 * 
 * Why It's Elite: Instantly spot curve-fitting by visualizing stable profit zones.
 */

class ParameterStabilityChart extends BaseChart {
  constructor(options = {}) {
    super(options);
    this.xScale = null;
    this.yScale = null;
    this.colorScale = null;
    this.param1Name = null;
    this.param2Name = null;
  }

  /**
   * Update chart with new data
   */
  update() {
    if (!this.data || !this.data.parameterStability) {
      this.clear();
      this.showEmptyState();
      return;
    }

    this.clear();
    this.render();
  }

  /**
   * Render the parameter stability heatmap
   */
  render() {
    if (!this.g || !this.data.parameterStability) return;

    const stabilityData = this.data.parameterStability;
    
    // Handle different data structures
    let heatmapData = [];
    let stableZones = [];
    
    if (stabilityData) {
      // If results object contains nested data
      if (stabilityData.heatmapData) {
        heatmapData = stabilityData.heatmapData;
        stableZones = stabilityData.stableZones || [];
      } else if (Array.isArray(stabilityData)) {
        // If it's an array of heatmap points
        heatmapData = stabilityData;
      } else if (stabilityData.results) {
        // If wrapped in results object
        heatmapData = stabilityData.results.heatmapData || [];
        stableZones = stabilityData.results.stableZones || [];
      }
    }

    if (heatmapData.length === 0) {
      this.showEmptyState();
      return;
    }

    // Extract parameter names from first data point
    const firstPoint = heatmapData[0];
    this.param1Name = firstPoint.param1 || firstPoint.param1Name || 'Parameter 1';
    this.param2Name = firstPoint.param2 || firstPoint.param2Name || 'Parameter 2';

    // Calculate dimensions
    const chartWidth = this.width - this.margin.left - this.margin.right;
    const chartHeight = this.height - this.margin.top - this.margin.bottom;

    // Get parameter value ranges
    const param1Values = [...new Set(heatmapData.map(d => d.param1Value))].sort((a, b) => a - b);
    const param2Values = [...new Set(heatmapData.map(d => d.param2Value))].sort((a, b) => a - b);

    // Create scales
    this.xScale = d3.scaleBand()
      .domain(param1Values)
      .range([0, chartWidth])
      .padding(0.05);

    this.yScale = d3.scaleBand()
      .domain(param2Values)
      .range([0, chartHeight])
      .padding(0.05);

    // Create color scale based on Sharpe ratio
    const sharpeValues = heatmapData.map(d => d.sharpeRatio || d.sharpe || 0);
    const sharpeExtent = d3.extent(sharpeValues);
    this.colorScale = d3.scaleSequential(d3.interpolateRdYlGn)
      .domain([sharpeExtent[0], sharpeExtent[1]]);

    // Create grid cells
    const cells = this.g.selectAll('.heatmap-cell')
      .data(heatmapData)
      .enter()
      .append('rect')
      .attr('class', 'heatmap-cell')
      .attr('x', d => this.xScale(d.param1Value))
      .attr('y', d => this.yScale(d.param2Value))
      .attr('width', this.xScale.bandwidth())
      .attr('height', this.yScale.bandwidth())
      .attr('fill', d => this.colorScale(d.sharpeRatio || d.sharpe || 0))
      .attr('stroke', '#fff')
      .attr('stroke-width', 1)
      .style('cursor', 'pointer')
      .on('mouseover', (event, d) => {
        this.showCellTooltip(event, d);
        d3.select(event.currentTarget).attr('stroke-width', 2).attr('stroke', '#000');
      })
      .on('mousemove', (event) => {
        BaseChart.moveTooltip(event);
      })
      .on('mouseout', (event) => {
        BaseChart.hideTooltip();
        d3.select(event.currentTarget).attr('stroke-width', 1).attr('stroke', '#fff');
      });

    // Highlight stable zones
    this.highlightStableZones(stableZones, heatmapData);

    // Add contour lines for profit zones (using d3.contour)
    this.addContourLines(heatmapData, chartWidth, chartHeight);

    // Add axes
    this.addAxes(chartWidth, chartHeight);

    // Add color legend
    this.addColorLegend(chartWidth, sharpeExtent);

    // Add watermark
    this.addWatermark();
  }

  /**
   * Highlight stable profit zones
   */
  highlightStableZones(stableZones, heatmapData) {
    if (!stableZones || stableZones.length === 0) return;

    stableZones.forEach((zone, index) => {
      // Draw zone boundary - stable zones have param1Value and param2Value directly
      const zonePoints = heatmapData.filter(d => {
        // Match exact parameter values (with small tolerance for floating point)
        const param1Match = Math.abs(d.param1Value - zone.param1Value) < 0.001;
        const param2Match = Math.abs(d.param2Value - zone.param2Value) < 0.001;
        return param1Match && param2Match;
      });

      if (zonePoints.length > 0) {
        // Create path for zone boundary
        const minX = d3.min(zonePoints, d => this.xScale(d.param1Value));
        const maxX = d3.max(zonePoints, d => this.xScale(d.param1Value) + this.xScale.bandwidth());
        const minY = d3.min(zonePoints, d => this.yScale(d.param2Value));
        const maxY = d3.max(zonePoints, d => this.yScale(d.param2Value) + this.yScale.bandwidth());

          // Draw zone rectangle
          this.g.append('rect')
            .attr('x', minX)
            .attr('y', minY)
            .attr('width', maxX - minX)
            .attr('height', maxY - minY)
            .attr('fill', 'none')
            .attr('stroke', '#28a745')
            .attr('stroke-width', 2)
            .attr('stroke-dasharray', '5,5')
            .attr('opacity', 0.7)
            .attr('class', 'stable-zone');
        }

        // Add label if we have period information
        if (zone.profitablePeriods !== undefined) {
          this.g.append('text')
            .attr('x', minX + (maxX - minX) / 2)
            .attr('y', minY - 5)
            .attr('text-anchor', 'middle')
            .attr('font-size', '10px')
            .attr('font-weight', 'bold')
            .attr('fill', '#28a745')
            .text(`Stable (${zone.profitablePeriods} periods)`);
        }
      }
    });
  }

  /**
   * Add contour lines for profit zones
   */
  addContourLines(heatmapData, chartWidth, chartHeight) {
    if (heatmapData.length < 4) return; // Need at least 4 points for contours

    // Create grid data for contour
    const param1Values = [...new Set(heatmapData.map(d => d.param1Value))].sort((a, b) => a - b);
    const param2Values = [...new Set(heatmapData.map(d => d.param2Value))].sort((a, b) => a - b);

    // Create 2D grid of Sharpe values
    const gridData = [];
    param1Values.forEach((val1, i) => {
      param2Values.forEach((val2, j) => {
        const point = heatmapData.find(d => 
          Math.abs(d.param1Value - val1) < 0.001 && 
          Math.abs(d.param2Value - val2) < 0.001
        );
        if (point) {
          gridData.push({
            x: i,
            y: j,
            value: point.sharpe || 0
          });
        }
      });
    });

    if (gridData.length < 4) return;

    // Create contour generator
    const contours = d3.contourDensity()
      .x(d => this.xScale(d.param1Value))
      .y(d => this.yScale(d.param2Value))
      .weight(d => d.sharpeRatio || d.sharpe || 0)
      .size([chartWidth, chartHeight])
      .bandwidth(20)
      .thresholds(5);

    // Generate contours
    const contourData = contours(heatmapData);

    // Draw contours
    this.g.selectAll('.contour')
      .data(contourData)
      .enter()
      .append('path')
      .attr('class', 'contour')
      .attr('d', d3.geoPath())
      .attr('fill', 'none')
      .attr('stroke', '#666')
      .attr('stroke-width', 1)
      .attr('opacity', 0.3);
  }

  /**
   * Add axes
   */
  addAxes(chartWidth, chartHeight) {
    // X-axis (param1)
    this.g.append('g')
      .attr('transform', `translate(0, ${chartHeight})`)
      .call(d3.axisBottom(this.xScale).tickFormat(d => d.toFixed(2)))
      .selectAll('text')
      .style('font-size', '10px')
      .attr('transform', 'rotate(-45)')
      .style('text-anchor', 'end');

    // Y-axis (param2)
    this.g.append('g')
      .call(d3.axisLeft(this.yScale).tickFormat(d => d.toFixed(2)))
      .selectAll('text')
      .style('font-size', '10px');

    // Axis labels
    this.g.append('text')
      .attr('transform', `translate(${chartWidth / 2}, ${chartHeight + 40})`)
      .style('text-anchor', 'middle')
      .style('font-size', '12px')
      .text(this.param1Name);

    this.g.append('text')
      .attr('transform', 'rotate(-90)')
      .attr('y', 0 - this.margin.left)
      .attr('x', 0 - (chartHeight / 2))
      .attr('dy', '1em')
      .style('text-anchor', 'middle')
      .style('font-size', '12px')
      .text(this.param2Name);
  }

  /**
   * Add color legend
   */
  addColorLegend(chartWidth, sharpeExtent) {
    const legendWidth = 200;
    const legendHeight = 20;
    const legendX = chartWidth - legendWidth - 10;
    const legendY = 10;

    // Create gradient for legend
    const gradient = this.svg.append('defs')
      .append('linearGradient')
      .attr('id', 'sharpe-gradient')
      .attr('x1', '0%')
      .attr('x2', '100%');

    const numStops = 10;
    for (let i = 0; i <= numStops; i++) {
      const value = sharpeExtent[0] + (sharpeExtent[1] - sharpeExtent[0]) * (i / numStops);
      gradient.append('stop')
        .attr('offset', `${(i / numStops) * 100}%`)
        .attr('stop-color', this.colorScale(value));
    }

    // Draw legend rectangle
    this.g.append('rect')
      .attr('x', legendX)
      .attr('y', legendY)
      .attr('width', legendWidth)
      .attr('height', legendHeight)
      .style('fill', 'url(#sharpe-gradient)')
      .attr('stroke', '#000')
      .attr('stroke-width', 1);

    // Add legend labels
    this.g.append('text')
      .attr('x', legendX)
      .attr('y', legendY - 5)
      .style('font-size', '10px')
      .text(`Sharpe: ${sharpeExtent[0].toFixed(2)}`);

    this.g.append('text')
      .attr('x', legendX + legendWidth)
      .attr('y', legendY - 5)
      .attr('text-anchor', 'end')
      .style('font-size', '10px')
      .text(`${sharpeExtent[1].toFixed(2)}`);
  }

  /**
   * Show tooltip for heatmap cell
   */
  showCellTooltip(event, d) {
    const content = `
      <div><strong>${this.param1Name}: ${d.param1Value.toFixed(2)}</strong></div>
      <div><strong>${this.param2Name}: ${d.param2Value.toFixed(2)}</strong></div>
      <div>Sharpe: ${((d.sharpeRatio || d.sharpe || 0)).toFixed(2)}</div>
      <div>Max DD: ${((d.maxDrawdown || 0) * 100).toFixed(2)}%</div>
      <div>PnL: $${((d.totalPnL || d.totalPnl || 0)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
      <div>Trades: ${d.totalTrades || 0}</div>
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
      .text('No parameter stability data available. Run parameter stability analysis to generate heatmap.');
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
  module.exports = ParameterStabilityChart;
}

