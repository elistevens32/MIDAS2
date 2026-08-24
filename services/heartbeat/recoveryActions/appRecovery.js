const { exec } = require('child_process');
const util = require('util');
const execPromise = util.promisify(exec);

/**
 * App Recovery Actions for Heartbeat Service
 * 
 * Provides recovery actions for restarting the main MIDAS application
 */

/**
 * Restarts the main MIDAS application via PM2.
 * This is considered a last-resort recovery action.
 * @returns {object} - Result of the restart operation.
 */
async function restartMainApp() {
  try {
    console.log('🚨 Attempting to restart main MIDAS application (app.js) via PM2...');
    const { stdout, stderr } = await execPromise('pm2 restart app');

    if (stderr) {
      console.error('❌ PM2 restart main app stderr:', stderr);
      return {
        success: false,
        message: `PM2 restart main app failed: ${stderr}`,
        timestamp: new Date().toISOString()
      };
    }

    console.log('✅ Main MIDAS application restarted successfully:', stdout);
    return {
      success: true,
      message: 'Main MIDAS application restarted successfully',
      timestamp: new Date().toISOString()
    };
  } catch (error) {
    console.error('❌ Error restarting main MIDAS application:', error);
    return {
      success: false,
      message: `Error restarting main MIDAS application: ${error.message}`,
      timestamp: new Date().toISOString(),
      error: error.message
    };
  }
}

/**
 * Emergency system restart (restarts all PM2 processes)
 * This is a nuclear option and should be used with extreme caution.
 * @returns {object} - Result of the emergency restart operation.
 */
async function emergencySystemRestart() {
  try {
    console.log('🔥🔥🔥 Initiating EMERGENCY SYSTEM RESTART (restarting all PM2 processes)...');
    const { stdout, stderr } = await execPromise('pm2 restart all');

    if (stderr) {
      console.error('❌ Emergency system restart (pm2 restart all) stderr:', stderr);
      return {
        success: false,
        message: `Emergency system restart failed: ${stderr}`,
        timestamp: new Date().toISOString()
      };
    }

    console.log('✅ Emergency system restart (all PM2 processes) completed successfully:', stdout);
    return {
      success: true,
      message: 'Emergency system restart (all PM2 processes) completed successfully',
      timestamp: new Date().toISOString()
    };
  } catch (error) {
    console.error('❌ Error during emergency system restart:', error);
    return {
      success: false,
      message: `Error during emergency system restart: ${error.message}`,
      timestamp: new Date().toISOString(),
      error: error.message
    };
  }
}

module.exports = {
  restartMainApp,
  emergencySystemRestart
};