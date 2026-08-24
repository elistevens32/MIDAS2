/**
 * Rolling Sharpe / CAGR Chart
 * Phase 4.2: D3.js Visualization Implementation
 * 
 * Visualization 2: Rolling Sharpe / Return Chart
 * D3 Chart Type: line + area (confidence band)
 * 
 * Why It's Mandatory: Instantly shows if performance is stable or decaying.
 */

class RollingMetricsChart extends BaseChart {
  constructor(options = {}) {
    super(options);
    this.xScale = null;
    this.yScale = null;
    this.showCAGR = options.showCAGR !== false; // Show CAGR by default
  }

  /**
   * Update chart with new data
   */
  update() {
    if (!this.data || (!this.data.rollingSharpe && !this.data.rollingCAGR)) {
      this.clear();
      this.showEmptyState();
      return;
    }

    this.clear();
    this.render();
  }

  /**
   * Render the rolling metrics chart
   */
  render() {
    if (!this.g) return;

    const sharpeData = this.data.rollingSharpe || [];
    const cagrData = this.data.rollingCAGR || [];

    if (sharpeData.length === 0 && cagrData.length === 0) {
      this.showEmptyState();
      return;
    }

    // Calculate dimensions
    const chartWidth = this.width - this.margin.left - this.margin.right;
    const chartHeight = this.height - this.margin.top - this.margin.bottom;

    // Determine date range
    const allDates = [...sharpeData.map(d => new Date(d.date)), ...cagrData.map(d => new Date(d.date))];
    const dateExtent = d3.extent(allDates);

    // Create scales
    this.xScale = d3.scaleTime()
      .domain(dateExtent)
      .range([0, chartWidth]);

    // Y-scale for Sharpe (primary)
    const sharpeExtent = sharpeData.length > 0 ? d3.extent(sharpeData, d => d.sharpe) : [0, 2];
    const sharpePadding = (sharpeExtent[1] - sharpeExtent[0]) * 0.1 || 0.2;
    this.yScale = d3.scaleLinear()
      .domain([sharpeExtent[0] - sharpePadding, sharpeExtent[1] + sharpePadding])
      .range([chartHeight, 0]);

    // Add reference lines
    this.addReferenceLines(chartWidth, chartHeight);

    // Add confidence band for Sharpe if we have enough data
    if (sharpeData.length > 0) {
      this.addConfidenceBand(sharpeData);
    }

    // Draw Sharpe line
    if (sharpeData.length > 0) {
      this.drawSharpeLine(sharpeData, chartHeight);
    }

    // Draw CAGR line (secondary, if enabled)
    if (this.showCAGR && cagrData.length > 0) {
      this.drawCAGRLine(cagrData, chartHeight);
    }

    // Highlight decaying periods
    this.highlightDecayingPeriods(sharpeData);

    // Add axes
    this.addAxes(chartWidth, chartHeight);

    // Add hover interaction
    this.addHoverInteraction(sharpeData, cagrData, chartHeight);

    // Add watermark
    this.addWatermark();
  }

  /**
   * Add reference lines (1.0 and 1.5 Sharpe)
   */
  addReferenceLines(chartWidth, chartHeight) {
    // Line at 1.0
    this.g.append('line')
      .attr('x1', 0)
      .attr('x2', chartWidth)
      .attr('y1', this.yScale(1.0))
      .attr('y2', this.yScale(1.0))
      .attr('stroke', '#ffc107')
      .attr('stroke-width', 1)
      .attr('stroke-dasharray', '3,3')
      .attr('opacity', 0.6)
      .attr('class', 'reference-line reference-1-0');

    // Line at 1.5
    this.g.append('line')
      .attr('x1', 0)
      .attr('x2', chartWidth)
      .attr('y1', this.yScale(1.5))
      .attr('y2', this.yScale(1.5))
      .attr('stroke', '#28a745')
      .attr('stroke-width', 1)
      .attr('stroke-dasharray', '3,3')
      .attr('opacity', 0.6)
      .attr('class', 'reference-line reference-1-5');

    // Labels
    this.g.append('text')
      .attr('x', chartWidth - 5)
      .attr('y', this.yScale(1.0) - 5)
      .attr('text-anchor', 'end')
      .attr('font-size', '10px')
      .attr('fill', '#ffc107')
      .text('Sharpe 1.0');

    this.g.append('text')
      .attr('x', chartWidth - 5)
      .attr('y', this.yScale(1.5) - 5)
      .attr('text-anchor', 'end')
      .attr('font-size', '10px')
      .attr('fill', '#28a745')
      .text('Sharpe 1.5');
  }

