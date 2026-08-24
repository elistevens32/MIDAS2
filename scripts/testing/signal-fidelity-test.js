/**
 * Signal Fidelity Test
 * 
 * Phase 6.3: Signal Fidelity Test (Critical for Live Trading)
 * 
 * This script tests that Signal Gen produces signals that match Python Alpha Miner
 * backtest results within acceptable tolerances. This is critical for ensuring that
 * strategies discovered by Python Alpha Miner will execute correctly in live trading.
 * 
 * **Test Process:**
 * 1. Load Strategy Passport (or Python backtest results)
 * 2. Run Signal Gen on historical data matching passport's date range
 * 3. Export Signal Gen signals/trades to comparable format
 * 4. Compare trade-by-trade with Python results
 * 5. Generate reconciliation report
 * 
 * **Success Criteria:**
 * - >98% trade match (entry/exit times, direction)
 * - Entry/exit times within 1 bar tolerance
 * - Entry/exit prices within tick tolerance (ES = ±0.25 points)
 * - Same number of trades (±5% tolerance)
 * 
 * **Usage:**
 *   node scripts/testing/signal-fidelity-test.js \
 *     --passport path/to/strategy-passport.json \
 *     --deployment-id 123 \
 *     --start-date 2021-01-01 \
 *     --end-date 2025-12-15 \
 *     --output-dir ./fidelity-results
 * 
 * **Alternative (with Python trade list):**
 *   node scripts/testing/signal-fidelity-test.js \
 *     --python-trades path/to/python-trades.json \
 *     --deployment-id 123 \
 *     --output-dir ./fidelity-results
 */

const fs = require('fs').promises;
const path = require('path');
const { logger } = require('../../utils/logger');
const pool = require('../../config/dbConfig');
const { runHybridBacktest } = require('../../backtester/engine/hybridEngine');
const { loadBarsForBacktest } = require('../../backtester/engine/dataLoader');

// Configuration
const TOLERANCES = {
  // Time tolerance: 1 bar (e.g., 5min bar = ±5 minutes)
  TIME_TOLERANCE_MS: 5 * 60 * 1000, // 5 minutes in milliseconds (adjust per timeframe)
  
  // Price tolerance: tick size (ES = 0.25 points, NQ = 0.25 points, etc.)
  PRICE_TOLERANCE: {
    'ES': 0.25,
    'NQ': 0.25,
    'CL': 0.01,
    'GC': 0.10,
    'ZB': 0.03125, // 1/32
    'ZN': 0.015625 // 1/64
  },
  
  // Trade count tolerance: ±5%
  TRADE_COUNT_TOLERANCE_PCT: 0.05,
  
  // Minimum match percentage: >98%
  MIN_MATCH_PCT: 0.98
};

/**
 * Load Strategy Passport JSON
 * @param {string} passportPath - Path to Strategy Passport JSON file
 * @returns {Promise<Object>} Strategy Passport object
 */
async function loadStrategyPassport(passportPath) {
  try {
    const content = await fs.readFile(passportPath, 'utf8');
    const passport = JSON.parse(content);
    
    logger.info('Loaded Strategy Passport', {
      strategyId: passport.strategy_id,
      symbol: passport.symbol,
      timeframe: passport.timeframe
    });
    
    return passport;
  } catch (error) {
    throw new Error(`Failed to load Strategy Passport: ${error.message}`);
  }
}

/**
 * Load Python backtest trades from JSON file
 * @param {string} tradesPath - Path to Python trades JSON file
 * @returns {Promise<Array>} Array of trade objects
 */
async function loadPythonTrades(tradesPath) {
  try {
    const content = await fs.readFile(tradesPath, 'utf8');
    const trades = JSON.parse(content);
    
    if (!Array.isArray(trades)) {
      throw new Error('Python trades file must contain an array of trades');
    }
    
    logger.info('Loaded Python trades', {
      tradeCount: trades.length
    });
    
    return trades;
  } catch (error) {
    throw new Error(`Failed to load Python trades: ${error.message}`);
  }
}

