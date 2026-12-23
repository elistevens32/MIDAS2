'use strict';

/**
 * Pipeline Factory - MODULE_HOOKUP Phase 4.5
 *
 * Creates per-instance pipelines with ALL SEVEN STAGES wired to REAL implementations.
 * No mocks, no dry-run adapters. Safety comes from MIDAS_NO_TRADE at the adapter boundary.
 *
 * Stage 1: contextBuilder      - Assembles bars, position, account state
 * Stage 2: signalSource        - Assay engine (strategy evaluation)
 * Stage 2b: rulesStage       - Rules engine veto (Hookup H3.5, hookup.h3_rules)
 * Stage 3: riskGate            - Checks trading mode, limits
 * Stage 4: positionSizer       - Converts target to shares
 * Stage 5: intentTranslator    - Handles flat→long transitions
 * Stage 6: orderBuilder        - Constructs bracket order
 * Stage 7: orderManager        - REAL journal, REAL submission (blocked by MIDAS_NO_TRADE)
 */

const signalPipeline = require('../pipeline/signal-pipeline');
const contextBuilder = require('../pipeline/context-builder');
const assayEngine = require('../assay/engine');
const rulesStage = require('../rules/stage');
const riskGate = require('../risk/gate');
const positionSizer = require('../risk/position-sizer');
const intentTranslator = require('../orders/intent-translator');
const orderBuilder = require('../orders/order-builder');
const orderManager = require('../orders/order-manager');
const db = require('../core/db');

// Track created pipelines
const pipelines = new Map();  // instanceId -> pipeline module

// Track initialization
let assayEngineInitialized = false;

/**
 * Initialize the assay engine (once).
 *
 * The assay engine must be initialized before any pipeline can evaluate.
 */
function initAssayEngine() {
  if (assayEngineInitialized) return;

  assayEngine.init({
    // Strategy directory is default (src/strategies/)
    // Dependencies will be loaded as needed
  });

  assayEngineInitialized = true;
  console.log('[PipelineFactory] Assay engine initialized');
}

/**
 * Create a pipeline for a specific strategy instance.
 *
 * ALL SEVEN STAGES use REAL implementations.
 * Stage 7 attempts real submission but is blocked by MIDAS_NO_TRADE.
 *
 * @param {string} instanceId - Strategy instance ID
 * @returns {Object} Pipeline module with evaluate() function
 */
function createPipeline(instanceId) {
  // Check if already created
  if (pipelines.has(instanceId)) {
    return pipelines.get(instanceId);
  }

  // Ensure assay engine is initialized
  initAssayEngine();

  // Control harness: close cycles interrupted by a restart; park the harness
  // if MIDAS still shows a position or working orders (CONTROL gaps MISSING 2)
  try {
    const row = db.queryOne('SELECT strategy_name FROM strategy_instances WHERE id = ?', [instanceId]);
    if (row && row.strategy_name === 'test-harness') {
      const r = require('../control/harness-recovery').recoverOnStartup(instanceId);
      console.log(`[PipelineFactory] Harness restart check for ${instanceId}: ${r.action}, ${r.interruptedCycles} interrupted cycle(s)`);
    }
  } catch (err) {
    console.error(`[PipelineFactory] Harness restart check failed: ${err.message}`);
  }

  // Create a new pipeline module instance
  // Note: signal-pipeline.js uses module-level state, so we create a wrapper
  const pipelineInstance = createPipelineInstance(instanceId);

  pipelines.set(instanceId, pipelineInstance);
  console.log(`[PipelineFactory] Created pipeline for instance: ${instanceId}`);

  return pipelineInstance;
}

/**
 * Create a pipeline instance with isolated state.
 *
 * The signal-pipeline.js module uses module-level variables.
 * For multiple instances, we create wrapper objects that each
 * call through to the shared stages but track their own instance.
 *
 * @param {string} instanceId - Strategy instance ID
 * @returns {Object} Pipeline instance
 */
function createPipelineInstance(instanceId) {
  // For Phase 4.5 Stage 1: Single instance (harness-SPY)
  // The signal-pipeline.js can be initialized once for this instance.
  // For multi-instance support, this would need refactoring to
  // create isolated pipeline objects.

  // Initialize the shared pipeline with this instance's config
  signalPipeline.init({
    instanceId,
    contextBuilder,
    signalSource: assayEngine,  // Assay engine wraps strategy evaluation
    rulesStage,                 // switched by hookup.h3_rules inside the stage
    riskGate,
    positionSizer,
    intentTranslator,
    orderBuilder,
    orderManager               // REAL order manager
  });

  // Return a wrapper that delegates to the initialized pipeline
  return {
    instanceId,

    /**
     * Evaluate the pipeline for a bar close.
     *
     * @param {Object} params - Evaluation parameters
     * @returns {Object} Pipeline result
     */
    evaluate(params) {
      return signalPipeline.evaluate(params);
    },

    /**
     * Get pipeline status.
     *
     * @returns {Object} Status
     */
    getStatus() {
      return signalPipeline.getStatus();
    }
  };
}

/**
 * Create pipelines for all enabled instances on an account.
 *
 * @param {string} accountId - Account ID
 * @returns {Map<string, Object>} Map of instanceId to pipeline
 */
function createPipelinesForAccount(accountId) {
  const instances = getEnabledInstances(accountId);
  const accountPipelines = new Map();

  for (const instance of instances) {
    const pipeline = createPipeline(instance.id);
    accountPipelines.set(instance.id, pipeline);
  }

  console.log(`[PipelineFactory] Created ${accountPipelines.size} pipelines for account ${accountId}`);
  return accountPipelines;
}

/**
 * Get enabled strategy instances for an account.
 *
 * @param {string} accountId - Account ID
 * @returns {Array} Enabled instances
 */
function getEnabledInstances(accountId) {
  try {
    return db.query(`
      SELECT id, strategy_name, account_id, symbols, timeframes, params
      FROM strategy_instances
      WHERE account_id = ? AND enabled = 1
    `, [accountId]);
  } catch (err) {
    console.error(`[PipelineFactory] Error getting instances for ${accountId}:`, err.message);
    return [];
  }
}

/**
 * Get a pipeline by instance ID.
 *
 * @param {string} instanceId - Instance ID
 * @returns {Object|undefined} Pipeline or undefined
 */
function getPipeline(instanceId) {
  return pipelines.get(instanceId);
}

/**
 * Get all created pipelines.
 *
 * @returns {Map} All pipelines
 */
function getAllPipelines() {
  return new Map(pipelines);
}

/**
 * Reset factory state (for testing).
 */
function reset() {
  pipelines.clear();
  assayEngineInitialized = false;
  signalPipeline.reset();
}

module.exports = {
  createPipeline,
  createPipelinesForAccount,
  getPipeline,
  getAllPipelines,
  initAssayEngine,
  reset
};
