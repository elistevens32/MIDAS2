/**
 * Equity Curve + Underwater Plot Chart
 * Phase 4.2: D3.js Visualization Implementation
 * 
 * Visualization 1: Equity Curve + Underwater Plot (THE KING)
 * D3 Chart Type: Dual-axis area + line combo
 * 
 * Why It's Mandatory: This is the #1 chart every pro trader looks at first. No exceptions.
 */

class EquityCurveChart extends BaseChart {
  constructor(options = {}) {
    super(options);
    this.xScale = null;
    this.yEquityScale = null;
    this.yDrawdownScale = null;
  }

  /**
   * Update chart with new data
   */
  update() {
    if (!this.data || !this.data.equityCurve || !this.data.drawdown) {
      this.clear();
      this.showEmptyState();
      return;
    }

    this.clear();
    this.render();
  }

  /**
   * Render the equity curve and underwater plot
   */
  render() {
    if (!this.g || !this.data.equityCurve || !this.data.drawdown) return;

    const equityData = this.data.equityCurve;
    const drawdownData = this.data.drawdown;

    if (equityData.length === 0) {
      this.showEmptyState();
      return;
    }

    // Calculate dimensions
    const chartWidth = this.width - this.margin.left - this.margin.right;
    const chartHeight = this.height - this.margin.top - this.margin.bottom;

    // Create scales
    const dateExtent = d3.extent(equityData, d => new Date(d.date));
    this.xScale = d3.scaleTime()
      .domain(dateExtent)
      .range([0, chartWidth]);

    const equityExtent = d3.extent(equityData, d => d.equity);
    const equityPadding = (equityExtent[1] - equityExtent[0]) * 0.1;
    this.yEquityScale = d3.scaleLinear()
      .domain([equityExtent[0] - equityPadding, equityExtent[1] + equityPadding])
      .range([chartHeight, 0]);

    const drawdownExtent = d3.extent(drawdownData, d => Math.abs(d.drawdown));
    const drawdownMax = Math.max(drawdownExtent[1] || 0, 0.5); // At least 50% for scale
    this.yDrawdownScale = d3.scaleLinear()
      .domain([-drawdownMax, 0])
      .range([chartHeight, 0]);

    // Add regime shading if available
    if (this.data.regimeBreakdown && this.data.trades) {
      this.addRegimeShadingFromTrades();
    }

    // Draw underwater plot (drawdown area)
    const drawdownArea = d3.area()
      .x(d => this.xScale(new Date(d.date)))
      .y0(this.yDrawdownScale(0))
      .y1(d => this.yDrawdownScale(d.drawdown))
      .curve(d3.curveMonotoneX);

    this.g.append('path')
      .datum(drawdownData)
      .attr('fill', 'rgba(255, 0, 0, 0.3)')
      .attr('stroke', '#dc3545')
      .attr('stroke-width', 1)
      .attr('d', drawdownArea)
      .attr('class', 'underwater-plot');

    // Draw equity curve line
    const equityLine = d3.line()
      .x(d => this.xScale(new Date(d.date)))
      .y(d => this.yEquityScale(d.equity))
      .curve(d3.curveMonotoneX);

    this.g.append('path')
      .datum(equityData)
      .attr('fill', 'none')
      .attr('stroke', '#007bff')
      .attr('stroke-width', 2)
      .attr('d', equityLine)
      .attr('class', 'equity-curve');

    // Add max drawdown marker
    const maxDrawdown = drawdownData.reduce((max, d) => 
      Math.abs(d.drawdown) > Math.abs(max.drawdown) ? d : max, drawdownData[0]
    );
    
    if (maxDrawdown) {
      this.g.append('circle')
        .attr('cx', this.xScale(new Date(maxDrawdown.date)))
        .attr('cy', this.yDrawdownScale(maxDrawdown.drawdown))
        .attr('r', 5)
        .attr('fill', '#dc3545')
        .attr('stroke', '#fff')
        .attr('stroke-width', 2);

      this.g.append('text')
        .attr('x', this.xScale(new Date(maxDrawdown.date)) + 10)
        .attr('y', this.yDrawdownScale(maxDrawdown.drawdown) - 10)
        .attr('fill', '#dc3545')
        .attr('font-size', '11px')
        .attr('font-weight', 'bold')
        .text(`Max DD: ${(maxDrawdown.drawdown * 100).toFixed(2)}%`);
    }

    // Add peak equity line (horizontal dashed)
    const peakEquity = d3.max(equityData, d => d.equity);
    this.g.append('line')
      .attr('x1', 0)
      .attr('x2', chartWidth)
      .attr('y1', this.yEquityScale(peakEquity))
      .attr('y2', this.yEquityScale(peakEquity))
      .attr('stroke', '#28a745')
      .attr('stroke-width', 1)
      .attr('stroke-dasharray', '5,5')
      .attr('opacity', 0.5)
      .attr('class', 'peak-equity-line');

    // Add axes
    this.addAxes(chartWidth, chartHeight);

    // Add hover interaction
    this.addHoverInteraction(equityData, drawdownData);

    // Add live overlay if available
    if (this.data.liveEquityCurve) {
      this.addLiveOverlay(this.data.liveEquityCurve);
    }

    // Add watermark
    this.addWatermark();
  }

