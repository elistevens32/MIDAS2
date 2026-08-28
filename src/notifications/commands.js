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
 * Commands:
 * - /status - System status (fully implemented)
 * - /ping - Health check (fully implemented)
 * - /mode [mode] - Set trading mode [deferred → Phase 8/9]
 * - /positions - List positions [deferred → Phase 8/9]
 */

const clock = require('../core/clock');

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

  // /ping - Health check
  register({
    name: 'ping',
    description: 'Check if bot is responsive',
    destructive: false,
    handler: handlePing
  });

  // /mode - Set trading mode [deferred → Phase 8/9]
  register({
    name: 'mode',
    description: 'Set trading mode (live/paper/disabled)',
    destructive: true,
    deferred: 'Phase 8/9',
    handler: handleModeDeferred
  });

  // /positions - List positions [deferred → Phase 8/9]
  register({
    name: 'positions',
    description: 'List current positions',
    destructive: false,
    deferred: 'Phase 8/9',
    handler: handlePositionsDeferred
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
  const command = parts[0];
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

  return {
    response: `📊 System Status\n\nUptime: ${Math.floor(status.uptime)}s\nCommands: ${status.commandsProcessed}\nTimestamp: ${new Date(status.timestamp).toISOString()}`,
    data: status
  };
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
 * /mode - Set trading mode [deferred → Phase 8/9]
 */
async function handleModeDeferred(chatId, args, context) {
  return {
    response: '⏳ /mode command deferred → Phase 8/9\n\nThis command requires the trading engine which is not yet implemented.',
    data: { deferred: true, phase: 'Phase 8/9' }
  };
}

/**
 * /positions - List positions [deferred → Phase 8/9]
 */
async function handlePositionsDeferred(chatId, args, context) {
  return {
    response: '⏳ /positions command deferred → Phase 8/9\n\nThis command requires position tracking which is not yet implemented.',
    data: { deferred: true, phase: 'Phase 8/9' }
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
