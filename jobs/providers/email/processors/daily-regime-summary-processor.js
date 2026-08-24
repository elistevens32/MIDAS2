/**
 * Daily Regime Summary Email Processor
 * Phase 4.3: Daily Regime Summary
 * 
 * Processes daily regime summary email jobs. Extends EmailProcessorBase and implements
 * the process() method to handle regime summary generation and sending.
 */

const EmailProcessorBase = require('./EmailProcessorBase');
const { logger } = require('../../../../utils/logger');
const pool = require('../../../../config/dbConfig');
const moment = require('moment-timezone');

class DailyRegimeSummaryProcessor extends EmailProcessorBase {
  constructor() {
    super();
    this.emailType = 'daily-regime-summary';
  }

  /**
   * Query forecast_history for last 24 hours
   * @param {Date} endDate - End date for query (defaults to now)
   * @returns {Promise<Array>} Array of forecast history records
   */
  async getForecastHistory(endDate = null) {
    const end = endDate || moment.tz('America/New_York').toDate();
    const start = moment.tz(end, 'America/New_York').subtract(24, 'hours').toDate();
    
    try {
      const result = await pool.query(
        `SELECT 
          symbol, 
          timeframe, 
          regime, 
          adx, 
          confidence, 
          atr_ratio,
          vix,
          created_at
        FROM forecast_history
        WHERE created_at >= $1 AND created_at <= $2
        ORDER BY symbol, timeframe, created_at DESC`,
        [start, end]
      );
      
      return result.rows;
    } catch (error) {
      logger.error('Error querying forecast_history', {
        error: error.message,
        start,
        end
      });
      throw error;
    }
  }

  /**
   * Get regime changes from forecast_regime_changes table
   * @param {Date} endDate - End date for query (defaults to now)
   * @returns {Promise<Array>} Array of regime change records
   */
  async getRegimeChanges(endDate = null) {
    const end = endDate || moment.tz('America/New_York').toDate();
    const start = moment.tz(end, 'America/New_York').subtract(24, 'hours').toDate();
    
    try {
      const result = await pool.query(
        `SELECT 
          symbol, 
          timeframe, 
          previous_regime, 
          new_regime, 
          confidence, 
          adx,
          created_at
        FROM forecast_regime_changes
        WHERE created_at >= $1 AND created_at <= $2
        ORDER BY created_at DESC`,
        [start, end]
      );
      
      return result.rows;
    } catch (error) {
      logger.error('Error querying forecast_regime_changes', {
        error: error.message,
        start,
        end
      });
      // Don't fail if regime changes table doesn't exist or has errors
      return [];
    }
  }

  /**
   * Summarize regime distribution per symbol/timeframe
   * @param {Array} history - Forecast history records
   * @returns {Object} Summary object with regime distribution
   */
  summarizeRegimeDistribution(history) {
    const summary = {};
    
    // Group by symbol/timeframe
    const grouped = {};
    for (const record of history) {
      const key = `${record.symbol}:${record.timeframe}`;
      if (!grouped[key]) {
        grouped[key] = {
          symbol: record.symbol,
          timeframe: record.timeframe,
          records: []
        };
      }
      grouped[key].records.push(record);
    }
    
    // Calculate distribution for each symbol/timeframe
    for (const [key, group] of Object.entries(grouped)) {
      const regimeCounts = {};
      let latestRecord = null;
      let latestTime = null;
      let totalConfidence = 0;
      let recordCount = 0;
      
      for (const record of group.records) {
        // Track latest record
        const recordTime = new Date(record.created_at).getTime();
        if (!latestTime || recordTime > latestTime) {
          latestTime = recordTime;
          latestRecord = record;
        }
        
        // Count regimes
        const regime = record.regime || 'UNKNOWN';
        regimeCounts[regime] = (regimeCounts[regime] || 0) + 1;
        
        // Average confidence
        if (record.confidence !== null && record.confidence !== undefined) {
          totalConfidence += record.confidence;
          recordCount++;
        }
      }
      
      // Calculate percentages
      const totalRecords = group.records.length;
      const regimeDistribution = {};
      for (const [regime, count] of Object.entries(regimeCounts)) {
        regimeDistribution[regime] = {
          count,
          percentage: ((count / totalRecords) * 100).toFixed(1)
        };
      }
      
      summary[key] = {
        symbol: group.symbol,
        timeframe: group.timeframe,
        totalRecords,
        latestRegime: latestRecord?.regime || 'UNKNOWN',
        latestConfidence: latestRecord?.confidence || null,
        latestAdx: latestRecord?.adx || null,
        latestAtrRatio: latestRecord?.atr_ratio || null,
        latestVix: latestRecord?.vix || null,
        latestTimestamp: latestRecord?.created_at || null,
        averageConfidence: recordCount > 0 ? Math.round(totalConfidence / recordCount) : null,
        regimeDistribution
      };
    }
    
    return summary;
  }

