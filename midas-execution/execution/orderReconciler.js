/**
 * Order Reconciler
 * Phase 5.1: Order Reconciliation
 * 
 * Reconciles local order state (database) with IBKR account state (Orders.Instance).
 * Identifies discrepancies and updates local state to match IBKR.
 * 
 * ⚠️ MANDATORY: Order Reconciliation runs every 5 minutes to verify order state matches IBKR account.
 * This prevents drift between local database and actual IBKR account state.
 * 
 * Reconciliation Process:
 * 1. Fetch all orders from local database (ibkr_orders table)
 * 2. Fetch all orders from IBKR (Orders.Instance.orders)
 * 3. Compare order states:
 *    - Orders in DB but not in IBKR (may be cancelled/filled externally)
 *    - Orders in IBKR but not in DB (may be placed externally)
 *    - Status mismatches (DB says PENDING, IBKR says FILLED)
 *    - Quantity mismatches (partial fills not reflected in DB)
 *    - Price mismatches (fill price differences)
 * 4. Update local state to match IBKR (source of truth)
 * 5. Log all reconciliation events
 */

const { Orders } = require('@stoqey/ibkr');
const { logger } = require('../../utils/logger');
const pool = require('../../config/dbConfig');
const redis = require('../../config/redisConfig');
const path = require('path');
const fs = require('fs');

// Load execution service configuration
let executionConfig = null;
function loadConfig() {
  if (executionConfig) {
    return executionConfig;
  }

  const configPath = path.join(__dirname, '../config/config.json');
  
  if (!fs.existsSync(configPath)) {
    throw new Error(`Execution Service configuration file not found: ${configPath}`);
  }

  const configData = fs.readFileSync(configPath, 'utf8');
  executionConfig = JSON.parse(configData);
  return executionConfig;
}

// Redis cache configuration
const RECONCILIATION_CACHE_TTL_SECONDS = 60; // 1 minute cache for reconciliation results
const RECONCILIATION_CACHE_KEY = 'execution:reconciliation:last_run';
const DISCREPANCY_LOG_KEY_PREFIX = 'execution:reconciliation:discrepancy:';

/**
 * Get all orders from local database
 * @param {Object} options - Query options: { status, limit, offset }
 * @returns {Promise<Array>} Array of order objects from database
 */
async function getLocalOrders(options = {}) {
  try {
    const { status, limit, offset } = options;
    let query = 'SELECT * FROM ibkr_orders';
    const values = [];
    let paramIndex = 1;
    
    // Filter by status if provided
    if (status) {
      query += ` WHERE status = $${paramIndex}`;
      values.push(status);
      paramIndex++;
    }
    
    // Order by created_at descending (most recent first)
    query += ' ORDER BY created_at DESC';
    
    // Apply limit if provided
    if (limit) {
      query += ` LIMIT $${paramIndex}`;
      values.push(limit);
      paramIndex++;
      
      if (offset) {
        query += ` OFFSET $${paramIndex}`;
        values.push(offset);
      }
    }
    
    const result = await pool.query(query, values);
    return result.rows;
  } catch (error) {
    logger.error('Error getting local orders from database:', {
      error: error.message,
      stack: error.stack,
      source: 'execution-service-order-reconciler'
    });
    return [];
  }
}

/**
 * Get all orders from IBKR
 * @returns {Array} Array of order objects from IBKR
 */
function getIbkrOrders() {
  try {
    const ordersManager = Orders.Instance;
    if (!ordersManager) {
      logger.warn('Orders.Instance not available - IBKR may not be connected', {
        source: 'execution-service-order-reconciler'
      });
      return [];
    }
    
    const orders = ordersManager.orders || [];
    return orders;
  } catch (error) {
    logger.error('Error getting IBKR orders:', {
      error: error.message,
      stack: error.stack,
      source: 'execution-service-order-reconciler'
    });
    return [];
  }
}

/**
 * Normalize order ID for comparison
 * IBKR order IDs may be numbers or strings
 * @param {string|number} orderId - Order ID
 * @returns {string} Normalized order ID
 */
function normalizeOrderId(orderId) {
  if (orderId === null || orderId === undefined) {
    return null;
  }
  return orderId.toString();
}