  /**
   * Add confidence band (±1σ)
   */
  addConfidenceBand(sharpeData) {
    if (sharpeData.length < 2) return;

    // Calculate mean and standard deviation
    const values = sharpeData.map(d => d.sharpe);
    const mean = d3.mean(values);
    const variance = d3.variance(values);
    const stdDev = Math.sqrt(variance);

    // Create band data
    const bandData = sharpeData.map(d => ({
      date: new Date(d.date),
      upper: d.sharpe + stdDev,
      lower: d.sharpe - stdDev,
      mean: mean
    }));

    const area = d3.area()
      .x(d => this.xScale(d.date))
      .y0(d => this.yScale(d.lower))
      .y1(d => this.yScale(d.upper))
      .curve(d3.curveMonotoneX);

    this.g.append('path')
      .datum(bandData)
      .attr('fill', 'rgba(0, 123, 255, 0.1)')
      .attr('stroke', 'none')
      .attr('d', area)
      .attr('class', 'confidence-band')
      .lower(); // Send to back
  }

  /**
   * Draw Sharpe line
   */
  drawSharpeLine(sharpeData, chartHeight) {
    const line = d3.line()
      .x(d => this.xScale(new Date(d.date)))
      .y(d => {
        // Color code based on value
        const color = d.sharpe >= 1.5 ? '#28a745' : d.sharpe >= 1.0 ? '#ffc107' : '#dc3545';
        return this.yScale(d.sharpe);
      })
      .curve(d3.curveMonotoneX);

    // Create path segments by color
    let currentColor = null;
    let segment = [];

    sharpeData.forEach((d, i) => {
      const color = d.sharpe >= 1.5 ? '#28a745' : d.sharpe >= 1.0 ? '#ffc107' : '#dc3545';
      
      if (color !== currentColor && segment.length > 0) {
        // Draw previous segment
        this.g.append('path')
          .datum(segment)
          .attr('fill', 'none')
          .attr('stroke', currentColor)
          .attr('stroke-width', 2)
          .attr('d', line);
        
        segment = [];
      }
      
      currentColor = color;
      segment.push(d);
    });

    // Draw final segment
    if (segment.length > 0) {
      this.g.append('path')
        .datum(segment)
        .attr('fill', 'none')
        .attr('stroke', currentColor)
        .attr('stroke-width', 2)
        .attr('d', line)
        .attr('class', 'sharpe-line');
    }
  }

  /**
   * Draw CAGR line (secondary)
   */
  drawCAGRLine(cagrData, chartHeight) {
    // Create separate Y scale for CAGR (right axis)
    const cagrExtent = d3.extent(cagrData, d => d.cagr);
    const cagrPadding = (cagrExtent[1] - cagrExtent[0]) * 0.1 || 0.1;
    const yCAGRScale = d3.scaleLinear()
      .domain([cagrExtent[0] - cagrPadding, cagrExtent[1] + cagrPadding])
      .range([chartHeight, 0]);

    const line = d3.line()
      .x(d => this.xScale(new Date(d.date)))
      .y(d => yCAGRScale(d.cagr))
      .curve(d3.curveMonotoneX);

    this.g.append('path')
      .datum(cagrData)
      .attr('fill', 'none')
      .attr('stroke', '#6c757d')
      .attr('stroke-width', 1.5)
      .attr('stroke-dasharray', '5,5')
      .attr('opacity', 0.7)
      .attr('d', line)
      .attr('class', 'cagr-line');
  }