  /**
   * Process daily regime summary email job
   * 
   * @param {Object} jobData - Job data containing:
   *   - {string} emailType - Email type identifier
   *   - {string} flowId - Flow ID that triggered this job
   *   - {string} date - Optional date (defaults to today)
   * @returns {Promise<Object>} Processing result
   */
  async process(jobData) {
    const startTime = Date.now();
    const correlationId = jobData.correlationId || logger.generateCorrelationId();
    logger.setCorrelationId(correlationId);
    
    try {
      logger.info('Processing daily regime summary email', {
        type: 'regime_summary_process_start',
        emailType: this.emailType,
        flowId: jobData.flowId,
        correlationId
      });

      // 1. Determine date range (last 24 hours)
      const endDate = jobData.date 
        ? moment.tz(jobData.date, 'America/New_York').endOf('day').toDate()
        : moment.tz('America/New_York').toDate();
      
      const startDate = moment.tz(endDate, 'America/New_York').subtract(24, 'hours').toDate();

      // 2. Query forecast history
      logger.info('Querying forecast history', {
        type: 'regime_summary_query_start',
        startDate: startDate.toISOString(),
        endDate: endDate.toISOString()
      });

      const history = await this.getForecastHistory(endDate);
      
      logger.info('Forecast history queried', {
        type: 'regime_summary_query_complete',
        recordCount: history.length
      });

      // 3. Get regime changes
      const regimeChanges = await this.getRegimeChanges(endDate);
      
      logger.info('Regime changes queried', {
        type: 'regime_summary_changes_query_complete',
        changeCount: regimeChanges.length
      });

      // 4. Summarize regime distribution
      const distribution = this.summarizeRegimeDistribution(history);
      
      // 5. Prepare summary data
      const summaryData = {
        generatedAt: moment.tz('America/New_York').format('YYYY-MM-DD HH:mm:ss z'),
        dateRange: {
          start: moment.tz(startDate, 'America/New_York').format('YYYY-MM-DD HH:mm:ss z'),
          end: moment.tz(endDate, 'America/New_York').format('YYYY-MM-DD HH:mm:ss z'),
          hours: 24
        },
        totals: {
          totalRecords: history.length,
          uniqueSymbols: new Set(history.map(h => h.symbol)).size,
          uniqueTimeframes: new Set(history.map(h => h.timeframe)).size,
          uniqueCombinations: Object.keys(distribution).length,
          regimeChanges: regimeChanges.length
        },
        distribution: Object.values(distribution).sort((a, b) => {
          // Sort by symbol, then timeframe
          if (a.symbol !== b.symbol) {
            return a.symbol.localeCompare(b.symbol);
          }
          const timeframeOrder = ['5min', '15min', '1hour', '4hour', 'daily', 'weekly', 'monthly'];
          const aIndex = timeframeOrder.indexOf(a.timeframe) || 999;
          const bIndex = timeframeOrder.indexOf(b.timeframe) || 999;
          return aIndex - bIndex;
        }),
        regimeChanges: regimeChanges.map(change => ({
          symbol: change.symbol,
          timeframe: change.timeframe,
          previousRegime: change.previous_regime,
          newRegime: change.new_regime,
          confidence: change.confidence,
          adx: change.adx,
          timestamp: moment.tz(change.created_at, 'America/New_York').format('YYYY-MM-DD HH:mm:ss z')
        }))
      };

      // 6. Render email content
      logger.info('Rendering regime summary email content', {
        type: 'regime_summary_render_start',
        distributionCount: summaryData.distribution.length
      });

      const emailContent = await this.renderEmail(this.emailType, summaryData);

      // 7. Generate subject
      const date = moment.tz('America/New_York').format('MMMM D, YYYY');
      const subject = `MIDAS Daily Regime Summary - ${date}`;

      // 8. Send email
      logger.info('Sending daily regime summary email', {
        type: 'regime_summary_send_start'
      });

      const emailResult = await this.sendEmail(this.emailType, subject, emailContent);
      const duration = Date.now() - startTime;

      // 9. Build result object
      const result = {
        success: emailResult.success,
        emailSent: emailResult.success,
        skipped: emailResult.skipped || false,
        messageId: emailResult.messageId,
        duration,
        emailType: this.emailType,
        flowId: jobData.flowId,
        summary: {
          totalRecords: summaryData.totals.totalRecords,
          uniqueCombinations: summaryData.totals.uniqueCombinations,
          regimeChanges: summaryData.totals.regimeChanges
        },
        correlationId
      };

      // 10. Track metrics
      await this.trackMetrics(result);

      logger.info('Daily regime summary email processed successfully', {
        type: 'regime_summary_process_complete',
        success: result.success,
        duration,
        correlationId
      });

      return result;

    } catch (error) {
      const duration = Date.now() - startTime;
      
      logger.error('Error processing daily regime summary email', {
        type: 'regime_summary_process_error',
        error: error.message,
        stack: error.stack,
        duration,
        correlationId
      });

      // Track error metrics
      await this.trackMetrics({
        success: false,
        duration,
        error: error.message
      });

      throw error;
    } finally {
      logger.setCorrelationId(null);
    }
  }
}

module.exports = DailyRegimeSummaryProcessor;
