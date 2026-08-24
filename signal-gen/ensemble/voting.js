/**
 * Ensemble Voting System
 * 
 * Phase 6.3: Ensemble Voting (Optional)
 * 
 * Combines signals from multiple strategies using voting rules.
 * Only generates a signal if multiple strategies agree on direction.
 * 
 * This is an advanced feature - implement after basic system is working.
 * 
 * Voting Rules:
 * - MAJORITY: Requires 50%+ strategies to agree
 * - UNANIMOUS: Requires all strategies to agree
 * - WEIGHTED: Weighted by strategy confidence/sharpe
 */

const { logger } = require('../../utils/logger');
const { calculateConfidence } = require('../monitoring/confidenceScorer');

/**
 * Ensemble vote on signals from multiple strategies
 * 
 * Takes array of signals from multiple strategies and combines them using voting rules.
 * Requires 2+ strategies to agree on direction.
 * 
 * @param {Array<Object>} signals - Array of signal objects from different strategies
 * @param {string} [votingRule='MAJORITY'] - Voting rule: 'MAJORITY', 'UNANIMOUS', or 'WEIGHTED'
 * @param {Array<Object>} bars - Array of bar objects (for confidence calculation)
 * @returns {Promise<Object|null>} Combined signal or null if voting threshold not met
 */
