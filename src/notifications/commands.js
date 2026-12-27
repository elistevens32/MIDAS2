'use strict';

/**
 * Command handler - process incoming Telegram commands.
 *
 * Features:
 * - Chat ID whitelist for security
 * - Unauthorized attempts rejected and logged
 * - Destructive commands require confirmation
 * - Command registry for extensibility
 *
 * CRITICAL: Commands call the SAME underlying functions as UI.
 * NO divergent implementations.
 *
 * Commands:
 * - /status - System status
 * - /ping - Health check
 * - /kill - Trigger kill switch (destructive)
 * - /mode [mode] - Set trading mode (destructive)
 * - /enable [instance] - Enable instance
 * - /disable [instance] - Disable instance
 * - /reconcile - Trigger manual reconciliation
 * - /positions - List positions
 */

const clock = require('../core/clock');

// Control service for shared control actions (lazy loaded to avoid circular deps)
let controlService = null;
function getControlService() {
  if (!controlService) {
    controlService = require('../ui/control-service');
  }
  return controlService;
}

// Configuration
let config = {
  // Whitelist of allowed chat IDs
  allowedChatIds: [],
  // Confirmation timeout in ms
  confirmationTimeoutMs: 60000,
  // Log unauthorized attempts
  logUnauthorized: true
};

// Pending confirmations: commandId -> { chatId, command, args, expiresAt, action }
const pendingConfirmations = new Map();

// Command registry: name -> { handler, description, destructive, deferred }
const commands = new Map();

// Statistics
const stats = {
  commandsReceived: 0,
  commandsExecuted: 0,
  commandsRejected: 0,
  unauthorizedAttempts: 0,
  confirmationsPending: 0,
  confirmationsExpired: 0,
  lastCommandAt: null,
  lastUnauthorizedAt: null
};

// Unauthorized attempt log
const unauthorizedLog = [];
const MAX_UNAUTHORIZED_LOG = 100;

/**
 * Initialize the command handler.
 *
 * @param {object} options - Configuration
 * @param {Array<string|number>} options.allowedChatIds - Whitelist of chat IDs
 * @param {number} [options.confirmationTimeoutMs] - Confirmation timeout
 * @param {boolean} [options.logUnauthorized] - Whether to log unauthorized attempts
 */
function init(options) {
  if (!options.allowedChatIds || !Array.isArray(options.allowedChatIds)) {
    throw new Error('allowedChatIds array required');
  }

  config = {
    ...config,
    ...options,
    // Normalize chat IDs to strings for comparison
    allowedChatIds: options.allowedChatIds.map(id => String(id))
  };

  // Register built-in commands
  registerBuiltinCommands();
}

/**
 * Register built-in commands.
 */
