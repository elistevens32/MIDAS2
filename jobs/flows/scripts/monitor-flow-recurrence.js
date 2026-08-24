/**
 * Phase 4.2: Monitor Flow Recurrence
 * 
 * Monitors flow execution history to confirm flows recur on schedule.
 * 
 * Run with: node jobs/flows/scripts/monitor-flow-recurrence.js
 */

const pool = require('../../../../config/dbConfig');
const { flowManager } = require('../../../../jobs/flows');

class FlowRecurrenceMonitor {
  constructor() {
    this.monitoring = false;
    this.checkInterval = 5 * 60 * 1000; // Check every 5 minutes
    this.reportInterval = 60 * 60 * 1000; // Report every hour
    this.lastReportTime = new Date();
    this.monitoredFlows = [];
    this.executionHistory = new Map();
  }

  async start() {
    console.log('\n' + '='.repeat(80));
    console.log('📅 PHASE 4.2: Flow Recurrence Monitor');
    console.log('='.repeat(80));
    console.log(`   Monitoring started: ${new Date().toISOString()}`);
    console.log(`   Check interval: Every ${this.checkInterval / 1000 / 60} minutes`);
    console.log(`   Report interval: Every ${this.reportInterval / 1000 / 60} minutes`);
    console.log('='.repeat(80) + '\n');
    
    this.monitoring = true;
    
    // Get all scheduled flows
    await this.loadScheduledFlows();
    
    // Start monitoring
    this.monitor();
  }

  async loadScheduledFlows() {
    try {
      const scheduledFlows = await flowManager.getScheduledFlows();
      console.log(`   📋 Loaded ${scheduledFlows.length} scheduled flows`);
      
      scheduledFlows.forEach(flow => {
        console.log(`      - ${flow.name} (next: ${flow.next})`);
        this.monitoredFlows.push(flow);
      });
      
      console.log('\n');
    } catch (error) {
      console.error('❌ Error loading scheduled flows:', error);
    }
  }

  async monitor() {
    if (!this.monitoring) return;

    try {
      await this.checkFlowExecutions();
      
      // Check if it's time for scheduled report
      const now = new Date();
      const timeSinceLastReport = now - this.lastReportTime;
      
      if (timeSinceLastReport >= this.reportInterval) {
        await this.generateReport();
        this.lastReportTime = now;
      }
    } catch (error) {
      console.error('❌ Monitor error:', error);
    }

    setTimeout(() => this.monitor(), this.checkInterval);
  }

  async checkFlowExecutions() {
    try {
      // Get recent flow executions (last 24 hours)
      const query = `
        SELECT 
          flow_id,
          flow_name,
          execution_id,
          execution_status,
          flow_start_time,
          flow_end_time,
          providers_total,
          providers_completed,
          providers_failed,
          jobs_created,
          jobs_failed,
          created_by
        FROM flow_execution_history
        WHERE flow_start_time > NOW() - INTERVAL '24 hours'
        ORDER BY flow_start_time DESC
      `;

      const result = await pool.query(query);
      const executions = result.rows;

      if (executions.length === 0) {
        console.log('   ⏳ No flow executions in last 24 hours');
        return;
      }

      // Update execution history by flow_id
      const flowGroups = new Map();
      executions.forEach(exec => {
        if (!flowGroups.has(exec.flow_id)) {
          flowGroups.set(exec.flow_id, []);
        }
        flowGroups.get(exec.flow_id).push(exec);
      });

      this.executionHistory = flowGroups;
      
      // Display summary
      const summary = this.generateSummary(flowGroups);
      console.log(summary);

    } catch (error) {
      console.error('❌ Error checking flow executions:', error);
    }
  }

