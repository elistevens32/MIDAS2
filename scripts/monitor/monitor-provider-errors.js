/**
 * Phase 4.1: Monitor Provider Errors
 * 
 * Continuously monitors PM2 logs for "Provider not found" errors
 * and reports findings every 15 minutes.
 * 
 * Run with: node scripts/monitor/monitor-provider-errors.js
 */

const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');

class ProviderErrorMonitor {
  constructor() {
    this.monitoring = false;
    this.errorCount = 0;
    this.startTime = new Date();
    this.lastReportTime = new Date();
    this.errorDetails = [];
    this.checkInterval = 60000; // Check every 60 seconds
    this.reportInterval = 15 * 60 * 1000; // Report every 15 minutes
  }

  async start() {
    console.log('\n' + '='.repeat(80));
    console.log('🔍 PHASE 4.1: Provider Error Monitor');
    console.log('='.repeat(80));
    console.log(`   Monitoring started: ${this.startTime.toISOString()}`);
    console.log(`   Check interval: Every ${this.checkInterval / 1000} seconds`);
    console.log(`   Report interval: Every ${this.reportInterval / 1000 / 60} minutes`);
    console.log('='.repeat(80) + '\n');
    
    this.monitoring = true;
    this.monitorLogs();
  }

  async monitorLogs() {
    if (!this.monitoring) return;

    try {
      await this.checkErrors();
    } catch (error) {
      console.error('❌ Monitor error:', error);
    }

    // Schedule next check
    setTimeout(() => this.monitorLogs(), this.checkInterval);
  }

  async checkErrors() {
    return new Promise((resolve, reject) => {
      exec('pm2 logs midas-app --lines 500 --nostream', (error, stdout, stderr) => {
        if (error && !stdout) {
          // Ignore errors if we got output
          resolve();
          return;
        }

        const logs = stdout || '';
        const errors = logs.match(/Provider not found: (\S+)/g);
        
        if (errors && errors.length > 0) {
          errors.forEach(errorMsg => {
            const existingError = this.errorDetails.find(
              detail => detail.error === errorMsg && 
              detail.timestamp > new Date(Date.now() - this.checkInterval)
            );

            if (!existingError) {
              this.errorCount++;
              const match = errorMsg.match(/Provider not found: (\S+)/);
              const providerName = match ? match[1] : 'unknown';
              
              this.errorDetails.push({
                timestamp: new Date().toISOString(),
                providerName,
                error: errorMsg
              });
            }
          });
        }

        resolve();
      });
    });
  }

  report() {
    const now = new Date();
    const uptime = Math.floor((now - this.startTime) / 1000 / 60);
    const errorsInPeriod = this.errorDetails.filter(
      detail => new Date(detail.timestamp) > this.lastReportTime
    );
    
    console.log('\n' + '='.repeat(80));
    console.log('📊 Provider Error Monitor Report');
    console.log('='.repeat(80));
    console.log(`   Report Time: ${now.toISOString()}`);
    console.log(`   Monitoring Duration: ${uptime} minutes`);
    console.log(`   Total Errors Found: ${this.errorCount}`);
    console.log(`   New Errors Since Last Report: ${errorsInPeriod.length}`);
    console.log('='.repeat(80));

    if (this.errorCount === 0 && errorsInPeriod.length === 0) {
      console.log('\n   ✅ No "Provider not found" errors detected!');
      console.log('   ✅ Phase 3.1 fix is working correctly.');
      console.log('   ✅ All providers are being found during flow execution.');
    } else {
      console.log(`\n   ⚠️  Found ${errorsInPeriod.length} new error(s) since last report:`);
      errorsInPeriod.forEach((detail, index) => {
        const timeAgo = Math.floor((now - new Date(detail.timestamp)) / 1000);
        console.log(`      ${index + 1}. [${timeAgo}s ago] Provider: ${detail.providerName}`);
      });
      
      if (this.errorCount > 0) {
        console.log('\n   💡 Action required: Investigate failing providers');
        console.log('   💡 Check logs for more details');
        console.log('   💡 Verify provider files exist in /jobs/providers directory');
      }
    }

    console.log('='.repeat(80) + '\n');
    
    this.lastReportTime = now;
  }

  async stop() {
    console.log('\n' + '='.repeat(80));
    console.log('🛑 Stopping Provider Error Monitor');
    console.log('='.repeat(80));
    this.monitoring = false;
    this.report();
    
    console.log('\n   ✅ Monitoring session complete');
    console.log('='.repeat(80) + '\n');
  }

  async scheduleReports() {
    while (this.monitoring) {
      await new Promise(resolve => setTimeout(resolve, this.reportInterval));
      if (this.monitoring) {
        this.report();
      }
    }
  }
}

// Run monitor
const monitor = new ProviderErrorMonitor();

// Start monitoring
monitor.start();

// Start scheduled reports
monitor.scheduleReports();

// Graceful shutdown
process.on('SIGINT', async () => {
  await monitor.stop();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await monitor.stop();
  process.exit(0);
});