/**
 * Map IBKR order status to database status
 * @param {string} ibkrStatus - IBKR order status
 * @returns {string} Database status
 */
function mapIbkrStatusToDbStatus(ibkrStatus) {
  const statusMap = {
    'Filled': 'FILLED',
    'PartiallyFilled': 'PARTIALLY_FILLED',
    'Cancelled': 'CANCELLED',
    'Submitted': 'PENDING',
    'PreSubmitted': 'PENDING',
    'PendingSubmit': 'PENDING',
    'PendingCancel': 'PENDING',
    'Inactive': 'CANCELLED',
    'ApiCancelled': 'CANCELLED',
    'ApiPending': 'PENDING'
  };
  
  return statusMap[ibkrStatus] || 'PENDING';
}

/**
 * Compare order states and identify discrepancies
 * @param {Object} localOrder - Order from database
 * @param {Object} ibkrOrder - Order from IBKR
 * @returns {Object|null} Discrepancy object or null if no discrepancy
 */
function compareOrderStates(localOrder, ibkrOrder) {
  // Handle null/undefined orders
  if (!localOrder || !ibkrOrder) {
    return null; // Can't compare if orders are missing
  }
  
  const discrepancies = [];
  
  // Compare status
  const ibkrStatus = mapIbkrStatusToDbStatus(ibkrOrder.status || 'PENDING');
  if ((localOrder.status || 'PENDING') !== ibkrStatus) {
    discrepancies.push({
      field: 'status',
      local: localOrder.status,
      ibkr: ibkrStatus,
      type: 'STATUS_MISMATCH'
    });
  }
  
  // Compare filled quantity
  const localFilledQty = parseInt(localOrder.filled_quantity || 0, 10);
  // IBKR uses filledQuantity if available, otherwise 0 (not quantity)
  const ibkrFilledQty = parseInt(ibkrOrder.filledQuantity !== undefined ? ibkrOrder.filledQuantity : 0, 10);
  
  if (localFilledQty !== ibkrFilledQty) {
    discrepancies.push({
      field: 'filled_quantity',
      local: localFilledQty,
      ibkr: ibkrFilledQty,
      type: 'QUANTITY_MISMATCH'
    });
  }
  
  // Compare filled price (if filled)
  if (ibkrFilledQty > 0) {
    const localFilledPrice = parseFloat(localOrder.filled_price || 0);
    const ibkrFilledPrice = parseFloat(ibkrOrder.filledPrice || ibkrOrder.avgFillPrice || 0);
    
    // Allow small price differences (rounding, slippage)
    const priceDiff = Math.abs(localFilledPrice - ibkrFilledPrice);
    if (priceDiff > 0.01 && ibkrFilledPrice > 0) {
      discrepancies.push({
        field: 'filled_price',
        local: localFilledPrice,
        ibkr: ibkrFilledPrice,
        type: 'PRICE_MISMATCH',
        difference: priceDiff
      });
    }
  }
  
  // Compare total quantity (may have been modified externally)
  const localQty = parseInt(localOrder.quantity || 0, 10);
  const ibkrQty = parseInt(ibkrOrder.totalQuantity || ibkrOrder.quantity || 0, 10);
  
  if (localQty !== ibkrQty) {
    discrepancies.push({
      field: 'quantity',
      local: localQty,
      ibkr: ibkrQty,
      type: 'QUANTITY_MISMATCH'
    });
  }
  
  if (discrepancies.length === 0) {
    return null;
  }
  
  return {
    orderId: normalizeOrderId(localOrder.order_id),
    symbol: localOrder.symbol,
    discrepancies,
    localOrder,
    ibkrOrder
  };
}

/**
 * Update local order to match IBKR state
 * @param {string|number} orderId - Order ID
 * @param {Object} ibkrOrder - Order from IBKR
 * @returns {Promise<boolean>} True if updated successfully
 */
