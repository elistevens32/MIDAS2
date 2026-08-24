/**
 * Module Version Constants
 * 
 * Phase 2.2 - Check 0: Module Version Lockdown
 * 
 * CRITICAL: These versions must match exactly across all modules.
 * Any change to a version constant invalidates the entire system.
 * 
 * All version constants must be committed to Git and tagged with a release.
 * Version mismatch → CI fails + integration test blocked + deployment blocked.
 */

/**
 * TSN (Thou Shalt Not) Filter Chain Version
 * 
 * Increment this when ANY TSN filter changes:
 * - signal-gen/tsn/adxFilter.js
 * - signal-gen/tsn/sessionFilter.js
 * - signal-gen/tsn/vixFilter.js
 * - signal-gen/tsn/consecutiveLossFilter.js
 * - signal-gen/tsn/atrSpikeFilter.js
 * - signal-gen/tsn/forecastFilter.js
 * - signal-gen/tsn/tsnManager.js
 */
const TSN_VERSION = '1.0';

/**
 * Forecast Engine Version
 * 
 * Increment this when Forecast Engine changes:
 * - forecast/engine.js
 * - forecast/utils/calculator.js
 * - forecast/utils/barCache.js
 * - forecast/utils/vix.js
 * - forecast/config/configLoader.js
 */
const FORECAST_VERSION = '1.2';

/**
 * Backtester Engine Version
 * 
 * Increment this when Backtester changes:
 * - backtester/engine/hybridEngine.js
 * - backtester/engine/vectorizedEngine.js
 * - backtester/engine/eventDrivenEngine.js
 * - backtester/engine/signalReplay.js
 * - backtester/engine/tsnFilterReplay.js
 * - backtester/engine/tradeManagerReplay.js
 * - backtester/engine/executionSimulator.js
 * - run-engine/backtester/vectorizedEngine.js
 * - run-engine/backtester/barByBarEngine.js
 */
const BACKTESTER_VERSION = '1.0';

/**
 * Data Ingestion Pipeline Version
 * 
 * Increment this when data ingestion changes:
 * - seed-first-rate-data.js (when implemented)
 * - workers/data-ingestion-worker.js (when implemented)
 * - Any data ingestion logic
 */
const INGESTION_VERSION = '1.0';

/**
 * Data Pre-Resampler Git SHA
 * 
 * This should be the Git commit SHA of the dataPreResampler.js file.
 * Update this whenever dataPreResampler.js changes.
 * 
 * To get the SHA:
 *   git log -1 --format="%H" -- run-engine/utils/dataPreResampler.js
 * 
 * File: run-engine/utils/dataPreResampler.js
 * 
 * Current SHA: 0c120ffe0b69502ef18fa2d7287a9af4acb8e30d
 */
const DATA_PRE_RESAMPLER_GIT_SHA = '0c120ffe0b69502ef18fa2d7287a9af4acb8e30d';

module.exports = {
  TSN_VERSION,
  FORECAST_VERSION,
  BACKTESTER_VERSION,
  INGESTION_VERSION,
  DATA_PRE_RESAMPLER_GIT_SHA
};