/**
 * Extract trades from Strategy Passport
 * Strategy Passports may include trade lists in validation_summary or separate field
 * @param {Object} passport - Strategy Passport object
 * @returns {Array} Array of trade objects (or empty if not available)
 */
function extractTradesFromPassport(passport) {
  // Strategy Passport format may vary - check common locations
  if (passport.trades && Array.isArray(passport.trades)) {
    return passport.trades;
  }
  
  if (passport.validation_summary && passport.validation_summary.trades) {
    return passport.validation_summary.trades;
  }
  
  // If trades not in passport, they need to be provided separately
  logger.warn('No trades found in Strategy Passport - will need separate Python trades file');
  return [];
}

/**
 * Run Signal Gen on historical data using backtester (exact Signal Gen replay)
 * 
 * Uses the backtester's Signal Gen replay functionality which exactly replicates
 * Signal Gen behavior on historical data. This ensures 100% fidelity with live trading.
 * 
 * @param {Object} deployment - Deployment object
 * @param {string} startDate - Start date (ISO format)
 * @param {string} endDate - End date (ISO format)
 * @returns {Promise<Array>} Array of generated trades
 */
async function runSignalGenHistorical(deployment, startDate, endDate) {
  logger.info('Running Signal Gen on historical data using backtester', {
    deploymentId: deployment.id,
    strategyName: deployment.strategy_name,
    symbol: deployment.symbol,
    timeframe: deployment.timeframe,
    startDate,
    endDate
  });
  
  // Parse parameters if JSON string
  let parameters = {};
  if (deployment.parameters) {
    if (typeof deployment.parameters === 'string') {
      try {
        parameters = JSON.parse(deployment.parameters);
      } catch (error) {
        logger.warn('Failed to parse deployment parameters', { error: error.message });
        parameters = {};
      }
    } else if (typeof deployment.parameters === 'object') {
      parameters = deployment.parameters;
    }
  }
  
  // Load bars for backtest (uses same data source as Signal Gen)
  const bars = await loadBarsForBacktest({
    symbol: deployment.symbol,
    timeframe: deployment.timeframe,
    fromDate: new Date(startDate),
    toDate: new Date(endDate)
  });
  
  if (!bars || bars.length === 0) {
    throw new Error(`No bars available for ${deployment.symbol} ${deployment.timeframe} in date range ${startDate} to ${endDate}`);
  }
  
  logger.info('Loaded bars for backtest', {
    barCount: bars.length,
    startDate,
    endDate
  });
  
  // Run backtest using hybrid engine (exactly replays Signal Gen)
  const backtestResult = await runHybridBacktest(
    bars,
    {
      strategyName: deployment.strategy_name,
      parameters: parameters,
      symbol: deployment.symbol,
      timeframe: deployment.timeframe
    },
    {
      initialEquity: 100000,
      applyTsnFilters: true, // Apply TSN filters (same as live)
      applyTradeManager: false, // Don't apply Trade Manager for fidelity test (focus on signal generation)
      executionConfig: {
        slippageModel: 'bar_vwap_microprice', // Match Python Alpha Miner slippage model
        commission: 0 // Can be configured if needed
      }
    }
  );
  
  // Extract trades from backtest result
  const trades = (backtestResult.tradesArray || []).map(trade => ({
    entryTime: trade.entryDate || trade.entry_time || trade.entryDate,
    entryPrice: trade.entryPrice || trade.entry_price,
    exitTime: trade.exitDate || trade.exit_time || trade.exitDate,
    exitPrice: trade.exitPrice || trade.exit_price,
    direction: trade.direction,
    pnl: trade.pnl,
    holdingPeriodBars: trade.holdingPeriod || trade.holding_period_bars
  }));
  
  logger.info('Signal Gen historical run complete', {
    tradeCount: trades.length,
    totalPnL: backtestResult.pnl,
    sharpe: backtestResult.sharpe
  });
  
  return trades;
}

