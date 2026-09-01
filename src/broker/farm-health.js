'use strict';

/**
 * Farm Health Tracker - Phase 4.5
 *
 * Tracks the health status of IBKR data farms independently.
 *
 * CRITICAL DESIGN:
 * 1. Each farm is tracked separately
 * 2. Farm status changes trigger events
 * 3. Aggregated health available for trading decisions
 * 4. State registered with State Store
 *
 * Known farms:
 * - secdefil - Security definition (US)
 * - usfarm.nj - US data farm (New Jersey)
 * - usfarm.us - US data farm
 * - cashfarm - Cash/forex data
 * - ushmds - US historical market data
 * - fundfarm - Fundamental data
 * - usopt - US options
 */

const EventEmitter = require('events');
const clock = require('../core/clock');
const { stateStore, NAMESPACES } = require('../core/state-store');
const { parseFarmStatus, isFarmCode } = require('./message-classifier');

// ═══════════════════════════════════════════════════════════════════════════
// FARM STATUS
// ═══════════════════════════════════════════════════════════════════════════

const FarmStatus = {
  OK: 'ok',
  CONNECTING: 'connecting',
  INACTIVE: 'inactive',
  BROKEN: 'broken',
  UNKNOWN: 'unknown'
};

// Known farm types
const FarmType = {
  MARKET_DATA: 'market_data',
  HISTORICAL: 'historical',
  SECURITY_DEF: 'security_def',
  FUNDAMENTAL: 'fundamental',
  OPTIONS: 'options',
  CASH: 'cash',
  UNKNOWN: 'unknown'
};

// Farm name to type mapping
const FARM_TYPE_MAP = {
  'usfarm': FarmType.MARKET_DATA,
  'usfarm.nj': FarmType.MARKET_DATA,
  'usfarm.us': FarmType.MARKET_DATA,
  'ushmds': FarmType.HISTORICAL,
  'secdefil': FarmType.SECURITY_DEF,
  'fundfarm': FarmType.FUNDAMENTAL,
  'usopt': FarmType.OPTIONS,
  'cashfarm': FarmType.CASH
};

// ═══════════════════════════════════════════════════════════════════════════
// FARM HEALTH TRACKER
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Farm Health Tracker.
 */