async function ensembleVote(signals, votingRule = 'MAJORITY', bars = []) {
  try {
    if (!signals || signals.length === 0) {
      return null;
    }

    // Filter out null signals
    const validSignals = signals.filter(s => s !== null && s !== undefined);
    
    if (validSignals.length === 0) {
      return null;
    }

    // Filter out signals that don't have a valid direction
    const signalsWithDirection = validSignals.filter(s => 
      s.direction === 'long' || s.direction === 'short' || s.direction === 'flat' || s.signalType === 'EXIT_TIME'
    );
    
    // Need at least 2 strategies for ensemble voting
    if (signalsWithDirection.length < 2) {
      logger.debug('Ensemble voting requires at least 2 signals with valid direction', {
        signalCount: signalsWithDirection.length,
        totalSignals: validSignals.length
      });
      return null;
    }

    // Group signals by direction
    const longSignals = signalsWithDirection.filter(s => s.direction === 'long');
    const shortSignals = signalsWithDirection.filter(s => s.direction === 'short');
    const flatSignals = signalsWithDirection.filter(s => s.direction === 'flat' || s.signalType === 'EXIT_TIME');

    // Determine winning direction based on voting rule
    let winningDirection = null;
    let winningSignals = [];

    switch (votingRule.toUpperCase()) {
      case 'MAJORITY':
        // Require strict majority (> 50%) strategies to agree
        const majorityThreshold = Math.floor(signalsWithDirection.length / 2) + 1;
        
        if (longSignals.length >= majorityThreshold) {
          winningDirection = 'long';
          winningSignals = longSignals;
        } else if (shortSignals.length >= majorityThreshold) {
          winningDirection = 'short';
          winningSignals = shortSignals;
        } else if (flatSignals.length >= majorityThreshold) {
          // Exit signals - return flat signal
          return {
            direction: 'flat',
            signalType: 'EXIT_TIME',
            reason: `Ensemble majority vote: ${flatSignals.length} strategies agree on exit`,
            confidence: Math.round(flatSignals.reduce((sum, s) => sum + (s.confidence || 50), 0) / flatSignals.length),
            timestamp: Date.now(),
            barTime: new Date().toISOString(),
            entryType: 'market'
          };
        }
        break;

      case 'UNANIMOUS':
        // Require all strategies to agree
        if (longSignals.length === signalsWithDirection.length) {
          winningDirection = 'long';
          winningSignals = longSignals;
        } else if (shortSignals.length === signalsWithDirection.length) {
          winningDirection = 'short';
          winningSignals = shortSignals;
        } else if (flatSignals.length === signalsWithDirection.length) {
          return {
            direction: 'flat',
            signalType: 'EXIT_TIME',
            reason: `Ensemble unanimous vote: all strategies agree on exit`,
            confidence: 100, // High confidence for unanimous
            timestamp: Date.now(),
            barTime: new Date().toISOString(),
            entryType: 'market'
          };
        }
        break;

      case 'WEIGHTED':
        // Weight by confidence (or strategy sharpe if available)
        let longWeight = 0;
        let shortWeight = 0;
        let flatWeight = 0;

        for (const signal of signalsWithDirection) {
          const weight = signal.confidence || 50; // Use confidence as weight
          
          if (signal.direction === 'long') {
            longWeight += weight;
            if (!winningDirection || longWeight > shortWeight) {
              winningDirection = 'long';
              winningSignals = longSignals;
            }
          } else if (signal.direction === 'short') {
            shortWeight += weight;
            if (!winningDirection || shortWeight > longWeight) {
              winningDirection = 'short';
              winningSignals = shortSignals;
            }
          } else if (signal.direction === 'flat' || signal.signalType === 'EXIT_TIME') {
            flatWeight += weight;
          }
        }

        // Check if weighted majority exists
        const totalWeight = longWeight + shortWeight + flatWeight;
        if (totalWeight === 0) {
          return null;
        }

        // If flat signals have majority weight, return exit
        if (flatWeight > longWeight && flatWeight > shortWeight) {
          return {
            direction: 'flat',
            signalType: 'EXIT_TIME',
            reason: `Ensemble weighted vote: exit signals have majority weight`,
            confidence: Math.round(flatWeight / flatSignals.length),
            timestamp: Date.now(),
            barTime: new Date().toISOString(),
            entryType: 'market'
          };
        }

        // Check if winning direction has majority weight
        const winningWeight = winningDirection === 'long' ? longWeight : shortWeight;
        if (winningWeight < totalWeight * 0.5) {
          return null; // No majority
        }
        break;

      default:
        logger.warn('Unknown voting rule, defaulting to MAJORITY', { votingRule });
        return ensembleVote(signals, 'MAJORITY', bars);
    }

    // If no winning direction, return null
    if (!winningDirection || winningSignals.length === 0) {
        logger.debug('Ensemble voting threshold not met', {
          votingRule,
          longCount: longSignals.length,
          shortCount: shortSignals.length,
          flatCount: flatSignals.length,
          totalSignals: signalsWithDirection.length
        });
      return null;
    }

    // Combine signals from winning strategies
    // Use the signal with highest confidence as base, average other parameters
    const sortedSignals = winningSignals.sort((a, b) => (b.confidence || 50) - (a.confidence || 50));
    const baseSignal = sortedSignals[0];

    // Calculate average entry price, stop price, target price
    const entryPrices = winningSignals.map(s => s.entryPrice || s.stopPrice).filter(p => p !== undefined);
    const stopPrices = winningSignals.map(s => s.stopPrice).filter(p => p !== undefined);
    const targetPrices = winningSignals.map(s => s.targetPrice).filter(p => p !== undefined);

    const avgEntryPrice = entryPrices.length > 0 
      ? entryPrices.reduce((sum, p) => sum + p, 0) / entryPrices.length 
      : baseSignal.entryPrice;
    
    const avgStopPrice = stopPrices.length > 0
      ? stopPrices.reduce((sum, p) => sum + p, 0) / stopPrices.length
      : baseSignal.stopPrice;
    
    const avgTargetPrice = targetPrices.length > 0
      ? targetPrices.reduce((sum, p) => sum + p, 0) / targetPrices.length
      : baseSignal.targetPrice;

    // Calculate ensemble confidence (average of winning signals)
    const ensembleConfidence = Math.round(
      winningSignals.reduce((sum, s) => sum + (s.confidence || 50), 0) / winningSignals.length
    );

    // Recalculate confidence with ensemble context if bars provided
    let finalConfidence = ensembleConfidence;
    if (bars && bars.length > 0) {
      const ensembleSignal = {
        ...baseSignal,
        entryPrice: avgEntryPrice,
        stopPrice: avgStopPrice,
        targetPrice: avgTargetPrice,
        confidence: ensembleConfidence
      };
      finalConfidence = await calculateConfidence(ensembleSignal, bars);
    }

    // Create combined signal
    const combinedSignal = {
      ...baseSignal,
      direction: winningDirection,
      entryPrice: avgEntryPrice,
      stopPrice: avgStopPrice,
      targetPrice: avgTargetPrice,
      confidence: finalConfidence,
      timestamp: baseSignal.timestamp || Date.now(),
      barTime: baseSignal.barTime || new Date().toISOString(),
      entryType: baseSignal.entryType || 'limit',
      reason: `Ensemble ${votingRule} vote: ${winningSignals.length} strategies agree on ${winningDirection}`,
      ensemble: {
        votingRule,
        strategyCount: winningSignals.length,
        totalStrategies: signalsWithDirection.length,
        strategies: winningSignals.map(s => ({
          strategyId: s.strategyId,
          confidence: s.confidence
        }))
      }
    };

    logger.info('Ensemble vote generated combined signal', {
      votingRule,
      direction: winningDirection,
      strategyCount: winningSignals.length,
      totalStrategies: signalsWithDirection.length,
      confidence: finalConfidence
    });

    return combinedSignal;

  } catch (error) {
    logger.error('Error in ensemble voting', {
      error: error.message,
      stack: error.stack,
      signalCount: signals?.length
    });
    return null;
  }
}

