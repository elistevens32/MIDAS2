/**
 * Create Ensemble Deployment Script
 * 
 * Creates an ensemble deployment in the strategy_deployments table.
 * Ensemble deployments combine multiple strategies using voting rules.
 * 
 * Usage:
 *   node signal-gen/scripts/createEnsembleDeployment.js <symbol> <timeframe> <strategyIds> [votingRule]
 * 
 * Example:
 *   node signal-gen/scripts/createEnsembleDeployment.js ES 5min "1,2,3" MAJORITY
 */

const pool = require('../../config/dbConfig');
const { logger } = require('../../utils/logger');

/**
 * Create an ensemble deployment
 * 
 * @param {string} symbol - Trading symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '5min', '15min')
 * @param {Array<number>} strategyIds - Array of strategy IDs to include in ensemble
 * @param {string} [votingRule='MAJORITY'] - Voting rule: 'MAJORITY', 'UNANIMOUS', or 'WEIGHTED'
 * @param {Object} [options] - Additional options
 * @returns {Promise<Object>} Created deployment object
 */
async function createEnsembleDeployment(symbol, timeframe, strategyIds, votingRule = 'MAJORITY', options = {}) {
  if (!symbol || !timeframe) {
    throw new Error('Symbol and timeframe are required');
  }

  if (!strategyIds || !Array.isArray(strategyIds) || strategyIds.length < 2) {
    throw new Error('At least 2 strategy IDs are required for ensemble deployment');
  }

  // Validate voting rule
  const validVotingRules = ['MAJORITY', 'UNANIMOUS', 'WEIGHTED'];
  if (!validVotingRules.includes(votingRule.toUpperCase())) {
    throw new Error(`Invalid voting rule. Must be one of: ${validVotingRules.join(', ')}`);
  }

  // Verify that all strategies exist
  const strategyIdsStr = strategyIds.map(id => parseInt(id)).join(',');
  const strategiesResult = await pool.query(
    `SELECT id, name, active FROM strategies WHERE id IN (${strategyIdsStr})`,
    []
  );

  if (strategiesResult.rows.length !== strategyIds.length) {
    const foundIds = strategiesResult.rows.map(r => r.id);
    const missingIds = strategyIds.filter(id => !foundIds.includes(parseInt(id)));
    throw new Error(`Some strategies not found: ${missingIds.join(', ')}`);
  }

  // Check if any strategies are inactive
  const inactiveStrategies = strategiesResult.rows.filter(s => !s.active);
  if (inactiveStrategies.length > 0) {
    logger.warn('Some strategies in ensemble are inactive', {
      inactiveStrategies: inactiveStrategies.map(s => ({ id: s.id, name: s.name }))
    });
  }

  // Create ensemble deployment parameters
  const parameters = {
    ensemble: true,
    votingRule: votingRule.toUpperCase(),
    strategyIds: strategyIds.map(id => parseInt(id)),
    ...options.parameters
  };

  // Insert ensemble deployment
  // Note: strategy_id can be NULL for ensemble deployments
  const insertResult = await pool.query(
    `INSERT INTO strategy_deployments (
      strategy_id,
      symbol,
      timeframe,
      active,
      parameters,
      created_at,
      updated_at
    ) VALUES (
      NULL,  -- No single strategy_id for ensemble
      $1,
      $2,
      $3,
      $4::jsonb,
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    ) RETURNING *`,
    [
      symbol,
      timeframe,
      options.active !== undefined ? options.active : true,
      JSON.stringify(parameters)
    ]
  ).catch(async (error) => {
    // If parameters column doesn't exist, add it first
    if (error.message.includes('column "parameters" does not exist')) {
      logger.info('Adding parameters column to strategy_deployments table...');
      await pool.query(
        `ALTER TABLE strategy_deployments 
         ADD COLUMN IF NOT EXISTS parameters JSONB DEFAULT '{}'`
      );
      // Retry the insert
      return pool.query(
        `INSERT INTO strategy_deployments (
          strategy_id,
          symbol,
          timeframe,
          active,
          parameters,
          created_at,
          updated_at
        ) VALUES (
          NULL,
          $1,
          $2,
          $3,
          $4::jsonb,
          CURRENT_TIMESTAMP,
          CURRENT_TIMESTAMP
        ) RETURNING *`,
        [
          symbol,
          timeframe,
          options.active !== undefined ? options.active : true,
          JSON.stringify(parameters)
        ]
      );
    }
    throw error;
  });

  const deployment = insertResult.rows[0];

  logger.info('Ensemble deployment created', {
    deploymentId: deployment.id,
    symbol,
    timeframe,
    strategyIds,
    votingRule: votingRule.toUpperCase(),
    strategies: strategiesResult.rows.map(s => ({ id: s.id, name: s.name }))
  });

  return deployment;
}

