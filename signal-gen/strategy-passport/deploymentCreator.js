/**
 * Deployment Creator
 * 
 * Creates strategy_deployments entry from ingested strategy
 * 
 * Phase 1.6: Deployment Creator
 * 
 * Usage:
 *   const creator = require('./deploymentCreator');
 *   const deployment = await creator.createDeploymentFromStrategy(strategyId, {
 *     autoCreateDeployment: false,
 *     symbol: 'ES',
 *     active: false
 *   });
 */

const pool = require('../../config/dbConfig');
const { logger } = require('../../utils/logger');

/**
 * Get strategy by ID
 * 
 * @param {number} strategyId - Strategy ID
 * @returns {Promise<Object|null>} Strategy object or null
 */
async function getStrategyById(strategyId) {
  if (!strategyId || typeof strategyId !== 'number') {
    throw new Error('strategyId must be a valid number');
  }
  
  const query = 'SELECT * FROM strategies WHERE id = $1';
  try {
    const result = await pool.query(query, [strategyId]);
    return result.rows[0] || null;
  } catch (error) {
    logger.error('Error getting strategy by ID', {
      strategyId,
      error: error.message
    });
    throw error;
  }
}

/**
 * Extract symbol from strategy passport JSON
 * 
 * @param {Object} strategy - Strategy object with raw_passport_json
 * @returns {string|null} Symbol from passport or null
 */
function extractSymbolFromPassport(strategy) {
  if (!strategy || !strategy.raw_passport_json) {
    return null;
  }
  
  try {
    const passportJson = typeof strategy.raw_passport_json === 'string'
      ? JSON.parse(strategy.raw_passport_json)
      : strategy.raw_passport_json;
    
    return passportJson.symbol || null;
  } catch (error) {
    logger.warn('Error extracting symbol from passport JSON', {
      strategyId: strategy.id,
      error: error.message
    });
    return null;
  }
}

/**
 * Convert bar_type to deployment timeframe format
 * 
 * Deployment timeframe format matches bar_type (e.g., "5m", "1h", "daily")
 * 
 * @param {string} barType - Bar type from strategy (e.g., "5m")
 * @returns {string} Timeframe for deployment
 */
function convertBarTypeToTimeframe(barType) {
  if (!barType) {
    return null;
  }
  
  // Bar type is already in correct format for deployments
  return barType;
}

/**
 * Create deployment from strategy
 * 
 * Creates a strategy_deployments entry from an ingested strategy.
 * 
 * @param {number} strategyId - Strategy ID from strategies table
 * @param {Object} options - Options:
 *   - autoCreateDeployment: boolean - If true, create deployment immediately (default: false)
 *   - symbol: string - Trading symbol (default: extracted from passport or 'ES')
 *   - active: boolean - Whether deployment is active (default: false)
 *   - tsnOverrides: Object - TSN filter overrides (default: {})
 * @returns {Promise<Object>} Deployment object or null if autoCreateDeployment is false
 * 
 * @example
 *   // Create deployment immediately
 *   const deployment = await createDeploymentFromStrategy(strategyId, {
 *     autoCreateDeployment: true,
 *     symbol: 'ES',
 *     active: false
 *   });
 *   
 *   // Just return deployment info without creating
 *   const info = await createDeploymentFromStrategy(strategyId, {
 *     autoCreateDeployment: false
 *   });
 */
