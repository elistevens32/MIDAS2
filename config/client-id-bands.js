'use strict';

/**
 * Client ID Band Allocation
 *
 * Client IDs are scoped PER GATEWAY INSTANCE, not globally.
 * Paper Gateway (4002) and Live Gateway (4001) each have their own
 * 0-32 client ID namespace. Total: 64 slots across both gateways.
 *
 * BAND ALLOCATION:
 *   0        RESERVED - Receives manually-placed TWS orders. Never use.
 *   1-9      MIDAS production (paper adapter 1, live adapter 2)
 *   10-19    Production reconnect fallback
 *   100-109  Integration tests
 *   110-119  Test reconnect fallback
 *   200-209  verify-gateway.js and ad-hoc probes
 *
 * ERROR 326 HANDLING:
 * On reconnect during a Gateway restart, the configured client ID may still
 * be held by a not-yet-released previous session (IBKR error 326).
 *
 * Strategy:
 * 1. Retry the configured ID first with backoff
 * 2. If still blocked, walk the fallback band deterministically (not random)
 * 3. Log every fallback - a persistent fallback is an alert
 *
 * IMPORTANT: MIDAS uses reqAllOpenOrders (NOT reqOpenOrders) because
 * IBKR scopes open-order visibility by client ID. A client only sees orders
 * IT placed. reqOpenOrders on a fallback ID would miss orders placed under
 * the primary ID, causing phantom reconciliation mismatches.
 */

const CLIENT_ID_BANDS = {
  // Reserved - TWS manual orders
  reserved: {
    start: 0,
    end: 0,
    description: 'Reserved for TWS manual orders - never use'
  },

  // Production primary IDs
  production: {
    start: 1,
    end: 9,
    description: 'MIDAS production (paper=1, live=2)',
    defaults: {
      paper: 1,
      live: 2
    }
  },

  // Production fallback band for error 326
  productionFallback: {
    start: 10,
    end: 19,
    description: 'Production reconnect fallback for error 326'
  },

  // Integration test primary IDs
  test: {
    start: 100,
    end: 109,
    description: 'Integration tests',
    defaults: {
      paper: 101,
      live: 102
    }
  },

  // Test fallback band for error 326
  testFallback: {
    start: 110,
    end: 119,
    description: 'Test reconnect fallback for error 326'
  },

  // Ad-hoc verification and probes
  probe: {
    start: 200,
    end: 209,
    description: 'verify-gateway.js and ad-hoc probes; 202 = MIDAS gateway-probe service (H4.5)',
    defaults: {
      paper: 200,
      live: 201,
      service: 202
    }
  }
};

/**
 * Get the fallback band for a given primary band.
 * @param {string} bandName - Name of the primary band
 * @returns {Object|null} Fallback band configuration
 */
function getFallbackBand(bandName) {
  const fallbackMap = {
    production: CLIENT_ID_BANDS.productionFallback,
    test: CLIENT_ID_BANDS.testFallback,
    probe: null // Probes don't have fallback
  };
  return fallbackMap[bandName] || null;
}

/**
 * Get the next client ID in a band, wrapping around if needed.
 * Deterministic: given the same currentId, always returns the same next.
 * @param {number} currentId - Current client ID
 * @param {Object} band - Band configuration with start/end
 * @returns {number} Next client ID in the band
 */
function getNextInBand(currentId, band) {
  const next = currentId + 1;
  if (next > band.end) {
    return band.start;
  }
  return next;
}

/**
 * Check if a client ID is in a specific band.
 * @param {number} clientId - Client ID to check
 * @param {Object} band - Band configuration
 * @returns {boolean}
 */
function isInBand(clientId, band) {
  return clientId >= band.start && clientId <= band.end;
}

/**
 * Get band name for a client ID.
 * @param {number} clientId - Client ID
 * @returns {string|null} Band name or null if not in any band
 */
function getBandForClientId(clientId) {
  for (const [name, band] of Object.entries(CLIENT_ID_BANDS)) {
    if (isInBand(clientId, band)) {
      return name;
    }
  }
  return null;
}

/**
 * Validate client ID is not in reserved band.
 * @param {number} clientId - Client ID to validate
 * @throws {Error} If client ID is reserved
 */
function validateClientId(clientId) {
  if (clientId === 0) {
    throw new Error('Client ID 0 is reserved for TWS manual orders');
  }
  if (clientId < 0 || clientId > 32) {
    throw new Error(`Client ID ${clientId} out of valid range (1-32)`);
  }
}

module.exports = {
  CLIENT_ID_BANDS,
  getFallbackBand,
  getNextInBand,
  isInBand,
  getBandForClientId,
  validateClientId
};