function registerBuiltinCommands() {
  // /status - System status
  register({
    name: 'status',
    description: 'Show system status',
    destructive: false,
    handler: handleStatus
  });

  // /id - Chat id and topic id, for .env (TELEGRAM_CHAT_ID, TELEGRAM_TOPIC_*)
  register({
    name: 'id',
    description: 'Show this chat id and topic id (for .env)',
    destructive: false,
    handler: handleId
  });

  // /ping - Health check
  register({
    name: 'ping',
    description: 'Check if bot is responsive',
    destructive: false,
    handler: handlePing
  });

  // /kill - Trigger kill switch (USES SHARED CONTROL SERVICE)
  register({
    name: 'kill',
    description: 'Activate kill switch - flatten all positions',
    destructive: true,
    handler: handleKillSwitch
  });

  // /mode - Show the trading mode; /mode reduce_only|normal sets or clears an
  // operator halt (H4.3). Never switches paper/live: that is not a Telegram action.
  register({
    name: 'mode',
    description: 'Show trading mode; /mode reduce_only or /mode normal',
    destructive: false,
    handler: handleMode
  });

  // /halt - no new entries (reduce_only), exits still allowed (H4.3)
  register({
    name: 'halt',
    description: 'Stop new entries (reduce_only); exits still allowed',
    destructive: true,
    handler: handleHalt
  });

  // /flatten - kill switch: cancel orders and flatten positions (H4.3)
  register({
    name: 'flatten',
    description: 'Kill switch: cancel all orders and flatten all positions',
    destructive: true,
    handler: handleKillSwitch
  });

  // /ack - acknowledge an alert so it is not escalated again (H4.3)
  register({
    name: 'ack',
    description: 'Acknowledge alerts (stops escalation); /ack <key> for one',
    destructive: false,
    handler: handleAck
  });

  // /enable - Enable instance (USES SHARED CONTROL SERVICE)
  register({
    name: 'enable',
    description: 'Enable a trading instance',
    destructive: false,
    handler: handleEnable
  });

  // /disable - Disable instance (USES SHARED CONTROL SERVICE)
  register({
    name: 'disable',
    description: 'Disable a trading instance',
    destructive: false,
    handler: handleDisable
  });

  // /reconcile - Manual reconciliation (USES SHARED CONTROL SERVICE)
  register({
    name: 'reconcile',
    description: 'Trigger manual position reconciliation',
    destructive: false,
    handler: handleReconcile
  });

  // /positions - List positions
  register({
    name: 'positions',
    description: 'List current positions',
    destructive: false,
    handler: handlePositions
  });

  // /help - List commands
  register({
    name: 'help',
    description: 'List available commands',
    destructive: false,
    handler: handleHelp
  });

  // /confirm - Confirm pending action
  register({
    name: 'confirm',
    description: 'Confirm a pending destructive action',
    destructive: false,
    handler: handleConfirm
  });

  // /cancel - Cancel pending action
  register({
    name: 'cancel',
    description: 'Cancel a pending destructive action',
    destructive: false,
    handler: handleCancel
  });
}

/**
 * Register a command.
 *
 * @param {object} cmd - Command definition
 * @param {string} cmd.name - Command name (without /)
 * @param {string} cmd.description - Help text
 * @param {boolean} cmd.destructive - Requires confirmation
 * @param {Function} cmd.handler - async (chatId, args, context) => result
 * @param {string} [cmd.deferred] - If set, command is deferred to this phase
 */
function register(cmd) {
  if (!cmd.name || typeof cmd.handler !== 'function') {
    throw new Error('Command must have name and handler');
  }

  commands.set(cmd.name.toLowerCase(), {
    name: cmd.name,
    description: cmd.description || '',
    destructive: cmd.destructive || false,
    deferred: cmd.deferred || null,
    handler: cmd.handler
  });
}

/**
 * Check if a chat ID is authorized.
 *
 * @param {string|number} chatId - Chat ID to check
 * @returns {boolean}
 */
function isAuthorized(chatId) {
  return config.allowedChatIds.includes(String(chatId));
}

/**
 * Process an incoming command.
 *
 * @param {object} message - Incoming message
 * @param {string|number} message.chatId - Source chat ID
 * @param {string} message.text - Message text (e.g., "/status" or "/mode live")
 * @param {object} [context] - Additional context for handlers
 * @returns {Promise<{success: boolean, response?: string, unauthorized?: boolean, error?: string}>}
 */
async function process(message, context = {}) {
  stats.commandsReceived++;
  stats.lastCommandAt = clock.now();

  const { chatId, text } = message;

  // Check authorization
  if (!isAuthorized(chatId)) {
    stats.unauthorizedAttempts++;
    stats.lastUnauthorizedAt = clock.now();

    if (config.logUnauthorized) {
      logUnauthorizedAttempt(chatId, text);
    }

    return {
      success: false,
      unauthorized: true,
      error: 'Unauthorized'
    };
  }

  // Parse command
  const parsed = parseCommand(text);
  if (!parsed) {
    return {
      success: false,
      error: 'Invalid command format'
    };
  }

  const { command, args } = parsed;

  // Look up command
  const cmd = commands.get(command.toLowerCase());
  if (!cmd) {
    return {
      success: false,
      error: `Unknown command: /${command}`
    };
  }

  // If destructive, require confirmation
  if (cmd.destructive && !context.confirmed) {
    return requestConfirmation(chatId, command, args, cmd);
  }

  // Execute command
  try {
    stats.commandsExecuted++;
    const result = await cmd.handler(chatId, args, context);
    return {
      success: true,
      response: result.response,
      data: result.data
    };
  } catch (err) {
    stats.commandsRejected++;
    return {
      success: false,
      error: err.message
    };
  }
}