/**
 * Ensure parameters column exists
 * 
 * @returns {Promise<void>}
 */
async function ensureParametersColumn() {
  try {
    await pool.query(
      `ALTER TABLE strategy_deployments 
       ADD COLUMN IF NOT EXISTS parameters JSONB DEFAULT '{}'`
    );
  } catch (error) {
    // Column might already exist or table might not exist
    if (!error.message.includes('already exists') && !error.message.includes('does not exist')) {
      throw error;
    }
  }
}

/**
 * List all ensemble deployments
 * 
 * @returns {Promise<Array<Object>>} Array of ensemble deployments
 */
async function listEnsembleDeployments() {
  // Ensure parameters column exists
  await ensureParametersColumn();
  
  const result = await pool.query(
    `SELECT 
      id,
      symbol,
      timeframe,
      active,
      parameters,
      created_at,
      updated_at
    FROM strategy_deployments
    WHERE (parameters->>'ensemble' = 'true'
       OR parameters->'strategyIds' IS NOT NULL)
       AND parameters IS NOT NULL
    ORDER BY created_at DESC`,
    []
  );

  return result.rows.map(row => ({
    ...row,
    parameters: typeof row.parameters === 'string' 
      ? JSON.parse(row.parameters) 
      : (row.parameters || {})
  }));
}

/**
 * Get ensemble deployment by ID
 * 
 * @param {number} deploymentId - Deployment ID
 * @returns {Promise<Object|null>} Deployment object or null
 */
async function getEnsembleDeployment(deploymentId) {
  // Ensure parameters column exists
  await ensureParametersColumn();
  
  const result = await pool.query(
    `SELECT * FROM strategy_deployments WHERE id = $1`,
    [deploymentId]
  );

  if (result.rows.length === 0) {
    return null;
  }

  const deployment = result.rows[0];
  
  // Check if it's an ensemble deployment
  const parameters = typeof deployment.parameters === 'string'
    ? JSON.parse(deployment.parameters)
    : (deployment.parameters || {});

  const isEnsemble = deployment.type === 'ensemble' ||
                     (parameters && parameters.ensemble === true) ||
                     (parameters && Array.isArray(parameters.strategyIds));

  if (!isEnsemble) {
    return null; // Not an ensemble deployment
  }

  return {
    ...deployment,
    parameters
  };
}

/**
 * Delete ensemble deployment
 * 
 * @param {number} deploymentId - Deployment ID
 * @returns {Promise<boolean>} True if deleted, false if not found
 */
async function deleteEnsembleDeployment(deploymentId) {
  // Ensure parameters column exists
  await ensureParametersColumn();
  
  const result = await pool.query(
    `DELETE FROM strategy_deployments 
     WHERE id = $1 
     AND (parameters->>'ensemble' = 'true' OR parameters->'strategyIds' IS NOT NULL)
     RETURNING id`,
    [deploymentId]
  );

  return result.rows.length > 0;
}