  /**
   * Highlight periods where Sharpe < 0.8 (decaying)
   */
  highlightDecayingPeriods(sharpeData) {
    if (sharpeData.length === 0) return;

    const chartHeight = this.height - this.margin.top - this.margin.bottom;
    const decayThreshold = 0.8;

    let inDecayPeriod = false;
    let decayStart = null;

    sharpeData.forEach((d, i) => {
      const isDecaying = d.sharpe < decayThreshold;

      if (isDecaying && !inDecayPeriod) {
        // Start decay period
        inDecayPeriod = true;
        decayStart = new Date(d.date);
      } else if (!isDecaying && inDecayPeriod) {
        // End decay period
        this.g.append('rect')
          .attr('x', this.xScale(decayStart))
          .attr('width', this.xScale(new Date(d.date)) - this.xScale(decayStart))
          .attr('y', 0)
          .attr('height', chartHeight)
          .attr('fill', 'rgba(220, 53, 69, 0.15)')
          .attr('stroke', '#dc3545')
          .attr('stroke-width', 1)
          .attr('stroke-dasharray', '2,2')
          .attr('opacity', 0.5)
          .lower(); // Send to back

        inDecayPeriod = false;
      }
    });

    // Handle decay period that extends to end
    if (inDecayPeriod && decayStart) {
      const lastDate = new Date(sharpeData[sharpeData.length - 1].date);
      this.g.append('rect')
        .attr('x', this.xScale(decayStart))
        .attr('width', this.xScale(lastDate) - this.xScale(decayStart))
        .attr('y', 0)
        .attr('height', chartHeight)
        .attr('fill', 'rgba(220, 53, 69, 0.15)')
        .attr('stroke', '#dc3545')
        .attr('stroke-width', 1)
        .attr('stroke-dasharray', '2,2')
        .attr('opacity', 0.5)
        .lower(); // Send to back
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

    // Y-axis left (Sharpe)
    this.g.append('g')
      .call(d3.axisLeft(this.yScale).tickFormat(d => d.toFixed(2)))
      .selectAll('text')
      .style('font-size', '10px');

    // Axis labels
    this.g.append('text')
      .attr('transform', 'rotate(-90)')
      .attr('y', 0 - this.margin.left)
      .attr('x', 0 - (chartHeight / 2))
      .attr('dy', '1em')
      .style('text-anchor', 'middle')
      .style('font-size', '12px')
      .text('Rolling Sharpe Ratio (252-day)');
  }

  /**
   * Add hover interaction
   */
  addHoverInteraction(sharpeData, cagrData, chartHeight) {
    const chartWidth = this.width - this.margin.left - this.margin.right;

    // Create invisible overlay
    const overlay = this.g.append('rect')
      .attr('width', chartWidth)
      .attr('height', chartHeight)
      .attr('fill', 'transparent')
      .style('cursor', 'crosshair');

    // Vertical line for hover
    const hoverLine = this.g.append('line')
      .attr('stroke', '#666')
      .attr('stroke-width', 1)
      .attr('stroke-dasharray', '3,3')
      .attr('opacity', 0)
      .attr('y1', 0)
      .attr('y2', chartHeight);

    // Hover circle
    const hoverCircle = this.g.append('circle')
      .attr('r', 4)
      .attr('fill', '#007bff')
      .attr('stroke', '#fff')
      .attr('stroke-width', 2)
      .attr('opacity', 0);

    overlay.on('mousemove', (event) => {
      const [mouseX] = d3.pointer(event, this.g.node());
      const date = this.xScale.invert(mouseX);

      // Find closest Sharpe point
      const bisect = d3.bisector(d => new Date(d.date)).left;
      const sharpeIndex = bisect(sharpeData, date, 1);
      const sharpePoint = sharpeData[sharpeIndex - 1] || sharpeData[sharpeIndex];

      if (sharpePoint) {
        const x = this.xScale(new Date(sharpePoint.date));
        hoverLine
          .attr('x1', x)
          .attr('x2', x)
          .attr('opacity', 1);

        hoverCircle
          .attr('cx', x)
          .attr('cy', this.yScale(sharpePoint.sharpe))
          .attr('opacity', 1);

        // Find closest CAGR point
        const cagrIndex = bisect(cagrData, date, 1);
        const cagrPoint = cagrData[cagrIndex - 1] || cagrData[cagrIndex];

        // Show tooltip
        let tooltipContent = `
          <div><strong>${new Date(sharpePoint.date).toLocaleDateString()}</strong></div>
          <div>Rolling Sharpe: ${sharpePoint.sharpe.toFixed(2)}</div>
        `;

        if (cagrPoint && this.showCAGR) {
          tooltipContent += `<div>Rolling CAGR: ${(cagrPoint.cagr * 100).toFixed(2)}%</div>`;
        }

        // Add decay warning if applicable
        if (sharpePoint.sharpe < 0.8) {
          tooltipContent += `<div style="color: #dc3545;"><strong>⚠️ Decaying</strong></div>`;
        }

        BaseChart.showTooltip(event, tooltipContent);
      }
    });

    overlay.on('mouseout', () => {
      hoverLine.attr('opacity', 0);
      hoverCircle.attr('opacity', 0);
      BaseChart.hideTooltip();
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
  module.exports = RollingMetricsChart;
}