/**
 * Parse a command string.
 *
 * @param {string} text - Command text
 * @returns {{command: string, args: string[]}|null}
 */
function parseCommand(text) {
  if (!text || !text.startsWith('/')) {
    return null;
  }

  const parts = text.slice(1).trim().split(/\s+/);
  // In a group Telegram sends "/status@MidasBot": drop the bot name.
  const command = parts[0] ? parts[0].replace(/@\w+$/, '') : parts[0];
  const args = parts.slice(1);

  if (!command) {
    return null;
  }

  return { command, args };
}

/**
 * Request confirmation for a destructive command.
 *
 * @param {string|number} chatId - Chat ID
 * @param {string} command - Command name
 * @param {string[]} args - Command arguments
 * @param {object} cmd - Command definition
 * @returns {object} Confirmation request result
 */
function requestConfirmation(chatId, command, args, cmd) {
  // Clean up expired confirmations
  cleanupExpiredConfirmations();

  // Generate confirmation ID
  const confirmationId = `${chatId}-${command}-${clock.now()}`;
  const expiresAt = clock.now() + config.confirmationTimeoutMs;

  pendingConfirmations.set(confirmationId, {
    chatId: String(chatId),
    command,
    args,
    expiresAt,
    description: cmd.description
  });

  stats.confirmationsPending++;

  return {
    success: true,
    requiresConfirmation: true,
    confirmationId,
    response: `⚠️ Destructive action: /${command} ${args.join(' ')}\n\n${cmd.description}\n\nReply /confirm to proceed or /cancel to abort.\nExpires in ${config.confirmationTimeoutMs / 1000} seconds.`
  };
}

/**
 * Clean up expired confirmations.
 */
function cleanupExpiredConfirmations() {
  const now = clock.now();

  for (const [id, confirmation] of pendingConfirmations.entries()) {
    if (now >= confirmation.expiresAt) {
      pendingConfirmations.delete(id);
      stats.confirmationsPending--;
      stats.confirmationsExpired++;
    }
  }
}

/**
 * Log an unauthorized attempt.
 *
 * @param {string|number} chatId - Unauthorized chat ID
 * @param {string} text - Attempted command
 */
function logUnauthorizedAttempt(chatId, text) {
  const entry = {
    chatId: String(chatId),
    text,
    timestamp: clock.now()
  };

  unauthorizedLog.push(entry);

  // Trim log to max size
  while (unauthorizedLog.length > MAX_UNAUTHORIZED_LOG) {
    unauthorizedLog.shift();
  }
}

// === Built-in Command Handlers ===

/**
 * /status - System status
 */
async function handleStatus(chatId, args, context) {
  const status = {
    uptime: process.uptime ? process.uptime() : 0,
    timestamp: clock.now(),
    commandsProcessed: stats.commandsExecuted,
    memory: process.memoryUsage ? process.memoryUsage() : {}
  };

  // Allow context to provide additional status
  if (context.getStatus) {
    Object.assign(status, await context.getStatus());
  }

  // H4.3: the wiring supplies mode, connection, probe and outbox lines
  const extra = context.statusText ? `\n\n${await context.statusText()}` : '';

  return {
    response: `📊 System Status\n\nUptime: ${Math.floor(status.uptime)}s\nCommands: ${status.commandsProcessed}\nTimestamp: ${clock.toDate(status.timestamp).toISOString()}${extra}`,
    data: status
  };
}

/**
 * /id - The chat id and, in a group with topics, the topic id this was sent
 * from (context.threadId comes from the Telegram poller).
 */
async function handleId(chatId, args, context) {
  const topic = context.threadId ? `Topic id: ${context.threadId}` : 'Topic: General (no id needed)';
  return { response: `Chat id: ${chatId}\n${topic}`, data: { chatId, threadId: context.threadId || null } };
}

/**
 * /ping - Health check
 */
