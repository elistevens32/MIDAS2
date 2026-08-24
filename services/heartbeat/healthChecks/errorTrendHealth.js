/**
 * Error Trend Health Check
 * PHASE 4: Error Logging System Enhancement
 * 
 * Monitors error rates and patterns for proactive issue detection
 */

const pool = require('../../../config/dbConfig');

/**
 * Check error trends and patterns
 */
async function checkErrorTrends() {
  try {
    const now = new Date();
    const oneHourAgo = new Date(now.getTime() - 3600000);
    const oneDayAgo = new Date(now.getTime() - 86400000);
    
    // Get error statistics
    const hourlyErrors = await pool.query(`
      SELECT COUNT(*) as count FROM job_executions 
      WHERE error_message IS NOT NULL 
      AND started_at >= $1
    `, [oneHourAgo]);
    
    const dailyErrors = await pool.query(`
      SELECT COUNT(*) as count FROM job_executions 
      WHERE error_message IS NOT NULL 
      AND started_at >= $1
    `, [oneDayAgo]);
    
    const totalJobs = await pool.query(`
      SELECT COUNT(*) as count FROM job_executions 
      WHERE started_at >= $1
    `, [oneHourAgo]);
    
    const hourlyErrorRate = totalJobs.rows[0].count > 0 
      ? hourlyErrors.rows[0].count / totalJobs.rows[0].count 
      : 0;
    
    const dailyErrorRate = await pool.query(`
      SELECT COUNT(*) as total FROM job_executions WHERE started_at >= $1
    `, [oneDayAgo]).then(result => 
      result.rows[0].total > 0 ? dailyErrors.rows[0].count / result.rows[0].total : 0
    );
    
    // Check for critical error rates
    const criticalThreshold = 0.1; // 10%
    const warningThreshold = 0.05; // 5%
    
    if (hourlyErrorRate >= criticalThreshold) {
      return {
        healthy: false,
        message: `Critical error rate: ${(hourlyErrorRate * 100).toFixed(1)}%`,
        data: {
          hourlyErrorRate,
          dailyErrorRate,
          hourlyErrors: hourlyErrors.rows[0].count,
          dailyErrors: dailyErrors.rows[0].count,
          threshold: criticalThreshold
        },
        timestamp: new Date().toISOString()
      };
    }
    
    if (hourlyErrorRate >= warningThreshold) {
      return {
        healthy: false,
        message: `High error rate: ${(hourlyErrorRate * 100).toFixed(1)}%`,
        data: {
          hourlyErrorRate,
          dailyErrorRate,
          hourlyErrors: hourlyErrors.rows[0].count,
          dailyErrors: dailyErrors.rows[0].count,
          threshold: warningThreshold
        },
        timestamp: new Date().toISOString()
      };
    }
    
    return {
      healthy: true,
      message: `Error rates normal: ${(hourlyErrorRate * 100).toFixed(1)}% hourly`,
      data: {
        hourlyErrorRate,
        dailyErrorRate,
        hourlyErrors: hourlyErrors.rows[0].count,
        dailyErrors: dailyErrors.rows[0].count
      },
      timestamp: new Date().toISOString()
    };
    
  } catch (error) {
    return {
      healthy: false,
      message: `Error trend check failed: ${error.message}`,
      error: error.message,
      timestamp: new Date().toISOString()
    };
  }
}

module.exports = checkErrorTrends;