async function updateLocalOrderToMatchIbkr(orderId, ibkrOrder) {
  try {
    const ibkrStatus = mapIbkrStatusToDbStatus(ibkrOrder.status);
    const ibkrFilledQty = parseInt(ibkrOrder.filledQuantity || ibkrOrder.quantity || 0, 10);
    const ibkrFilledPrice = parseFloat(ibkrOrder.filledPrice || ibkrOrder.avgFillPrice || 0);
    const ibkrQty = parseInt(ibkrOrder.totalQuantity || ibkrOrder.quantity || 0, 10);
    
    const updates = [
      'status = $2',
      'updated_at = CURRENT_TIMESTAMP'
    ];
    const values = [orderId.toString(), ibkrStatus];
    let paramIndex = 3;
    
    // Update filled quantity if available
    if (ibkrFilledQty > 0) {
      updates.push(`filled_quantity = $${paramIndex}`);
      values.push(ibkrFilledQty);
      paramIndex++;
    }
    
    // Update filled price if available
    if (ibkrFilledPrice > 0) {
      updates.push(`filled_price = $${paramIndex}`);
      values.push(ibkrFilledPrice);
      paramIndex++;
    }
    
    // Update quantity if different
    if (ibkrQty > 0) {
      updates.push(`quantity = $${paramIndex}`);
      values.push(ibkrQty);
      paramIndex++;
    }
    
    const query = `
      UPDATE ibkr_orders 
      SET ${updates.join(', ')}
      WHERE order_id = $1
    `;
    
    await pool.query(query, values);
    
    logger.info('Local order updated to match IBKR state', {
      orderId,
      status: ibkrStatus,
      filledQuantity: ibkrFilledQty,
      filledPrice: ibkrFilledPrice,
      source: 'execution-service-order-reconciler'
    });
    
    return true;
  } catch (error) {
    logger.error(`Error updating local order ${orderId} to match IBKR:`, {
      orderId,
      error: error.message,
      stack: error.stack,
      source: 'execution-service-order-reconciler'
    });
    return false;
  }
}

/**
 * Log discrepancy to database and Redis
 * @param {Object} discrepancy - Discrepancy object
 * @returns {Promise<boolean>} True if logged successfully
 */
async function logDiscrepancy(discrepancy) {
  try {
    const { orderId, symbol, discrepancies } = discrepancy;
    
    // Log to Redis with TTL (for monitoring/alerts)
    const discrepancyKey = `${DISCREPANCY_LOG_KEY_PREFIX}${orderId}`;
    const discrepancyData = {
      orderId,
      symbol,
      discrepancies,
      timestamp: Date.now(),
      reconciled: false
    };
    
    await redis.setex(discrepancyKey, 3600, JSON.stringify(discrepancyData)); // 1 hour TTL
    
    // Log to database (if execution_errors table exists, otherwise just log)
    // For now, we'll log via logger and Redis
    logger.warn('Order reconciliation discrepancy detected', {
      orderId,
      symbol,
      discrepancies,
      source: 'execution-service-order-reconciler'
    });
    
    return true;
  } catch (error) {
    logger.error('Error logging discrepancy:', {
      discrepancy,
      error: error.message,
      source: 'execution-service-order-reconciler'
    });
    return false;
  }
}

/**
 * Create missing order in database from IBKR order
 * @param {Object} ibkrOrder - Order from IBKR
 * @returns {Promise<boolean>} True if created successfully
 */
async function createMissingOrderFromIbkr(ibkrOrder) {
  try {
    const orderId = normalizeOrderId(ibkrOrder.orderId);
    const status = mapIbkrStatusToDbStatus(ibkrOrder.status);
    const filledQty = parseInt(ibkrOrder.filledQuantity || 0, 10);
    const filledPrice = parseFloat(ibkrOrder.filledPrice || ibkrOrder.avgFillPrice || 0);
    const quantity = parseInt(ibkrOrder.totalQuantity || ibkrOrder.quantity || 0, 10);
    
    // Extract symbol from contract
    const symbol = ibkrOrder.contract?.symbol || ibkrOrder.symbol || 'UNKNOWN';
    
    // Extract direction from action
    const action = ibkrOrder.action || ibkrOrder.side || '';
    const direction = action.toUpperCase().includes('BUY') ? 'long' : 'short';
    
    // Extract order type
    const orderType = ibkrOrder.orderType || ibkrOrder.type || 'UNKNOWN';
    
    const query = `
      INSERT INTO ibkr_orders (
        order_id, symbol, direction, quantity, 
        order_type, status, filled_quantity, filled_price,
        created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT (order_id) DO UPDATE SET
        status = EXCLUDED.status,
        filled_quantity = EXCLUDED.filled_quantity,
        filled_price = EXCLUDED.filled_price,
        updated_at = CURRENT_TIMESTAMP
    `;
    
    await pool.query(query, [
      orderId,
      symbol,
      direction,
      quantity,
      orderType,
      status,
      filledQty > 0 ? filledQty : null,
      filledPrice > 0 ? filledPrice : null
    ]);
    
    logger.info('Created missing order from IBKR', {
      orderId,
      symbol,
      status,
      source: 'execution-service-order-reconciler'
    });
    
    return true;
  } catch (error) {
    logger.error('Error creating missing order from IBKR:', {
      ibkrOrder,
      error: error.message,
      stack: error.stack,
      source: 'execution-service-order-reconciler'
    });
    return false;
  }
}