  /**
   * Add regime shading from trades
   */
  addRegimeShadingFromTrades() {
    if (!this.data.trades || this.data.trades.length === 0) return;

    // Group trades by regime and date range
    const regimePeriods = [];
    let currentRegime = null;
    let startDate = null;

    this.data.trades.forEach(trade => {
      const tradeDate = new Date(trade.entryDate);
      const regime = trade.regime || 'UNKNOWN';

      if (currentRegime !== regime) {
        if (currentRegime && startDate) {
          regimePeriods.push({
            start: startDate,
            end: tradeDate,
            regime: currentRegime
          });
        }
        currentRegime = regime;
        startDate = tradeDate;
      }
    });

    // Add final period
    if (currentRegime && startDate && this.data.trades.length > 0) {
      const lastTrade = this.data.trades[this.data.trades.length - 1];
      regimePeriods.push({
        start: startDate,
        end: new Date(lastTrade.exitDate || lastTrade.entryDate),
        regime: currentRegime
      });
    }

    // Draw regime blocks
    const chartHeight = this.height - this.margin.top - this.margin.bottom;
    const regimeColors = {
      'STRONG_BULL': 'rgba(0, 255, 0, 0.1)',
      'STRONG_BEAR': 'rgba(255, 0, 0, 0.1)',
      'CRASH_MODE': 'rgba(255, 0, 0, 0.2)',
      'HIGH_VOL': 'rgba(255, 165, 0, 0.15)',
      'RANGING': 'rgba(128, 128, 128, 0.1)',
      'TRENDING': 'rgba(0, 0, 255, 0.1)'
    };

    regimePeriods.forEach(period => {
      const color = regimeColors[period.regime] || 'rgba(128, 128, 128, 0.1)';
      this.g.append('rect')
        .attr('x', this.xScale(period.start))
        .attr('width', this.xScale(period.end) - this.xScale(period.start))
        .attr('y', 0)
        .attr('height', chartHeight)
        .attr('fill', color)
        .attr('opacity', 0.3)
        .lower(); // Send to back
    });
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

    // Y-axis left (equity)
    this.g.append('g')
      .call(d3.axisLeft(this.yEquityScale).tickFormat(d3.format('$,.0f')))
      .selectAll('text')
      .style('font-size', '10px');

    // Y-axis right (drawdown %)
    this.g.append('g')
      .attr('transform', `translate(${chartWidth}, 0)`)
      .call(d3.axisRight(this.yDrawdownScale).tickFormat(d => `${(d * 100).toFixed(0)}%`))
      .selectAll('text')
      .style('font-size', '10px')
      .style('fill', '#dc3545');

    // Axis labels
    this.g.append('text')
      .attr('transform', 'rotate(-90)')
      .attr('y', 0 - this.margin.left)
      .attr('x', 0 - (chartHeight / 2))
      .attr('dy', '1em')
      .style('text-anchor', 'middle')
      .style('font-size', '12px')
      .text('Equity ($)');

    this.g.append('text')
      .attr('transform', `translate(${chartWidth + 10}, ${chartHeight / 2}) rotate(-90)`)
      .style('text-anchor', 'middle')
      .style('font-size', '12px')
      .style('fill', '#dc3545')
      .text('Drawdown (%)');
  }

  /**
   * Add hover interaction
   */
  addHoverInteraction(equityData, drawdownData) {
    // Create invisible overlay for mouse tracking
    const chartWidth = this.width - this.margin.left - this.margin.right;
    const chartHeight = this.height - this.margin.top - this.margin.bottom;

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

      // Find closest data point
      const bisect = d3.bisector(d => new Date(d.date)).left;
      const equityIndex = bisect(equityData, date, 1);
      const equityPoint = equityData[equityIndex - 1] || equityData[equityIndex];
      const drawdownBisect = d3.bisector(d => new Date(d.date)).left;
      const drawdownIndex = drawdownBisect(drawdownData, date, 1);
      const drawdownPoint = drawdownData[drawdownIndex - 1] || drawdownData[drawdownIndex] || drawdownData.find(d => 
        Math.abs(new Date(d.date) - new Date(equityPoint.date)) < 86400000
      );

      if (equityPoint) {
        const x = this.xScale(new Date(equityPoint.date));
        hoverLine
          .attr('x1', x)
          .attr('x2', x)
          .attr('opacity', 1);

        hoverCircle
          .attr('cx', x)
          .attr('cy', this.yEquityScale(equityPoint.equity))
          .attr('opacity', 1);

        // Show tooltip
        const returnPercent = equityPoint.equity > 0 ? 
          ((equityPoint.equity - equityData[0].equity) / equityData[0].equity * 100).toFixed(2) : 0;
        const drawdownPercent = drawdownPoint ? (drawdownPoint.drawdown * 100).toFixed(2) : 0;
        const regime = this.getRegimeForDate(equityPoint.date);

        const tooltipContent = `
          <div><strong>${new Date(equityPoint.date).toLocaleDateString()}</strong></div>
          <div>Equity: $${equityPoint.equity.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
          <div>Return: ${returnPercent >= 0 ? '+' : ''}${returnPercent}%</div>
          <div>Drawdown: ${drawdownPercent}%</div>
          ${regime ? `<div>Regime: ${regime}</div>` : ''}
        `;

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
   * Get regime for a specific date
   */
  getRegimeForDate(date) {
    if (!this.data.trades) return null;

    const targetDate = new Date(date);
    const trade = this.data.trades.find(t => {
      const entryDate = new Date(t.entryDate);
      return Math.abs(entryDate - targetDate) < 86400000; // Within 1 day
    });

    return trade ? trade.regime : null;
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
    return this.yEquityScale;
  }
}

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
  module.exports = EquityCurveChart;
}