  generateSummary(flowGroups) {
    let output = '\n📊 Flow Execution Summary\n';
    output += '='.repeat(80) + '\n';

    let hasRecurrence = false;
    let needsRecurrence = false;

    this.monitoredFlows.forEach(monitoredFlow => {
      const flowId = monitoredFlow.name.replace('execute-flow-', '');
      const flowExecutions = flowGroups.get(flowId);

      if (!flowExecutions || flowExecutions.length === 0) {
        output += `\n   ⏳ ${monitoredFlow.name}: No executions yet`;
        needsRecurrence = true;
        return;
      }

      const recentExecutions = flowExecutions.slice(0, 5);
      const executionCount = flowExecutions.length;
      const latestExecution = recentExecutions[0];

      output += `\n   📋 ${latestExecution.flow_name || monitoredFlow.name}\n`;
      output += `      Total Executions: ${executionCount}\n`;
      
      recentExecutions.forEach((exec, index) => {
        const statusIcon = exec.execution_status === 'completed' ? '✅' : 
                          exec.execution_status === 'failed' ? '❌' : '⏳';
        const startTime = new Date(exec.flow_start_time).toISOString();
        const status = exec.execution_status;
        
        output += `      ${index + 1}. ${statusIcon} ${startTime} - ${status}\n`;
      });

      if (executionCount > 1) {
        output += `      ✅ Flow is recurring!\n`;
        hasRecurrence = true;
      } else {
        output += `      ⏳ Only one execution - waiting for recurrence...\n`;
        needsRecurrence = true;
      }
    });

    output += '\n' + '='.repeat(80);

    // Overall status
    output += '\n\n📊 Overall Status:\n';
    if (hasRecurrence && !needsRecurrence) {
      output += '   ✅ All flows are recurring correctly!\n';
      output += '   ✅ Phase 3.2 fix is working!\n';
    } else if (hasRecurrence && needsRecurrence) {
      output += '   ⏳ Some flows are recurring, others pending...\n';
      output += '   💡 Continue monitoring...\n';
    } else {
      output += '   ⏳ No flows recurring yet - waiting for scheduled executions...\n';
    }

    output += '='.repeat(80) + '\n';

    return output;
  }

  async generateReport() {
    const now = new Date();
    const uptime = Math.floor((now - new Date(Date.now() - this.checkInterval * 1000)) / 1000 / 60);
    
    console.log('\n' + '='.repeat(80));
    console.log('📊 Flow Recurrence Report');
    console.log('='.repeat(80));
    console.log(`   Report Time: ${now.toISOString()}`);
    console.log(`   Monitoring Duration: ${uptime} minutes`);
    console.log('='.repeat(80));

    if (this.executionHistory.size === 0) {
      console.log('\n   ⚠️  No flow executions in monitoring period');
    } else {
      let recurringCount = 0;
      let totalFlows = this.executionHistory.size;

      this.executionHistory.forEach((executions, flowId) => {
        if (executions.length > 1) {
          recurringCount++;
        }
      });

      console.log(`\n   📋 Total flows with executions: ${totalFlows}`);
      console.log(`   ✅ Flows recurring: ${recurringCount}`);
      console.log(`   ⏳ Flows with single execution: ${totalFlows - recurringCount}`);

      if (recurringCount === totalFlows && totalFlows > 0) {
        console.log('\n   ✅ ALL FLOWS ARE RECURRING!');
        console.log('   ✅ Phase 3.2 fix is working correctly!');
      }
    }

    console.log('='.repeat(80) + '\n');
  }

  async stop() {
    console.log('\n' + '='.repeat(80));
    console.log('🛑 Stopping Flow Recurrence Monitor');
    console.log('='.repeat(80));
    this.monitoring = false;
    await this.generateReport();
    console.log('\n   ✅ Monitoring session complete');
    console.log('='.repeat(80) + '\n');
  }
}

// Run monitor
const monitor = new FlowRecurrenceMonitor();

// Start monitoring
monitor.start();

// Graceful shutdown
process.on('SIGINT', async () => {
  await monitor.stop();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await monitor.stop();
  process.exit(0);
});

