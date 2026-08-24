/**
 * Strategy Signal Generator (MIGRATED)
 * 
 * ⚠️ PHASE 11.3: This file has been migrated to use Signal Gen engine
 * 
 * This file now acts as a compatibility wrapper around the new Signal Generator:
 * - signal-gen/engine.js (core signal generation)
 * - signal-gen/jobs/signalGenerationJob.js (BullMQ worker)
 * - signal-gen/utils/deploymentIntegration.js (deployment lifecycle)
 * 
 * All functions now delegate to the Signal Gen engine for backward compatibility.
 * New code should use signal-gen/engine.js directly.
 * 
 * @deprecated Use signal-gen/engine.js directly for new code
 */

const { logger } = require('../utils/logger');
const { processDeployment, processAllDeployments: processAllDeploymentsEngine } = require('../signal-gen/engine');

/**
 * Generate signal for a deployment
 * 
 * Backward compatibility wrapper around signal-gen/engine.js processDeployment()
 * 
 * @param {Object} deployment - Deployment object
 * @returns {Promise<Object|null>} Generated signal or null
 * @deprecated Use signal-gen/engine.js processDeployment() directly
 */
const generateSignal = async (deployment) => {
  logger.info('generateSignal() called via compatibility wrapper - delegating to Signal Gen engine', {
    deploymentId: deployment?.id
  });
  
  try {
    return await processDeployment(deployment);
  } catch (error) {
    logger.error('Error generating signal via compatibility wrapper', {
      deploymentId: deployment?.id,
      error: error.message
    });
    throw error;
  }
};

/**
 * Process all active deployments
 * 
 * Backward compatibility wrapper around signal-gen/engine.js processAllDeployments()
 * 
 * @returns {Promise<Array<Object>>} Array of generated signals
 * @deprecated Use signal-gen/engine.js processAllDeployments() directly
 */
const processAllDeployments = async () => {
  logger.info('processAllDeployments() called via compatibility wrapper - delegating to Signal Gen engine');
  
  try {
    return await processAllDeploymentsEngine();
  } catch (error) {
    logger.error('Error processing all deployments via compatibility wrapper', {
      error: error.message
    });
    throw error;
  }
};

/**
 * Start signal generation loop
 * 
 * Backward compatibility function - Signal generation is now handled by BullMQ workers.
 * This function logs a message and returns immediately.
 * 
 * @deprecated Signal generation is now handled by BullMQ workers (signal-gen/jobs/signalGenerationJob.js)
 */
const startSignalGenerationLoop = () => {
  logger.info('startSignalGenerationLoop() called - Signal generation is handled by BullMQ workers');
  logger.info('Signal Generator workers are started via jobs/start-workers.js');
  logger.info('No action needed - signal generation is already running via BullMQ');
};

module.exports = {
  generateSignal,
  processAllDeployments,
  startSignalGenerationLoop
};
