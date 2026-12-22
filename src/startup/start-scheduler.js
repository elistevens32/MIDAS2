'use strict';

/**
 * Scheduler Startup - Phase 1
 *
 * Wires the scheduler tick loop with:
 * - Session provider (Bell)
 * - Task handlers
 * - Phase detection and events
 * - Mode escalation callback
 *
 * Standing Constraints:
 * - #7: All times UTC via clock.js
 * - #11: Events table is append-only
 * - #20: Calendar data fails closed
 * - #22: No bare setInterval/setTimeout
 */

const scheduler = require('../scheduler');
const bell = require('../scheduler/bell');
const recurringTasks = require('../scheduler/recurring-tasks');
const { createIBKRProvider } = require('../broker/ibkr-session-provider');
const handlers = require('../scheduler/handlers');
const sessionHandlers = require('../scheduler/handlers/session');
const db = require('../core/db');
const clock = require('../core/clock');
const eventLog = require('../core/event-log');
const EventEmitter = require('events');

// Phase event bus
const phaseEvents = new EventEmitter();

// Phase tracking state
let lastPhase = null;
let lastPhaseTimestamp = null;
let initialized = false;

/**
 * Initialize phase tracking on startup.
 *
 * CRITICAL: Does NOT emit a transition event on startup.
 * Instead emits phase:initial for listeners to decide what action to take.
 *
 * @param {Object} currentPhase - Current phase from bell.getPhase()
 */
function initPhaseTracking(currentPhase) {
  const now = clock.now();

  // Load last persisted phase
  const persisted = db.queryOne(
    'SELECT value, updated_at FROM system_state WHERE key = ?',
    ['last_phase']
  );

  let persistedData = null;
  let missedTransition = false;

  if (persisted) {
    try {
      persistedData = JSON.parse(persisted.value);
      missedTransition = persistedData.phase !== currentPhase.phase;
    } catch (e) {
      console.warn('[BELL] Could not parse persisted phase, starting fresh');
    }
  }

  // Log missed transition if detected
  if (missedTransition) {
    console.warn(`[BELL] Missed transition: ${persistedData.phase} -> ${currentPhase.phase}`);
    console.warn(`[BELL] Last phase was ${persistedData.phase} at ${new Date(persisted.updated_at).toISOString()}`);

    // Log to events table (append-only)
    eventLog.logEvent('missed_phase_transition', 'bell', {
      from: persistedData.phase,
      to: currentPhase.phase,
      lastSeen: persisted.updated_at,
      detectedAt: now
    });
  }

  // Seed lastPhase - do NOT emit transition
  lastPhase = currentPhase.phase;
  lastPhaseTimestamp = now;

  // Persist current phase
  persistPhase(currentPhase.phase, now);

  // Emit initial event - listeners decide what to do
  phaseEvents.emit('phase:initial', {
    phase: currentPhase.phase,
    timestamp: now,
    session: currentPhase.session,
    missedTransition,
    previousPhase: persistedData?.phase || null
  });

  console.log(`[BELL] Phase initialized: ${currentPhase.phase}`);
  initialized = true;
}

/**
 * Check for phase change on every tick.
 * Emits transition events only when phase actually changes.
 *
 * @param {Object} currentPhase - Current phase from bell.getPhase()
 */
function emitPhaseIfChanged(currentPhase) {
  if (!initialized) {
    initPhaseTracking(currentPhase);
    return;
  }

  if (currentPhase.phase !== lastPhase) {
    const oldPhase = lastPhase;
    const now = clock.now();

    lastPhase = currentPhase.phase;
    lastPhaseTimestamp = now;

    // Persist for restart detection
    persistPhase(currentPhase.phase, now);

    // Log the transition
    eventLog.logEvent('phase_transition', 'bell', {
      from: oldPhase,
      to: currentPhase.phase,
      timestamp: now
    });

    // Emit transition event
    phaseEvents.emit(`phase:${currentPhase.phase}`, {
      previousPhase: oldPhase,
      timestamp: now,
      session: currentPhase.session,
      isTransition: true
    });

    console.log(`[BELL] Phase transition: ${oldPhase} -> ${currentPhase.phase}`);
  }
}

/**
 * Persist current phase to system_state for restart detection.
 *
 * @param {string} phase - Current phase name
 * @param {number} timestamp - UTC timestamp
 */
function persistPhase(phase, timestamp) {
  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, ['last_phase', JSON.stringify({ phase }), timestamp]);
}

/**
 * Start the scheduler with all components wired.
 *
 * @param {Object} options - Startup options
 * @param {string} [options.defaultSymbol='SPY'] - Symbol for phase detection
 * @returns {Promise<void>}
 */
