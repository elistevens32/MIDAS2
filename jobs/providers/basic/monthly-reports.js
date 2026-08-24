/**
 * Monthly Reports Provider
 * 
 * Generates monthly system reports
 * Runs monthly on the 1st at 4:00 AM EST
 * Phase 2.7 - Alert Implementation
 */

const pool = require('../../../config/dbConfig');
const moment = require('moment-timezone');
const alertManager = require('../../../services/alerting/alert-manager');

const jobConfig = {
  name: 'monthly-reports',
  description: 'Generate monthly system reports',
  queue: 'basic-queue',
  cronExpression: '0 4 1 * *', // Monthly on the 1st at 4:00 AM EST
  data: {
    type: 'monthly-reports',
    reportTypes: [
      'system-performance',
      'job-statistics',
      'error-summary'
    ]
  },
  options: {
    removeOnComplete: 3,
    removeOnFail: 2,
    attempts: 2
  }
};

async function processJob(job) {
  const { reportTypes } = job.data;
  // Phase 3: Use EST timezone for date calculations
  const reportDate = moment.tz('America/New_York').subtract(1, 'month');
  const results = [];
  
  console.log(`📊 Generating monthly reports for ${reportDate.format('YYYY-MM')}`);
  console.log(`📋 Report types: ${reportTypes.join(', ')}`);
  
  try {
    // System Performance Report
    if (reportTypes.includes('system-performance')) {
      console.log('📈 Generating system performance report...');
      
      try {
        const performanceQuery = `
          SELECT 
            COUNT(*) as total_jobs,
            COUNT(CASE WHEN status = 'completed' THEN 1 END) as completed_jobs,
            COUNT(CASE WHEN status = 'failed' THEN 1 END) as failed_jobs,
            AVG(CASE WHEN completed_at IS NOT NULL AND started_at IS NOT NULL 
                THEN EXTRACT(EPOCH FROM (completed_at - started_at)) END) as avg_duration_seconds
          FROM job_logs 
          WHERE created_at >= $1 AND created_at < $2
        `;
        
        const performanceResult = await pool.query(performanceQuery, [
          reportDate.startOf('month').toISOString(),
          reportDate.endOf('month').toISOString()
        ]);
        
        results.push({
          reportType: 'system-performance',
          success: true,
          data: performanceResult.rows[0],
          message: 'System performance report generated'
        });
      } catch (error) {
        // Phase 2.7: Alert for system performance report query failure
        try {
          await alertManager.createAlert({
            type: 'monthly-reports-performance-query-failure',
            category: 'basic',
            severity: 'warning',
            title: 'Monthly Reports - Performance Report Query Failed',
            message: `Failed to query system performance data for monthly report. Error: ${error.message}. Performance report was not generated.`,
            context_data: {
              provider: 'monthly-reports',
              reportType: 'system-performance',
              error: error.message,
              reportMonth: reportDate.format('YYYY-MM'),
              timestamp: new Date().toISOString()
            },
            source: 'monthly-reports'
          });
        } catch (alertError) {
          console.error('❌ [MONTHLY REPORTS] Failed to create performance query alert:', alertError.message);
        }
        console.error('❌ Error generating system performance report:', error.message);
      }
    }
    
    // Job Statistics Report
    if (reportTypes.includes('job-statistics')) {
      console.log('📊 Generating job statistics report...');
      
      try {
        const jobStatsQuery = `
          SELECT 
            job_type,
            COUNT(*) as total_jobs,
            COUNT(CASE WHEN status = 'completed' THEN 1 END) as completed,
            COUNT(CASE WHEN status = 'failed' THEN 1 END) as failed,
            ROUND(
              COUNT(CASE WHEN status = 'completed' THEN 1 END) * 100.0 / COUNT(*), 2
            ) as success_rate
          FROM job_logs 
          WHERE created_at >= $1 AND created_at < $2
          GROUP BY job_type
          ORDER BY total_jobs DESC
        `;
        
        const jobStatsResult = await pool.query(jobStatsQuery, [
          reportDate.startOf('month').toISOString(),
          reportDate.endOf('month').toISOString()
        ]);
        
        results.push({
          reportType: 'job-statistics',
          success: true,
          data: jobStatsResult.rows,
          message: `Job statistics report generated for ${jobStatsResult.rows.length} job types`
        });
      } catch (error) {
        // Phase 2.7: Alert for job statistics report query failure
        try {
          await alertManager.createAlert({
            type: 'monthly-reports-job-stats-query-failure',
            category: 'basic',
            severity: 'warning',
            title: 'Monthly Reports - Job Statistics Query Failed',
            message: `Failed to query job statistics for monthly report. Error: ${error.message}. Job statistics report was not generated.`,
            context_data: {
              provider: 'monthly-reports',
              reportType: 'job-statistics',
              error: error.message,
              reportMonth: reportDate.format('YYYY-MM'),
              timestamp: new Date().toISOString()
            },
            source: 'monthly-reports'
          });
        } catch (alertError) {
          console.error('❌ [MONTHLY REPORTS] Failed to create job stats query alert:', alertError.message);
        }
        console.error('❌ Error generating job statistics report:', error.message);
      }
    }
    
    // Error Summary Report
    if (reportTypes.includes('error-summary')) {
      console.log('🚨 Generating error summary report...');
      
      try {
        const errorQuery = `
          SELECT 
            error_type,
            COUNT(*) as error_count,
            MAX(created_at) as last_occurrence
          FROM job_logs 
          WHERE status = 'failed' 
            AND created_at >= $1 
            AND created_at < $2
          GROUP BY error_type
          ORDER BY error_count DESC
          LIMIT 10
        `;
        
        const errorResult = await pool.query(errorQuery, [
          reportDate.startOf('month').toISOString(),
          reportDate.endOf('month').toISOString()
        ]);
        
        results.push({
          reportType: 'error-summary',
          success: true,
          data: errorResult.rows,
          message: `Error summary report generated for ${errorResult.rows.length} error types`
        });
      } catch (error) {
        // Phase 2.7: Alert for error summary report query failure
        try {
          await alertManager.createAlert({
            type: 'monthly-reports-error-summary-query-failure',
            category: 'basic',
            severity: 'warning',
            title: 'Monthly Reports - Error Summary Query Failed',
            message: `Failed to query error summary for monthly report. Error: ${error.message}. Error summary report was not generated.`,
            context_data: {
              provider: 'monthly-reports',
              reportType: 'error-summary',
              error: error.message,
              reportMonth: reportDate.format('YYYY-MM'),
              timestamp: new Date().toISOString()
            },
            source: 'monthly-reports'
          });
        } catch (alertError) {
          console.error('❌ [MONTHLY REPORTS] Failed to create error summary query alert:', alertError.message);
        }
        console.error('❌ Error generating error summary report:', error.message);
      }
    }
    
    // Phase 2.7: Alert for partial report generation if not all reports succeeded
    if (results.length < reportTypes.length) {
      try {
        await alertManager.createAlert({
          type: 'monthly-reports-partial-generation',
          category: 'basic',
          severity: 'warning',
          title: 'Monthly Reports - Partial Generation',
          message: `Monthly reports partially generated. Completed ${results.length} of ${reportTypes.length} report types. Some reports may be missing.`,
          context_data: {
            provider: 'monthly-reports',
            completedReports: results.length,
            totalReportTypes: reportTypes.length,
            results,
            reportMonth: reportDate.format('YYYY-MM'),
            timestamp: new Date().toISOString()
          },
          source: 'monthly-reports'
        });
      } catch (alertError) {
        console.error('❌ [MONTHLY REPORTS] Failed to create partial generation alert:', alertError.message);
      }
    }
    
    const result = {
      success: true,
      reportsGenerated: results.length,
      reportMonth: reportDate.format('YYYY-MM'),
      results: results,
      message: `Generated ${results.length} monthly reports for ${reportDate.format('YYYY-MM')}`
    };
    
    console.log(`✅ Monthly reports completed: ${result.message}`);
    return result;
    
  } catch (error) {
    console.error('❌ Error generating monthly reports:', error);
    
    // Phase 2.7: Alert for monthly report generation failure
    try {
      await alertManager.createAlert({
        type: 'monthly-reports-generation-failure',
        category: 'basic',
        severity: 'critical',
        title: 'Monthly Reports - Generation Failed',
        message: `Failed to generate monthly reports. Error: ${error.message}. Reports for ${reportDate.format('YYYY-MM')} were not generated.`,
        context_data: {
          provider: 'monthly-reports',
          error: error.message,
          stack: error.stack,
          reportMonth: reportDate.format('YYYY-MM'),
          reportTypes,
          timestamp: new Date().toISOString()
        },
        source: 'monthly-reports'
      });
    } catch (alertError) {
      console.error('❌ [MONTHLY REPORTS] Failed to create generation failure alert:', alertError.message);
    }
    
    throw error;
  }
}

module.exports = {
  jobConfig,
  processJob
};
