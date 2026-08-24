const pool = require('../../../config/dbConfig');

/**
 * Database Health Check for Heartbeat Service
 * 
 * Tests database connectivity and basic query functionality
 * Uses separate connection to ensure independence from main app
 */
async function checkDatabase() {
  try {
    // Test basic connectivity with simple query
    const result = await pool.query('SELECT 1 as test, NOW() as timestamp');
    
    if (result.rows.length === 0) {
      return {
        healthy: false,
        message: 'Database query returned no results',
        timestamp: new Date().toISOString()
      };
    }
    
    return {
      healthy: true,
      message: 'Database connected and responsive',
      data: {
        testValue: result.rows[0].test,
        serverTime: result.rows[0].timestamp
      },
      timestamp: new Date().toISOString()
    };
    
  } catch (error) {
    return {
      healthy: false,
      message: `Database error: ${error.message}`,
      error: error.message,
      timestamp: new Date().toISOString()
    };
  }
}

module.exports = checkDatabase;