async function createDeploymentFromStrategy(strategyId, options = {}) {
  const {
    autoCreateDeployment = false,
    symbol = null,
    active = false,
    tsnOverrides = {}
  } = options;
  
  try {
    // 1. Get strategy from strategies table
    const strategy = await getStrategyById(strategyId);
    if (!strategy) {
      throw new Error(`Strategy with ID ${strategyId} not found`);
    }
    
    // 2. Extract symbol from passport or use provided/default
    let deploymentSymbol = symbol;
    if (!deploymentSymbol) {
      // Try to extract from passport JSON
      deploymentSymbol = extractSymbolFromPassport(strategy);
      
      // Fallback to default if not found
      if (!deploymentSymbol) {
        deploymentSymbol = 'ES'; // Default symbol
        logger.warn('Symbol not found in passport, using default', {
          strategyId,
          defaultSymbol: deploymentSymbol
        });
      }
    }
    
    // 3. Convert bar_type to timeframe
    const timeframe = convertBarTypeToTimeframe(strategy.bar_type);
    
    // 4. Get parameters from strategy
    let parameters = {};
    if (strategy.parameters) {
      parameters = typeof strategy.parameters === 'string'
        ? JSON.parse(strategy.parameters)
        : strategy.parameters;
    }
    
    // 5. If autoCreateDeployment is false, return deployment info without creating
    if (!autoCreateDeployment) {
      return {
        wouldCreate: true,
        deploymentInfo: {
          strategyId: strategy.id,
          strategyName: strategy.name,
          strategyFile: strategy.strategy_file,
          symbol: deploymentSymbol,
          timeframe: timeframe,
          parameters: parameters,
          active: active,
          tsnOverrides: tsnOverrides
        }
      };
    }
    
    // 6. Check if deployment already exists for this strategy and symbol
    const existingQuery = `
      SELECT * FROM strategy_deployments 
      WHERE strategy_id = $1 AND symbol = $2
      LIMIT 1
    `;
    const existingResult = await pool.query(existingQuery, [strategyId, deploymentSymbol]);
    
    if (existingResult.rows.length > 0) {
      const existing = existingResult.rows[0];
      logger.info('Deployment already exists for strategy and symbol', {
        deploymentId: existing.id,
        strategyId,
        symbol: deploymentSymbol
      });
      return {
        deployment: existing,
        isNew: false
      };
    }
    
    // 7. Create deployment entry
    // Note: Some columns may not exist in all schemas (timeframe, parameters)
    // We'll try with them first, then fall back if they don't exist
    let insertQuery;
    let values;
    
    // Try with timeframe and parameters columns (if they exist)
    try {
      insertQuery = `
        INSERT INTO strategy_deployments (
          strategy_id,
          symbol,
          timeframe,
          active,
          parameters,
          tsn_overrides,
          deployed_at,
          created_at,
          updated_at
        ) VALUES (
          $1, $2, $3, $4, $5::jsonb, $6::jsonb, NOW(), NOW(), NOW()
        )
        RETURNING *
      `;
      
      values = [
        strategyId,
        deploymentSymbol,
        timeframe,
        active,
        JSON.stringify(parameters),
        JSON.stringify(tsnOverrides)
      ];
      
      const result = await pool.query(insertQuery, values);
      const deployment = result.rows[0];
      
      logger.info('Deployment created successfully', {
        deploymentId: deployment.id,
        strategyId,
        symbol: deploymentSymbol,
        timeframe,
        active
      });
      
      return {
        deployment,
        isNew: true
      };
      
    } catch (error) {
      // If timeframe or parameters columns don't exist, try without them
      if (error.message && error.message.includes('does not exist')) {
        logger.info('timeframe/parameters columns not found, creating deployment without them', {
          strategyId,
          symbol: deploymentSymbol
        });
        
        insertQuery = `
          INSERT INTO strategy_deployments (
            strategy_id,
            symbol,
            active,
            tsn_overrides,
            deployed_at,
            created_at,
            updated_at
          ) VALUES (
            $1, $2, $3, $4::jsonb, NOW(), NOW(), NOW()
          )
          RETURNING *
        `;
        
        values = [
          strategyId,
          deploymentSymbol,
          active,
          JSON.stringify(tsnOverrides)
        ];
        
        const result = await pool.query(insertQuery, values);
        const deployment = result.rows[0];
        
        logger.info('Deployment created successfully (without timeframe/parameters)', {
          deploymentId: deployment.id,
          strategyId,
          symbol: deploymentSymbol,
          active
        });
        
        return {
          deployment,
          isNew: true,
          note: 'Deployment created without timeframe/parameters columns (not in schema)'
        };
      }
      
      // Re-throw if it's a different error
      throw error;
    }
    
  } catch (error) {
    logger.error('Error creating deployment from strategy', {
      strategyId,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

module.exports = {
  createDeploymentFromStrategy,
  getStrategyById,
  extractSymbolFromPassport,
  convertBarTypeToTimeframe
};