async function startScheduler(options = {}) {
  const { defaultSymbol = 'SPY' } = options;

  console.log('[STARTUP] Starting scheduler hookup...');

  // 1. Inject session provider into Bell
  const sessionProvider = createIBKRProvider();
  bell.injectProvider(sessionProvider);
  console.log('[STARTUP] Session provider injected into Bell');

  // 2. Register all task handlers
  const { handlers: taskHandlers, getStats } = handlers;
  for (const [name, handler] of Object.entries(taskHandlers)) {
    recurringTasks.registerHandler(name, handler);
  }
  const stats = getStats();
  console.log(`[STARTUP] Registered ${stats.tier1Count} TIER 1 handlers, ${stats.tier2Count} TIER 2 handlers`);

  // Load recurring tasks from config/scheduled-tasks.yaml (nothing did
  // before Hookup Plan H1; the table was empty). Safety tasks by default.
  try {
    const taskConfig = require('../scheduler/task-config');
    const { loaded, skipped } = taskConfig.loadFromConfig({ handlers: taskHandlers });
    console.log(`[STARTUP] Loaded ${loaded.length} scheduled task(s) from config: ${loaded.join(', ') || 'none'}`);
    for (const s of skipped) console.warn(`[STARTUP] Scheduled task ${s.id} not loaded: ${s.reason}`);
  } catch (err) {
    console.error(`[STARTUP] Could not load scheduled tasks: ${err.message}`);
  }

  // 3. Register missed transition recovery handler
  phaseEvents.on('phase:initial', async (context) => {
    try {
      await sessionHandlers.handleMissedTransition(context);
    } catch (err) {
      console.error('[STARTUP] Missed transition recovery failed:', err.message);
      eventLog.logEvent('missed_transition_recovery_error', 'scheduler', {
        error: err.message
      });
    }
  });
  console.log('[STARTUP] Missed transition recovery handler registered');

  // 4. Set mode escalation callback for reduce_only policy
  recurringTasks.setModeEscalationCallback(async (cause) => {
    console.warn(`[SCHEDULER] Mode escalation: ${cause.reason}`);

    eventLog.logEvent('mode_escalation', 'scheduler', {
      taskId: cause.taskId,
      reason: cause.reason
    });

    // Future: raise actual mode cause
    // tradingModes.raiseCause({
    //   causeKey: `missed_task:${cause.taskId}`,
    //   mode: 'reduce_only',
    //   sourceModule: 'scheduler',
    //   detail: cause.reason
    // });
  });

  // 5. Initialize next_run_at for tasks that don't have one
  // (This is handled by recurring-tasks.js when evaluating)

  // 6. Start the tick loop
  scheduler.start({
    onTick: async ({ timestamp, tickNumber }) => {
      // Evaluate phase
      const phase = bell.getPhase(defaultSymbol, timestamp);
      emitPhaseIfChanged(phase);

      // Evaluate and execute due tasks
      await recurringTasks.evaluateTick(timestamp);
    },

    onOverrun: (info) => {
      console.warn('[SCHEDULER] Tick overrun:', info);

      eventLog.logEvent('scheduler_overrun', 'scheduler', {
        tickNumber: info.tickNumber,
        durationMs: info.durationMs,
        reason: info.reason
      });
    }
  });

  console.log('[STARTUP] Scheduler started');
}

/**
 * Stop the scheduler.
 */
function stopScheduler() {
  scheduler.stop();
  initialized = false;
  lastPhase = null;
  lastPhaseTimestamp = null;
  console.log('[STARTUP] Scheduler stopped');
}

/**
 * Get scheduler status.
 */
function getStatus() {
  return {
    running: scheduler.isRunning(),
    currentPhase: lastPhase,
    lastPhaseTimestamp,
    initialized,
    tickCount: scheduler.getTickCount(),
    stats: scheduler.getStats()
  };
}

/**
 * Subscribe to phase events.
 *
 * @param {string} event - Event name (e.g., 'phase:initial', 'phase:openingDrive')
 * @param {Function} handler - Event handler
 */
function onPhase(event, handler) {
  phaseEvents.on(event, handler);
}

/**
 * Unsubscribe from phase events.
 *
 * @param {string} event - Event name
 * @param {Function} handler - Event handler
 */
function offPhase(event, handler) {
  phaseEvents.off(event, handler);
}

module.exports = {
  startScheduler,
  stopScheduler,
  getStatus,
  onPhase,
  offPhase,
  // Expose for testing
  initPhaseTracking,
  emitPhaseIfChanged,
  phaseEvents
};