async function handlePing(chatId, args, context) {
  const start = clock.now();

  // Simple health check
  const health = {
    healthy: true,
    latency: 0,
    timestamp: start
  };

  // Allow context to provide health check
  if (context.healthCheck) {
    const contextHealth = await context.healthCheck();
    Object.assign(health, contextHealth);
  }

  health.latency = clock.now() - start;

  return {
    response: `🏓 Pong!\n\nLatency: ${health.latency}ms\nHealthy: ${health.healthy ? 'Yes' : 'No'}`,
    data: health
  };
}

/**
 * /kill - Trigger kill switch (USES SHARED CONTROL SERVICE)
 */
async function handleKillSwitch(chatId, args, context) {
  const reason = args.length > 0 ? args.join(' ') : 'Telegram command';
  const ctrl = getControlService();

  const result = await ctrl.triggerKillSwitch({
    source: ctrl.CONTROL_SOURCE.TELEGRAM,
    user: `chat:${chatId}`,
    reason
  });

  if (result.success) {
    return {
      response: '⚠️ KILL SWITCH ACTIVATED\n\nAll orders cancelled.\nAll positions flattened.\n\nTrading disabled until reset.',
      data: result
    };
  } else {
    return {
      response: `❌ Kill switch failed: ${result.reason || result.error}`,
      data: result
    };
  }
}

// ─── H4.3: mode, halt, acknowledge ──────────────────────────────────────────

const OPERATOR_CAUSE = 'operator_halt';

function modeSummary() {
  const tradingModes = require('../safety/trading-modes');
  const mode = tradingModes.getCurrentMode();
  const causes = tradingModes.getActiveCauses();
  const lines = causes.slice(0, 8).map(c => `• ${c.mode}: ${c.causeKey || c.cause_key}${c.resource ? ` (${c.resource})` : ''}`);
  if (causes.length > 8) lines.push(`… and ${causes.length - 8} more`);
  return { mode, causes, text: `Mode: ${mode}${lines.length ? `\n${lines.join('\n')}` : ''}` };
}

/**
 * /mode            - show the mode and its causes
 * /mode reduce_only - same as /halt (asks for /confirm)
 * /mode normal      - clear the operator halt (asks for /confirm); causes raised
 *                     by detectors stay until their own condition clears
 */
async function handleMode(chatId, args, context) {
  const want = (args[0] || '').toLowerCase();
  if (!want) {
    const m = modeSummary();
    return { response: `📊 ${m.text}\n\nUsage: /mode reduce_only | /mode normal`, data: { mode: m.mode } };
  }
  if (want === 'reduce_only' || want === 'halt') {
    if (!context.confirmed) return requestConfirmation(chatId, 'halt', [], commands.get('halt'));
    return handleHalt(chatId, [], context);
  }
  if (want === 'normal') {
    if (!context.confirmed) {
      return requestConfirmation(chatId, 'mode', ['normal'], { description: 'Clear the operator halt (detector causes stay)' });
    }
    const enforcer = require('../triage/enforcer');
    const r = enforcer.clearModeCause(OPERATOR_CAUSE, { clearedBy: `telegram:chat:${chatId}`, reason: 'Telegram /mode normal' });
    const m = modeSummary();
    return {
      response: r.wasCleared ? `✅ Operator halt cleared. ${m.text}` : `ℹ️ No operator halt was active. ${m.text}`,
      data: { cleared: r.wasCleared, mode: m.mode }
    };
  }
  return {
    response: '❌ Use /mode, /mode reduce_only or /mode normal. Paper/live is never switched from Telegram.',
    data: { error: 'invalid_mode' }
  };
}

/**
 * /halt - raise the operator_halt cause: reduce_only (no new entries).
 */
async function handleHalt(chatId, args, context) {
  const enforcer = require('../triage/enforcer');
  const reason = args.length ? args.join(' ') : 'Telegram /halt';
  enforcer.raiseModeCause(OPERATOR_CAUSE, {
    detail: `${reason} (chat ${chatId})`,
    clearCondition: 'Telegram /mode normal, or clear on the Health Dashboard',
    sourceModule: 'notifications/commands'
  });
  const m = modeSummary();
  return { response: `🛑 New entries halted. ${m.text}\nUndo with /mode normal.`, data: { mode: m.mode } };
}