/**
 * Export trades to CSV format
 * @param {Array} trades - Array of trade objects
 * @param {string} outputPath - Output file path
 */
async function exportTradesToCSV(trades, outputPath) {
  const headers = [
    'entry_time',
    'entry_price',
    'exit_time',
    'exit_price',
    'direction',
    'pnl',
    'holding_period_bars'
  ];
  
  const rows = trades.map(trade => [
    trade.entryTime || trade.entry_time,
    trade.entryPrice || trade.entry_price,
    trade.exitTime || trade.exit_time,
    trade.exitPrice || trade.exit_price,
    trade.direction,
    trade.pnl || '',
    trade.holdingPeriodBars || trade.holding_period_bars || ''
  ]);
  
  const csvContent = [
    headers.join(','),
    ...rows.map(row => row.map(cell => `"${cell}"`).join(','))
  ].join('\n');
  
  await fs.writeFile(outputPath, csvContent, 'utf8');
  logger.info('Exported trades to CSV', { path: outputPath, tradeCount: trades.length });
}

/**
 * Export trades to JSON format
 * @param {Array} trades - Array of trade objects
 * @param {string} outputPath - Output file path
 */
async function exportTradesToJSON(trades, outputPath) {
  const jsonContent = JSON.stringify(trades, null, 2);
  await fs.writeFile(outputPath, jsonContent, 'utf8');
  logger.info('Exported trades to JSON', { path: outputPath, tradeCount: trades.length });
}

/**
 * Normalize trade format for comparison
 * @param {Object} trade - Trade object (from Signal Gen or Python)
 * @returns {Object} Normalized trade object
 */
function normalizeTrade(trade) {
  return {
    entryTime: new Date(trade.entryTime || trade.entry_time || trade.entryDate || trade.entry_date).getTime(),
    entryPrice: parseFloat(trade.entryPrice || trade.entry_price),
    exitTime: trade.exitTime || trade.exit_time || trade.exitDate || trade.exit_date 
      ? new Date(trade.exitTime || trade.exit_time || trade.exitDate || trade.exit_date).getTime()
      : null,
    exitPrice: trade.exitPrice || trade.exit_price ? parseFloat(trade.exitPrice || trade.exit_price) : null,
    direction: (trade.direction || 'long').toLowerCase()
  };
}

/**
 * Compare two trades with tolerance checks
 * @param {Object} signalGenTrade - Trade from Signal Gen
 * @param {Object} pythonTrade - Trade from Python Alpha Miner
 * @param {string} symbol - Trading symbol (for price tolerance)
 * @param {number} timeframeMinutes - Timeframe in minutes (for time tolerance)
 * @returns {Object} Comparison result
 */