/**
 * Get all open orders (PENDING, PARTIALLY_FILLED)
 * Used for reconciling all active orders regardless of batch size
 * 
 * @returns {Promise<Array>} Array of open order objects
 */
async function getOpenOrders() {
  try {
    const query = `
      SELECT * FROM ibkr_orders 
      WHERE status IN ('PENDING', 'PARTIALLY_FILLED')
      ORDER BY created_at DESC
    `;
    
    const result = await pool.query(query);
    return result.rows;
  } catch (error) {
    logger.error('Error getting open orders from database:', {
      error: error.message,
      stack: error.stack,
      source: 'execution-service-order-reconciler'
    });
    return [];
  }
}

/**
 * Reconcile orders
 * Main reconciliation function that compares local and IBKR order states
 * 
 * @param {Object} options - Reconciliation options: { 
 *   batchSize, 
 *   maxDiscrepancyAgeSeconds,
 *   reconcileAllOpenOrders (default: true) - If true, reconciles ALL open orders regardless of batch size
 * }
 * @returns {Promise<Object>} Reconciliation result: { reconciled, discrepancies, stats }
 */
async function reconcileOrders(options = {}) {
  const startTime = Date.now();
  const config = loadConfig();
  const reconciliationConfig = config.reconciliation || {};
  
  // Check if reconciliation is enabled
  if (reconciliationConfig.enabled === false) {
    logger.debug('Order reconciliation is disabled in configuration', {
      source: 'execution-service-order-reconciler'
    });
    return {
      reconciled: false,
      reason: 'DISABLED',
      stats: {}
    };
  }
  
  // Get configuration options
  const batchSize = options.batchSize || reconciliationConfig.batchSize || 50;
  const maxDiscrepancyAgeSeconds = options.maxDiscrepancyAgeSeconds || 
    reconciliationConfig.maxDiscrepancyAgeSeconds || 3600;
  const reconcileAllOpenOrders = options.reconcileAllOpenOrders !== false; // Default: true
  
  try {
    logger.info('Starting order reconciliation', {
      batchSize,
      maxDiscrepancyAgeSeconds,
      reconcileAllOpenOrders,
      source: 'execution-service-order-reconciler'
    });
    
    // Get local orders
    // Phase 5.2: If reconcileAllOpenOrders is true, get ALL open orders first
    let localOrders = [];
    if (reconcileAllOpenOrders) {
      // Get all open orders (PENDING, PARTIALLY_FILLED) - these are the most critical
      const openOrders = await getOpenOrders();
      logger.info(`Found ${openOrders.length} open orders to reconcile`, {
        source: 'execution-service-order-reconciler'
      });
      
      // Also get recent orders up to batch size (for filled/cancelled orders that might need updates)
      const recentOrders = await getLocalOrders({
        limit: batchSize
      });
      
      // Combine and deduplicate
      const orderMap = new Map();
      openOrders.forEach(order => {
        orderMap.set(order.order_id, order);
      });
      recentOrders.forEach(order => {
        if (!orderMap.has(order.order_id)) {
          orderMap.set(order.order_id, order);
        }
      });
      
      localOrders = Array.from(orderMap.values());
      logger.info(`Total orders to reconcile: ${localOrders.length} (${openOrders.length} open + ${recentOrders.length} recent)`, {
        source: 'execution-service-order-reconciler'
      });
    } else {
      // Legacy behavior: only recent orders up to batch size
      localOrders = await getLocalOrders({
        limit: batchSize
      });
    }
    
    // Get IBKR orders
    const ibkrOrders = getIbkrOrders();
    
    // Create maps for quick lookup
    const localOrderMap = new Map();
    localOrders.forEach(order => {
      const orderId = normalizeOrderId(order.order_id);
      if (orderId) {
        localOrderMap.set(orderId, order);
      }
    });
    
    const ibkrOrderMap = new Map();
    ibkrOrders.forEach(order => {
      const orderId = normalizeOrderId(order.orderId);
      if (orderId) {
        ibkrOrderMap.set(orderId, order);
      }
    });
    
    // Statistics
    const stats = {
      localOrdersCount: localOrders.length,
      ibkrOrdersCount: ibkrOrders.length,
      matchedOrders: 0,
      discrepanciesFound: 0,
      discrepanciesFixed: 0,
      missingOrdersCreated: 0,
      ordersUpdated: 0,
      errors: 0
    };
    
    const discrepancies = [];
    
    // Compare orders that exist in both local and IBKR
    for (const [orderId, localOrder] of localOrderMap.entries()) {
      const ibkrOrder = ibkrOrderMap.get(orderId);
      
      if (ibkrOrder) {
        // Order exists in both - compare states
        stats.matchedOrders++;
        
        const discrepancy = compareOrderStates(localOrder, ibkrOrder);
        if (discrepancy) {
          stats.discrepanciesFound++;
          discrepancies.push(discrepancy);
          
          // Check if discrepancy is recent enough to fix
          const orderAge = Date.now() - new Date(localOrder.created_at).getTime();
          const orderAgeSeconds = orderAge / 1000;
          
          if (orderAgeSeconds <= maxDiscrepancyAgeSeconds) {
            // Update local order to match IBKR (source of truth)
            const updated = await updateLocalOrderToMatchIbkr(orderId, ibkrOrder);
            if (updated) {
              stats.discrepanciesFixed++;
              stats.ordersUpdated++;
            } else {
              stats.errors++;
            }
          } else {
            logger.debug('Skipping old discrepancy (exceeds max age)', {
              orderId,
              orderAgeSeconds,
              maxDiscrepancyAgeSeconds,
              source: 'execution-service-order-reconciler'
            });
          }
          
          // Log discrepancy
          await logDiscrepancy(discrepancy);
        }
      } else {
        // Order exists in local DB but not in IBKR
        // This could mean:
        // 1. Order was cancelled/filled externally
        // 2. Order was never placed (error in our system)
        // 3. Order is too old and IBKR removed it
        
        const orderAge = Date.now() - new Date(localOrder.created_at).getTime();
        const orderAgeSeconds = orderAge / 1000;
        
        // Only flag as discrepancy if order is recent and not already marked as filled/cancelled
        if (orderAgeSeconds <= maxDiscrepancyAgeSeconds && 
            !['FILLED', 'CANCELLED', 'REJECTED'].includes(localOrder.status)) {
          stats.discrepanciesFound++;
          
          const discrepancy = {
            orderId,
            symbol: localOrder.symbol,
            discrepancies: [{
              field: 'existence',
              local: 'EXISTS',
              ibkr: 'NOT_FOUND',
              type: 'MISSING_IN_IBKR'
            }],
            localOrder,
            ibkrOrder: null
          };
          
          discrepancies.push(discrepancy);
          await logDiscrepancy(discrepancy);
          
          // Update status to CANCELLED if order is old enough
          if (orderAgeSeconds > 300) { // 5 minutes
            await updateLocalOrderToMatchIbkr(orderId, {
              status: 'Cancelled',
              filledQuantity: 0,
              filledPrice: 0,
              quantity: localOrder.quantity
            });
            stats.ordersUpdated++;
          }
        }
      }
    }
    
    // Find orders in IBKR but not in local DB
    for (const [orderId, ibkrOrder] of ibkrOrderMap.entries()) {
      if (!localOrderMap.has(orderId)) {
        // Order exists in IBKR but not in local DB
        // This could mean:
        // 1. Order was placed externally (manual trade)
        // 2. Order was placed before our system started tracking
        // 3. Database insert failed
        
        stats.discrepanciesFound++;
        stats.missingOrdersCreated++;
        
        // Create missing order in database
        const created = await createMissingOrderFromIbkr(ibkrOrder);
        if (!created) {
          stats.errors++;
        }
        
        const discrepancy = {
          orderId,
          symbol: ibkrOrder.contract?.symbol || ibkrOrder.symbol || 'UNKNOWN',
          discrepancies: [{
            field: 'existence',
            local: 'NOT_FOUND',
            ibkr: 'EXISTS',
            type: 'MISSING_IN_DB'
          }],
          localOrder: null,
          ibkrOrder
        };
        
        discrepancies.push(discrepancy);
        await logDiscrepancy(discrepancy);
      }
    }
    
    const duration = Date.now() - startTime;
    
    // Cache reconciliation result
    const reconciliationResult = {
      reconciled: true,
      timestamp: Date.now(),
      duration,
      stats,
      discrepanciesCount: discrepancies.length
    };
    
    await redis.setex(RECONCILIATION_CACHE_KEY, RECONCILIATION_CACHE_TTL_SECONDS, 
      JSON.stringify(reconciliationResult));
    
    logger.info('Order reconciliation completed', {
      duration,
      ...stats,
      discrepanciesCount: discrepancies.length,
      source: 'execution-service-order-reconciler'
    });
    
    return {
      reconciled: true,
      stats,
      discrepancies,
      duration
    };
    
  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error('Error during order reconciliation:', {
      error: error.message,
      stack: error.stack,
      duration,
      source: 'execution-service-order-reconciler'
    });
    
    return {
      reconciled: false,
      error: error.message,
      duration
    };
  }
}