/**
 * /ack [key] - acknowledge critical alerts so they are not re-sent.
 */
async function handleAck(chatId, args, context) {
  const router = require('./router');
  if (args[0]) {
    const found = router.acknowledge(args[0]);
    return { response: found ? `✅ Acknowledged ${args[0]}` : `ℹ️ No open alert ${args[0]}`, data: { acknowledged: found ? 1 : 0 } };
  }
  const n = typeof router.acknowledgeAll === 'function' ? router.acknowledgeAll() : 0;
  return { response: `✅ Acknowledged ${n} alert(s)`, data: { acknowledged: n } };
}

/**
 * /enable - Enable instance (USES SHARED CONTROL SERVICE)
 */
async function handleEnable(chatId, args, context) {
  if (args.length === 0) {
    return {
      response: '❌ Usage: /enable <instance_id>',
      data: { error: 'missing_instance' }
    };
  }

  const instanceId = args[0];
  const ctrl = getControlService();
  const result = ctrl.enableInstance({
    source: ctrl.CONTROL_SOURCE.TELEGRAM,
    user: `chat:${chatId}`,
    instanceId
  });

  return {
    response: `✅ Instance ${instanceId} enabled`,
    data: result
  };
}

/**
 * /disable - Disable instance (USES SHARED CONTROL SERVICE)
 */
async function handleDisable(chatId, args, context) {
  if (args.length === 0) {
    return {
      response: '❌ Usage: /disable <instance_id>',
      data: { error: 'missing_instance' }
    };
  }

  const instanceId = args[0];
  const ctrl = getControlService();
  const result = ctrl.disableInstance({
    source: ctrl.CONTROL_SOURCE.TELEGRAM,
    user: `chat:${chatId}`,
    instanceId
  });

  return {
    response: `✅ Instance ${instanceId} disabled`,
    data: result
  };
}

/**
 * /reconcile - Manual reconciliation (USES SHARED CONTROL SERVICE)
 */
async function handleReconcile(chatId, args, context) {
  const ctrl = getControlService();
  const result = await ctrl.triggerReconcile({
    source: ctrl.CONTROL_SOURCE.TELEGRAM,
    user: `chat:${chatId}`
  });

  if (result.success) {
    return {
      response: '✅ Manual reconciliation triggered',
      data: result
    };
  } else {
    return {
      response: `❌ Reconciliation failed: ${result.reason || result.error}`,
      data: result
    };
  }
}

/**
 * /positions - List positions
 */
async function handlePositions(chatId, args, context) {
  // Allow context to provide position data
  if (context.getPositions) {
    const positions = await context.getPositions();
    if (!positions || positions.length === 0) {
      return {
        response: '📊 No open positions',
        data: { positions: [] }
      };
    }

    const lines = positions.map(p =>
      `${p.symbol}: ${p.quantity > 0 ? '+' : ''}${p.quantity} @ $${(p.avgPrice / 100).toFixed(2)}`
    );

    return {
      response: `📊 Open Positions\n\n${lines.join('\n')}`,
      data: { positions }
    };
  }

  return {
    response: '📊 Position data not available',
    data: { positions: [] }
  };
}

/**
 * /help - List commands
 */
async function handleHelp(chatId, args, context) {
  const lines = ['📖 Available Commands\n'];

  for (const [name, cmd] of commands.entries()) {
    let line = `/${name} - ${cmd.description}`;
    if (cmd.destructive) {
      line += ' ⚠️';
    }
    if (cmd.deferred) {
      line += ` [deferred → ${cmd.deferred}]`;
    }
    lines.push(line);
  }

  return {
    response: lines.join('\n'),
    data: { commands: Array.from(commands.keys()) }
  };
}

/**
 * /confirm - Confirm pending action
 */
