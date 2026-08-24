/**
 * Strategy Manager
 * Phase 4: Run Engine Integration
 * 
 * Manages strategy deployment state
 * Used by connection module to pause strategies on disconnection
 */

const redis = require('../config/redisConfig');
const { logger } = require('../utils/logger');
const pool = require('../config/dbConfig');

/**
 * Pause all active strategies
 * Used on IBKR disconnection to prevent trading
 */
const pauseAllStrategies = async () => {
  try {
    // Get all active deployments
    const result = await pool.query(
      'SELECT id FROM strategy_deployments WHERE status = $1',
      ['active']
    );
    
    const deployments = result.rows;
    
    // Pause each deployment
    for (const deployment of deployments) {
      await pool.query(
        'UPDATE strategy_deployments SET status = $1, paused_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
        ['paused', deployment.id]
      );
      
      // Set Redis flag
      await redis.set(`deployment:${deployment.id}:paused`, 'true');
    }
    
    // Set global pause flag
    await redis.set('strategies:paused:reason', 'IBKR_DISCONNECTED');
    await redis.set('strategies:paused:timestamp', Date.now().toString());
    
    logger.info(`Paused ${deployments.length} active strategies due to IBKR disconnection`);
  } catch (error) {
    logger.error('Failed to pause strategies:', error);
  }
};

/**
 * Resume all paused strategies
 */
const resumeAllStrategies = async () => {
  try {
    // Get all paused deployments
    const result = await pool.query(
      'SELECT id FROM strategy_deployments WHERE status = $1',
      ['paused']
    );
    
    const deployments = result.rows;
    
    // Resume each deployment
    for (const deployment of deployments) {
      await pool.query(
        'UPDATE strategy_deployments SET status = $1, paused_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
        ['active', deployment.id]
      );
      
      // Remove Redis flag
      await redis.del(`deployment:${deployment.id}:paused`);
    }
    
    // Remove global pause flag
    await redis.del('strategies:paused:reason');
    await redis.del('strategies:paused:timestamp');
    
    logger.info(`Resumed ${deployments.length} paused strategies`);
  } catch (error) {
    logger.error('Failed to resume strategies:', error);
  }
};

/**
 * Get all active deployments
 */
const getActiveDeployments = async () => {
  try {
    const result = await pool.query(
      'SELECT * FROM strategy_deployments WHERE status = $1',
      ['active']
    );
    
    return result.rows.map(row => ({
      ...row,
      parameters: typeof row.parameters === 'string' ? JSON.parse(row.parameters) : row.parameters
    }));
  } catch (error) {
    logger.error('Failed to get active deployments:', error);
    return [];
  }
};

module.exports = {
  pauseAllStrategies,
  resumeAllStrategies,
  getActiveDeployments
};

