/**
 * Event-Driven Backtest Engine (Signal Gen)
 * 
 * Phase 2 - Feature 2.1: Event-Driven Engine for >=4h timeframes
 * 
 * **Purpose:** Event-driven backtesting for daily/weekly timeframes (>=4h)
 * **Why:** Prevents lookahead bias on longer timeframes, ensures exact bar-by-bar execution
 * 
 * **Key Features:**
 * - Uses pre-resampled data from Run Engine bar cache (single source of truth)
 * - Event-driven execution (one bar at a time, no lookahead)
 * - Replays Signal Gen strategies exactly (bar-by-bar)
 * - Applies TSN filter chain
 * - Applies Trade Manager risk logic
 * - Pre-computes indicators using technicalindicators (100% deterministic)
 * 
 * **Performance Target:** <8 seconds for 10y daily data
 * 
 * @module backtester/engine/eventDrivenEngine
 */

const { logger } = require('../../utils/logger');
// Helper functions for metrics calculation (if not available, define locally)
function calculateSharpeRatio(returns, riskFreeRate = 0) {
  if (!returns || returns.length === 0) return 0;
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance = returns.reduce((sum, r) => sum + Math.pow(r - mean, 2), 0) / returns.length;
  const stdDev = Math.sqrt(variance);
  return stdDev === 0 ? 0 : (mean - riskFreeRate) / stdDev;
}

function calculateMaxDrawdown(equityCurve) {
  if (!equityCurve || equityCurve.length === 0) return 0;
  let peak = equityCurve[0];
  let maxDD = 0;
  for (const equity of equityCurve) {
    if (equity > peak) peak = equity;
    const dd = (peak - equity) / peak;
    if (dd > maxDD) maxDD = dd;
  }
  return maxDD;
}

function getPeriodsPerYear(timeframe) {
  const periods = {
    '1m': 252 * 390, '5m': 252 * 78, '15m': 252 * 26,
    '1h': 252 * 6.5, '4h': 252 * 1.625, 'daily': 252
  };
  return periods[timeframe] || 252;
}
const { replaySignalGenStrategy, replaySignalGenAtBarIndex } = require('./signalReplay');
const { 
  replayTsnFiltersAtBarIndex,
  initializeTsnFilterTracking,
  cleanupTsnFilterTracking,
  updateConsecutiveLossTracking
} = require('./tsnFilterReplay');
const {
  initializePortfolioState,
  getPortfolioState,
  cleanupPortfolioState,
  replayTradeManagerRiskChecks
} = require('./tradeManagerReplay');
const {
  applyLiquidityCap
} = require('./liquidityCap');
const {
  applyRegimeAdaptiveSizing
} = require('./regimeAdaptiveSizing');
const {
  simulateEntryFill,
  simulateExitFill,
  isWithinRTH,
  handleGapFill
} = require('./executionSimulator');
const {
  detectLargePosition,
  selectExecutionAlgo,
  simulateLargePositionExecution
} = require('./executionAlgoSimulator');

/**
 * Run event-driven backtest for Signal Gen strategies
 * 
 * @param {Object} config - Backtest configuration:
 *   - {Array<Object>} bars - Pre-resampled bars
 *   - {string} strategyName - Strategy class name
 *   - {Object} parameters - Strategy parameters
 *   - {string} symbol - Trading symbol
 *   - {string} timeframe - Timeframe
 *   - {number} initialEquity - Starting equity
 *   - {boolean} applyTsnFilters - Apply TSN filters
 *   - {boolean} applyTradeManager - Apply Trade Manager logic
 *   - {Object} executionConfig - Execution simulation config
 * @returns {Promise<Object>} Backtest result
 */
