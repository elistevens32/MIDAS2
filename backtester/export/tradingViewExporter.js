/**
 * TradingView Pine Script v5 Exporter
 * 
 * Phase 5 - Feature 5.9: Export to TradingView
 * 
 * **Purpose:** Export backtest results to TradingView Pine Script v5 format
 * **Why:** Visualize backtest results in TradingView charts
 * 
 * **Key Features:**
 * - Generates Pine Script v5 code
 * - Includes entry/exit signals
 * - Includes performance metrics
 * - Includes equity curve visualization
 * - Includes trade annotations
 * 
 * @module backtester/export/tradingViewExporter
 */

const { logger } = require('../../utils/logger');

/**
 * Escape string for Pine Script
 * 
 * @param {string} str - String to escape
 * @returns {string} Escaped string
 */
function escapePineString(str) {
  if (!str) return '';
  return String(str)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n');
}

/**
 * Format date for Pine Script
 * 
 * @param {Date|string} date - Date to format
 * @returns {string} Formatted date (YYYY-MM-DD HH:MM)
 */
function formatPineDate(date) {
  if (!date) return '';
  const d = date instanceof Date ? date : new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  return `${year}.${month}.${day} ${hours}:${minutes}`;
}

/**
 * Generate Pine Script v5 code from backtest results
 * 
 * @param {Object} backtestData - Backtest data:
 *   - {Object} strategy - Strategy info: { name, id }
 *   - {Object} backtest - Backtest info: { symbol, timeframe, id }
 *   - {Object} metrics - Performance metrics
 *   - {Array} trades - Array of trades
 *   - {Array} equityCurve - Equity curve data
 * @returns {string} Pine Script v5 code
 */