async function handleConfirm(chatId, args, context) {
  cleanupExpiredConfirmations();

  // Find pending confirmation for this chat
  const chatIdStr = String(chatId);
  let found = null;
  let foundId = null;

  for (const [id, confirmation] of pendingConfirmations.entries()) {
    if (confirmation.chatId === chatIdStr) {
      found = confirmation;
      foundId = id;
      break;
    }
  }

  if (!found) {
    return {
      response: '❌ No pending confirmation found.',
      data: { confirmed: false }
    };
  }

  // Remove confirmation
  pendingConfirmations.delete(foundId);
  stats.confirmationsPending--;

  // Execute the original command with confirmed flag
  const cmd = commands.get(found.command.toLowerCase());
  if (!cmd) {
    return {
      response: `❌ Command no longer available: /${found.command}`,
      data: { confirmed: false }
    };
  }

  try {
    const result = await cmd.handler(chatId, found.args, { ...context, confirmed: true });
    return {
      response: `✅ Confirmed: /${found.command}\n\n${result.response}`,
      data: { confirmed: true, result: result.data }
    };
  } catch (err) {
    return {
      response: `❌ Execution failed: ${err.message}`,
      data: { confirmed: true, error: err.message }
    };
  }
}

/**
 * /cancel - Cancel pending action
 */
async function handleCancel(chatId, args, context) {
  cleanupExpiredConfirmations();

  const chatIdStr = String(chatId);
  let found = false;

  for (const [id, confirmation] of pendingConfirmations.entries()) {
    if (confirmation.chatId === chatIdStr) {
      pendingConfirmations.delete(id);
      stats.confirmationsPending--;
      found = true;
      break;
    }
  }

  if (!found) {
    return {
      response: '❌ No pending confirmation to cancel.',
      data: { cancelled: false }
    };
  }

  return {
    response: '✅ Pending action cancelled.',
    data: { cancelled: true }
  };
}

// === Getters ===

/**
 * Get command statistics.
 *
 * @returns {object}
 */
function getStats() {
  cleanupExpiredConfirmations();
  return {
    ...stats,
    confirmationsPending: pendingConfirmations.size,
    commandsRegistered: commands.size
  };
}

/**
 * Get unauthorized attempt log.
 *
 * @returns {Array}
 */
function getUnauthorizedLog() {
  return [...unauthorizedLog];
}

/**
 * Get list of registered commands.
 *
 * @returns {Array<{name: string, description: string, destructive: boolean, deferred: string|null}>}
 */
function listCommands() {
  return Array.from(commands.values()).map(cmd => ({
    name: cmd.name,
    description: cmd.description,
    destructive: cmd.destructive,
    deferred: cmd.deferred
  }));
}

/**
 * Get pending confirmations for a chat.
 *
 * @param {string|number} chatId - Chat ID
 * @returns {Array}
 */
function getPendingConfirmations(chatId) {
  cleanupExpiredConfirmations();
  const chatIdStr = String(chatId);
  const result = [];

  for (const [id, confirmation] of pendingConfirmations.entries()) {
    if (confirmation.chatId === chatIdStr) {
      result.push({
        id,
        command: confirmation.command,
        args: confirmation.args,
        expiresAt: confirmation.expiresAt
      });
    }
  }

  return result;
}

/**
 * Check if initialized.
 *
 * @returns {boolean}
 */
function isInitialized() {
  return config.allowedChatIds.length > 0;
}

/**
 * Reset state (for testing).
 */
function reset() {
  config = {
    allowedChatIds: [],
    confirmationTimeoutMs: 60000,
    logUnauthorized: true
  };

  commands.clear();
  pendingConfirmations.clear();
  unauthorizedLog.length = 0;

  stats.commandsReceived = 0;
  stats.commandsExecuted = 0;
  stats.commandsRejected = 0;
  stats.unauthorizedAttempts = 0;
  stats.confirmationsPending = 0;
  stats.confirmationsExpired = 0;
  stats.lastCommandAt = null;
  stats.lastUnauthorizedAt = null;
}

module.exports = {
  init,
  register,
  process,
  isAuthorized,
  parseCommand,
  getStats,
  getUnauthorizedLog,
  listCommands,
  getPendingConfirmations,
  isInitialized,
  reset
};
