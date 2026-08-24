/**
 * Monthly Returns Heatmap Chart
 * Phase 4.2: D3.js Visualization Implementation
 * 
 * Visualization 3: Monthly Returns Heatmap (The Seasonality Killer)
 * D3 Chart Type: Custom grid with rect + text
 * 
 * Why It's Mandatory: One glance = see seasonality, regime shifts, and blowup months.
 */

class MonthlyHeatmap extends BaseChart {
  constructor(options = {}) {
    super(options);
    this.cellWidth = 60;
    this.cellHeight = 30;
    this.monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  }

  /**
   * Update chart with new data
   */
  update() {
    if (!this.data || !this.data.monthlyReturns) {
      this.clear();
      this.showEmptyState();
      return;
    }

    this.clear();
    this.render();
  }

  /**
   * Render the heatmap
   */
  render() {
    if (!this.g || !this.data.monthlyReturns) return;

    const monthlyData = this.data.monthlyReturns;
    if (monthlyData.length === 0) {
      this.showEmptyState();
      return;
    }

    // Group data by year and month
    const dataByYearMonth = {};
    monthlyData.forEach(d => {
      const date = new Date(d.month);
      const year = date.getFullYear();
      const month = date.getMonth();
      const key = `${year}-${month}`;
      
      if (!dataByYearMonth[key]) {
        dataByYearMonth[key] = {
          year,
          month,
          return: d.return || 0
        };
      }
    });

    // Get unique years
    const years = [...new Set(Object.values(dataByYearMonth).map(d => d.year))].sort((a, b) => b - a);
    const months = Array.from({ length: 12 }, (_, i) => i);

    // Create scales
    const xScale = d3.scaleBand()
      .domain(months)
      .range([0, this.width - this.margin.left - this.margin.right])
      .padding(0.05);

    const yScale = d3.scaleBand()
      .domain(years)
      .range([0, this.height - this.margin.top - this.margin.bottom])
      .padding(0.05);

    // Color scale: Red-Yellow-Green from -30% to +30%
    const colorScale = d3.scaleSequential(d3.interpolateRdYlGn)
      .domain([-30, 30]);

    // Add month labels (x-axis)
    this.g.append('g')
      .attr('transform', `translate(0, ${this.height - this.margin.top - this.margin.bottom})`)
      .call(d3.axisBottom(xScale).tickFormat((d, i) => this.monthNames[i]))
      .selectAll('text')
      .style('font-size', '10px');

    // Add year labels (y-axis)
    this.g.append('g')
      .call(d3.axisLeft(yScale).tickFormat(d => d))
      .selectAll('text')
      .style('font-size', '10px');

    // Create cells
    const cells = this.g.selectAll('.heatmap-cell')
      .data(Object.values(dataByYearMonth))
      .enter()
      .append('rect')
      .attr('class', 'heatmap-cell')
      .attr('x', d => xScale(d.month))
      .attr('y', d => yScale(d.year))
      .attr('width', xScale.bandwidth())
      .attr('height', yScale.bandwidth())
      .attr('fill', d => {
        const returnPercent = d.return * 100; // Convert to percentage
        return colorScale(returnPercent);
      })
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
      })
      .on('click', (event, d) => {
        this.zoomToMonth(d);
      });

    // Add text labels in cells
    this.g.selectAll('.heatmap-text')
      .data(Object.values(dataByYearMonth))
      .enter()
      .append('text')
      .attr('class', 'heatmap-text')
      .attr('x', d => xScale(d.month) + xScale.bandwidth() / 2)
      .attr('y', d => yScale(d.year) + yScale.bandwidth() / 2)
      .attr('text-anchor', 'middle')
      .attr('dominant-baseline', 'middle')
      .attr('font-size', '9px')
      .attr('font-weight', 'bold')
      .attr('fill', d => {
        const returnPercent = d.return * 100;
        // Use white text for dark colors, black for light colors
        return Math.abs(returnPercent) > 15 ? '#fff' : '#000';
      })
      .text(d => {
        const returnPercent = d.return * 100;
        return returnPercent >= 0 ? `+${returnPercent.toFixed(1)}%` : `${returnPercent.toFixed(1)}%`;
      });
  }

  /**
   * Show tooltip for heatmap cell
   */
  showCellTooltip(event, d) {
    const monthName = this.monthNames[d.month];
    const returnPercent = (d.return * 100).toFixed(2);
    
    // Get additional data for this month (trades, win rate, regime)
    const monthData = this.getMonthData(d.year, d.month);
    
    let content = `
      <div><strong>${monthName} ${d.year}</strong></div>
      <div>Return: ${returnPercent >= 0 ? '+' : ''}${returnPercent}%</div>
    `;
    
    if (monthData) {
      if (monthData.tradeCount !== undefined) {
        content += `<div>Trades: ${monthData.tradeCount}</div>`;
      }
      if (monthData.winRate !== undefined) {
        content += `<div>Win Rate: ${(monthData.winRate * 100).toFixed(1)}%</div>`;
      }
      if (monthData.regime) {
        content += `<div>Regime: ${monthData.regime}</div>`;
      }
    }
    
    BaseChart.showTooltip(event, content);
  }

  /**
   * Get additional data for a specific month
   */
  getMonthData(year, month) {
    if (!this.data || !this.data.trades) return null;

    const monthStart = new Date(year, month, 1);
    const monthEnd = new Date(year, month + 1, 0);

    const monthTrades = this.data.trades.filter(trade => {
      const entryDate = new Date(trade.entryDate);
      return entryDate >= monthStart && entryDate <= monthEnd;
    });

    if (monthTrades.length === 0) return null;

    const winCount = monthTrades.filter(t => t.pnl > 0).length;
    const winRate = monthTrades.length > 0 ? winCount / monthTrades.length : 0;

    // Get most common regime
    const regimes = monthTrades.map(t => t.regime).filter(r => r);
    const regimeCounts = {};
    regimes.forEach(r => {
      regimeCounts[r] = (regimeCounts[r] || 0) + 1;
    });
    const mostCommonRegime = Object.keys(regimeCounts).reduce((a, b) => 
      regimeCounts[a] > regimeCounts[b] ? a : b, null
    );

    return {
      tradeCount: monthTrades.length,
      winRate,
      regime: mostCommonRegime
    };
  }

  /**
   * Zoom to specific month in equity curve
   */
  zoomToMonth(monthData) {
    // Emit event to zoom equity curve to this month
    $(document).trigger('heatmap-month-selected', [monthData]);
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
      .text('No monthly returns data available');
  }

  /**
   * Get X scale (for BaseChart compatibility)
   */
  getXScale() {
    // Not used for heatmap, but required by BaseChart
    return null;
  }

  /**
   * Get Y scale (for BaseChart compatibility)
   */
  getYScale() {
    // Not used for heatmap, but required by BaseChart
    return null;
  }
}

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
  module.exports = MonthlyHeatmap;
}

