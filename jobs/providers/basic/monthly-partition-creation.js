/**
 * Monthly Partition Creation Provider
 * 
 * Phase 0.3: Automatically creates monthly partitions for data_snapshots table
 * Runs monthly on the 28th at 03:00 EST to create partitions 6 months ahead
 * 
 * This ensures partitions are always available before data ingestion needs them.
 */

const { spawn } = require('child_process');
const path = require('path');
const moment = require('moment-timezone');

const jobConfig = {
  name: 'monthly-partition-creation',
  description: 'Monthly partition creation for data_snapshots table (6 months ahead)',
  queue: 'data-ingestion-queue', // Use data-ingestion-queue since it has an active worker
  cronExpression: '0 3 28 * *', // 28th of each month at 03:00 EST
  data: {
    type: 'partition-creation',
    script: 'create-monthly-partitions.js',
    monthsAhead: 6
  },
  options: {
    priority: 2, // High priority - partitions are critical for data ingestion
    removeOnComplete: 5,
    removeOnFail: 3,
    attempts: 2,
    timeout: 300000 // 5 minutes timeout
  }
};

/**
 * Execute the partition creation script
 */
async function processJob(job) {
  const { monthsAhead } = job.data;
  const timestamp = moment.tz('America/New_York').toISOString();
  
  console.log(`📊 Starting monthly partition creation`);
  console.log(`   Creating partitions ${monthsAhead} months ahead`);
  console.log(`   Timestamp: ${timestamp}`);
  
  return new Promise((resolve, reject) => {
    // Path to the partition creation script
    const scriptPath = path.join(__dirname, '../../../scripts/create-monthly-partitions.js');
    const scriptArgs = ['--months-ahead', String(monthsAhead)];
    
    console.log(`   Executing: node ${scriptPath} ${scriptArgs.join(' ')}`);
    
    // Spawn the script process
    const scriptProcess = spawn('node', [scriptPath, ...scriptArgs], {
      cwd: path.join(__dirname, '../../../'),
      stdio: ['inherit', 'pipe', 'pipe'], // Inherit stdin, pipe stdout/stderr
      env: {
        ...process.env,
        NODE_ENV: process.env.NODE_ENV || 'production'
      }
    });
    
    let stdout = '';
    let stderr = '';
    
    // Capture stdout
    scriptProcess.stdout.on('data', (data) => {
      const output = data.toString();
      stdout += output;
      // Also log to console for real-time monitoring
      process.stdout.write(output);
    });
    
    // Capture stderr
    scriptProcess.stderr.on('data', (data) => {
      const output = data.toString();
      stderr += output;
      // Also log to console for real-time monitoring
      process.stderr.write(output);
    });
    
    // Handle process completion
    scriptProcess.on('close', (code) => {
      if (code === 0) {
        console.log(`✅ Partition creation completed successfully`);
        resolve({
          success: true,
          exitCode: code,
          monthsAhead: monthsAhead,
          stdout: stdout,
          message: `Successfully created partitions ${monthsAhead} months ahead`,
          timestamp
        });
      } else {
        const errorMessage = `Partition creation script exited with code ${code}`;
        console.error(`❌ ${errorMessage}`);
        console.error(`   stderr: ${stderr}`);
        
        reject({
          success: false,
          exitCode: code,
          error: errorMessage,
          stderr: stderr,
          stdout: stdout,
          timestamp
        });
      }
    });
    
    // Handle process errors
    scriptProcess.on('error', (error) => {
      const errorMessage = `Failed to spawn partition creation script: ${error.message}`;
      console.error(`❌ ${errorMessage}`);
      
      reject({
        success: false,
        error: errorMessage,
        originalError: error.message,
        timestamp
      });
    });
    
    // Handle timeout (from job options)
    const timeout = job.opts?.timeout || 300000; // Default 5 minutes
    const timeoutId = setTimeout(() => {
      scriptProcess.kill('SIGTERM');
      const timeoutError = `Partition creation script timed out after ${timeout}ms`;
      console.error(`❌ ${timeoutError}`);
      
      reject({
        success: false,
        error: timeoutError,
        timeout: true,
        timestamp
      });
    }, timeout);
    
    // Clear timeout on successful completion
    scriptProcess.on('close', () => {
      clearTimeout(timeoutId);
    });
  });
}

module.exports = {
  jobConfig,
  processJob
};