function compareTrades(signalGenTrade, pythonTrade, symbol, timeframeMinutes) {
  const sig = normalizeTrade(signalGenTrade);
  const py = normalizeTrade(pythonTrade);
  
  const timeTolerance = timeframeMinutes * 60 * 1000; // Convert to milliseconds
  const priceTolerance = TOLERANCES.PRICE_TOLERANCE[symbol] || 0.25; // Default to ES tolerance
  
  const result = {
    match: true,
    discrepancies: []
  };
  
  // Compare direction (must match exactly)
  if (sig.direction !== py.direction) {
    result.match = false;
    result.discrepancies.push({
      field: 'direction',
      signalGen: sig.direction,
      python: py.direction,
      tolerance: 'exact match required'
    });
  }
  
  // Compare entry time (within 1 bar tolerance)
  const entryTimeDiff = Math.abs(sig.entryTime - py.entryTime);
  if (entryTimeDiff > timeTolerance) {
    result.match = false;
    result.discrepancies.push({
      field: 'entry_time',
      signalGen: new Date(sig.entryTime).toISOString(),
      python: new Date(py.entryTime).toISOString(),
      differenceMs: entryTimeDiff,
      tolerance: `${timeframeMinutes} minutes (${timeTolerance}ms)`
    });
  }
  
  // Compare exit time (within 1 bar tolerance)
  if (sig.exitTime && py.exitTime) {
    const exitTimeDiff = Math.abs(sig.exitTime - py.exitTime);
    if (exitTimeDiff > timeTolerance) {
      result.match = false;
      result.discrepancies.push({
        field: 'exit_time',
        signalGen: new Date(sig.exitTime).toISOString(),
        python: new Date(py.exitTime).toISOString(),
        differenceMs: exitTimeDiff,
        tolerance: `${timeframeMinutes} minutes (${timeTolerance}ms)`
      });
    }
  } else if (sig.exitTime !== py.exitTime) {
    // One has exit time, other doesn't
    result.match = false;
    result.discrepancies.push({
      field: 'exit_time',
      signalGen: sig.exitTime ? new Date(sig.exitTime).toISOString() : 'null',
      python: py.exitTime ? new Date(py.exitTime).toISOString() : 'null',
      tolerance: 'both must have exit time'
    });
  }
  
  // Compare entry price (within tick tolerance)
  const entryPriceDiff = Math.abs(sig.entryPrice - py.entryPrice);
  if (entryPriceDiff > priceTolerance) {
    result.match = false;
    result.discrepancies.push({
      field: 'entry_price',
      signalGen: sig.entryPrice,
      python: py.entryPrice,
      difference: entryPriceDiff,
      tolerance: priceTolerance
    });
  }
  
  // Compare exit price (within tick tolerance)
  if (sig.exitPrice && py.exitPrice) {
    const exitPriceDiff = Math.abs(sig.exitPrice - py.exitPrice);
    if (exitPriceDiff > priceTolerance) {
      result.match = false;
      result.discrepancies.push({
        field: 'exit_price',
        signalGen: sig.exitPrice,
        python: py.exitPrice,
        difference: exitPriceDiff,
        tolerance: priceTolerance
      });
    }
  }
  
  return result;
}

/**
 * Match trades between Signal Gen and Python results
 * Uses greedy matching algorithm (matches closest trades first)
 * @param {Array} signalGenTrades - Trades from Signal Gen
 * @param {Array} pythonTrades - Trades from Python Alpha Miner
 * @param {string} symbol - Trading symbol
 * @param {number} timeframeMinutes - Timeframe in minutes
 * @returns {Array} Array of match results
 */
function matchTrades(signalGenTrades, pythonTrades, symbol, timeframeMinutes) {
  const matches = [];
  const usedPythonIndices = new Set();
  
  // Sort both arrays by entry time
  const sortedSig = [...signalGenTrades].sort((a, b) => {
    const timeA = new Date(a.entryTime || a.entry_time || a.entryDate || a.entry_date).getTime();
    const timeB = new Date(b.entryTime || b.entry_time || b.entryDate || b.entry_date).getTime();
    return timeA - timeB;
  });
  
  const sortedPy = [...pythonTrades].sort((a, b) => {
    const timeA = new Date(a.entryTime || a.entry_time || a.entryDate || a.entry_date).getTime();
    const timeB = new Date(b.entryTime || b.entry_time || b.entryDate || b.entry_date).getTime();
    return timeA - timeB;
  });
  
  // Match trades
  for (const sigTrade of sortedSig) {
    let bestMatch = null;
    let bestScore = Infinity;
    let bestIndex = -1;
    
    for (let i = 0; i < sortedPy.length; i++) {
      if (usedPythonIndices.has(i)) continue;
      
      const pyTrade = sortedPy[i];
      const comparison = compareTrades(sigTrade, pyTrade, symbol, timeframeMinutes);
      
      // Calculate match score (lower is better)
      // Score based on time difference and price difference
      const sig = normalizeTrade(sigTrade);
      const py = normalizeTrade(pyTrade);
      const timeDiff = Math.abs(sig.entryTime - py.entryTime);
      const priceDiff = Math.abs(sig.entryPrice - py.entryPrice);
      const score = timeDiff + (priceDiff * 1000); // Weight price difference
      
      if (comparison.match && score < bestScore) {
        bestMatch = pyTrade;
        bestScore = score;
        bestIndex = i;
      }
    }
    
    if (bestMatch) {
      matches.push({
        signalGenTrade: sigTrade,
        pythonTrade: bestMatch,
        comparison: compareTrades(sigTrade, bestMatch, symbol, timeframeMinutes),
        matched: true
      });
      usedPythonIndices.add(bestIndex);
    } else {
      // No match found
      matches.push({
        signalGenTrade: sigTrade,
        pythonTrade: null,
        comparison: null,
        matched: false
      });
    }
  }
  
  // Find unmatched Python trades
  for (let i = 0; i < sortedPy.length; i++) {
    if (!usedPythonIndices.has(i)) {
      matches.push({
        signalGenTrade: null,
        pythonTrade: sortedPy[i],
        comparison: null,
        matched: false
      });
    }
  }
  
  return matches;
}

