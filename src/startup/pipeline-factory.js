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

const { create: createSignalPipeline } = require('../pipeline/signal-pipeline');
const contextBuilder = require('../pipeline/context-builder');
const assayEngine = require('../assay/engine');
const rulesStage = require('../rules/stage');
const riskGate = require('../risk/gate');
const positionSizer = require('../risk/position-sizer');
const intentTranslator = require('../orders/intent-translator');
const orderBuilder = require('../orders/order-builder');
const orderManager = require('../orders/order-manager');
const accountRepository = require('../core/account-repository');
const accountRouter = require('../orders/account-router');
const { maskAccountId } = require('../broker/paper-guard');
const eventLog = require('../core/event-log');
const hookup = require('../core/hookup');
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

  const pipelineInstance = createPipelineInstance(instanceId);

  pipelines.set(instanceId, pipelineInstance);
  console.log(`[PipelineFactory] Created pipeline for instance: ${instanceId}`);

  return pipelineInstance;
}

/**
 * Build one pipeline (Hookup H7.1: each has its own stages and instance).
 *
 * @param {string} instanceId - Strategy instance ID
 * @returns {Object} Pipeline instance
 */
function createPipelineInstance(instanceId) {
  const signalPipeline = createSignalPipeline({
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

  return {
    instanceId,
    symbols: symbolsOf(instanceId),

    /**
     * Evaluate the pipeline for a bar close.
     *
     * @param {Object} params - Evaluation parameters
     * @returns {Object} Pipeline result
     */
    evaluate(params) {
      return signalPipeline.evaluate(params);
    },

    /** @returns {Object} Status */
    getStatus() {
      return signalPipeline.getStatus();
    }
  };
}

/** The symbols an instance trades. Unreadable means none: it is not evaluated. */
function symbolsOf(instanceId) {
  try {
    const row = db.queryOne('SELECT symbols FROM strategy_instances WHERE id = ?', [instanceId]);
    const list = row ? JSON.parse(row.symbols) : [];
    return Array.isArray(list) ? list : [];
  } catch (err) {
    console.error(`[PipelineFactory] ${instanceId}: cannot read its symbols (${err.message})`);
    return [];
  }
}

/**
 * Create pipelines for an account's enabled instances.
 *
 * hookup.h7_instances: every enabled instance (off = only the first, as
 * before H7). hookup.h7_routing: an instance whose account does not resolve
 * to that account's own connection gets no pipeline. One instance that fails
 * here never stops the others.
 *
 * @param {string} accountId - Account ID
 * @returns {Map<string, Object>} Map of instanceId to pipeline
 */
function createPipelinesForAccount(accountId) {
  let instances = getEnabledInstances(accountId);
  if (instances.length > 1 && !isOn('h7_instances')) {
    console.warn(`[PipelineFactory] ${instances.length} enabled instances, only ${instances[0].id} is evaluated (hookup.h7_instances is off)`);
    instances = instances.slice(0, 1);
  }

  const accountPipelines = new Map();
  for (const instance of instances) {
    try {
      if (isOn('h7_routing')) accountRouter.resolveRouting({ id: instance.id, accountId: instance.account_id });
      accountPipelines.set(instance.id, createPipeline(instance.id));
    } catch (err) {
      console.error(`[PipelineFactory] ${instance.id} will not be evaluated: ${err.message}`);
      eventLog.logEvent('pipeline_not_created', 'pipeline-factory', {
        accountId, instanceId: instance.id, code: err.code || null, reason: err.message
      });
    }
  }

  console.log(`[PipelineFactory] ${accountPipelines.size} of ${instances.length} pipelines ready for account ${maskAccountId(accountId)}`);
  return accountPipelines;
}

function isOn(key) {
  return hookup.isEnabled('h7') && hookup.isEnabled(key);
}

/**
 * Enabled strategy instances of one account, in id order.
 *
 * @param {string} accountId - Account ID
 * @returns {Array} Enabled instances
 */
function getEnabledInstances(accountId) {
  try {
    return accountRepository.forAccount(accountId).getEnabledInstances()
      .sort((a, b) => (a.id < b.id ? -1 : 1));
  } catch (err) {
    console.error(`[PipelineFactory] Error getting instances for ${maskAccountId(accountId)}:`, err.message);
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
  accountRouter.reset();
}

module.exports = {
  createPipeline,
  createPipelinesForAccount,
  getPipeline,
  getAllPipelines,
  initAssayEngine,
  reset
};