/**
 * Get last reconciliation result
 * @returns {Promise<Object|null>} Last reconciliation result or null
 */
async function getLastReconciliationResult() {
  try {
    const cached = await redis.get(RECONCILIATION_CACHE_KEY);
    if (cached) {
      return JSON.parse(cached);
    }
    return null;
  } catch (error) {
    logger.error('Error getting last reconciliation result:', {
      error: error.message,
      source: 'execution-service-order-reconciler'
    });
    return null;
  }
}

/**
 * Get active discrepancies
 * @returns {Promise<Array>} Array of active discrepancy objects
 */
async function getActiveDiscrepancies() {
  try {
    const keys = await redis.keys(`${DISCREPANCY_LOG_KEY_PREFIX}*`);
    const discrepancies = [];
    
    for (const key of keys) {
      const data = await redis.get(key);
      if (data) {
        const discrepancy = JSON.parse(data);
        if (!discrepancy.reconciled) {
          discrepancies.push(discrepancy);
        }
      }
    }
    
    return discrepancies;
  } catch (error) {
    logger.error('Error getting active discrepancies:', {
      error: error.message,
      source: 'execution-service-order-reconciler'
    });
    return [];
  }
}

/**
 * Reconcile all open orders
 * Convenience function that reconciles only open orders (PENDING, PARTIALLY_FILLED)
 * This is the primary use case for Phase 5.2
 * 
 * @param {Object} options - Reconciliation options
 * @returns {Promise<Object>} Reconciliation result
 */
async function reconcileOpenOrders(options = {}) {
  const openOrders = await getOpenOrders();
  
  logger.info(`Reconciling ${openOrders.length} open orders`, {
    source: 'execution-service-order-reconciler'
  });
  
  // Reconcile with focus on open orders
  return await reconcileOrders({
    ...options,
    reconcileAllOpenOrders: true,
    batchSize: Math.max(options.batchSize || 50, openOrders.length) // Ensure we process all open orders
  });
}

module.exports = {
  reconcileOrders,
  reconcileOpenOrders,
  getOpenOrders,
  getLastReconciliationResult,
  getActiveDiscrepancies,
  getLocalOrders,
  getIbkrOrders,
  compareOrderStates,
  updateLocalOrderToMatchIbkr,
  logDiscrepancy
};