/**
 * Generate reconciliation report
 * @param {Array} matches - Array of trade matches
 * @param {Object} config - Test configuration
 * @returns {Object} Reconciliation report
 */
function generateReconciliationReport(matches, config) {
  const totalSignalGen = matches.filter(m => m.signalGenTrade).length;
  const totalPython = matches.filter(m => m.pythonTrade).length;
  const matched = matches.filter(m => m.matched && m.comparison && m.comparison.match).length;
  const unmatched = matches.filter(m => !m.matched).length;
  const matchedWithDiscrepancies = matches.filter(m => 
    m.matched && m.comparison && !m.comparison.match
  ).length;
  
  const matchPercentage = totalPython > 0 ? (matched / totalPython) : 0;
  const tradeCountDiff = Math.abs(totalSignalGen - totalPython);
  const tradeCountDiffPct = totalPython > 0 ? (tradeCountDiff / totalPython) : 0;
  
  const report = {
    summary: {
      totalSignalGenTrades: totalSignalGen,
      totalPythonTrades: totalPython,
      matchedTrades: matched,
      unmatchedTrades: unmatched,
      matchedWithDiscrepancies: matchedWithDiscrepancies,
      matchPercentage: matchPercentage,
      tradeCountDifference: tradeCountDiff,
      tradeCountDifferencePct: tradeCountDiffPct,
      passed: matchPercentage >= TOLERANCES.MIN_MATCH_PCT && 
              tradeCountDiffPct <= TOLERANCES.TRADE_COUNT_TOLERANCE_PCT
    },
    matches: matches,
    config: config
  };
  
  return report;
}

/**
 * Export reconciliation report
 * @param {Object} report - Reconciliation report
 * @param {string} outputDir - Output directory
 */
async function exportReconciliationReport(report, outputDir) {
  await fs.mkdir(outputDir, { recursive: true });
  
  // Export JSON report
  const jsonPath = path.join(outputDir, 'reconciliation-report.json');
  await fs.writeFile(jsonPath, JSON.stringify(report, null, 2), 'utf8');
  
  // Export human-readable text report
  const textPath = path.join(outputDir, 'reconciliation-report.txt');
  const textReport = generateTextReport(report);
  await fs.writeFile(textPath, textReport, 'utf8');
  
  logger.info('Exported reconciliation report', {
    jsonPath,
    textPath
  });
}

/**
 * Generate human-readable text report
 * @param {Object} report - Reconciliation report
 * @returns {string} Text report
 */
