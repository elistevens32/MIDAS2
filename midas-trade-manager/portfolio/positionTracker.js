/**
 * Position Tracker
 * Phase 4.2: Portfolio State Management
 * 
 * Tracks position changes including:
 * - Opening new positions
 * - Updating existing positions (quantity, price changes)
 * - Closing positions
 * - Flattening positions (emergency)
 * 
 * Stores all position changes in database for audit trail.
 * Invalidates portfolio state cache when positions change.
 */

const { logger } = require('../../utils/logger');
const pool = require('../../config/dbConfig');
const redis = require('../../config/redisConfig');
const { invalidateCache } = require('./stateManager');

// Phase 3: Integration Point 6 - Realized P&L Stream
// Import Redis Stream constant (fallback to string if TypeScript not available)
let REALIZED_PNL_STREAM = 'realized-pnl-stream';
try {
  const redisKeys = require('../../shared/constants/redisKeys');
  REALIZED_PNL_STREAM = redisKeys.REALIZED_PNL_STREAM || 'realized-pnl-stream';
} catch (error) {
  // TypeScript constants not available, use string constant
  logger.debug('Using string constant for REALIZED_PNL_STREAM (TypeScript constants not available)');
}

/**
 * Open a new position
 * 
 * @param {Object} positionData - Position data:
 *   {
 *     strategyId: number|string,    // Optional strategy ID
 *     symbol: string,               // Trading symbol
 *     direction: 'long' | 'short',  // Trade direction
 *     quantity: number,             // Position quantity
 *     entryPrice: number,            // Entry price
 *     stopPrice: number,             // Stop loss price
 *     targetPrice: number,           // Optional target price
 *     entryOrderId: string,          // Optional entry order ID
 *     stopOrderId: string,           // Optional stop order ID
 *     targetOrderId: string          // Optional target order ID
 *   }
 * @returns {Promise<Object>} Created position object with ID
 */
