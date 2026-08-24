/**
 * Symbol Helper for Forecast Engine
 * 
 * Handles active contract resolution for futures.
 * Never hardcode contract symbols - contracts roll.
 */

const pool = require('../../config/dbConfig');
const { getDefaultInstruments } = require('../config/configLoader');

/**
 * Get active front-month contract symbol for a root symbol
 * @param {string} root - Root symbol (e.g., 'ES', 'NQ', 'CL')
 * @returns {Promise<string>} Active contract symbol (e.g., 'ESM5', 'ESZ5')
 */
async function getActiveSymbol(root) {
  try {
    // Check if futures_contracts table exists
    const tableCheck = await pool.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public' 
        AND table_name = 'futures_contracts'
      );
    `);
    
    if (tableCheck.rows[0].exists) {
      // Table exists - query for active contract
      const result = await pool.query(
        `SELECT symbol FROM futures_contracts 
         WHERE root = $1 AND is_active = true 
         ORDER BY expiry ASC 
         LIMIT 1`,
        [root]
      );
      
      if (result.rows.length > 0) {
        return result.rows[0].symbol;
      }
    }
    
    // Fallback: return root if no active contract found or table doesn't exist
    console.warn(`No active contract found for ${root}, using root symbol`);
    return root;
  } catch (error) {
    console.error(`Error getting active symbol for ${root}:`, error.message);
    return root; // Fallback to root
  }
}

/**
 * Get all active root symbols from forecast_instruments table
 * @returns {Promise<Array>} Array of root symbols with structure: { root, symbol }
 */
async function getActiveInstruments() {
  try {
    // Check if forecast_instruments table exists
    const tableCheck = await pool.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public' 
        AND table_name = 'forecast_instruments'
      );
    `);
    
    if (tableCheck.rows[0].exists) {
      // Table exists - query for active instruments
      const result = await pool.query(
        `SELECT DISTINCT root, symbol 
         FROM forecast_instruments 
         WHERE enabled = true 
         ORDER BY priority DESC, root ASC`
      );
      
      if (result.rows.length > 0) {
        return result.rows;
      }
    }
    
    // Fallback to default list if table doesn't exist or no instruments found
    console.warn('No active instruments found in forecast_instruments table, using default list from config');
    
    // Load default instruments from config file
    try {
      const defaultRoots = getDefaultInstruments();
      return defaultRoots.map(root => ({ root, symbol: root }));
    } catch (configError) {
      // If config loading fails, use hardcoded fallback
      console.warn('Config loading failed, using hardcoded default instruments:', configError.message);
      return [
        { root: 'ES', symbol: 'ES' },
        { root: 'NQ', symbol: 'NQ' },
        { root: 'RTY', symbol: 'RTY' },
        { root: 'CL', symbol: 'CL' },
        { root: 'GC', symbol: 'GC' }
      ];
    }
  } catch (error) {
    console.error('Error getting active instruments:', error.message);
    // Fallback to default list from config
    try {
      const defaultRoots = getDefaultInstruments();
      return defaultRoots.map(root => ({ root, symbol: root }));
    } catch (configError) {
      // If config loading fails, use hardcoded fallback
      return [
        { root: 'ES', symbol: 'ES' },
        { root: 'NQ', symbol: 'NQ' },
        { root: 'RTY', symbol: 'RTY' },
        { root: 'CL', symbol: 'CL' },
        { root: 'GC', symbol: 'GC' }
      ];
    }
  }
}

module.exports = {
  getActiveSymbol,
  getActiveInstruments
};