function generateTextReport(report) {
  const { summary, matches } = report;
  
  let text = '='.repeat(80) + '\n';
  text += 'SIGNAL FIDELITY TEST - RECONCILIATION REPORT\n';
  text += '='.repeat(80) + '\n\n';
  
  text += 'SUMMARY\n';
  text += '-'.repeat(80) + '\n';
  text += `Total Signal Gen Trades: ${summary.totalSignalGenTrades}\n`;
  text += `Total Python Trades: ${summary.totalPythonTrades}\n`;
  text += `Matched Trades: ${summary.matchedTrades}\n`;
  text += `Unmatched Trades: ${summary.unmatchedTrades}\n`;
  text += `Matched with Discrepancies: ${summary.matchedWithDiscrepancies}\n`;
  text += `Match Percentage: ${(summary.matchPercentage * 100).toFixed(2)}%\n`;
  text += `Trade Count Difference: ${summary.tradeCountDifference} (${(summary.tradeCountDifferencePct * 100).toFixed(2)}%)\n`;
  text += `Status: ${summary.passed ? '✅ PASSED' : '❌ FAILED'}\n\n`;
  
  if (summary.passed) {
    text += '✅ Test PASSED - Signal Gen matches Python Alpha Miner within tolerances\n';
  } else {
    text += '❌ Test FAILED - Signal Gen does not match Python Alpha Miner\n';
    if (summary.matchPercentage < TOLERANCES.MIN_MATCH_PCT) {
      text += `   - Match percentage (${(summary.matchPercentage * 100).toFixed(2)}%) below minimum (${(TOLERANCES.MIN_MATCH_PCT * 100).toFixed(2)}%)\n`;
    }
    if (summary.tradeCountDifferencePct > TOLERANCES.TRADE_COUNT_TOLERANCE_PCT) {
      text += `   - Trade count difference (${(summary.tradeCountDifferencePct * 100).toFixed(2)}%) exceeds tolerance (${(TOLERANCES.TRADE_COUNT_TOLERANCE_PCT * 100).toFixed(2)}%)\n`;
    }
  }
  
  text += '\n';
  text += 'DETAILED MATCHES\n';
  text += '-'.repeat(80) + '\n';
  
  matches.forEach((match, index) => {
    if (match.matched && match.comparison && match.comparison.match) {
      text += `Match ${index + 1}: ✅ MATCHED\n`;
    } else if (match.matched && match.comparison && !match.comparison.match) {
      text += `Match ${index + 1}: ⚠️  MATCHED WITH DISCREPANCIES\n`;
      match.comparison.discrepancies.forEach(disc => {
        text += `   - ${disc.field}: Signal Gen=${disc.signalGen}, Python=${disc.python}\n`;
      });
    } else {
      text += `Match ${index + 1}: ❌ UNMATCHED\n`;
      if (match.signalGenTrade) {
        const sig = normalizeTrade(match.signalGenTrade);
        text += `   Signal Gen Trade: ${new Date(sig.entryTime).toISOString()} ${sig.direction} @ ${sig.entryPrice}\n`;
      }
      if (match.pythonTrade) {
        const py = normalizeTrade(match.pythonTrade);
        text += `   Python Trade: ${new Date(py.entryTime).toISOString()} ${py.direction} @ ${py.entryPrice}\n`;
      }
    }
    text += '\n';
  });
  
  return text;
}

/**
 * Main test function
 */