async function openPosition(positionData) {
  try {
    const {
      strategyId,
      symbol,
      direction,
      quantity,
      entryPrice,
      stopPrice,
      targetPrice,
      entryOrderId,
      stopOrderId,
      targetOrderId
    } = positionData;
    
    // Validate required fields
    if (!symbol || !direction || !quantity || !entryPrice || !stopPrice) {
      throw new Error('Missing required fields: symbol, direction, quantity, entryPrice, stopPrice');
    }
    
    if (direction !== 'long' && direction !== 'short') {
      throw new Error('Direction must be "long" or "short"');
    }
    
    if (quantity === 0) {
      throw new Error('Quantity cannot be zero');
    }
    
    // Insert new position
    const query = `
      INSERT INTO positions (
        strategy_id,
        symbol,
        direction,
        quantity,
        entry_price,
        stop_price,
        target_price,
        entry_order_id,
        stop_order_id,
        target_order_id,
        status,
        opened_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'OPEN', NOW())
      RETURNING *
    `;
    
    const result = await pool.query(query, [
      strategyId || null,
      symbol.toUpperCase(),
      direction.toLowerCase(),
      quantity,
      entryPrice,
      stopPrice,
      targetPrice || null,
      entryOrderId || null,
      stopOrderId || null,
      targetOrderId || null
    ]);
    
    const position = result.rows[0];
    
    // Invalidate portfolio state cache
    await invalidateCache();
    
    logger.info('Position opened', {
      positionId: position.id,
      symbol: position.symbol,
      direction: position.direction,
      quantity: position.quantity,
      entryPrice: position.entry_price
    });
    
    return position;
    
  } catch (error) {
    logger.error('Error opening position', {
      positionData,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Update an existing position
 * Used for quantity changes (pyramiding, partial closes) or price updates
 * 
 * @param {number} positionId - Position ID
 * @param {Object} updates - Fields to update:
 *   {
 *     quantity?: number,        // New quantity
 *     entryPrice?: number,       // Updated entry price (for averaging)
 *     stopPrice?: number,        // Updated stop price
 *     targetPrice?: number,      // Updated target price
 *     entryOrderId?: string,     // Updated entry order ID
 *     stopOrderId?: string,      // Updated stop order ID
 *     targetOrderId?: string     // Updated target order ID
 *   }
 * @returns {Promise<Object>} Updated position object
 */
async function updatePosition(positionId, updates) {
  try {
    if (!positionId) {
      throw new Error('Position ID is required');
    }
    
    // Build update query dynamically
    const updateFields = [];
    const updateValues = [];
    let paramIndex = 1;
    
    if (updates.quantity !== undefined) {
      updateFields.push(`quantity = $${paramIndex++}`);
      updateValues.push(updates.quantity);
    }
    
    if (updates.entryPrice !== undefined) {
      updateFields.push(`entry_price = $${paramIndex++}`);
      updateValues.push(updates.entryPrice);
    }
    
    if (updates.stopPrice !== undefined) {
      updateFields.push(`stop_price = $${paramIndex++}`);
      updateValues.push(updates.stopPrice);
    }
    
    if (updates.targetPrice !== undefined) {
      updateFields.push(`target_price = $${paramIndex++}`);
      updateValues.push(updates.targetPrice);
    }
    
    if (updates.entryOrderId !== undefined) {
      updateFields.push(`entry_order_id = $${paramIndex++}`);
      updateValues.push(updates.entryOrderId);
    }
    
    if (updates.stopOrderId !== undefined) {
      updateFields.push(`stop_order_id = $${paramIndex++}`);
      updateValues.push(updates.stopOrderId);
    }
    
    if (updates.targetOrderId !== undefined) {
      updateFields.push(`target_order_id = $${paramIndex++}`);
      updateValues.push(updates.targetOrderId);
    }
    
    if (updateFields.length === 0) {
      throw new Error('No fields to update');
    }
    
    // Add updated_at timestamp
    updateFields.push(`updated_at = NOW()`);
    
    // Add position ID to values
    updateValues.push(positionId);
    
    const query = `
      UPDATE positions
      SET ${updateFields.join(', ')}
      WHERE id = $${paramIndex}
        AND status = 'OPEN'
      RETURNING *
    `;
    
    const result = await pool.query(query, updateValues);
    
    if (result.rows.length === 0) {
      throw new Error(`Position ${positionId} not found or already closed`);
    }
    
    const position = result.rows[0];
    
    // Invalidate portfolio state cache
    await invalidateCache();
    
    logger.info('Position updated', {
      positionId: position.id,
      symbol: position.symbol,
      updates
    });
    
    return position;
    
  } catch (error) {
    logger.error('Error updating position', {
      positionId,
      updates,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Close a position
 * 
 * @param {number} positionId - Position ID
 * @param {Object} closeData - Close data:
 *   {
 *     exitPrice: number,          // Exit price
 *     realizedPnL: number,        // Realized P&L
 *     exitReason?: string         // Optional exit reason ('STOP' | 'TARGET' | 'MANUAL' | 'TIMEOUT')
 *   }
 * @returns {Promise<Object>} Closed position object
 */
async function closePosition(positionId, closeData) {
  try {
    if (!positionId) {
      throw new Error('Position ID is required');
    }
    
    const { exitPrice, realizedPnL, exitReason } = closeData;
    
    if (exitPrice === undefined || realizedPnL === undefined) {
      throw new Error('exitPrice and realizedPnL are required');
    }
    
    const query = `
      UPDATE positions
      SET 
        status = 'CLOSED',
        closed_at = NOW(),
        realized_pnl = $1,
        updated_at = NOW()
      WHERE id = $2
        AND status = 'OPEN'
      RETURNING *
    `;
    
    const result = await pool.query(query, [realizedPnL, positionId]);
    
    if (result.rows.length === 0) {
      throw new Error(`Position ${positionId} not found or already closed`);
    }
    
    const position = result.rows[0];
    
    // Phase 3: Integration Point 5 & 6 - Write to strategy_live_pnl and emit to stream
    try {
      // Write to strategy_live_pnl table for Dark Forest feedback loop
      if (position.strategy_id) {
        const entryTime = position.opened_at ? new Date(position.opened_at).getTime() : Date.now();
        const exitTime = Date.now();
        const holdingPeriod = Math.floor((exitTime - entryTime) / 1000); // seconds

        await pool.query(
          `INSERT INTO strategy_live_pnl (
            strategy_id,
            symbol,
            direction,
            entry_price,
            exit_price,
            quantity,
            realized_pnl,
            entry_time,
            exit_time,
            holding_period,
            exit_reason
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            position.strategy_id,
            position.symbol,
            position.direction,
            position.entry_price,
            exitPrice,
            position.quantity,
            realizedPnL,
            new Date(entryTime),
            new Date(exitTime),
            holdingPeriod,
            exitReason || 'MANUAL'
          ]
        );

        // Phase 3: Integration Point 6 - Emit to realized-pnl-stream
        await redis.xadd(REALIZED_PNL_STREAM, '*',
          'strategyId', position.strategy_id.toString(),
          'symbol', position.symbol,
          'realizedPnL', realizedPnL.toString(),
          'entryPrice', position.entry_price.toString(),
          'exitPrice', exitPrice.toString(),
          'entryTime', entryTime.toString(),
          'exitTime', exitTime.toString(),
          'holdingPeriod', holdingPeriod.toString(),
          'direction', position.direction,
          'exitReason', exitReason || 'MANUAL',
          'quantity', position.quantity.toString()
        );

        logger.info('Realized P&L written and emitted to stream', {
          positionId: position.id,
          strategyId: position.strategy_id,
          symbol: position.symbol,
          realizedPnL,
          stream: REALIZED_PNL_STREAM
        });
      } else {
        logger.debug('Position has no strategy_id - skipping P&L stream emission', {
          positionId: position.id,
          symbol: position.symbol
        });
      }
    } catch (pnlError) {
      // Log error but don't fail position close
      logger.error('Error writing P&L to database or stream', {
        positionId: position.id,
        error: pnlError.message,
        stack: pnlError.stack
      });
    }
    
    // Invalidate portfolio state cache
    await invalidateCache();
    
    logger.info('Position closed', {
      positionId: position.id,
      symbol: position.symbol,
      exitPrice,
      realizedPnL,
      exitReason: exitReason || 'MANUAL'
    });
    
    return position;
    
  } catch (error) {
    logger.error('Error closing position', {
      positionId,
      closeData,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Flatten a position (emergency close)
 * Similar to closePosition but marks as 'FLATTENED' status
 * 
 * @param {number} positionId - Position ID
 * @param {Object} flattenData - Flatten data:
 *   {
 *     exitPrice: number,          // Exit price
 *     realizedPnL: number,        // Realized P&L
 *     reason?: string             // Optional flatten reason
 *   }
 * @returns {Promise<Object>} Flattened position object
 */
async function flattenPosition(positionId, flattenData) {
  try {
    if (!positionId) {
      throw new Error('Position ID is required');
    }
    
    const { exitPrice, realizedPnL, reason } = flattenData;
    
    if (exitPrice === undefined || realizedPnL === undefined) {
      throw new Error('exitPrice and realizedPnL are required');
    }
    
    const query = `
      UPDATE positions
      SET 
        status = 'FLATTENED',
        closed_at = NOW(),
        realized_pnl = $1,
        updated_at = NOW()
      WHERE id = $2
        AND status = 'OPEN'
      RETURNING *
    `;
    
    const result = await pool.query(query, [realizedPnL, positionId]);
    
    if (result.rows.length === 0) {
      throw new Error(`Position ${positionId} not found or already closed`);
    }
    
    const position = result.rows[0];
    
    // Phase 3: Integration Point 5 & 6 - Write to strategy_live_pnl and emit to stream
    try {
      // Write to strategy_live_pnl table for Dark Forest feedback loop
      if (position.strategy_id) {
        const entryTime = position.opened_at ? new Date(position.opened_at).getTime() : Date.now();
        const exitTime = Date.now();
        const holdingPeriod = Math.floor((exitTime - entryTime) / 1000); // seconds

        await pool.query(
          `INSERT INTO strategy_live_pnl (
            strategy_id,
            symbol,
            direction,
            entry_price,
            exit_price,
            quantity,
            realized_pnl,
            entry_time,
            exit_time,
            holding_period,
            exit_reason
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            position.strategy_id,
            position.symbol,
            position.direction,
            position.entry_price,
            exitPrice,
            position.quantity,
            realizedPnL,
            new Date(entryTime),
            new Date(exitTime),
            holdingPeriod,
            reason || 'EMERGENCY_FLATTEN'
          ]
        );

        // Phase 3: Integration Point 6 - Emit to realized-pnl-stream
        await redis.xadd(REALIZED_PNL_STREAM, '*',
          'strategyId', position.strategy_id.toString(),
          'symbol', position.symbol,
          'realizedPnL', realizedPnL.toString(),
          'entryPrice', position.entry_price.toString(),
          'exitPrice', exitPrice.toString(),
          'entryTime', entryTime.toString(),
          'exitTime', exitTime.toString(),
          'holdingPeriod', holdingPeriod.toString(),
          'direction', position.direction,
          'exitReason', reason || 'EMERGENCY_FLATTEN',
          'quantity', position.quantity.toString()
        );

        logger.info('Realized P&L written and emitted to stream (flattened)', {
          positionId: position.id,
          strategyId: position.strategy_id,
          symbol: position.symbol,
          realizedPnL,
          stream: REALIZED_PNL_STREAM
        });
      }
    } catch (pnlError) {
      // Log error but don't fail position flatten
      logger.error('Error writing P&L to database or stream', {
        positionId: position.id,
        error: pnlError.message,
        stack: pnlError.stack
      });
    }
    
    // Invalidate portfolio state cache
    await invalidateCache();
    
    logger.warn('Position flattened', {
      positionId: position.id,
      symbol: position.symbol,
      exitPrice,
      realizedPnL,
      reason: reason || 'EMERGENCY'
    });
    
    return position;
    
  } catch (error) {
    logger.error('Error flattening position', {
      positionId,
      flattenData,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Get position by ID
 * 
 * @param {number} positionId - Position ID
 * @returns {Promise<Object|null>} Position object or null if not found
 */
async function getPosition(positionId) {
  try {
    const query = `
      SELECT *
      FROM positions
      WHERE id = $1
    `;
    
    const result = await pool.query(query, [positionId]);
    
    return result.rows[0] || null;
  } catch (error) {
    logger.error('Error getting position', {
      positionId,
      error: error.message
    });
    return null;
  }
}

/**
 * Get position by symbol and direction
 * Returns the most recent open position for the symbol/direction
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} direction - Trade direction ('long' | 'short')
 * @returns {Promise<Object|null>} Position object or null if not found
 */
async function getPositionBySymbol(symbol, direction) {
  try {
    const query = `
      SELECT *
      FROM positions
      WHERE symbol = $1
        AND direction = $2
        AND status = 'OPEN'
      ORDER BY opened_at DESC
      LIMIT 1
    `;
    
    const result = await pool.query(query, [symbol.toUpperCase(), direction.toLowerCase()]);
    
    return result.rows[0] || null;
  } catch (error) {
    logger.error('Error getting position by symbol', {
      symbol,
      direction,
      error: error.message
    });
    return null;
  }
}

/**
 * Get all positions for a strategy
 * 
 * @param {number|string} strategyId - Strategy ID
 * @param {string} [status] - Optional status filter ('OPEN' | 'CLOSED' | 'FLATTENED')
 * @returns {Promise<Array>} Array of position objects
 */
async function getPositionsByStrategy(strategyId, status = null) {
  try {
    let query;
    const params = [];
    
    // Handle null strategy_id (use IS NULL instead of = NULL)
    if (strategyId === null || strategyId === undefined) {
      query = `
        SELECT *
        FROM positions
        WHERE strategy_id IS NULL
      `;
    } else {
      query = `
        SELECT *
        FROM positions
        WHERE strategy_id = $1
      `;
      params.push(strategyId);
    }
    
    if (status) {
      query += ` AND status = $${params.length + 1}`;
      params.push(status);
    }
    
    query += ` ORDER BY opened_at DESC`;
    
    const result = await pool.query(query, params);
    
    return result.rows || [];
  } catch (error) {
    logger.error('Error getting positions by strategy', {
      strategyId,
      status,
      error: error.message
    });
    return [];
  }
}

/**
 * Update position quantity (for pyramiding or partial closes)
 * Handles quantity changes intelligently:
 * - If new quantity > current: pyramiding (updates entry price to average)
 * - If new quantity < current: partial close
 * - If new quantity = 0: close position
 * - If new quantity < 0: reverse position (close and open opposite)
 * 
 * @param {number} positionId - Position ID
 * @param {number} newQuantity - New quantity
 * @param {number} [newPrice] - New price (for averaging or exit)
 * @returns {Promise<Object>} Updated position object
 */
async function updatePositionQuantity(positionId, newQuantity, newPrice = null) {
  try {
    const position = await getPosition(positionId);
    
    if (!position) {
      throw new Error(`Position ${positionId} not found`);
    }
    
    if (position.status !== 'OPEN') {
      throw new Error(`Position ${positionId} is not open (status: ${position.status})`);
    }
    
    const currentQuantity = position.quantity;
    const currentEntryPrice = parseFloat(position.entry_price);
    
    // Handle different quantity change scenarios
    if (newQuantity === 0) {
      // Close position
      if (!newPrice) {
        throw new Error('Exit price required to close position');
      }
      
      // Calculate realized P&L
      const realizedPnL = position.direction === 'long'
        ? (newPrice - currentEntryPrice) * currentQuantity
        : (currentEntryPrice - newPrice) * currentQuantity;
      
      return await closePosition(positionId, {
        exitPrice: newPrice,
        realizedPnL,
        exitReason: 'MANUAL'
      });
    }
    
    if (newQuantity < 0) {
      // Reverse position (close current and open opposite)
      if (!newPrice) {
        throw new Error('Exit price required to reverse position');
      }
      
      // Close current position
      const realizedPnL = position.direction === 'long'
        ? (newPrice - currentEntryPrice) * currentQuantity
        : (currentEntryPrice - newPrice) * currentQuantity;
      
      await closePosition(positionId, {
        exitPrice: newPrice,
        realizedPnL,
        exitReason: 'REVERSED'
      });
      
      // Open new position in opposite direction
      return await openPosition({
        strategyId: position.strategy_id,
        symbol: position.symbol,
        direction: position.direction === 'long' ? 'short' : 'long',
        quantity: Math.abs(newQuantity),
        entryPrice: newPrice,
        stopPrice: position.stop_price, // Keep same stop distance
        targetPrice: position.target_price
      });
    }
    
    if (newQuantity > currentQuantity) {
      // Pyramiding: average entry price
      if (!newPrice) {
        throw new Error('Entry price required for pyramiding');
      }
      
      const totalCost = (currentEntryPrice * currentQuantity) + (newPrice * (newQuantity - currentQuantity));
      const averageEntryPrice = totalCost / newQuantity;
      
      return await updatePosition(positionId, {
        quantity: newQuantity,
        entryPrice: averageEntryPrice
      });
    }
    
    if (newQuantity < currentQuantity) {
      // Partial close: calculate realized P&L for closed portion
      if (!newPrice) {
        throw new Error('Exit price required for partial close');
      }
      
      const closedQuantity = currentQuantity - newQuantity;
      const realizedPnL = position.direction === 'long'
        ? (newPrice - currentEntryPrice) * closedQuantity
        : (currentEntryPrice - newPrice) * closedQuantity;
      
      // Update quantity (entry price stays the same for remaining position)
      return await updatePosition(positionId, {
        quantity: newQuantity
      });
    }
    
    // Quantity unchanged - no update needed
    return position;
    
  } catch (error) {
    logger.error('Error updating position quantity', {
      positionId,
      newQuantity,
      newPrice,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

module.exports = {
  openPosition,
  updatePosition,
  closePosition,
  flattenPosition,
  getPosition,
  getPositionBySymbol,
  getPositionsByStrategy,
  updatePositionQuantity
};