function generatePineScript(backtestData) {
  const {
    strategy = {},
    backtest = {},
    metrics = {},
    trades = [],
    equityCurve = []
  } = backtestData;
  
  const strategyName = strategy.name || 'Backtest Strategy';
  const symbol = backtest.symbol || 'ES';
  const timeframe = backtest.timeframe || '5';
  const backtestId = backtest.id || 'unknown';
  
  // Calculate win rate
  const totalTrades = trades.length;
  const winningTrades = trades.filter(t => t.pnl > 0).length;
  const winRate = totalTrades > 0 ? (winningTrades / totalTrades * 100).toFixed(2) : '0.00';
  
  // Calculate total P&L
  const totalPnL = trades.reduce((sum, t) => sum + (t.pnl || 0), 0);
  
  // Generate entry/exit signals
  const entrySignals = trades.map(trade => {
    const entryDate = formatPineDate(trade.entryDate);
    const entryPrice = trade.entryPrice || 0;
    const direction = trade.direction || 'long';
    return {
      date: entryDate,
      price: entryPrice,
      direction: direction.toLowerCase()
    };
  });
  
  const exitSignals = trades
    .filter(t => t.exitDate && t.exitPrice)
    .map(trade => {
      const exitDate = formatPineDate(trade.exitDate);
      const exitPrice = trade.exitPrice || 0;
      return {
        date: exitDate,
        price: exitPrice,
        pnl: trade.pnl || 0
      };
    });
  
  // Build Pine Script code
  let pineScript = `//@version=5
indicator("${escapePineString(strategyName)} - Backtest Results", overlay=true, max_bars_back=500)

// ============================================================================
// Backtest Information
// ============================================================================
// Strategy: ${escapePineString(strategyName)}
// Symbol: ${symbol}
// Timeframe: ${timeframe}
// Backtest ID: ${backtestId}
// Generated: ${new Date().toISOString()}
//
// Performance Metrics:
//   Total Trades: ${totalTrades}
//   Win Rate: ${winRate}%
//   Total P&L: $${totalPnL.toFixed(2)}
//   Sharpe Ratio: ${metrics.sharpe ? metrics.sharpe.toFixed(2) : 'N/A'}
//   Max Drawdown: ${metrics.maxDrawdown ? (metrics.maxDrawdown * 100).toFixed(2) + '%' : 'N/A'}
//   Profit Factor: ${metrics.profitFactor ? metrics.profitFactor.toFixed(2) : 'N/A'}
//   Avg R-Multiple: ${metrics.avgRMultiple ? metrics.avgRMultiple.toFixed(2) : 'N/A'}
// ============================================================================

// Entry signals
var entrySignals = array.new<line>()
var exitSignals = array.new<line>()
var entryLabels = array.new<label>()
var exitLabels = array.new<label>()

// Entry signal data
entryData = array.new<array>()
`;

  // Add entry signals
  entrySignals.forEach((signal, index) => {
    const color = signal.direction === 'long' ? 'color.green' : 'color.red';
    const labelText = signal.direction === 'long' ? 'LONG' : 'SHORT';
    
    pineScript += `
// Entry ${index + 1}: ${signal.direction.toUpperCase()} at ${signal.date}
if time == timestamp("${signal.date}")
    entryLine = line.new(bar_index, ${signal.price}, bar_index + 1, ${signal.price}, color=${color}, width=2, style=line.style_solid)
    array.push(entrySignals, entryLine)
    
    entryLabel = label.new(bar_index, ${signal.price}, "${labelText}", color=${color}, textcolor=color.white, style=label.style_label_up, size=size.small)
    array.push(entryLabels, entryLabel)
`;
  });
  
  // Add exit signals
  exitSignals.forEach((exit, index) => {
    const pnl = exit.pnl || 0;
    const color = pnl > 0 ? 'color.green' : 'color.red';
    const labelText = pnl > 0 ? `EXIT +$${pnl.toFixed(2)}` : `EXIT $${pnl.toFixed(2)}`;
    
    pineScript += `
// Exit ${index + 1}: ${labelText} at ${exit.date}
if time == timestamp("${exit.date}")
    exitLine = line.new(bar_index, ${exit.price}, bar_index + 1, ${exit.price}, color=${color}, width=2, style=line.style_dashed)
    array.push(exitSignals, exitLine)
    
    exitLabel = label.new(bar_index, ${exit.price}, "${labelText}", color=${color}, textcolor=color.white, style=label.style_label_down, size=size.small)
    array.push(exitLabels, exitLabel)
`;
  });
  
  // Add performance table
  pineScript += `
// Performance metrics table
var table perfTable = table.new(position.top_right, 2, 8, bgcolor=color.new(color.black, 80), border_width=1)

if barstate.islast
    table.cell(perfTable, 0, 0, "Metric", text_color=color.white, text_size=size.small)
    table.cell(perfTable, 1, 0, "Value", text_color=color.white, text_size=size.small)
    
    table.cell(perfTable, 0, 1, "Total Trades", text_color=color.white, text_size=size.small)
    table.cell(perfTable, 1, 1, "${totalTrades}", text_color=color.white, text_size=size.small)
    
    table.cell(perfTable, 0, 2, "Win Rate", text_color=color.white, text_size=size.small)
    table.cell(perfTable, 1, 2, "${winRate}%", text_color=${winRate > 50 ? 'color.green' : 'color.red'}, text_size=size.small)
    
    table.cell(perfTable, 0, 3, "Total P&L", text_color=color.white, text_size=size.small)
    table.cell(perfTable, 1, 3, "$${totalPnL.toFixed(2)}", text_color=${totalPnL > 0 ? 'color.green' : 'color.red'}, text_size=size.small)
    
    table.cell(perfTable, 0, 4, "Sharpe Ratio", text_color=color.white, text_size=size.small)
    table.cell(perfTable, 1, 4, "${metrics.sharpe ? metrics.sharpe.toFixed(2) : 'N/A'}", text_color=color.white, text_size=size.small)
    
    table.cell(perfTable, 0, 5, "Max Drawdown", text_color=color.white, text_size=size.small)
    table.cell(perfTable, 1, 5, "${metrics.maxDrawdown ? (metrics.maxDrawdown * 100).toFixed(2) + '%' : 'N/A'}", text_color=color.white, text_size=size.small)
    
    table.cell(perfTable, 0, 6, "Profit Factor", text_color=color.white, text_size=size.small)
    table.cell(perfTable, 1, 6, "${metrics.profitFactor ? metrics.profitFactor.toFixed(2) : 'N/A'}", text_color=color.white, text_size=size.small)
    
    table.cell(perfTable, 0, 7, "Avg R-Multiple", text_color=color.white, text_size=size.small)
    table.cell(perfTable, 1, 7, "${metrics.avgRMultiple ? metrics.avgRMultiple.toFixed(2) : 'N/A'}", text_color=color.white, text_size=size.small)
`;

  // Add equity curve plot (if available)
  if (equityCurve && equityCurve.length > 0) {
    pineScript += `
// Equity curve (normalized to starting equity)
var float startingEquity = ${equityCurve[0]?.equity || 100000}
var float currentEquity = startingEquity
var float equityChange = 0.0

// Calculate equity change per bar (simplified)
if barstate.isconfirmed
    equityChange := (close - open) / open * currentEquity * 0.01  // Simplified calculation
    currentEquity := currentEquity + equityChange

// Plot equity curve (as percentage change)
equityPercent = (currentEquity / startingEquity - 1) * 100
plot(equityPercent, "Equity %", color=color.blue, linewidth=2, display=display.pane)
`;
  }
  
  pineScript += `
// Cleanup old lines and labels (keep last 100)
if array.size(entrySignals) > 100
    oldLine = array.shift(entrySignals)
    line.delete(oldLine)

if array.size(exitSignals) > 100
    oldLine = array.shift(exitSignals)
    line.delete(oldLine)

if array.size(entryLabels) > 100
    oldLabel = array.shift(entryLabels)
    label.delete(oldLabel)

if array.size(exitLabels) > 100
    oldLabel = array.shift(exitLabels)
    label.delete(oldLabel)
`;
  
  return pineScript;
}

/**
 * Export backtest to TradingView Pine Script format
 * 
 * @param {Object} backtestData - Backtest data from formatBacktestResult
 * @returns {Object} Export result: { pineScript, filename, mimeType }
 */
function exportToTradingView(backtestData) {
  try {
    const strategyName = backtestData.strategy?.name || 'Backtest';
    const symbol = backtestData.backtest?.symbol || 'ES';
    const backtestId = backtestData.backtest?.id || 'unknown';
    
    // Generate Pine Script code
    const pineScript = generatePineScript(backtestData);
    
    // Generate filename
    const timestamp = new Date().toISOString().split('T')[0];
    const filename = `${strategyName}_${symbol}_${backtestId}_${timestamp}.pine`;
    
    logger.info('TradingView export generated', {
      strategyName,
      symbol,
      backtestId,
      filename,
      tradesCount: backtestData.trades?.length || 0
    });
    
    return {
      success: true,
      pineScript,
      filename,
      mimeType: 'text/plain',
      format: 'pine-script-v5'
    };
    
  } catch (error) {
    logger.error('Error exporting to TradingView', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

module.exports = {
  generatePineScript,
  exportToTradingView,
  escapePineString,
  formatPineDate
};