async function runSignalFidelityTest(options) {
  const {
    passportPath,
    pythonTradesPath,
    deploymentId,
    startDate,
    endDate,
    outputDir = './fidelity-results'
  } = options;
  
  logger.info('Starting Signal Fidelity Test', options);
  
  // Load Strategy Passport or Python trades
  let pythonTrades = [];
  let passport = null;
  
  if (passportPath) {
    passport = await loadStrategyPassport(passportPath);
    pythonTrades = extractTradesFromPassport(passport);
    
    if (pythonTrades.length === 0 && !pythonTradesPath) {
      throw new Error('No trades found in Strategy Passport and no Python trades file provided');
    }
  }
  
  if (pythonTradesPath) {
    pythonTrades = await loadPythonTrades(pythonTradesPath);
  }
  
  if (pythonTrades.length === 0) {
    throw new Error('No Python trades available for comparison');
  }
  
  // Get deployment
  const deploymentResult = await pool.query(
    'SELECT * FROM strategy_deployments WHERE id = $1',
    [deploymentId]
  );
  
  if (deploymentResult.rows.length === 0) {
    throw new Error(`Deployment ${deploymentId} not found`);
  }
  
  const deployment = deploymentResult.rows[0];
  
  // Parse parameters if JSON string
  if (deployment.parameters && typeof deployment.parameters === 'string') {
    try {
      deployment.parameters = JSON.parse(deployment.parameters);
    } catch (error) {
      logger.warn('Failed to parse deployment parameters', { error: error.message });
      deployment.parameters = {};
    }
  }
  
  // Determine date range
  const testStartDate = startDate || (passport && passport.data_range && passport.data_range.oos_period 
    ? passport.data_range.oos_period.split(' to ')[0] 
    : null);
  const testEndDate = endDate || (passport && passport.data_range && passport.data_range.oos_period 
    ? passport.data_range.oos_period.split(' to ')[1] 
    : null);
  
  if (!testStartDate || !testEndDate) {
    throw new Error('Start date and end date required (provide via options or in Strategy Passport)');
  }
  
  // Run Signal Gen on historical data
  const signalGenTrades = await runSignalGenHistorical(deployment, testStartDate, testEndDate);
  
  // Export Signal Gen trades
  await fs.mkdir(outputDir, { recursive: true });
  await exportTradesToCSV(signalGenTrades, path.join(outputDir, 'signal-gen-trades.csv'));
  await exportTradesToJSON(signalGenTrades, path.join(outputDir, 'signal-gen-trades.json'));
  
  // Export Python trades for reference
  await exportTradesToCSV(pythonTrades, path.join(outputDir, 'python-trades.csv'));
  await exportTradesToJSON(pythonTrades, path.join(outputDir, 'python-trades.json'));
  
  // Match and compare trades
  const symbol = deployment.symbol || (passport && passport.symbol) || 'ES';
  const timeframe = deployment.timeframe || (passport && passport.timeframe) || '5min';
  const timeframeMinutes = parseInt(timeframe.replace(/[^0-9]/g, '')) || 5;
  
  const matches = matchTrades(signalGenTrades, pythonTrades, symbol, timeframeMinutes);
  
  // Generate reconciliation report
  const report = generateReconciliationReport(matches, {
    deploymentId,
    symbol,
    timeframe,
    startDate: testStartDate,
    endDate: testEndDate,
    passportPath,
    pythonTradesPath
  });
  
  // Export report
  await exportReconciliationReport(report, outputDir);
  
  logger.info('Signal Fidelity Test complete', {
    matchPercentage: (report.summary.matchPercentage * 100).toFixed(2) + '%',
    passed: report.summary.passed,
    outputDir
  });
  
  return report;
}

// CLI interface
if (require.main === module) {
  const args = process.argv.slice(2);
  const options = {};
  
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].replace('--', '');
    const value = args[i + 1];
    options[key] = value;
  }
  
  runSignalFidelityTest(options)
    .then(report => {
      console.log('\n' + '='.repeat(80));
      console.log('SIGNAL FIDELITY TEST COMPLETE');
      console.log('='.repeat(80));
      console.log(`Match Percentage: ${(report.summary.matchPercentage * 100).toFixed(2)}%`);
      console.log(`Status: ${report.summary.passed ? '✅ PASSED' : '❌ FAILED'}`);
      console.log(`Output Directory: ${options.outputDir || './fidelity-results'}`);
      console.log('='.repeat(80) + '\n');
      
      process.exit(report.summary.passed ? 0 : 1);
    })
    .catch(error => {
      logger.error('Signal Fidelity Test failed', {
        error: error.message,
        stack: error.stack
      });
      console.error('\n❌ Signal Fidelity Test failed:', error.message);
      process.exit(1);
    });
}

module.exports = {
  runSignalFidelityTest,
  compareTrades,
  matchTrades,
  generateReconciliationReport,
  TOLERANCES
};