class FarmHealthTracker extends EventEmitter {
  /**
   * Create a farm health tracker.
   *
   * @param {Object} options - Configuration
   * @param {string} options.accountId - Account ID
   */
  constructor(options = {}) {
    super();

    this.accountId = options.accountId || 'default';

    // Farm status storage
    // Map: farmName -> FarmInfo
    this._farms = new Map();

    // History of status changes
    this._history = [];
    this._maxHistory = 100;

    // Metrics
    this._metrics = {
      totalUpdates: 0,
      statusChanges: 0,
      lastUpdateAt: null
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // STATUS UPDATES
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Update farm status from an IBKR error message.
   *
   * @param {number} code - IBKR error code
   * @param {string} message - Error message
   * @returns {Object|null} Farm update info or null if not a farm message
   */
  updateFromMessage(code, message) {
    // Check if this is a farm-related code
    if (!isFarmCode(code)) {
      return null;
    }

    // Parse farm info from message
    const farmInfo = parseFarmStatus(message);
    if (!farmInfo) {
      return null;
    }

    return this.updateFarm(farmInfo.farmName, farmInfo.status);
  }

  /**
   * Update farm status directly.
   *
   * @param {string} farmName - Farm name
   * @param {string} status - New status (ok, broken, inactive, connecting)
   * @returns {Object} Update info
   */
  updateFarm(farmName, status) {
    const now = clock.now();
    const normalizedStatus = status.toLowerCase();

    // Map to standard status
    let farmStatus;
    switch (normalizedStatus) {
      case 'ok':
        farmStatus = FarmStatus.OK;
        break;
      case 'broken':
        farmStatus = FarmStatus.BROKEN;
        break;
      case 'inactive':
        farmStatus = FarmStatus.INACTIVE;
        break;
      case 'connecting':
        farmStatus = FarmStatus.CONNECTING;
        break;
      default:
        farmStatus = FarmStatus.UNKNOWN;
    }

    // Get or create farm entry
    let farm = this._farms.get(farmName);
    const previousStatus = farm ? farm.status : null;
    const isChange = previousStatus !== farmStatus;

    if (!farm) {
      farm = {
        name: farmName,
        type: this._getFarmType(farmName),
        status: farmStatus,
        lastOkAt: null,
        lastBrokenAt: null,
        firstSeenAt: now,
        lastUpdatedAt: now,
        updateCount: 0
      };
      this._farms.set(farmName, farm);
    }

    // Update farm status
    farm.status = farmStatus;
    farm.lastUpdatedAt = now;
    farm.updateCount++;

    if (farmStatus === FarmStatus.OK) {
      farm.lastOkAt = now;
    } else if (farmStatus === FarmStatus.BROKEN) {
      farm.lastBrokenAt = now;
    }

    // Update metrics
    this._metrics.totalUpdates++;
    this._metrics.lastUpdateAt = now;

    if (isChange) {
      this._metrics.statusChanges++;

      // Add to history
      this._history.push({
        farmName,
        previousStatus,
        newStatus: farmStatus,
        timestamp: now
      });
      if (this._history.length > this._maxHistory) {
        this._history.shift();
      }

      // Emit event
      this.emit('statusChange', {
        farmName,
        farmType: farm.type,
        previousStatus,
        newStatus: farmStatus,
        timestamp: now
      });

      console.log(
        `[FarmHealth:${this.accountId}] ${farmName} status changed: ${previousStatus || 'new'} -> ${farmStatus}`
      );
    }

    // Update state store
    this._updateStateStore();

    return {
      farmName,
      farmType: farm.type,
      previousStatus,
      newStatus: farmStatus,
      isChange,
      timestamp: now
    };
  }

  /**
   * Determine farm type from name.
   *
   * @param {string} farmName - Farm name
   * @returns {string} Farm type
   */
  _getFarmType(farmName) {
    // Check exact match first
    if (FARM_TYPE_MAP[farmName]) {
      return FARM_TYPE_MAP[farmName];
    }

    // Check prefix match
    for (const [prefix, type] of Object.entries(FARM_TYPE_MAP)) {
      if (farmName.startsWith(prefix)) {
        return type;
      }
    }

    return FarmType.UNKNOWN;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // QUERIES
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Get status of a specific farm.
   *
   * @param {string} farmName - Farm name
   * @returns {Object|null} Farm info or null
   */
  getFarm(farmName) {
    const farm = this._farms.get(farmName);
    return farm ? { ...farm } : null;
  }

  /**
   * Get all farms.
   *
   * @returns {Array} Array of farm info objects
   */
  getAllFarms() {
    return Array.from(this._farms.values()).map(f => ({ ...f }));
  }

  /**
   * Get farms by status.
   *
   * @param {string} status - Status to filter by
   * @returns {Array} Matching farms
   */
  getFarmsByStatus(status) {
    return this.getAllFarms().filter(f => f.status === status);
  }

  /**
   * Get farms by type.
   *
   * @param {string} type - Farm type
   * @returns {Array} Matching farms
   */
  getFarmsByType(type) {
    return this.getAllFarms().filter(f => f.type === type);
  }

  /**
   * Check if all farms are healthy.
   *
   * @returns {boolean} True if all farms are OK
   */
  isHealthy() {
    for (const farm of this._farms.values()) {
      if (farm.status !== FarmStatus.OK) {
        return false;
      }
    }
    return true;
  }

  /**
   * Check if any farm is broken.
   *
   * @returns {boolean} True if any farm is broken
   */
  hasBrokenFarm() {
    for (const farm of this._farms.values()) {
      if (farm.status === FarmStatus.BROKEN) {
        return true;
      }
    }
    return false;
  }

  /**
   * Check if a specific farm type is healthy.
   *
   * @param {string} type - Farm type to check
   * @returns {boolean} True if all farms of that type are OK
   */
  isFarmTypeHealthy(type) {
    const farms = this.getFarmsByType(type);
    if (farms.length === 0) {
      return true; // No farms of this type = healthy by default
    }

    return farms.every(f => f.status === FarmStatus.OK);
  }

  /**
   * Get aggregated health status.
   *
   * @returns {Object} Aggregated health info
   */
  getHealthSummary() {
    const farms = this.getAllFarms();
    const byStatus = {};
    const byType = {};

    for (const status of Object.values(FarmStatus)) {
      byStatus[status] = 0;
    }

    for (const farm of farms) {
      byStatus[farm.status] = (byStatus[farm.status] || 0) + 1;

      if (!byType[farm.type]) {
        byType[farm.type] = { ok: 0, broken: 0, other: 0 };
      }

      if (farm.status === FarmStatus.OK) {
        byType[farm.type].ok++;
      } else if (farm.status === FarmStatus.BROKEN) {
        byType[farm.type].broken++;
      } else {
        byType[farm.type].other++;
      }
    }

    return {
      totalFarms: farms.length,
      healthy: this.isHealthy(),
      hasBrokenFarm: this.hasBrokenFarm(),
      byStatus,
      byType
    };
  }

  /**
   * Get status history.
   *
   * @param {number} limit - Max entries to return
   * @returns {Array} Recent history entries
   */
  getHistory(limit = 20) {
    return this._history.slice(-limit);
  }

  /**
   * Get metrics.
   *
   * @returns {Object} Metrics
   */
  getMetrics() {
    return { ...this._metrics };
  }

  /**
   * Get full status for health endpoint.
   *
   * @returns {Object} Full status
   */
  getStatus() {
    return {
      accountId: this.accountId,
      summary: this.getHealthSummary(),
      farms: this.getAllFarms(),
      metrics: this.getMetrics()
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // STATE STORE
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Update state store.
   */
  _updateStateStore() {
    stateStore.update(NAMESPACES.BROKER, {
      [`farmHealth_${this.accountId}`]: {
        summary: this.getHealthSummary(),
        farms: Object.fromEntries(
          Array.from(this._farms.entries()).map(([name, farm]) => [name, {
            status: farm.status,
            type: farm.type,
            lastUpdatedAt: farm.lastUpdatedAt
          }])
        ),
        updatedAt: clock.now()
      }
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // CLEANUP
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Clear all farm data (e.g., on reconnect).
   */
  clear() {
    this._farms.clear();
    this._history = [];
    this._updateStateStore();

    console.log(`[FarmHealth:${this.accountId}] Cleared all farm data`);
  }

  /**
   * Reset for testing.
   */
  reset() {
    this.clear();
    this._metrics = {
      totalUpdates: 0,
      statusChanges: 0,
      lastUpdateAt: null
    };
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════════════════════════════════════

module.exports = {
  FarmHealthTracker,
  FarmStatus,
  FarmType,
  FARM_TYPE_MAP
};