// CLI interface
if (require.main === module) {
  const args = process.argv.slice(2);

  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    console.log(`
Usage:
  node signal-gen/scripts/createEnsembleDeployment.js <command> [options]

Commands:
  create <symbol> <timeframe> <strategyIds> [votingRule]  Create ensemble deployment
  list                                                      List all ensemble deployments
  get <deploymentId>                                       Get ensemble deployment by ID
  delete <deploymentId>                                     Delete ensemble deployment

Examples:
  # Create ensemble deployment with 3 strategies using MAJORITY voting
  node signal-gen/scripts/createEnsembleDeployment.js create ES 5min "1,2,3" MAJORITY

  # Create ensemble deployment with WEIGHTED voting
  node signal-gen/scripts/createEnsembleDeployment.js create ES 5min "1,2,3" WEIGHTED

  # List all ensemble deployments
  node signal-gen/scripts/createEnsembleDeployment.js list

  # Get specific ensemble deployment
  node signal-gen/scripts/createEnsembleDeployment.js get 123

  # Delete ensemble deployment
  node signal-gen/scripts/createEnsembleDeployment.js delete 123
`);
    process.exit(0);
  }

  const command = args[0];

  (async () => {
    try {
      switch (command) {
        case 'create': {
          if (args.length < 4) {
            console.error('Error: create command requires symbol, timeframe, and strategyIds');
            process.exit(1);
          }

          const symbol = args[1];
          const timeframe = args[2];
          const strategyIds = args[3].split(',').map(id => parseInt(id.trim()));
          const votingRule = args[4] || 'MAJORITY';

          const deployment = await createEnsembleDeployment(
            symbol,
            timeframe,
            strategyIds,
            votingRule
          );

          console.log('\n✅ Ensemble deployment created successfully!');
          console.log(JSON.stringify({
            id: deployment.id,
            symbol: deployment.symbol,
            timeframe: deployment.timeframe,
            active: deployment.active,
            parameters: typeof deployment.parameters === 'string'
              ? JSON.parse(deployment.parameters)
              : deployment.parameters
          }, null, 2));
          break;
        }

        case 'list': {
          const deployments = await listEnsembleDeployments();
          console.log(`\n📊 Found ${deployments.length} ensemble deployment(s):\n`);
          deployments.forEach(deployment => {
            const params = typeof deployment.parameters === 'string'
              ? JSON.parse(deployment.parameters)
              : deployment.parameters;
            console.log(`ID: ${deployment.id}`);
            console.log(`  Symbol: ${deployment.symbol}`);
            console.log(`  Timeframe: ${deployment.timeframe}`);
            console.log(`  Active: ${deployment.active}`);
            console.log(`  Voting Rule: ${params.votingRule || 'MAJORITY'}`);
            console.log(`  Strategy IDs: ${params.strategyIds?.join(', ') || 'N/A'}`);
            console.log(`  Created: ${deployment.created_at}`);
            console.log('');
          });
          break;
        }

        case 'get': {
          if (args.length < 2) {
            console.error('Error: get command requires deploymentId');
            process.exit(1);
          }

          const deploymentId = parseInt(args[1]);
          const deployment = await getEnsembleDeployment(deploymentId);

          if (!deployment) {
            console.error(`❌ Ensemble deployment ${deploymentId} not found`);
            process.exit(1);
          }

          console.log('\n📊 Ensemble Deployment:');
          console.log(JSON.stringify({
            id: deployment.id,
            symbol: deployment.symbol,
            timeframe: deployment.timeframe,
            active: deployment.active,
            parameters: deployment.parameters
          }, null, 2));
          break;
        }

        case 'delete': {
          if (args.length < 2) {
            console.error('Error: delete command requires deploymentId');
            process.exit(1);
          }

          const deploymentId = parseInt(args[1]);
          const deleted = await deleteEnsembleDeployment(deploymentId);

          if (deleted) {
            console.log(`✅ Ensemble deployment ${deploymentId} deleted successfully`);
          } else {
            console.error(`❌ Ensemble deployment ${deploymentId} not found`);
            process.exit(1);
          }
          break;
        }

        default:
          console.error(`Error: Unknown command "${command}"`);
          console.error('Use --help for usage information');
          process.exit(1);
      }

      await pool.end();
      process.exit(0);
    } catch (error) {
      console.error('❌ Error:', error.message);
      console.error(error.stack);
      await pool.end();
      process.exit(1);
    }
  })();
}

module.exports = {
  createEnsembleDeployment,
  listEnsembleDeployments,
  getEnsembleDeployment,
  deleteEnsembleDeployment
};