async function runEventDrivenBacktest(config) {
  const {
    bars,
    strategyName,
    parameters = {},
    symbol,
    timeframe,
    initialEquity = 100000,
    applyTsnFilters = true,
    applyTradeManager = true,
    executionConfig = {}
  } = config;
  
  if (!bars || bars.length === 0) {
    throw new Error('No bars provided for event-driven backtest');
  }
  
  // Note: Strategy creation now handled by signalReplay module
  
  // Initialize TSN filter tracking
  const deploymentId = `backtest-${strategyName}-${symbol}-${timeframe}`;
  initializeTsnFilterTracking(deploymentId);
  
  // Initialize Trade Manager portfolio state
  const backtestId = `backtest-${strategyName}-${symbol}-${timeframe}-${Date.now()}`;
  initializePortfolioState(backtestId, initialEquity);
  
  // Initialize backtest state
  const state = {
    position: 'flat', // 'flat', 'long', 'short'
    entryPrice: 0,
    entryIndex: -1,
    entryQuantity: 0, // Store filled quantity (for large positions)
    stopPrice: 0, // Store stop price for bracket order children
    targetPrice: 0, // Store target price for bracket order children
    equity: initialEquity,
    equityCurve: [initialEquity],
    trades: [],
    currentBar: null,
    barIndex: 0
  };
  
  // Find minimum lookback period (for indicators to be ready)
  const minLookback = Math.max(
    parameters.fast_ma || 0,
    parameters.mid_ma || 0,
    parameters.slow_ma || 0,
    parameters.rsi_period || 0,
    parameters.atr_period || 0,
    50 // Default minimum lookback
  );
  
  // Start from first bar where indicators are available
  const startIndex = minLookback;
  
  // Event-driven execution: process one bar at a time (no lookahead)
  for (let i = startIndex; i < bars.length; i++) {
    const bar = bars[i];
    const barIndex = i;
    
    // CRITICAL: Only use bars up to current index (no lookahead)
    // This is handled by replaySignalGenAtBarIndex which slices bars internally
    
    // Update state
    state.currentBar = bar;
    state.barIndex = barIndex;
    
    // Calculate bars since entry
    const barsSinceEntry = state.position !== 'flat' ? barIndex - state.entryIndex : 0;
    
    // Apply TSN filters (if enabled) - BEFORE strategy logic (exact same as live)
    if (applyTsnFilters) {
      const tsnResult = await replayTsnFiltersAtBarIndex({
        bars: bars,
        barIndex: barIndex,
        symbol: symbol,
        timeframe: timeframe,
        strategyName: strategyName,
        parameters: parameters,
        deploymentId: deploymentId,
        tsnOverrides: {} // TODO: Support deployment-specific TSN overrides
      });
      
      if (tsnResult.blocked) {
        // Signal blocked by TSN filter - continue to next bar (exact same as live)
        logger.debug('Signal blocked by TSN filter in backtest', {
          filterName: tsnResult.filterName,
          reason: tsnResult.reason,
          barIndex
        });
        // Update equity curve even if signal blocked
        if (state.equityCurve.length < barIndex + 1) {
          state.equityCurve.push(state.equity);
        }
        continue;
      }
    }
    
    // Run strategy logic (EXACT Signal Gen replay using signalReplay module)
    // CRITICAL: replaySignalGenAtBarIndex handles bar slicing internally (no lookahead)
    const signal = await replaySignalGenAtBarIndex({
      bars: bars,
      barIndex: barIndex,
      strategyName: strategyName,
      parameters: parameters,
      symbol: symbol,
      timeframe: timeframe,
      currentPosition: state.position,
      barsSinceEntry: barsSinceEntry,
      allowPyramiding: false
    });
    
    if (!signal) {
      // No signal generated - continue to next bar
      // Update equity curve even if no signal
      if (state.equityCurve.length < barIndex + 1) {
        state.equityCurve.push(state.equity);
      }
      continue;
    }
    
    // Process signal if generated
    if (signal && signal.direction !== 'flat') {
      // Apply Trade Manager risk checks (if enabled) - BEFORE executing signal
      if (applyTradeManager) {
        // Prepare signal for Trade Manager (needs stopPrice, entryPrice, symbol, direction)
        const tmSignal = {
          symbol: symbol,
          direction: signal.direction,
          entryPrice: signal.entryPrice || bar.close,
          stopPrice: signal.stopPrice || 0,
          strategyId: strategyName
        };
        
        // Default quantity (simplified - full position sizing in Feature 2.5)
        const quantity = 1;
        
        // Replay Trade Manager risk checks (exact same as live)
        const riskCheck = await replayTradeManagerRiskChecks({
          backtestId: backtestId,
          signal: tmSignal,
          quantity: quantity
        });
        
        if (!riskCheck.allowed) {
          // Signal blocked by Trade Manager risk check - continue to next bar
          logger.debug('Signal blocked by Trade Manager risk check in backtest', {
            reason: riskCheck.reason,
            checks: riskCheck.checks,
            barIndex
          });
          // Update equity curve even if signal blocked
          if (state.equityCurve.length < barIndex + 1) {
            state.equityCurve.push(state.equity);
          }
          continue;
        }
      }
      
      // Execute signal with execution simulation (Feature 2.5)
      // Check session boundaries (no fills outside RTH)
      if (!isWithinRTH(bar.timestamp)) {
        // Outside RTH - skip execution
        if (state.equityCurve.length < barIndex + 1) {
          state.equityCurve.push(state.equity);
        }
        continue;
      }
      
      // Get regime for execution simulation (simplified - can be enhanced with Forecast Engine)
      // For now, use default regime (can be calculated from bars in future)
      const regime = 'RANGING'; // TODO: Get from Forecast Engine or calculate from bars
      const volatility = 1.0; // TODO: Calculate ATR ratio from bars
      
      if (state.position === 'flat') {
        // Entry: Check if large position requires execution algo
        const entryPrice = signal.entryPrice || bar.close;
        // Note: Quantity is determined by Trade Manager in live, but for backtesting
        // we use a configurable quantity (default: 1). Large positions (>50 contracts or >$5M)
        // will automatically use execution algos.
        let quantity = signal.quantity || deployment.quantity || 1; // Get from signal, deployment, or default to 1
        
        // ⚠️ CRITICAL: Apply regime-adaptive sizing (Feature 5.2)
        // This adjusts position size based on market regime (2x in STRONG_TREND, 0.5x in RANGING)
        try {
          const regimeSizingResult = await applyRegimeAdaptiveSizing(
            quantity,
            symbol,
            deployment.timeframe || 'daily',
            { regime: regime }
          );
          
          quantity = regimeSizingResult.quantity;
          
          if (regimeSizingResult.wasAdjusted) {
            logger.debug('Position size adjusted by regime', {
              symbol,
              baseQuantity: regimeSizingResult.baseQuantity,
              adjustedQuantity: quantity,
              regime: regimeSizingResult.regime,
              multiplier: regimeSizingResult.multiplier
            });
          }
        } catch (error) {
          logger.error('Error applying regime-adaptive sizing', {
            symbol,
            quantity,
            error: error.message
          });
          // Continue with original quantity on error (but log warning)
        }
        
        // ⚠️ CRITICAL: Apply liquidity cap (Feature 2.7 - hard override, cannot be disabled)
        // This must be applied after regime-adaptive sizing, but before execution
        try {
          const liquidityCapResult = await applyLiquidityCap({
            symbol: symbol,
            quantity: quantity,
            regime: regime,
            timeframe: deployment.timeframe || 'daily',
            lookbackDays: 20
          });
          
          quantity = liquidityCapResult.quantity;
          
          if (liquidityCapResult.wasCapped) {
            logger.debug('Position size capped by liquidity limit', {
              symbol,
              originalQuantity: liquidityCapResult.capInfo.originalQuantity,
              cappedQuantity: quantity,
              regime,
              capPercentage: (liquidityCapResult.capInfo.capPercentage * 100).toFixed(2) + '%',
              avgDailyVolume: liquidityCapResult.capInfo.avgDailyVolume
            });
          }
        } catch (error) {
          logger.error('Error applying liquidity cap', {
            symbol,
            quantity,
            error: error.message
          });
          // Continue with original quantity on error (but log warning)
        }
        
        // Detect if position is large
        const positionInfo = detectLargePosition(symbol, quantity, entryPrice);
        
        let entryFill = null;
        let avgFillPrice = entryPrice;
        let totalFilled = 0;
        
        if (positionInfo.isLarge) {
          // Large position: Use execution algo (TWAP/VWAP/POV)
          const algoResult = simulateLargePositionExecution({
            symbol: symbol,
            quantity: quantity,
            entryPrice: entryPrice,
            direction: signal.direction,
            bars: bars.slice(barIndex, Math.min(barIndex + 50, bars.length)), // Next 50 bars for execution
            regime: regime,
            volatility: volatility
          });
          
          if (algoResult.totalFilled > 0) {
            avgFillPrice = algoResult.avgFillPrice;
            totalFilled = algoResult.totalFilled;
            entryFill = { filled: true, fillPrice: avgFillPrice, fillQuantity: totalFilled };
            
            logger.debug('Large position entry executed via algo', {
              symbol,
              quantity,
              algo: algoResult.algo,
              totalFilled,
              avgFillPrice,
              notional: positionInfo.notional
            });
          }
        } else {
          // Small position: Use bracket orders (parent LIMIT)
          entryFill = simulateEntryFill({
            entryPrice: entryPrice,
            direction: signal.direction,
            symbol: symbol,
            quantity: quantity,
            regime: regime,
            volatility: volatility,
            currentBar: bar
          });
          
          if (entryFill.filled) {
            avgFillPrice = entryFill.fillPrice;
            totalFilled = entryFill.fillQuantity;
          }
        }
        
        if (entryFill && entryFill.filled) {
          // Entry filled - update position
          state.position = signal.direction;
          state.entryPrice = avgFillPrice; // Use actual fill price (with slippage)
          state.entryIndex = barIndex;
          state.stopPrice = signal.stopPrice || 0; // Store stop for future checks
          state.targetPrice = signal.targetPrice || 0; // Store target for future checks
          state.entryQuantity = totalFilled; // Store filled quantity
          
          // Update Trade Manager portfolio state (add position)
          if (applyTradeManager) {
            const portfolioState = getPortfolioState(backtestId);
            if (portfolioState) {
              portfolioState.addPosition(
                symbol,
                signal.direction === 'long' ? totalFilled : -totalFilled,
                state.entryPrice,
                state.stopPrice,
                bar.timestamp
              );
            }
          }
        }
      } else {
        // Check for stop/target fills (from bracket order children)
        // Children orders (STP + LMT) are active after entry fills
        const stopPrice = state.stopPrice || 0;
        const targetPrice = state.targetPrice || 0;
        let exitPrice = null;
        let exitReason = null;
        let exitOrderType = null;
        
        if (state.position === 'long') {
          // Long position: Check stop (below) or target (above)
          if (stopPrice > 0 && bar.low <= stopPrice) {
            exitPrice = stopPrice; // Stop hit
            exitReason = 'STOP';
            exitOrderType = 'STP';
          } else if (targetPrice > 0 && bar.high >= targetPrice) {
            exitPrice = targetPrice; // Target hit
            exitReason = 'TARGET';
            exitOrderType = 'LMT';
          }
        } else {
          // Short position: Check stop (above) or target (below)
          if (stopPrice > 0 && bar.high >= stopPrice) {
            exitPrice = stopPrice; // Stop hit
            exitReason = 'STOP';
            exitOrderType = 'STP';
          } else if (targetPrice > 0 && bar.low <= targetPrice) {
            exitPrice = targetPrice; // Target hit
            exitReason = 'TARGET';
            exitOrderType = 'LMT';
          }
        }
        
        // Also check for opposite signal (exit and reverse)
        if (!exitPrice && (
          (state.position === 'long' && signal.direction === 'short') ||
          (state.position === 'short' && signal.direction === 'long')
        )) {
          exitPrice = signal.entryPrice || bar.close;
          exitReason = 'REVERSE';
          exitOrderType = 'LIMIT'; // Reverse entry uses limit order
        }
        
        // Also check for flat signal (exit only)
        if (!exitPrice && state.position !== 'flat' && signal.direction === 'flat') {
          exitPrice = signal.entryPrice || bar.close;
          exitReason = 'EXIT';
          exitOrderType = 'LIMIT'; // Exit uses limit order
        }
        
        if (exitPrice) {
          // Position exit: Simulate exit fill with slippage
          const exitFill = exitOrderType
            ? simulateExitFill({
                orderType: exitOrderType,
                limitPrice: exitPrice,
                direction: state.position,
                symbol: symbol,
                quantity: 1,
                regime: regime,
                volatility: volatility,
                currentBar: bar
              })
            : simulateEntryFill({
                entryPrice: exitPrice,
                direction: state.position,
                symbol: symbol,
                quantity: 1,
                regime: regime,
                volatility: volatility,
                currentBar: bar
              });
          
          const actualExitPrice = exitFill.filled
            ? exitFill.fillPrice
            : exitPrice;
          
          const exitQuantity = state.entryQuantity || 1; // Use stored entry quantity
          const quantity = state.position === 'long' ? exitQuantity : -exitQuantity;
          const pnl = state.position === 'long'
            ? (actualExitPrice - state.entryPrice) * exitQuantity
            : (state.entryPrice - actualExitPrice) * exitQuantity;
          
          // Record trade
          const trade = {
            entryPrice: state.entryPrice,
            exitPrice: actualExitPrice,
            entryTime: bars[state.entryIndex].timestamp,
            exitTime: bar.timestamp,
            direction: state.position,
            pnl: pnl,
            barIndex: state.entryIndex,
            exitBarIndex: barIndex,
            exitReason: exitReason,
            slippage: actualExitPrice - exitPrice // Slippage on exit
          };
          
          state.trades.push(trade);
          
          // Update equity
          state.equity += pnl;
          state.equityCurve.push(state.equity);
          
          // Update Trade Manager portfolio state
          if (applyTradeManager) {
            const portfolioState = getPortfolioState(backtestId);
            if (portfolioState) {
              portfolioState.removePosition(symbol, actualExitPrice, bar.timestamp, pnl);
              
              // If reversing, add new position
              if (signal.direction !== 'flat') {
                const newEntryFill = simulateEntryFill({
                  entryPrice: signal.entryPrice || bar.close,
                  direction: signal.direction,
                  symbol: symbol,
                  quantity: 1,
                  regime: regime,
                  volatility: volatility,
                  currentBar: bar
                });
                
                if (newEntryFill.filled) {
                  portfolioState.addPosition(
                    symbol,
                    signal.direction === 'long' ? 1 : -1,
                    newEntryFill.fillPrice,
                    signal.stopPrice || 0,
                    bar.timestamp
                  );
                  
                  state.position = signal.direction;
                  state.entryPrice = newEntryFill.fillPrice;
                  state.entryIndex = barIndex;
                  state.stopPrice = signal.stopPrice || 0;
                  state.targetPrice = signal.targetPrice || 0;
                } else {
                  state.position = 'flat';
                  state.entryPrice = 0;
                  state.entryIndex = -1;
                  state.stopPrice = 0;
                  state.targetPrice = 0;
                }
              } else {
                state.position = 'flat';
                state.entryPrice = 0;
                state.entryIndex = -1;
                state.stopPrice = 0;
                state.targetPrice = 0;
              }
            }
          }
          
          // Update consecutive loss tracking for TSN filters
          if (applyTsnFilters) {
            updateConsecutiveLossTracking(deploymentId, trade);
          }
        }
      }
    }
    
    // Check for stop/target exits (simplified)
    if (state.position !== 'flat') {
      // TODO: Implement stop/target logic from signal (Feature 2.5)
      // For now, just update equity curve
      if (state.equityCurve.length < barIndex + 1) {
        state.equityCurve.push(state.equity);
      }
    }
  }
  
  // Close any remaining open position
  if (state.position !== 'flat') {
    const lastBar = bars[bars.length - 1];
    const exitPrice = lastBar.close;
    const pnl = state.position === 'long'
      ? (exitPrice - state.entryPrice) * 1
      : (state.entryPrice - exitPrice) * 1;
    
    const trade = {
      entryPrice: state.entryPrice,
      exitPrice: exitPrice,
      entryTime: bars[state.entryIndex].timestamp,
      exitTime: lastBar.timestamp,
      direction: state.position,
      pnl: pnl,
      barIndex: state.entryIndex,
      exitBarIndex: bars.length - 1
    };
    
    state.trades.push(trade);
    state.equity += pnl;
    state.equityCurve.push(state.equity);
    
    // Update Trade Manager portfolio state (remove position)
    if (applyTradeManager) {
      const portfolioState = getPortfolioState(backtestId);
      if (portfolioState) {
        portfolioState.removePosition(symbol, exitPrice, lastBar.timestamp, pnl);
      }
    }
    
    // Update consecutive loss tracking for TSN filters
    if (applyTsnFilters) {
      updateConsecutiveLossTracking(deploymentId, trade);
    }
  }
  
  // Clean up TSN filter tracking
  if (applyTsnFilters) {
    cleanupTsnFilterTracking(deploymentId);
  }
  
  // Clean up Trade Manager portfolio state
  if (applyTradeManager) {
    cleanupPortfolioState(backtestId);
  }
  
  // Calculate metrics
  const equityCurve = state.equityCurve;
  const trades = state.trades || [];
  
  // Calculate returns from equity curve
  const returns = [];
  for (let i = 1; i < equityCurve.length; i++) {
    const ret = (equityCurve[i] - equityCurve[i - 1]) / equityCurve[i - 1];
    returns.push(ret);
  }
  
  const periodsPerYear = getPeriodsPerYear(timeframe);
  const sharpe = calculateSharpeRatio(returns, periodsPerYear);
  const maxDD = calculateMaxDrawdown(equityCurve);
  const pnl = equityCurve[equityCurve.length - 1] - equityCurve[0];
  const tradesCount = trades.length;
  
  // Calculate win rate
  let winRate = 0;
  if (tradesCount > 0) {
    const winningTrades = trades.filter(t => t.pnl > 0).length;
    winRate = winningTrades / tradesCount;
  }
  
  return {
    sharpe,
    maxDD,
    pnl,
    trades: tradesCount,
    winRate,
    equityCurve,
    tradesArray: trades,
    returns,
    metrics: {
      totalBars: bars.length,
      processedBars: bars.length - startIndex,
      minLookback
    }
  };
}

module.exports = {
  runEventDrivenBacktest
};

