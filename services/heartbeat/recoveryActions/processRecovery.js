const { exec } = require('child_process');
const util = require('util');
const execPromise = util.promisify(exec);

/**
 * Process Recovery Actions for Heartbeat Service
 * 
 * Provides recovery actions for restarting PM2 processes
 */

/**
 * Restarts a specific PM2 process by name.
 * @param {string} processName - The name of the PM2 process to restart.
 * @returns {object} - Result of the restart operation.
 */
async function restartProcess(processName) {
  try {
    console.log(`🔧 Attempting to restart PM2 process: ${processName}`);
    const { stdout, stderr } = await execPromise(`pm2 restart ${processName}`);

    if (stderr) {
      console.error(`❌ PM2 restart stderr for ${processName}:`, stderr);
      return {
        success: false,
        message: `PM2 restart failed for ${processName}: ${stderr}`,
        timestamp: new Date().toISOString()
      };
    }

    console.log(`✅ PM2 process ${processName} restarted successfully:`, stdout);
    return {
      success: true,
      message: `PM2 process ${processName} restarted successfully`,
      timestamp: new Date().toISOString()
    };
  } catch (error) {
    console.error(`❌ Error restarting PM2 process ${processName}:`, error);
    return {
      success: false,
      message: `Error restarting PM2 process ${processName}: ${error.message}`,
      timestamp: new Date().toISOString(),
      error: error.message
    };
  }
}

/**
 * Restarts all PM2 processes.
 * @returns {object} - Result of the restart operation.
 */
async function emergencyRestartAll() {
  try {
    console.log('🚨 Attempting to restart ALL PM2 processes...');
    const { stdout, stderr } = await execPromise('pm2 restart all');

    if (stderr) {
      console.error('❌ PM2 restart all stderr:', stderr);
      return {
        success: false,
        message: `PM2 restart all failed: ${stderr}`,
        timestamp: new Date().toISOString()
      };
    }

    console.log('✅ ALL PM2 processes restarted successfully:', stdout);
    return {
      success: true,
      message: 'ALL PM2 processes restarted successfully',
      timestamp: new Date().toISOString()
    };
  } catch (error) {
    console.error('❌ Error restarting ALL PM2 processes:', error);
    return {
      success: false,
      message: `Error restarting ALL PM2 processes: ${error.message}`,
      timestamp: new Date().toISOString(),
      error: error.message
    };
  }
}

module.exports = {
  restartProcess,
  emergencyRestartAll
};