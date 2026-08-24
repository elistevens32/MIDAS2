#!/usr/bin/env node

/**
 * PM2 Enhanced Monitoring Script
 * 
 * Provides comprehensive PM2 process monitoring and health checks
 * Part of Phase 3: Root Cause Analysis and Stability Improvements
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const moment = require('moment-timezone');

class PM2Monitor {
  constructor() {
    this.logDir = path.join(__dirname, '..', '..', 'logs');
    this.alertThresholds = {
      maxRestarts: 5, // per hour
      maxMemoryUsage: 80, // percentage
      maxCpuUsage: 90, // percentage
      minUptime: 300 // 5 minutes in seconds
    };
  }

  log(message, level = 'info') {
    const timestamp = moment().tz('America/New_York').format('YYYY-MM-DD HH:mm:ss z');
    const prefix = level === 'error' ? '❌' : level === 'warning' ? '⚠️' : level === 'success' ? '✅' : 'ℹ️';
    console.log(`${prefix} [${timestamp}] ${message}`);
  }

  async getPM2Status() {
    try {
      const statusOutput = execSync('pm2 jlist', { encoding: 'utf8' });
      return JSON.parse(statusOutput);
    } catch (error) {
      this.log(`Failed to get PM2 status: ${error.message}`, 'error');
      return null;
    }
  }

  async getPM2Logs(processName, lines = 50) {
    try {
      const logsOutput = execSync(`pm2 logs ${processName} --lines ${lines} --nostream`, { encoding: 'utf8' });
      return logsOutput.split('\n').filter(line => line.trim());
    } catch (error) {
      this.log(`Failed to get PM2 logs for ${processName}: ${error.message}`, 'error');
      return [];
    }
  }

  async analyzeProcessHealth(process) {
    const health = {
      name: process.name,
      status: process.pm2_env.status,
      restarts: process.pm2_env.restart_time,
      uptime: process.pm2_env.uptime,
      memory: process.monit.memory,
      cpu: process.monit.cpu,
      issues: [],
      recommendations: []
    };

    // Check restart count
    if (health.restarts > this.alertThresholds.maxRestarts) {
      health.issues.push({
        type: 'excessive_restarts',
        severity: 'critical',
        message: `Process has restarted ${health.restarts} times`,
        threshold: this.alertThresholds.maxRestarts
      });
      health.recommendations.push('Investigate application logs for error patterns');
    }

    // Check memory usage
    const memoryMB = health.memory / 1024 / 1024;
    if (memoryMB > 1000) { // More than 1GB
      health.issues.push({
        type: 'high_memory_usage',
        severity: 'warning',
        message: `Memory usage: ${memoryMB.toFixed(2)}MB`,
        threshold: '1000MB'
      });
      health.recommendations.push('Consider optimizing memory usage or increasing memory limits');
    }

    // Check CPU usage
    if (health.cpu > this.alertThresholds.maxCpuUsage) {
      health.issues.push({
        type: 'high_cpu_usage',
        severity: 'warning',
        message: `CPU usage: ${health.cpu}%`,
        threshold: `${this.alertThresholds.maxCpuUsage}%`
      });
      health.recommendations.push('Monitor CPU usage patterns and optimize if necessary');
    }

    // Check uptime
    if (health.uptime < this.alertThresholds.minUptime) {
      health.issues.push({
        type: 'low_uptime',
        severity: 'warning',
        message: `Uptime: ${health.uptime}s`,
        threshold: `${this.alertThresholds.minUptime}s`
      });
      health.recommendations.push('Process recently restarted - monitor for stability');
    }

    return health;
  }

  async analyzeErrorPatterns(processName) {
    try {
      const logs = await this.getPM2Logs(processName, 100);
      const errorPatterns = {};
      const recentErrors = [];

      logs.forEach(logLine => {
        if (logLine.includes('Error') || logLine.includes('error') || logLine.includes('ERROR')) {
          // Extract error type
          const errorMatch = logLine.match(/(Error|error|ERROR)[:\s]+([^,]+)/);
          if (errorMatch) {
            const errorType = errorMatch[2].trim();
            errorPatterns[errorType] = (errorPatterns[errorType] || 0) + 1;
            recentErrors.push({
              timestamp: new Date().toISOString(),
              error: errorType,
              fullLog: logLine
            });
          }
        }
      });

      return {
        errorPatterns,
        recentErrors: recentErrors.slice(0, 10), // Last 10 errors
        totalErrors: Object.values(errorPatterns).reduce((sum, count) => sum + count, 0)
      };
    } catch (error) {
      this.log(`Failed to analyze error patterns for ${processName}: ${error.message}`, 'error');
      return { errorPatterns: {}, recentErrors: [], totalErrors: 0 };
    }
  }

  async generateHealthReport() {
    this.log('🏥 Starting PM2 Health Analysis');
    this.log('=' .repeat(60));

    const pm2Status = await this.getPM2Status();
    if (!pm2Status) {
      this.log('❌ Failed to get PM2 status', 'error');
      return;
    }

    const processes = pm2Status.filter(proc => proc.name !== 'pm2-logrotate');
    const healthReports = [];

    for (const process of processes) {
      this.log(`\n🔍 Analyzing process: ${process.name}`);
      
      const health = await this.analyzeProcessHealth(process);
      const errorAnalysis = await this.analyzeErrorPatterns(process.name);
      
      healthReports.push({
        ...health,
        errorAnalysis
      });

      // Log health summary
      const statusIcon = health.status === 'online' ? '✅' : '❌';
      this.log(`${statusIcon} ${process.name}: ${health.status} (${health.restarts} restarts, ${(health.memory/1024/1024).toFixed(1)}MB)`);
      
      if (health.issues.length > 0) {
        health.issues.forEach(issue => {
          this.log(`   ⚠️ ${issue.type}: ${issue.message}`, 'warning');
        });
      }
    }

    // Generate summary
    this.log('\n📊 PM2 Health Summary');
    this.log('=' .repeat(60));
    
    const totalIssues = healthReports.reduce((sum, report) => sum + report.issues.length, 0);
    const criticalIssues = healthReports.reduce((sum, report) => 
      sum + report.issues.filter(issue => issue.severity === 'critical').length, 0);
    
    this.log(`Total Processes: ${processes.length}`);
    this.log(`Total Issues: ${totalIssues}`);
    this.log(`Critical Issues: ${criticalIssues}`);
    
    if (criticalIssues === 0) {
      this.log('✅ All processes are healthy', 'success');
    } else {
      this.log(`❌ ${criticalIssues} critical issues require attention`, 'error');
    }

    // Save detailed report
    const reportPath = path.join(this.logDir, `pm2-health-report-${moment().format('YYYY-MM-DD-HH-mm-ss')}.json`);
    fs.writeFileSync(reportPath, JSON.stringify(healthReports, null, 2));
    this.log(`📄 Detailed report saved to: ${reportPath}`);

    return healthReports;
  }

  async optimizePM2Configuration() {
    this.log('🔧 Optimizing PM2 Configuration');
    
    try {
      // Reset restart counters for stable processes
      const pm2Status = await this.getPM2Status();
      if (pm2Status) {
        const stableProcesses = pm2Status.filter(proc => 
          proc.pm2_env.status === 'online' && 
          proc.pm2_env.uptime > 3600 && // Running for more than 1 hour
          proc.name !== 'pm2-logrotate'
        );

        if (stableProcesses.length > 0) {
          this.log(`🔄 Resetting restart counters for ${stableProcesses.length} stable processes`);
          execSync('pm2 reset all', { stdio: 'inherit' });
        }
      }

      // Configure log rotation
      this.log('📝 Configuring log rotation');
      execSync('pm2 set pm2-logrotate:max_size 10M', { stdio: 'inherit' });
      execSync('pm2 set pm2-logrotate:retain 7', { stdio: 'inherit' });
      execSync('pm2 set pm2-logrotate:compress true', { stdio: 'inherit' });

      this.log('✅ PM2 configuration optimized', 'success');
      
    } catch (error) {
      this.log(`❌ Failed to optimize PM2 configuration: ${error.message}`, 'error');
    }
  }
}

// Run monitoring if called directly
if (require.main === module) {
  const monitor = new PM2Monitor();
  
  const command = process.argv[2];
  
  switch (command) {
    case 'health':
      monitor.generateHealthReport().catch(error => {
        console.error('Health report failed:', error);
        process.exit(1);
      });
      break;
      
    case 'optimize':
      monitor.optimizePM2Configuration().catch(error => {
        console.error('PM2 optimization failed:', error);
        process.exit(1);
      });
      break;
      
    default:
      console.log('Usage: node pm2-monitor.js [health|optimize]');
      console.log('  health   - Generate comprehensive health report');
      console.log('  optimize - Optimize PM2 configuration');
      break;
  }
}

module.exports = PM2Monitor;