/**
 * Create ensemble deployment configuration
 * 
 * Creates a virtual deployment that runs multiple strategies and combines signals.
 * This is a helper function for creating ensemble deployments in the database.
 * 
 * @param {Array<number>} strategyIds - Array of strategy IDs to include in ensemble
 * @param {string} [votingRule='MAJORITY'] - Voting rule: 'MAJORITY', 'UNANIMOUS', or 'WEIGHTED'
 * @param {Object} [options] - Additional options
 * @param {string} [options.symbol] - Trading symbol
 * @param {string} [options.timeframe] - Timeframe
 * @returns {Object} Ensemble deployment configuration object
 */
function createEnsembleDeployment(strategyIds, votingRule = 'MAJORITY', options = {}) {
  if (!strategyIds || strategyIds.length < 2) {
    throw new Error('Ensemble deployment requires at least 2 strategies');
  }

  return {
    type: 'ensemble',
    strategyIds: strategyIds,
    votingRule: votingRule.toUpperCase(),
    symbol: options.symbol || 'ES',
    timeframe: options.timeframe || '5min',
    parameters: {
      ensemble: true,
      votingRule: votingRule.toUpperCase(),
      strategyIds: strategyIds,
      ...options.parameters
    },
    ...options
  };
}

/**
 * Process ensemble deployment
 * 
 * Phase 6.3.4: Integrated into signal engine
 * 
 * Runs multiple strategies and combines their signals using ensemble voting.
 * 
 * @param {Object} ensembleDeployment - Ensemble deployment configuration
 * @param {Array<Object>} bars - Array of bar objects (optional, will load if not provided)
 * @param {Object} [positionState] - Current position state (optional)
 * @param {Function} processStrategyDeployment - Function to process individual strategy deployment (processDeployment from engine.js)
 * @returns {Promise<Object|null>} Combined signal or null
 */
async function processEnsembleDeployment(ensembleDeployment, bars, positionState, processStrategyDeployment) {
  try {
    if (!ensembleDeployment.strategyIds || ensembleDeployment.strategyIds.length < 2) {
      logger.warn('Ensemble deployment requires at least 2 strategies', {
        deploymentId: ensembleDeployment.id
      });
      return null;
    }

    // Process each strategy in the ensemble
    const signals = [];
    const errors = [];

    for (const strategyId of ensembleDeployment.strategyIds) {
      try {
        // Create a virtual deployment for this strategy
        const virtualDeployment = {
          ...ensembleDeployment,
          strategy_id: strategyId,
          id: `${ensembleDeployment.id}-${strategyId}` // Virtual ID
        };

        // Process this strategy's deployment
        const signal = await processStrategyDeployment(virtualDeployment, bars, positionState);
        
        if (signal) {
          signals.push(signal);
        }
      } catch (error) {
        logger.error('Error processing strategy in ensemble', {
          ensembleDeploymentId: ensembleDeployment.id,
          strategyId,
          error: error.message
        });
        errors.push({ strategyId, error: error.message });
      }
    }

    // If no signals generated, return null
    if (signals.length === 0) {
      return null;
    }

    // Perform ensemble voting
    const votingRule = ensembleDeployment.votingRule || 
                      (ensembleDeployment.parameters && ensembleDeployment.parameters.votingRule) || 
                      'MAJORITY';
    const combinedSignal = await ensembleVote(signals, votingRule, bars || []);

    if (combinedSignal) {
      // Add ensemble metadata
      combinedSignal.deploymentId = ensembleDeployment.id.toString();
      combinedSignal.ensembleDeploymentId = ensembleDeployment.id;
      combinedSignal.ensembleStrategyIds = strategyIds;
      
      // Ensure signal has all required fields
      if (!combinedSignal.symbol) {
        combinedSignal.symbol = ensembleDeployment.symbol;
      }
      if (!combinedSignal.timestamp) {
        combinedSignal.timestamp = Date.now();
      }
      if (!combinedSignal.barTime) {
        combinedSignal.barTime = new Date().toISOString();
      }
    }

    return combinedSignal;

  } catch (error) {
    logger.error('Error processing ensemble deployment', {
      error: error.message,
      stack: error.stack,
      deploymentId: ensembleDeployment.id
    });
    return null;
  }
}

module.exports = {
  ensembleVote,
  createEnsembleDeployment,
  processEnsembleDeployment
};

