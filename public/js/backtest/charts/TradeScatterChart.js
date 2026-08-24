/**
 * Trade Outcome Scatter Chart
 * Phase 4.2: D3.js Visualization Implementation
 * 
 * Tab 5: Trade Explorer - Trade Outcome Scatter
 * D3 Chart Type: Scatter plot (size = P&L, color = win/loss)
 * 
 * Why It's Elite: Forensic-level analysis of individual trades.
 */

class TradeScatterChart extends BaseChart {
  constructor(options = {}) {
    super(options);
    this.xScale = null;
    this.yScale = null;
    this.sizeScale = null;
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

    this.clear();
    this.render();
  }

  /**
   * Render the trade scatter chart
   */
  render() {
    if (!this.g || !this.data.trades) return;

    const trades = this.data.trades.filter(t => t.pnl !== null && t.pnl !== undefined);
    if (trades.length === 0) {
      this.showEmptyState();
      return;
    }

    // Calculate dimensions
    const chartWidth = this.width - this.margin.left - this.margin.right;
    const chartHeight = this.height - this.margin.top - this.margin.bottom;

    // Create scales
    // X-axis: Entry date
    const dateExtent = d3.extent(trades, d => new Date(d.entryDate));
    this.xScale = d3.scaleTime()
      .domain(dateExtent)
      .range([0, chartWidth]);

    // Y-axis: P&L
    const pnlExtent = d3.extent(trades, d => d.pnl || 0);
    const pnlPadding = (pnlExtent[1] - pnlExtent[0]) * 0.1 || Math.abs(pnlExtent[0]) * 0.1 || 100;
    this.yScale = d3.scaleLinear()
      .domain([pnlExtent[0] - pnlPadding, pnlExtent[1] + pnlPadding])
      .range([chartHeight, 0]);

    // Size scale: Based on absolute P&L
    const absPnlExtent = [0, d3.max(trades, d => Math.abs(d.pnl || 0))];
    this.sizeScale = d3.scaleSqrt()
      .domain(absPnlExtent)
      .range([3, 20]); // Min 3px, max 20px radius

    // Color scale: Green for wins, red for losses
    const colorScale = d => (d.pnl || 0) >= 0 ? '#28a745' : '#dc3545';

    // Draw zero line
    this.g.append('line')
      .attr('x1', 0)
      .attr('x2', chartWidth)
      .attr('y1', this.yScale(0))
      .attr('y2', this.yScale(0))
      .attr('stroke', '#666')
      .attr('stroke-width', 1)
      .attr('stroke-dasharray', '3,3')
      .attr('opacity', 0.5);

    // Draw scatter points
    const points = this.g.selectAll('.trade-point')
      .data(trades)
      .enter()
      .append('circle')
      .attr('class', 'trade-point')
      .attr('cx', d => this.xScale(new Date(d.entryDate)))
      .attr('cy', d => this.yScale(d.pnl || 0))
      .attr('r', d => this.sizeScale(Math.abs(d.pnl || 0)))
      .attr('fill', colorScale)
      .attr('stroke', '#fff')
      .attr('stroke-width', 1)
      .attr('opacity', 0.7)
      .style('cursor', 'pointer')
      .on('mouseover', (event, d) => {
        this.showTradeTooltip(event, d);
        d3.select(event.currentTarget).attr('stroke-width', 2).attr('opacity', 1);
      })
      .on('mousemove', (event) => {
        BaseChart.moveTooltip(event);
      })
      .on('mouseout', (event) => {
        BaseChart.hideTooltip();
        d3.select(event.currentTarget).attr('stroke-width', 1).attr('opacity', 0.7);
      })
      .on('click', (event, d) => {
        this.selectTrade(d);
      });

    // Add axes
    this.addAxes(chartWidth, chartHeight);

    // Add legend
    this.addLegend(chartWidth);

    // Add watermark
    this.addWatermark();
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

    // Y-axis (P&L)
    this.g.append('g')
      .call(d3.axisLeft(this.yScale).tickFormat(d3.format('$,.0f')))
      .selectAll('text')
      .style('font-size', '10px');

    // Axis labels
    this.g.append('text')
      .attr('transform', `translate(${chartWidth / 2}, ${chartHeight + 40})`)
      .style('text-anchor', 'middle')
      .style('font-size', '12px')
      .text('Entry Date');

    this.g.append('text')
      .attr('transform', 'rotate(-90)')
      .attr('y', 0 - this.margin.left)
      .attr('x', 0 - (chartHeight / 2))
      .attr('dy', '1em')
      .style('text-anchor', 'middle')
      .style('font-size', '12px')
      .text('P&L ($)');
  }

  /**
   * Add legend
   */
  addLegend(chartWidth) {
    const legendX = chartWidth - 150;
    const legendY = 20;

    // Legend title
    this.g.append('text')
      .attr('x', legendX)
      .attr('y', legendY)
      .attr('font-size', '11px')
      .attr('font-weight', 'bold')
      .text('Point Size = |P&L|');

    // Win example
    this.g.append('circle')
      .attr('cx', legendX)
      .attr('cy', legendY + 20)
      .attr('r', 6)
      .attr('fill', '#28a745')
      .attr('stroke', '#fff')
      .attr('stroke-width', 1);

    this.g.append('text')
      .attr('x', legendX + 15)
      .attr('y', legendY + 24)
      .attr('font-size', '10px')
      .text('Win');

    // Loss example
    this.g.append('circle')
      .attr('cx', legendX)
      .attr('cy', legendY + 40)
      .attr('r', 6)
      .attr('fill', '#dc3545')
      .attr('stroke', '#fff')
      .attr('stroke-width', 1);

    this.g.append('text')
      .attr('x', legendX + 15)
      .attr('y', legendY + 44)
      .attr('font-size', '10px')
      .text('Loss');
  }

  /**
   * Show tooltip for trade
   */
  showTradeTooltip(event, d) {
    const entryDate = new Date(d.entryDate).toLocaleDateString();
    const exitDate = d.exitDate ? new Date(d.exitDate).toLocaleDateString() : 'Open';
    const holdingPeriod = d.holdingPeriodBars ? `${d.holdingPeriodBars} bars` : 'N/A';
    const rMultiple = d.rMultiple ? d.rMultiple.toFixed(2) : 'N/A';
    const regime = d.regime || 'Unknown';

    const content = `
      <div><strong>Trade ${d.tradeId || d.id}</strong></div>
      <div>Symbol: ${d.symbol}</div>
      <div>Direction: ${d.direction}</div>
      <div>Entry: ${entryDate} @ $${d.entryPrice.toFixed(2)}</div>
      <div>Exit: ${exitDate} @ ${d.exitPrice ? '$' + d.exitPrice.toFixed(2) : 'N/A'}</div>
      <div>P&L: $${(d.pnl || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
      <div>P&L %: ${d.pnlPercent ? (d.pnlPercent * 100).toFixed(2) + '%' : 'N/A'}</div>
      <div>R-Multiple: ${rMultiple}</div>
      <div>Holding Period: ${holdingPeriod}</div>
      <div>Regime: ${regime}</div>
    `;

    BaseChart.showTooltip(event, content);
  }

  /**
   * Select trade (for detailed view)
   */
  selectTrade(trade) {
    // Emit event for trade selection
    $(document).trigger('trade-selected', [trade]);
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
      .text('No trade data available');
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
  module.exports = TradeScatterChart;
}

