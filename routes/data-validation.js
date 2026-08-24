/**
 * Data Validation Routes
 * Phase 3.1: Massive Daily Data Validation
 * Phase 3.2: Complete Critical Data Tables Validation
 * Phase 1.3: Added authentication to all routes
 */

const express = require('express');
const router = express.Router();
const { userAuth } = require('../config/authConfig');
const pool = require('../config/dbConfig');
const moment = require('moment-timezone');
const os = require('os');
const validationConfig = require('../jobs/providers/data-validation/validation-config.json');

// Phase 1.3: Apply authentication to all routes
router.use(userAuth);

// Test route to verify routing is working
router.get('/api/data-validation/test', (req, res) => {
  console.log('[DATA-VALIDATION] Test route called');
  res.json({ success: true, message: 'Data validation routes are working' });
});

/**
 * GET /api/data-validation/massive-daily
 * Get validation metrics for Massive daily data collection
 * 
 * Returns comprehensive validation metrics including:
 * - Most recent collection date
 * - High-priority stocks coverage
 * - Days since last collection
 * - Invalid value count
 * - Duplicate rows count
 * - Weekday detection
 */
router.get('/api/data-validation/massive-daily', async (req, res) => {
  try {
    const rawLimit = parseInt(req.query.limit, 10);
    const detailLimit = Number.isInteger(rawLimit) ? Math.min(Math.max(rawLimit, 10), 500) : 100;

    const summaryQuery = `
      SELECT 
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE error_code = 'OK') AS ok_count,
        COUNT(*) FILTER (WHERE error_code = 'MISSING_DAYS') AS missing_days_count,
        COUNT(*) FILTER (WHERE error_code = 'DUPLICATES_FOUND') AS duplicates_count,
        COUNT(*) FILTER (WHERE error_code = 'DATA_ANOMALIES') AS anomalies_count,
        COUNT(*) FILTER (WHERE error_code = 'STALE_DATA') AS stale_count,
        COUNT(*) FILTER (WHERE error_code = 'NO_DATA') AS no_data_count,
        MAX(created_at) AS last_validation_date,
        AVG(percentage) AS average_completeness,
        MIN(percentage) AS lowest_completeness,
        SUM(gap_days_count) AS total_gap_days,
        SUM(duplicate_count) AS total_duplicate_rows,
        SUM(anomaly_count) AS total_anomaly_rows
      FROM data_validation_massive
    `;

    const detailQuery = `
      SELECT
        d.stock_id,
        sd.ticker,
        d.start_ingestion_date,
        d.end_ingestion_date,
        d.expected_trading_days,
        d.days_with_data,
        d.percentage,
        d.gap_days_count,
        d.duplicate_rows,
        d.duplicate_count,
        d.recency_lag_days,
        d.anomaly_count,
        d.total_volume,
        d.error_code,
        d.notes,
        d.validation_date
      FROM data_validation_massive d
      INNER JOIN stock_data sd ON sd.id = d.stock_id
      ORDER BY
        CASE d.error_code
          WHEN 'MISSING_DAYS' THEN 1
          WHEN 'DUPLICATES_FOUND' THEN 2
          WHEN 'DATA_ANOMALIES' THEN 3
          WHEN 'STALE_DATA' THEN 4
          WHEN 'NO_DATA' THEN 5
          ELSE 6
        END,
        d.percentage ASC NULLS LAST,
        sd.ticker ASC
      LIMIT $1
    `;

    const recencyQuery = `
      SELECT
        MAX(end_ingestion_date) AS latest_trade_date
      FROM data_validation_massive
    `;

    const expectedTradeQuery = `
      SELECT MAX(trade_date) AS latest_calendar_date
      FROM market_calendar
      WHERE is_open = true
    `;

    const topGapsQuery = `
      SELECT
        d.stock_id,
        sd.ticker,
        d.gap_days_count,
        d.percentage
      FROM data_validation_massive d
      INNER JOIN stock_data sd ON sd.id = d.stock_id
      WHERE d.gap_days_count > 0
      ORDER BY d.gap_days_count DESC, d.percentage ASC
      LIMIT 5
    `;

    const [
      summaryResult,
      detailResult,
      recencyResult,
      expectedResult,
      topGapsResult
    ] = await Promise.all([
      pool.query(summaryQuery),
      pool.query(detailQuery, [detailLimit]),
      pool.query(recencyQuery),
      pool.query(expectedTradeQuery),
      pool.query(topGapsQuery)
    ]);

    const summaryRow = summaryResult.rows[0] || null;
    const recencyRow = recencyResult.rows[0] || {};
    const expectedRow = expectedResult.rows[0] || {};
    const topGapsRows = topGapsResult.rows || [];

    const formatDate = (date) => {
      if (!date) return null;
      return moment(date).tz('America/New_York').format('YYYY-MM-DD');
    };

    const detailRows = (detailResult.rows || []).map((row) => ({
      stockId: row.stock_id,
      ticker: row.ticker,
      startIngestionDate: formatDate(row.start_ingestion_date),
      endIngestionDate: formatDate(row.end_ingestion_date),
      expectedTradingDays: row.expected_trading_days !== null ? parseInt(row.expected_trading_days, 10) : null,
      daysWithData: row.days_with_data !== null ? parseInt(row.days_with_data, 10) : null,
      percentage: row.percentage !== null ? Number(row.percentage).toFixed(2) : null,
      gapDaysCount: row.gap_days_count !== null ? parseInt(row.gap_days_count, 10) : 0,
      duplicateRows: row.duplicate_rows === true,
      duplicateCount: row.duplicate_count !== null ? parseInt(row.duplicate_count, 10) : 0,
      recencyLagDays: row.recency_lag_days !== null ? parseInt(row.recency_lag_days, 10) : 0,
      anomalyCount: row.anomaly_count !== null ? parseInt(row.anomaly_count, 10) : 0,
      totalVolume: row.total_volume,
      errorCode: row.error_code || 'UNKNOWN',
      notes: row.notes || null,
      validationDate: formatDate(row.validation_date)
    }));

    const latestTradeDate = recencyRow.latest_trade_date ? formatDate(recencyRow.latest_trade_date) : null;
    const latestExpectedDate = expectedRow.latest_calendar_date
      ? formatDate(expectedRow.latest_calendar_date)
      : latestTradeDate;

    const computeLagDays = () => {
      if (!latestExpectedDate || !latestTradeDate) return null;
      const expected = moment.tz(latestExpectedDate, 'YYYY-MM-DD', 'America/New_York').startOf('day');
      const actual = moment.tz(latestTradeDate, 'YYYY-MM-DD', 'America/New_York').startOf('day');
      return Math.max(0, expected.diff(actual, 'days'));
    };

    const recencyLagDays = computeLagDays();

    const recencyStatus = (() => {
      if (recencyLagDays === null) return 'unknown';
      if (recencyLagDays === 0) return 'healthy';
      if (recencyLagDays <= 2) return 'warning';
      return 'critical';
    })();

    const recency = {
      latestTradeDate,
      latestExpectedDate,
      lagDays: recencyLagDays,
      status: recencyStatus
    };

    // Calculate health status based on average completeness
    const calculateHealthStatus = (avgCompleteness) => {
      if (avgCompleteness === null || avgCompleteness === undefined) {
        return { status: 'unknown', averageCompleteness: null };
      }
      const avg = Number(avgCompleteness);
      const minPercentage = validationConfig.completeness.minPercentage || 95.0;
      const warnPercentage = validationConfig.completeness.warnPercentage || 98.0;
      
      if (avg >= warnPercentage) {
        return { status: 'healthy', averageCompleteness: avg };
      } else if (avg >= minPercentage) {
        return { status: 'warning', averageCompleteness: avg };
      } else {
        return { status: 'failure', averageCompleteness: avg };
      }
    };

    if (!summaryRow) {
      const healthStatus = calculateHealthStatus(null);
      return res.json({
        success: true,
        data: {
          totals: {
            total: 0,
            okCount: 0,
            missingDaysCount: 0,
            duplicatesCount: 0,
            anomaliesCount: 0,
            staleCount: 0,
            noDataCount: 0
          },
          averageCompleteness: null,
          lowestCompleteness: null,
          lastValidationDate: null,
          healthStatus,
          recency,
          topGaps: [],
          rows: []
        }
      });
    }

    const totals = {
      total: parseInt(summaryRow.total, 10) || 0,
      okCount: parseInt(summaryRow.ok_count, 10) || 0,
      missingDaysCount: parseInt(summaryRow.missing_days_count, 10) || 0,
      duplicatesCount: parseInt(summaryRow.duplicates_count, 10) || 0,
      anomaliesCount: parseInt(summaryRow.anomalies_count, 10) || 0,
      staleCount: parseInt(summaryRow.stale_count, 10) || 0,
      noDataCount: parseInt(summaryRow.no_data_count, 10) || 0,
      totalGapDays: parseInt(summaryRow.total_gap_days, 10) || 0,
      totalDuplicateRows: parseInt(summaryRow.total_duplicate_rows, 10) || 0,
      totalAnomalyRows: parseInt(summaryRow.total_anomaly_rows, 10) || 0
    };

    const topGapsFromDetails = detailRows
      .filter(row => row.gapDaysCount > 0)
      .sort((a, b) => b.gapDaysCount - a.gapDaysCount)
      .slice(0, 5);

    const topGapsFromQuery = topGapsRows.map((row) => ({
      stockId: row.stock_id,
      ticker: row.ticker,
      gapDaysCount: parseInt(row.gap_days_count, 10) || 0,
      percentage: row.percentage !== null ? Number(row.percentage).toFixed(2) : null
    }));

    const averageCompleteness = summaryRow.average_completeness !== null ? Number(summaryRow.average_completeness) : null;
    const healthStatus = calculateHealthStatus(averageCompleteness);

    res.json({
      success: true,
      data: {
        totals,
        averageCompleteness: averageCompleteness !== null ? averageCompleteness.toFixed(2) : null,
        lowestCompleteness: summaryRow.lowest_completeness !== null ? Number(summaryRow.lowest_completeness).toFixed(2) : null,
        lastValidationDate: formatDate(summaryRow.last_validation_date),
        healthStatus,
        topGaps: topGapsFromQuery.length ? topGapsFromQuery : topGapsFromDetails,
        recency,
        rows: detailRows,
        limit: detailLimit
      }
    });
  } catch (error) {
    console.error('Error fetching massive daily validation summary:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/data-validation/massive-daily/distributions
 * Get distribution data for start_ingestion_date, end_ingestion_date, and percentage fields
 * 
 * Returns distribution data for stacked bar charts:
 * - Start Ingestion Date Distribution (grouped by date, formatted as MM/DD/YYYY)
 * - End Ingestion Date Distribution (grouped by date, formatted as MM/DD/YYYY)
 * - Percentage Distribution (rounded to nearest 0.5, values < 2% grouped as "Other")
 */
router.get('/api/data-validation/massive-daily/distributions', async (req, res) => {
  try {
    // Format date as MM/DD/YYYY in EST timezone
    const formatDateMMDDYYYY = (date) => {
      if (!date) return null;
      return moment(date).tz('America/New_York').format('MM/DD/YYYY');
    };

    // Start Ingestion Date Distribution
    const startDateQuery = `
      SELECT 
        start_ingestion_date,
        COUNT(*) as count,
        COUNT(*) * 100.0 / (SELECT COUNT(*) FROM data_validation_massive) as percentage
      FROM data_validation_massive
      WHERE start_ingestion_date IS NOT NULL
      GROUP BY start_ingestion_date
      ORDER BY count DESC, start_ingestion_date DESC
    `;

    // End Ingestion Date Distribution
    const endDateQuery = `
      SELECT 
        end_ingestion_date,
        COUNT(*) as count,
        COUNT(*) * 100.0 / (SELECT COUNT(*) FROM data_validation_massive) as percentage
      FROM data_validation_massive
      WHERE end_ingestion_date IS NOT NULL
      GROUP BY end_ingestion_date
      ORDER BY count DESC, end_ingestion_date DESC
    `;

    // Percentage Distribution (rounded to nearest 0.5)
    const percentageQuery = `
      SELECT 
        ROUND(percentage * 2) / 2 as rounded_percentage,
        COUNT(*) as count,
        COUNT(*) * 100.0 / (SELECT COUNT(*) FROM data_validation_massive) as percentage
      FROM data_validation_massive
      WHERE percentage IS NOT NULL
      GROUP BY ROUND(percentage * 2) / 2
      ORDER BY rounded_percentage DESC
    `;

    const [startDateResult, endDateResult, percentageResult] = await Promise.all([
      pool.query(startDateQuery),
      pool.query(endDateQuery),
      pool.query(percentageQuery)
    ]);

    // Process Start Ingestion Date Distribution
    const startIngestionDate = [];
    const startOther = { date: 'Other', count: 0, percentage: 0 };
    
    startDateResult.rows.forEach(row => {
      const count = parseInt(row.count, 10);
      const percentage = Number(row.percentage);
      const date = formatDateMMDDYYYY(row.start_ingestion_date);
      
      if (percentage < 2.0) {
        startOther.count += count;
        startOther.percentage += percentage;
      } else {
        startIngestionDate.push({
          date,
          count,
          percentage: Number(percentage.toFixed(1))
        });
      }
    });
    
    // Sort by count descending (excluding "Other")
    startIngestionDate.sort((a, b) => b.count - a.count);
    
    // Add "Other" category last if it has any values
    if (startOther.count > 0) {
      startIngestionDate.push({
        date: 'Other',
        count: startOther.count,
        percentage: Number(startOther.percentage.toFixed(1))
      });
    }

    // Process End Ingestion Date Distribution
    const endIngestionDate = [];
    const endOther = { date: 'Other', count: 0, percentage: 0 };
    
    endDateResult.rows.forEach(row => {
      const count = parseInt(row.count, 10);
      const percentage = Number(row.percentage);
      const date = formatDateMMDDYYYY(row.end_ingestion_date);
      
      if (percentage < 2.0) {
        endOther.count += count;
        endOther.percentage += percentage;
      } else {
        endIngestionDate.push({
          date,
          count,
          percentage: Number(percentage.toFixed(1))
        });
      }
    });
    
    // Sort by count descending (excluding "Other")
    endIngestionDate.sort((a, b) => b.count - a.count);
    
    // Add "Other" category last if it has any values
    if (endOther.count > 0) {
      endIngestionDate.push({
        date: 'Other',
        count: endOther.count,
        percentage: Number(endOther.percentage.toFixed(1))
      });
    }

    // Process Percentage Distribution
    const percentage = [];
    const percentageOther = { value: 'Other', count: 0, percentage: 0 };
    
    percentageResult.rows.forEach(row => {
      const count = parseInt(row.count, 10);
      const percentageValue = Number(row.rounded_percentage);
      const percentageOfTotal = Number(row.percentage);
      
      if (percentageOfTotal < 2.0) {
        percentageOther.count += count;
        percentageOther.percentage += percentageOfTotal;
      } else {
        percentage.push({
          value: percentageValue,
          count,
          percentage: Number(percentageOfTotal.toFixed(1))
        });
      }
    });
    
    // Sort by value descending (excluding "Other")
    percentage.sort((a, b) => {
      if (a.value === 'Other' || b.value === 'Other') return 0;
      return b.value - a.value;
    });
    
    // Add "Other" category last if it has any values
    if (percentageOther.count > 0) {
      percentage.push({
        value: 'Other',
        count: percentageOther.count,
        percentage: Number(percentageOther.percentage.toFixed(1))
      });
    }

    res.json({
      success: true,
      data: {
        startIngestionDate,
        endIngestionDate,
        percentage
      }
    });
  } catch (error) {
    console.error('Error fetching massive daily validation distributions:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/data-validation/min20-massive
 * Get validation metrics for 20-minute interval Massive data collection
 * 
 * Returns comprehensive validation metrics including:
 * - Most recent collection timestamp/date
 * - Expected records per trading day (~20 intervals)
 * - Coverage of high-priority stocks
 * - OHLC data integrity
 * - Invalid value count
 * - Duplicate rows count
 */
router.get('/api/data-validation/min20-massive', async (req, res) => {
  try {
    const query = `
      WITH last_date AS (
        SELECT MAX(trade_date) as most_recent_date 
        FROM min20_massive_stock_history
      ),
      last_timestamp AS (
        SELECT MAX(timestamp) as most_recent_timestamp
        FROM min20_massive_stock_history
      ),
      high_priority_stocks AS (
        SELECT COUNT(*) as high_priority_total 
        FROM stock_data 
        WHERE high_priority = true
      ),
      collected_stocks AS (
        SELECT COUNT(DISTINCT d.stock_id) as collected_count
        FROM min20_massive_stock_history d
        CROSS JOIN last_date ld
        WHERE d.trade_date = ld.most_recent_date 
          AND EXISTS (
            SELECT 1 FROM stock_data s 
            WHERE s.id::varchar = d.stock_id AND s.high_priority = true
          )
      ),
      missing_stocks AS (
        SELECT COUNT(*) as missing_count
        FROM stock_data s
        WHERE s.high_priority = true
          AND NOT EXISTS (
            SELECT 1 FROM min20_massive_stock_history d
            CROSS JOIN last_date ld
            WHERE d.stock_id = s.id::varchar 
              AND d.trade_date = ld.most_recent_date
          )
      ),
      invalid_values AS (
        SELECT COUNT(*) as invalid_count
        FROM min20_massive_stock_history d
        CROSS JOIN last_date ld
        WHERE d.trade_date = ld.most_recent_date
          AND (d.high < d.low OR d.volume < 0 OR d.high IS NULL OR d.low IS NULL OR d.close IS NULL)
      ),
      duplicate_rows AS (
        SELECT 
          COUNT(*) - COUNT(DISTINCT (stock_id, timestamp)) as duplicate_count
        FROM min20_massive_stock_history d
        CROSS JOIN last_date ld
        WHERE d.trade_date = ld.most_recent_date
      ),
      records_per_day AS (
        SELECT 
          COUNT(*) / NULLIF(COUNT(DISTINCT trade_date), 0) as avg_records_per_day
        FROM min20_massive_stock_history d
        CROSS JOIN last_date ld
        WHERE d.trade_date = ld.most_recent_date
      )
      SELECT 
        ld.most_recent_date,
        lt.most_recent_timestamp,
        hps.high_priority_total,
        cs.collected_count as correctly_ingested_count,
        ms.missing_count,
        (cs.collected_count * 100.0 / NULLIF(hps.high_priority_total, 0)) as coverage_percentage,
        CURRENT_DATE - ld.most_recent_date as days_since_last_collection,
        CASE
          WHEN CURRENT_DATE - ld.most_recent_date = 0 THEN 'fresh'
          WHEN CURRENT_DATE - ld.most_recent_date <= 1 AND EXTRACT(DOW FROM CURRENT_DATE) BETWEEN 1 AND 5 THEN 'fresh'
          WHEN CURRENT_DATE - ld.most_recent_date > 1 AND EXTRACT(DOW FROM CURRENT_DATE) BETWEEN 1 AND 5 THEN 'critical'
          ELSE 'stale'
        END as freshness_status,
        COALESCE(iv.invalid_count, 0) as invalid_count,
        COALESCE(dr.duplicate_count, 0) as duplicate_count,
        COALESCE(rpd.avg_records_per_day, 0) as avg_records_per_day,
        CASE
          WHEN COALESCE(iv.invalid_count, 0) = 0 AND ms.missing_count = 0 THEN 'passing'
          WHEN (COALESCE(iv.invalid_count, 0) * 100.0 / NULLIF(cs.collected_count, 0)) < 5.0 AND ms.missing_count < 5 THEN 'warning'
          ELSE 'failure'
        END as validation_status
      FROM last_date ld
      CROSS JOIN last_timestamp lt
      CROSS JOIN high_priority_stocks hps
      CROSS JOIN collected_stocks cs
      CROSS JOIN missing_stocks ms
      CROSS JOIN invalid_values iv
      CROSS JOIN duplicate_rows dr
      CROSS JOIN records_per_day rpd
    `;

    const result = await pool.query(query);

    if (!result.rows || result.rows.length === 0 || !result.rows[0].most_recent_date) {
      return res.json({
        success: true,
        data: {
          mostRecentDate: null,
          mostRecentTimestamp: null,
          highPriorityTotal: 0,
          correctlyIngestedCount: 0,
          missingCount: 0,
          highPriorityCoverage: null,
          daysSinceLastCollection: null,
          freshnessStatus: 'no-data',
          invalidValueCount: 0,
          duplicateRowCount: 0,
          avgRecordsPerDay: 0,
          validationStatus: 'no-data'
        }
      });
    }

    const data = result.rows[0];

    let lastCollectionDateFormatted = null;
    if (data.most_recent_date) {
      const dateObj = moment(data.most_recent_date).tz('America/New_York');
      lastCollectionDateFormatted = dateObj.format('dddd, MMMM D, YYYY');
    }

    let daysSinceFormatted = null;
    if (data.days_since_last_collection !== null) {
      if (data.days_since_last_collection === 0) {
        daysSinceFormatted = 'Today';
      } else if (data.days_since_last_collection === 1) {
        daysSinceFormatted = '1 day';
      } else {
        daysSinceFormatted = `${data.days_since_last_collection} days`;
      }
    }

    res.json({
      success: true,
      data: {
        mostRecentDate: data.most_recent_date ? data.most_recent_date.toISOString().split('T')[0] : null,
        mostRecentTimestamp: data.most_recent_timestamp ? parseInt(data.most_recent_timestamp, 10) : null,
        highPriorityTotal: parseInt(data.high_priority_total, 10) || 0,
        correctlyIngestedCount: parseInt(data.correctly_ingested_count, 10) || 0,
        missingCount: parseInt(data.missing_count, 10) || 0,
        highPriorityCoverage: data.coverage_percentage !== null && data.coverage_percentage !== undefined ? parseFloat(data.coverage_percentage) : null,
        lastCollectionDateFormatted: lastCollectionDateFormatted,
        daysSinceLastCollection: parseInt(data.days_since_last_collection, 10) || null,
        daysSinceFormatted: daysSinceFormatted,
        freshnessStatus: data.freshness_status || 'unknown',
        invalidValueCount: parseInt(data.invalid_count, 10) || 0,
        duplicateRowCount: parseInt(data.duplicate_count, 10) || 0,
        avgRecordsPerDay: data.avg_records_per_day ? parseFloat(data.avg_records_per_day.toFixed(1)) : 0,
        validationStatus: data.validation_status || 'unknown'
      }
    });
  } catch (error) {
    console.error('Error fetching min20 massive validation:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * Legacy alias for polygon 20-min validation (uses Massive data under the hood).
 */
router.get('/api/data-validation/min20-polygon', async (req, res) => {
  res.json({
    success: true,
    data: {
      mostRecentDate: null,
      mostRecentTimestamp: null,
      highPriorityTotal: 0,
      correctlyIngestedCount: 0,
      missingCount: 0,
      highPriorityCoverage: null,
      daysSinceLastCollection: null,
      freshnessStatus: 'no-data',
      invalidValueCount: 0,
      duplicateRowCount: 0,
      avgRecordsPerDay: 0,
      validationStatus: 'no-data'
    }
  });
});

/**
 * GET /api/data-validation/stock-data
 * Get validation metrics for stock_data table
 * 
 * Returns comprehensive validation metrics including:
 * - Total active stocks count
 * - High-priority stocks count
 * - Missing required fields (ticker, name, market)
 * - Processing flags validation
 * - Stale processing dates
 * - Rank values validation
 * - Duplicate tickers
 */
router.get('/api/data-validation/stock-data', async (req, res) => {
  try {
    const query = `
      WITH total_stocks AS (
        SELECT COUNT(*) as total_count 
        FROM stock_data
        WHERE exclude = false OR exclude IS NULL
      ),
      high_priority_stocks AS (
        SELECT COUNT(*) as high_priority_total 
        FROM stock_data 
        WHERE high_priority = true
      ),
      missing_fields AS (
        SELECT COUNT(*) as missing_count
        FROM stock_data
        WHERE ticker IS NULL OR name IS NULL OR market IS NULL
      ),
      duplicate_tickers AS (
        SELECT COUNT(*) - COUNT(DISTINCT ticker) as duplicate_count
        FROM stock_data
      ),
      stale_daily_dates AS (
        SELECT COUNT(*) as stale_count
        FROM stock_data
        WHERE high_priority = true
          AND daily_last_date IS NOT NULL
          AND (
            (CURRENT_DATE - daily_last_date > 2 AND EXTRACT(DOW FROM CURRENT_DATE) BETWEEN 1 AND 5)
            OR (CURRENT_DATE - daily_last_date > 4)
          )
      ),
      stale_min20_dates AS (
        SELECT COUNT(*) as stale_count
        FROM stock_data
        WHERE high_priority = true
          AND min20_last_date IS NOT NULL
          AND (
            (CURRENT_DATE - min20_last_date > 1 AND EXTRACT(DOW FROM CURRENT_DATE) BETWEEN 1 AND 5)
            OR (CURRENT_DATE - min20_last_date > 3)
          )
      ),
      invalid_ranks AS (
        SELECT COUNT(*) as invalid_count
        FROM stock_data
        WHERE (mar_cap_rank IS NOT NULL AND (mar_cap_rank < 100 OR mar_cap_rank > 999))
           OR (volume_rank IS NOT NULL AND (volume_rank < 100 OR volume_rank > 999))
           OR (price_rank IS NOT NULL AND (price_rank < 100 OR price_rank > 999))
      ),
      unprocessed_daily AS (
        SELECT COUNT(*) as unprocessed_count
        FROM stock_data
        WHERE high_priority = true
          AND (daily_processed = false OR daily_processed IS NULL)
      ),
      unprocessed_min20 AS (
        SELECT COUNT(*) as unprocessed_count
        FROM stock_data
        WHERE high_priority = true
          AND (min20_processed = false OR min20_processed IS NULL)
      )
      SELECT 
        ts.total_count,
        hps.high_priority_total,
        COALESCE(mf.missing_count, 0) as missing_fields_count,
        COALESCE(dt.duplicate_count, 0) as duplicate_tickers_count,
        COALESCE(sdd.stale_count, 0) as stale_daily_count,
        COALESCE(sm20.stale_count, 0) as stale_min20_count,
        COALESCE(ir.invalid_count, 0) as invalid_ranks_count,
        COALESCE(ud.unprocessed_count, 0) as unprocessed_daily_count,
        COALESCE(um20.unprocessed_count, 0) as unprocessed_min20_count,
        CASE
          WHEN COALESCE(mf.missing_count, 0) = 0 
            AND COALESCE(dt.duplicate_count, 0) = 0
            AND COALESCE(sdd.stale_count, 0) = 0
            AND COALESCE(sm20.stale_count, 0) = 0
            AND COALESCE(ir.invalid_count, 0) = 0
            THEN 'passing'
          WHEN COALESCE(mf.missing_count, 0) < 5 
            AND COALESCE(dt.duplicate_count, 0) < 5
            AND COALESCE(sdd.stale_count, 0) < 5
            AND COALESCE(sm20.stale_count, 0) < 5
            AND COALESCE(ir.invalid_count, 0) < 5
            THEN 'warning'
          ELSE 'failure'
        END as validation_status
      FROM total_stocks ts
      CROSS JOIN high_priority_stocks hps
      CROSS JOIN missing_fields mf
      CROSS JOIN duplicate_tickers dt
      CROSS JOIN stale_daily_dates sdd
      CROSS JOIN stale_min20_dates sm20
      CROSS JOIN invalid_ranks ir
      CROSS JOIN unprocessed_daily ud
      CROSS JOIN unprocessed_min20 um20
    `;

    const result = await pool.query(query);

    if (!result.rows || result.rows.length === 0) {
      return res.json({
        success: true,
        data: {
          totalCount: 0,
          highPriorityTotal: 0,
          missingFieldsCount: 0,
          duplicateTickersCount: 0,
          staleDailyCount: 0,
          staleMin20Count: 0,
          invalidRanksCount: 0,
          unprocessedDailyCount: 0,
          unprocessedMin20Count: 0,
          validationStatus: 'no-data'
        }
      });
    }

    const data = result.rows[0];

    res.json({
      success: true,
      data: {
        totalCount: parseInt(data.total_count, 10) || 0,
        highPriorityTotal: parseInt(data.high_priority_total, 10) || 0,
        missingFieldsCount: parseInt(data.missing_fields_count, 10) || 0,
        duplicateTickersCount: parseInt(data.duplicate_tickers_count, 10) || 0,
        staleDailyCount: parseInt(data.stale_daily_count, 10) || 0,
        staleMin20Count: parseInt(data.stale_min20_count, 10) || 0,
        invalidRanksCount: parseInt(data.invalid_ranks_count, 10) || 0,
        unprocessedDailyCount: parseInt(data.unprocessed_daily_count, 10) || 0,
        unprocessedMin20Count: parseInt(data.unprocessed_min20_count, 10) || 0,
        validationStatus: data.validation_status || 'unknown'
      }
    });
  } catch (error) {
    console.error('Error fetching stock data validation:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/data-validation/option-ohlc
 * Get validation metrics for option_ohlc_data table
 * 
 * Returns comprehensive validation metrics including:
 * - Most recent collection date
 * - Coverage of high-priority stocks
 * - OHLC data integrity (high >= low)
 * - Invalid value count
 * - Duplicate rows count
 * - Referential integrity (stock_id exists)
 */
router.get('/api/data-validation/option-ohlc', async (req, res) => {
  try {
    const query = `
      WITH last_date AS (
        SELECT MAX(date_recorded) as most_recent_date 
        FROM option_ohlc_data
      ),
      high_priority_stocks AS (
        SELECT COUNT(*) as high_priority_total 
        FROM stock_data 
        WHERE high_priority = true
      ),
      collected_stocks AS (
        SELECT COUNT(DISTINCT o.stock_id) as collected_count
        FROM option_ohlc_data o
        CROSS JOIN last_date ld
        WHERE o.date_recorded = ld.most_recent_date 
          AND EXISTS (
            SELECT 1 FROM stock_data s 
            WHERE s.id = o.stock_id AND s.high_priority = true
          )
      ),
      missing_stocks AS (
        SELECT COUNT(*) as missing_count
        FROM stock_data s
        WHERE s.high_priority = true
          AND NOT EXISTS (
            SELECT 1 FROM option_ohlc_data o
            CROSS JOIN last_date ld
            WHERE o.stock_id = s.id 
              AND o.date_recorded = ld.most_recent_date
          )
      ),
      invalid_values AS (
        SELECT COUNT(*) as invalid_count
        FROM option_ohlc_data o
        CROSS JOIN last_date ld
        WHERE o.date_recorded = ld.most_recent_date
          AND (o.high_price < o.low_price OR o.high_price IS NULL OR o.low_price IS NULL)
      ),
      duplicate_rows AS (
        SELECT 
          COUNT(*) - COUNT(DISTINCT (stock_id, date_recorded)) as duplicate_count
        FROM option_ohlc_data o
        CROSS JOIN last_date ld
        WHERE o.date_recorded = ld.most_recent_date
      ),
      orphaned_records AS (
        SELECT COUNT(*) as orphaned_count
        FROM option_ohlc_data o
        LEFT JOIN stock_data s ON o.stock_id = s.id
        WHERE s.id IS NULL
      )
      SELECT 
        ld.most_recent_date,
        hps.high_priority_total,
        cs.collected_count as correctly_ingested_count,
        ms.missing_count,
        (cs.collected_count * 100.0 / NULLIF(hps.high_priority_total, 0)) as coverage_percentage,
        CURRENT_DATE - ld.most_recent_date as days_since_last_collection,
        CASE
          WHEN CURRENT_DATE - ld.most_recent_date = 0 THEN 'fresh'
          WHEN CURRENT_DATE - ld.most_recent_date <= 2 AND EXTRACT(DOW FROM CURRENT_DATE) BETWEEN 1 AND 5 THEN 'fresh'
          WHEN CURRENT_DATE - ld.most_recent_date > 2 AND EXTRACT(DOW FROM CURRENT_DATE) BETWEEN 1 AND 5 THEN 'critical'
          ELSE 'stale'
        END as freshness_status,
        COALESCE(iv.invalid_count, 0) as invalid_count,
        COALESCE(dr.duplicate_count, 0) as duplicate_count,
        COALESCE(orphaned.orphaned_count, 0) as orphaned_count,
        CASE
          WHEN COALESCE(iv.invalid_count, 0) = 0 
            AND COALESCE(dr.duplicate_count, 0) = 0
            AND COALESCE(orphaned.orphaned_count, 0) = 0
            THEN 'passing'
          WHEN (COALESCE(iv.invalid_count, 0) * 100.0 / NULLIF(cs.collected_count, 0)) < 5.0
            AND COALESCE(dr.duplicate_count, 0) < 5
            AND COALESCE(orphaned.orphaned_count, 0) < 5
            THEN 'warning'
          ELSE 'failure'
        END as validation_status
      FROM last_date ld
      CROSS JOIN high_priority_stocks hps
      CROSS JOIN collected_stocks cs
      CROSS JOIN missing_stocks ms
      CROSS JOIN invalid_values iv
      CROSS JOIN duplicate_rows dr
      CROSS JOIN orphaned_records AS orphaned
    `;

    const result = await pool.query(query);

    if (!result.rows || result.rows.length === 0 || !result.rows[0].most_recent_date) {
      return res.json({
        success: true,
        data: {
          mostRecentDate: null,
          highPriorityTotal: 0,
          correctlyIngestedCount: 0,
          missingCount: 0,
          highPriorityCoverage: null,
          daysSinceLastCollection: null,
          freshnessStatus: 'no-data',
          invalidValueCount: 0,
          duplicateRowCount: 0,
          orphanedRecordsCount: 0,
          validationStatus: 'no-data'
        }
      });
    }

    const data = result.rows[0];

    let lastCollectionDateFormatted = null;
    if (data.most_recent_date) {
      const dateObj = moment(data.most_recent_date).tz('America/New_York');
      lastCollectionDateFormatted = dateObj.format('dddd, MMMM D, YYYY');
    }

    let daysSinceFormatted = null;
    if (data.days_since_last_collection !== null) {
      if (data.days_since_last_collection === 0) {
        daysSinceFormatted = 'Today';
      } else if (data.days_since_last_collection === 1) {
        daysSinceFormatted = '1 day';
      } else {
        daysSinceFormatted = `${data.days_since_last_collection} days`;
      }
    }

    res.json({
      success: true,
      data: {
        mostRecentDate: data.most_recent_date ? data.most_recent_date.toISOString().split('T')[0] : null,
        highPriorityTotal: parseInt(data.high_priority_total, 10) || 0,
        correctlyIngestedCount: parseInt(data.correctly_ingested_count, 10) || 0,
        missingCount: parseInt(data.missing_count, 10) || 0,
        highPriorityCoverage: data.coverage_percentage !== null && data.coverage_percentage !== undefined ? parseFloat(data.coverage_percentage) : null,
        lastCollectionDateFormatted: lastCollectionDateFormatted,
        daysSinceLastCollection: parseInt(data.days_since_last_collection, 10) || null,
        daysSinceFormatted: daysSinceFormatted,
        freshnessStatus: data.freshness_status || 'unknown',
        invalidValueCount: parseInt(data.invalid_count, 10) || 0,
        duplicateRowCount: parseInt(data.duplicate_count, 10) || 0,
        orphanedRecordsCount: parseInt(data.orphaned_count, 10) || 0,
        validationStatus: data.validation_status || 'unknown'
      }
    });
  } catch (error) {
    console.error('Error fetching option ohlc validation:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/data-validation/option-cycle-dates
 * Get validation metrics for option_cycle_dates table
 * 
 * Returns comprehensive validation metrics including:
 * - Most recent expiration date
 * - Upcoming expiration dates (next 30 days)
 * - Date sequence continuity
 * - Duplicate detection
 * - Coverage completeness
 */
router.get('/api/data-validation/option-cycle-dates', async (req, res) => {
  try {
    const query = `
      WITH last_expiration AS (
        SELECT MAX(third_friday) as most_recent_expiration 
        FROM option_cycle_dates
      ),
      upcoming_expirations AS (
        SELECT COUNT(*) as upcoming_count
        FROM option_cycle_dates
        WHERE third_friday >= CURRENT_DATE 
          AND third_friday <= CURRENT_DATE + INTERVAL '30 days'
      ),
      missing_expirations AS (
        SELECT COUNT(*) as missing_count
        FROM generate_series(
          CURRENT_DATE - INTERVAL '1 year',
          CURRENT_DATE + INTERVAL '6 months',
          '1 month'
        ) as expected_date
        WHERE NOT EXISTS (
          SELECT 1 FROM option_cycle_dates
          WHERE DATE_TRUNC('month', third_friday) = DATE_TRUNC('month', expected_date)
        )
      ),
      duplicate_dates AS (
        SELECT COUNT(*) - COUNT(DISTINCT (year, month)) as duplicate_count
        FROM option_cycle_dates
      ),
      date_gaps AS (
        SELECT COUNT(*) as gap_count
        FROM (
          SELECT 
            third_friday,
            LAG(third_friday) OVER (ORDER BY third_friday) as prev_date,
            CASE 
              WHEN LAG(third_friday) OVER (ORDER BY third_friday) IS NOT NULL 
                THEN third_friday - LAG(third_friday) OVER (ORDER BY third_friday)
              ELSE NULL
            END as days_diff
          FROM option_cycle_dates
          ORDER BY third_friday
        ) gap_check
        WHERE days_diff IS NOT NULL 
          AND days_diff > 35  -- More than ~5 weeks indicates a gap
      )
      SELECT 
        le.most_recent_expiration,
        ue.upcoming_count,
        COALESCE(me.missing_count, 0) as missing_count,
        COALESCE(dd.duplicate_count, 0) as duplicate_count,
        COALESCE(dg.gap_count, 0) as gap_count,
        CURRENT_DATE - le.most_recent_expiration as days_since_last_expiration,
        CASE
          WHEN ue.upcoming_count >= 2 AND COALESCE(me.missing_count, 0) = 0 
            AND COALESCE(dd.duplicate_count, 0) = 0
            AND COALESCE(dg.gap_count, 0) = 0
            THEN 'passing'
          WHEN ue.upcoming_count >= 1 AND COALESCE(me.missing_count, 0) < 3
            AND COALESCE(dd.duplicate_count, 0) < 2
            AND COALESCE(dg.gap_count, 0) < 2
            THEN 'warning'
          ELSE 'failure'
        END as validation_status
      FROM last_expiration le
      CROSS JOIN upcoming_expirations ue
      CROSS JOIN missing_expirations me
      CROSS JOIN duplicate_dates dd
      CROSS JOIN date_gaps dg
    `;

    const result = await pool.query(query);

    if (!result.rows || result.rows.length === 0 || !result.rows[0].most_recent_expiration) {
      return res.json({
        success: true,
        data: {
          mostRecentExpiration: null,
          upcomingExpirationsCount: 0,
          missingCount: 0,
          duplicateCount: 0,
          gapCount: 0,
          daysSinceLastExpiration: null,
          validationStatus: 'no-data'
        }
      });
    }

    const data = result.rows[0];

    let lastExpirationDateFormatted = null;
    if (data.most_recent_expiration) {
      const dateObj = moment(data.most_recent_expiration).tz('America/New_York');
      lastExpirationDateFormatted = dateObj.format('dddd, MMMM D, YYYY');
    }

    let daysSinceFormatted = null;
    if (data.days_since_last_expiration !== null) {
      const days = parseInt(data.days_since_last_expiration, 10);
      if (days === 0) {
        daysSinceFormatted = 'Today';
      } else if (days === 1) {
        daysSinceFormatted = '1 day ago';
      } else {
        daysSinceFormatted = `${days} days ago`;
      }
    }

    res.json({
      success: true,
      data: {
        mostRecentExpiration: data.most_recent_expiration ? data.most_recent_expiration.toISOString().split('T')[0] : null,
        lastExpirationDateFormatted: lastExpirationDateFormatted,
        upcomingExpirationsCount: parseInt(data.upcoming_count, 10) || 0,
        missingCount: parseInt(data.missing_count, 10) || 0,
        duplicateCount: parseInt(data.duplicate_count, 10) || 0,
        gapCount: parseInt(data.gap_count, 10) || 0,
        daysSinceLastExpiration: parseInt(data.days_since_last_expiration, 10) || null,
        daysSinceFormatted: daysSinceFormatted,
        validationStatus: data.validation_status || 'unknown'
      }
    });
  } catch (error) {
    console.error('Error fetching option cycle dates validation:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/data-validation/stock-quality-scores
 * Get validation metrics for stock_quality_scores table
 * 
 * Returns comprehensive validation metrics including:
 * - Coverage: % of high-priority stocks with quality scores
 * - Most recent score calculation date
 * - Score value ranges validation
 * - Missing scores detection
 * - Score freshness validation
 */
router.get('/api/data-validation/stock-quality-scores', async (req, res) => {
  try {
    const query = `
      WITH high_priority_stocks AS (
        SELECT COUNT(*) as total_count
        FROM stock_data
        WHERE high_priority = true AND active = true
      ),
      stocks_with_scores AS (
        SELECT COUNT(DISTINCT s.id) as scored_count
        FROM stock_data s
        INNER JOIN stock_quality_scores sqs ON s.id = sqs.stock_id
        WHERE s.high_priority = true AND s.active = true
      ),
      most_recent_score AS (
        SELECT MAX(date_created) as most_recent_date
        FROM stock_quality_scores
      ),
      missing_scores AS (
        SELECT COUNT(*) as missing_count
        FROM stock_data s
        LEFT JOIN stock_quality_scores sqs ON s.id = sqs.stock_id
        WHERE s.high_priority = true 
          AND s.active = true
          AND sqs.id IS NULL
      ),
      invalid_score_ranges AS (
        SELECT COUNT(*) as invalid_count
        FROM stock_quality_scores sqs
        INNER JOIN stock_data s ON sqs.stock_id = s.id
        WHERE s.high_priority = true
          AND (sqs.quality_score < 0 OR sqs.quality_score > 100)
      ),
      stale_scores AS (
        SELECT COUNT(*) as stale_count
        FROM stock_quality_scores sqs
        INNER JOIN stock_data s ON sqs.stock_id = s.id
        CROSS JOIN most_recent_score mrs
        WHERE s.high_priority = true
          AND s.active = true
          AND mrs.most_recent_date IS NOT NULL
          AND sqs.date_created < mrs.most_recent_date - INTERVAL '7 days'
      )
      SELECT 
        hps.total_count,
        sws.scored_count,
        COALESCE((sws.scored_count * 100.0 / NULLIF(hps.total_count, 0)), 0) as coverage_percentage,
        mrs.most_recent_date,
        COALESCE(ms.missing_count, 0) as missing_count,
        COALESCE(iv.invalid_count, 0) as invalid_count,
        COALESCE(ss.stale_count, 0) as stale_count,
        CASE 
          WHEN mrs.most_recent_date IS NOT NULL THEN CURRENT_DATE - mrs.most_recent_date::date
          ELSE NULL
        END as days_since_last_score,
        CASE
          WHEN COALESCE(sws.scored_count, 0) = 0 THEN 'no_data'
          WHEN COALESCE(ms.missing_count, 0) = 0 
            AND COALESCE(iv.invalid_count, 0) = 0
            AND COALESCE(ss.stale_count, 0) = 0
            AND (sws.scored_count * 100.0 / NULLIF(hps.total_count, 0)) >= 90
            THEN 'passing'
          WHEN (sws.scored_count * 100.0 / NULLIF(hps.total_count, 0)) >= 75
            AND COALESCE(ms.missing_count, 0) < (hps.total_count * 0.1)
            AND COALESCE(iv.invalid_count, 0) = 0
            THEN 'warning'
          ELSE 'failure'
        END as validation_status
      FROM high_priority_stocks hps
      CROSS JOIN stocks_with_scores sws
      CROSS JOIN most_recent_score mrs
      CROSS JOIN missing_scores ms
      CROSS JOIN invalid_score_ranges iv
      CROSS JOIN stale_scores ss
    `;

    const result = await pool.query(query);

    // Handle empty table case
    if (!result.rows || result.rows.length === 0 || result.rows[0].total_count === 0) {
      return res.json({
        success: true,
        data: {
          totalHighPriorityStocks: 0,
          scoredCount: 0,
          coveragePercentage: null,
          mostRecentScoreDate: null,
          missingCount: 0,
          invalidScoreCount: 0,
          staleScoreCount: 0,
          daysSinceLastScore: null,
          validationStatus: 'no_data'
        }
      });
    }

    const data = result.rows[0];
    
    // Format the most recent score date
    let mostRecentDateFormatted = 'N/A';
    if (data.most_recent_date) {
      const dateObj = moment(data.most_recent_date).tz('America/New_York');
      mostRecentDateFormatted = dateObj.format('dddd, MMMM D, YYYY');
    }

    // Format days since last score
    let daysSinceFormatted = 'N/A';
    if (data.days_since_last_score !== null) {
      daysSinceFormatted = `${data.days_since_last_score} ${data.days_since_last_score === 1 ? 'day' : 'days'}`;
    }

    res.json({
      success: true,
      data: {
        totalHighPriorityStocks: parseInt(data.total_count, 10) || 0,
        scoredCount: parseInt(data.scored_count, 10) || 0,
        coveragePercentage: data.coverage_percentage !== null && data.coverage_percentage !== undefined ? parseFloat(data.coverage_percentage) : null,
        mostRecentScoreDate: data.most_recent_date ? data.most_recent_date.toISOString().split('T')[0] : null,
        mostRecentDateFormatted: mostRecentDateFormatted,
        missingCount: parseInt(data.missing_count, 10) || 0,
        invalidScoreCount: parseInt(data.invalid_count, 10) || 0,
        staleScoreCount: parseInt(data.stale_count, 10) || 0,
        daysSinceLastScore: parseInt(data.days_since_last_score, 10) || null,
        daysSinceFormatted: daysSinceFormatted,
        validationStatus: data.validation_status || 'unknown'
      }
    });
  } catch (error) {
    console.error('Error fetching stock quality scores validation:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/data-validation/stock-price-level-scores
 * Get validation metrics for stock_price_level_scores table
 * 
 * Returns comprehensive validation metrics including:
 * - Coverage: % of high-priority stocks with price level scores
 * - Most recent calculation date
 * - Score completeness per stock
 * - Score value ranges validation
 * - Missing scores detection
 */
router.get('/api/data-validation/stock-price-level-scores', async (req, res) => {
  try {
    const query = `
      WITH high_priority_stocks AS (
        SELECT COUNT(*) as total_count
        FROM stock_data
        WHERE high_priority = true AND active = true
      ),
      stocks_with_scores AS (
        SELECT COUNT(DISTINCT s.id) as scored_count
        FROM stock_data s
        INNER JOIN stock_price_level_scores spls ON s.id = spls.stock_id
        WHERE s.high_priority = true AND s.active = true
      ),
      most_recent_score AS (
        SELECT MAX(updated_at) as most_recent_date
        FROM stock_price_level_scores
      ),
      missing_scores AS (
        SELECT COUNT(*) as missing_count
        FROM stock_data s
        LEFT JOIN stock_price_level_scores spls ON s.id = spls.stock_id
        WHERE s.high_priority = true 
          AND s.active = true
          AND spls.price_level_id IS NULL
      ),
      invalid_score_ranges AS (
        SELECT COUNT(*) as invalid_count
        FROM stock_price_level_scores spls
        INNER JOIN stock_data s ON spls.stock_id = s.id
        WHERE s.high_priority = true
          AND (
            spls.price_peak < 0 OR spls.price_peak > 100
            OR spls.price_trough < 0 OR spls.price_trough > 100
            OR spls.volume_score < 0 OR spls.volume_score > 100
            OR spls.shift_in_bias < 0 OR spls.shift_in_bias > 100
            OR spls.moving_averages < 0 OR spls.moving_averages > 100
            OR spls.relative_strength_index < 0 OR spls.relative_strength_index > 100
            OR spls.candlestick_patterns < 0 OR spls.candlestick_patterns > 100
            OR spls.gap_score < 0 OR spls.gap_score > 100
          )
      ),
      incomplete_scores AS (
        SELECT COUNT(DISTINCT spls.stock_id) as incomplete_count
        FROM stock_price_level_scores spls
        INNER JOIN stock_data s ON spls.stock_id = s.id
        WHERE s.high_priority = true
          AND (
            spls.price_peak IS NULL
            OR spls.price_trough IS NULL
            OR spls.volume_score IS NULL
          )
      )
      SELECT 
        hps.total_count,
        sws.scored_count,
        COALESCE((sws.scored_count * 100.0 / NULLIF(hps.total_count, 0)), 0) as coverage_percentage,
        mrs.most_recent_date,
        COALESCE(ms.missing_count, 0) as missing_count,
        COALESCE(iv.invalid_count, 0) as invalid_count,
        COALESCE(incs.incomplete_count, 0) as incomplete_count,
        CASE 
          WHEN mrs.most_recent_date IS NOT NULL THEN CURRENT_DATE - mrs.most_recent_date::date
          ELSE NULL
        END as days_since_last_score,
        CASE
          WHEN COALESCE(sws.scored_count, 0) = 0 THEN 'no_data'
          WHEN COALESCE(ms.missing_count, 0) = 0 
            AND COALESCE(iv.invalid_count, 0) = 0
            AND COALESCE(incs.incomplete_count, 0) = 0
            AND (sws.scored_count * 100.0 / NULLIF(hps.total_count, 0)) >= 90
            THEN 'passing'
          WHEN (sws.scored_count * 100.0 / NULLIF(hps.total_count, 0)) >= 75
            AND COALESCE(ms.missing_count, 0) < (hps.total_count * 0.1)
            AND COALESCE(iv.invalid_count, 0) = 0
            THEN 'warning'
          ELSE 'failure'
        END as validation_status
      FROM high_priority_stocks hps
      CROSS JOIN stocks_with_scores sws
      CROSS JOIN most_recent_score mrs
      CROSS JOIN missing_scores ms
      CROSS JOIN invalid_score_ranges iv
      CROSS JOIN incomplete_scores incs
    `;

    const result = await pool.query(query);

    // Handle empty table case
    if (!result.rows || result.rows.length === 0 || result.rows[0].total_count === 0) {
      return res.json({
        success: true,
        data: {
          totalHighPriorityStocks: 0,
          scoredCount: 0,
          coveragePercentage: null,
          mostRecentScoreDate: null,
          missingCount: 0,
          invalidScoreCount: 0,
          incompleteScoreCount: 0,
          daysSinceLastScore: null,
          validationStatus: 'no_data'
        }
      });
    }

    const data = result.rows[0];
    
    // Format the most recent score date
    let mostRecentDateFormatted = 'N/A';
    if (data.most_recent_date) {
      const dateObj = moment(data.most_recent_date).tz('America/New_York');
      mostRecentDateFormatted = dateObj.format('dddd, MMMM D, YYYY');
    }

    // Format days since last score
    let daysSinceFormatted = 'N/A';
    if (data.days_since_last_score !== null) {
      daysSinceFormatted = `${data.days_since_last_score} ${data.days_since_last_score === 1 ? 'day' : 'days'}`;
    }

    res.json({
      success: true,
      data: {
        totalHighPriorityStocks: parseInt(data.total_count, 10) || 0,
        scoredCount: parseInt(data.scored_count, 10) || 0,
        coveragePercentage: data.coverage_percentage !== null && data.coverage_percentage !== undefined ? parseFloat(data.coverage_percentage) : null,
        mostRecentScoreDate: data.most_recent_date ? data.most_recent_date.toISOString().split('T')[0] : null,
        mostRecentDateFormatted: mostRecentDateFormatted,
        missingCount: parseInt(data.missing_count, 10) || 0,
        invalidScoreCount: parseInt(data.invalid_count, 10) || 0,
        incompleteScoreCount: parseInt(data.incomplete_count, 10) || 0,
        daysSinceLastScore: parseInt(data.days_since_last_score, 10) || null,
        daysSinceFormatted: daysSinceFormatted,
        validationStatus: data.validation_status || 'unknown'
      }
    });
  } catch (error) {
    console.error('Error fetching stock price level scores validation:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/data-validation/stock-price-buckets
 * Get validation metrics for stock_price_buckets table
 * 
 * Returns comprehensive validation metrics including:
 * - Records per stock (expected bucket count)
 * - Price bucket value ranges validation (no negative values)
 * - Missing buckets for expected price ranges
 * - Volume data completeness
 * - Most recent update date
 */
router.get('/api/data-validation/stock-price-buckets', async (req, res) => {
  try {
    const query = `
      WITH high_priority_stocks AS (
        SELECT COUNT(*) as total_count
        FROM stock_data
        WHERE high_priority = true AND active = true
      ),
      stocks_with_buckets AS (
        SELECT COUNT(DISTINCT s.id) as bucketed_count
        FROM stock_data s
        INNER JOIN stock_price_buckets spb ON s.id = spb.stock_id
        WHERE s.high_priority = true AND s.active = true
      ),
      most_recent_bucket AS (
        SELECT MAX(created_at) as most_recent_date
        FROM stock_price_buckets
      ),
      missing_buckets AS (
        SELECT COUNT(*) as missing_count
        FROM stock_data s
        LEFT JOIN stock_price_buckets spb ON s.id = spb.stock_id
        WHERE s.high_priority = true 
          AND s.active = true
          AND spb.id IS NULL
      ),
      invalid_values AS (
        SELECT COUNT(*) as invalid_count
        FROM stock_price_buckets spb
        INNER JOIN stock_data s ON spb.stock_id = s.id
        WHERE s.high_priority = true
          AND (
            spb.bucket_start < 0
            OR spb.bucket_end < 0
            OR spb.total_volume < 0
            OR spb.bucket_start > spb.bucket_end
          )
      ),
      missing_volume_data AS (
        SELECT COUNT(*) as missing_volume_count
        FROM stock_price_buckets spb
        INNER JOIN stock_data s ON spb.stock_id = s.id
        WHERE s.high_priority = true
          AND (
            spb.total_volume IS NULL
            OR spb.vwap IS NULL
          )
      ),
      avg_buckets_per_stock AS (
        SELECT COALESCE(AVG(bucket_count), 0) as avg_buckets
        FROM (
          SELECT spb.stock_id, COUNT(*) as bucket_count
          FROM stock_price_buckets spb
          INNER JOIN stock_data s ON spb.stock_id = s.id
          WHERE s.high_priority = true AND s.active = true
          GROUP BY spb.stock_id
        ) bucket_counts
      )
      SELECT 
        hps.total_count,
        swb.bucketed_count,
        COALESCE((swb.bucketed_count * 100.0 / NULLIF(hps.total_count, 0)), 0) as coverage_percentage,
        mrb.most_recent_date,
        COALESCE(ms.missing_count, 0) as missing_count,
        COALESCE(iv.invalid_count, 0) as invalid_count,
        COALESCE(mvd.missing_volume_count, 0) as missing_volume_count,
        COALESCE(abps.avg_buckets, 0) as avg_buckets_per_stock,
        CASE 
          WHEN mrb.most_recent_date IS NOT NULL THEN CURRENT_DATE - mrb.most_recent_date::date
          ELSE NULL
        END as days_since_last_update,
        CASE
          WHEN COALESCE(swb.bucketed_count, 0) = 0 THEN 'no_data'
          WHEN COALESCE(ms.missing_count, 0) = 0 
            AND COALESCE(iv.invalid_count, 0) = 0
            AND COALESCE(mvd.missing_volume_count, 0) = 0
            AND (swb.bucketed_count * 100.0 / NULLIF(hps.total_count, 0)) >= 90
            THEN 'passing'
          WHEN (swb.bucketed_count * 100.0 / NULLIF(hps.total_count, 0)) >= 75
            AND COALESCE(ms.missing_count, 0) < (hps.total_count * 0.1)
            AND COALESCE(iv.invalid_count, 0) = 0
            THEN 'warning'
          ELSE 'failure'
        END as validation_status
      FROM high_priority_stocks hps
      CROSS JOIN stocks_with_buckets swb
      CROSS JOIN most_recent_bucket mrb
      CROSS JOIN missing_buckets ms
      CROSS JOIN invalid_values iv
      CROSS JOIN missing_volume_data mvd
      CROSS JOIN avg_buckets_per_stock abps
    `;

    const result = await pool.query(query);

    // Handle empty table case
    if (!result.rows || result.rows.length === 0 || result.rows[0].total_count === 0) {
      return res.json({
        success: true,
        data: {
          totalHighPriorityStocks: 0,
          bucketedCount: 0,
          coveragePercentage: null,
          mostRecentUpdateDate: null,
          missingCount: 0,
          invalidValueCount: 0,
          missingVolumeCount: 0,
          avgBucketsPerStock: 0,
          daysSinceLastUpdate: null,
          validationStatus: 'no_data'
        }
      });
    }

    const data = result.rows[0];
    
    // Format the most recent update date
    let mostRecentDateFormatted = 'N/A';
    if (data.most_recent_date) {
      const dateObj = moment(data.most_recent_date).tz('America/New_York');
      mostRecentDateFormatted = dateObj.format('dddd, MMMM D, YYYY');
    }

    // Format days since last update
    let daysSinceFormatted = 'N/A';
    if (data.days_since_last_update !== null) {
      daysSinceFormatted = `${data.days_since_last_update} ${data.days_since_last_update === 1 ? 'day' : 'days'}`;
    }

    res.json({
      success: true,
      data: {
        totalHighPriorityStocks: parseInt(data.total_count, 10) || 0,
        bucketedCount: parseInt(data.bucketed_count, 10) || 0,
        coveragePercentage: data.coverage_percentage !== null && data.coverage_percentage !== undefined ? parseFloat(data.coverage_percentage) : null,
        mostRecentUpdateDate: data.most_recent_date ? data.most_recent_date.toISOString().split('T')[0] : null,
        mostRecentDateFormatted: mostRecentDateFormatted,
        missingCount: parseInt(data.missing_count, 10) || 0,
        invalidValueCount: parseInt(data.invalid_count, 10) || 0,
        missingVolumeCount: parseInt(data.missing_volume_count, 10) || 0,
        avgBucketsPerStock: parseFloat(data.avg_buckets_per_stock) || 0,
        daysSinceLastUpdate: parseInt(data.days_since_last_update, 10) || null,
        daysSinceFormatted: daysSinceFormatted,
        validationStatus: data.validation_status || 'unknown'
      }
    });
  } catch (error) {
    console.error('Error fetching stock price buckets validation:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/data-validation/stock-patterns
 * Get validation metrics for stock_patterns table
 * 
 * Returns comprehensive validation metrics including:
 * - Pattern detection freshness
 * - Pattern type distribution
 * - Date range validity (start_date <= end_date)
 * - Confirmed vs. unconfirmed pattern ratio
 * - Missing patterns for high-priority stocks
 */
router.get('/api/data-validation/stock-patterns', async (req, res) => {
  try {
    const query = `
      WITH high_priority_stocks AS (
        SELECT COUNT(*) as total_count
        FROM stock_data
        WHERE high_priority = true AND active = true
      ),
      stocks_with_patterns AS (
        SELECT COUNT(DISTINCT s.id) as pattern_count
        FROM stock_data s
        INNER JOIN stock_patterns sp ON s.id = sp.stock_id
        WHERE s.high_priority = true AND s.active = true
      ),
      most_recent_pattern AS (
        SELECT MAX(created_at) as most_recent_date
        FROM stock_patterns
      ),
      missing_patterns AS (
        SELECT COUNT(*) as missing_count
        FROM stock_data s
        LEFT JOIN stock_patterns sp ON s.id = sp.stock_id
        WHERE s.high_priority = true 
          AND s.active = true
          AND sp.pattern_id IS NULL
      ),
      invalid_date_ranges AS (
        SELECT COUNT(*) as invalid_count
        FROM stock_patterns sp
        INNER JOIN stock_data s ON sp.stock_id = s.id
        WHERE s.high_priority = true
          AND sp.start_date > sp.end_date
      ),
      pattern_type_distribution AS (
        SELECT pattern_type, COUNT(*) as type_count
        FROM stock_patterns sp
        INNER JOIN stock_data s ON sp.stock_id = s.id
        WHERE s.high_priority = true
        GROUP BY pattern_type
      ),
      confirmed_patterns AS (
        SELECT COUNT(*) as confirmed_count
        FROM stock_patterns sp
        INNER JOIN stock_data s ON sp.stock_id = s.id
        WHERE s.high_priority = true
          AND sp.confirmed = true
      ),
      unconfirmed_patterns AS (
        SELECT COUNT(*) as unconfirmed_count
        FROM stock_patterns sp
        INNER JOIN stock_data s ON sp.stock_id = s.id
        WHERE s.high_priority = true
          AND sp.confirmed = false
      )
      SELECT 
        hps.total_count,
        swp.pattern_count,
        COALESCE((swp.pattern_count * 100.0 / NULLIF(hps.total_count, 0)), 0) as coverage_percentage,
        mrp.most_recent_date,
        COALESCE(ms.missing_count, 0) as missing_count,
        COALESCE(idr.invalid_count, 0) as invalid_count,
        COALESCE(cp.confirmed_count, 0) as confirmed_count,
        COALESCE(up.unconfirmed_count, 0) as unconfirmed_count,
        CASE 
          WHEN mrp.most_recent_date IS NOT NULL THEN CURRENT_DATE - mrp.most_recent_date::date
          ELSE NULL
        END as days_since_last_pattern,
        CASE
          WHEN COALESCE(swp.pattern_count, 0) = 0 THEN 'no_data'
          WHEN COALESCE(idr.invalid_count, 0) = 0
            AND COALESCE(ms.missing_count, 0) < (hps.total_count * 0.2)
            THEN 'passing'
          WHEN COALESCE(idr.invalid_count, 0) = 0
            AND COALESCE(ms.missing_count, 0) < (hps.total_count * 0.4)
            THEN 'warning'
          ELSE 'failure'
        END as validation_status
      FROM high_priority_stocks hps
      CROSS JOIN stocks_with_patterns swp
      CROSS JOIN most_recent_pattern mrp
      CROSS JOIN missing_patterns ms
      CROSS JOIN invalid_date_ranges idr
      CROSS JOIN confirmed_patterns cp
      CROSS JOIN unconfirmed_patterns up
    `;

    const result = await pool.query(query);

    // Handle empty table case
    if (!result.rows || result.rows.length === 0 || result.rows[0].total_count === 0) {
      return res.json({
        success: true,
        data: {
          totalHighPriorityStocks: 0,
          patternCount: 0,
          coveragePercentage: null,
          mostRecentPatternDate: null,
          missingCount: 0,
          invalidDateRangeCount: 0,
          confirmedCount: 0,
          unconfirmedCount: 0,
          daysSinceLastPattern: null,
          validationStatus: 'no_data'
        }
      });
    }

    const data = result.rows[0];
    
    // Format the most recent pattern date
    let mostRecentDateFormatted = 'N/A';
    if (data.most_recent_date) {
      const dateObj = moment(data.most_recent_date).tz('America/New_York');
      mostRecentDateFormatted = dateObj.format('dddd, MMMM D, YYYY');
    }

    // Format days since last pattern
    let daysSinceFormatted = 'N/A';
    if (data.days_since_last_pattern !== null) {
      daysSinceFormatted = `${data.days_since_last_pattern} ${data.days_since_last_pattern === 1 ? 'day' : 'days'}`;
    }

    res.json({
      success: true,
      data: {
        totalHighPriorityStocks: parseInt(data.total_count, 10) || 0,
        patternCount: parseInt(data.pattern_count, 10) || 0,
        coveragePercentage: data.coverage_percentage !== null && data.coverage_percentage !== undefined ? parseFloat(data.coverage_percentage) : null,
        mostRecentPatternDate: data.most_recent_date ? data.most_recent_date.toISOString().split('T')[0] : null,
        mostRecentDateFormatted: mostRecentDateFormatted,
        missingCount: parseInt(data.missing_count, 10) || 0,
        invalidDateRangeCount: parseInt(data.invalid_count, 10) || 0,
        confirmedCount: parseInt(data.confirmed_count, 10) || 0,
        unconfirmedCount: parseInt(data.unconfirmed_count, 10) || 0,
        daysSinceLastPattern: parseInt(data.days_since_last_pattern, 10) || null,
        daysSinceFormatted: daysSinceFormatted,
        validationStatus: data.validation_status || 'unknown'
      }
    });
  } catch (error) {
    console.error('Error fetching stock patterns validation:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/data-validation/system-metrics
 * Get MIDAS application resource metrics (process memory and database size)
 * Memory shows Node.js process memory (RSS), not system-wide memory
 * Works for both local and AWS environments
 */
router.get('/api/data-validation/system-metrics', async (req, res) => {
  try {
    console.log('[SYSTEM-METRICS] Route called');
    
    // Format memory values
    const formatBytes = (bytes) => {
      if (!bytes || isNaN(bytes)) return '0 MB';
      const gb = bytes / (1024 * 1024 * 1024);
      if (gb >= 1) {
        return `${gb.toFixed(2)} GB`;
      }
      const mb = bytes / (1024 * 1024);
      return `${mb.toFixed(2)} MB`;
    };
    
    // Get MIDAS application memory metrics (Node.js process memory only)
    let memoryData = {};
    try {
      const memUsage = process.memoryUsage();
      const v8 = require('v8');
      const heapStats = v8.getHeapStatistics();
      
      // RSS (Resident Set Size) is the total memory allocated for the process
      const rssMemory = memUsage.rss;
      
      // PM2 is configured with --max-old-space-size=512 (512 MB)
      // The heap_size_limit from V8 reflects the actual limit when this flag is applied
      // It may be slightly higher than 512 MB due to other heap spaces and overhead
      const heapSizeLimit = heapStats.heap_size_limit;
      
      // Use RSS as "used" and heap size limit as "total" for percentage calculation
      // This gives a meaningful view of how much of the available Node.js heap is being used
      const memoryPercentage = heapSizeLimit > 0 
        ? ((rssMemory / heapSizeLimit) * 100).toFixed(1)
        : '0.0';
      
      memoryData = {
        used: formatBytes(rssMemory),
        total: formatBytes(heapSizeLimit),
        percentage: memoryPercentage,
        usedBytes: rssMemory,
        totalBytes: heapSizeLimit,
        // Additional details for debugging
        heapUsed: formatBytes(memUsage.heapUsed),
        heapTotal: formatBytes(memUsage.heapTotal),
        heapUsedBytes: memUsage.heapUsed,
        heapTotalBytes: memUsage.heapTotal,
        // PM2 configured limit (for reference)
        pm2ConfiguredLimit: '512 MB'
      };
    } catch (memoryError) {
      console.error('[SYSTEM-METRICS] Error getting MIDAS application memory metrics:', memoryError);
      memoryData = {
        used: 'Error',
        total: 'Error',
        percentage: '0.0',
        usedBytes: 0,
        totalBytes: 0
      };
    }
    
    // Get database size
    let databaseData = {};
    try {
      const dbSizeQuery = `
        SELECT 
          pg_database_size(current_database()) as current_size,
          pg_size_pretty(pg_database_size(current_database())) as current_size_pretty
      `;
      
      const dbSizeResult = await pool.query(dbSizeQuery);
      
      if (!dbSizeResult.rows || !dbSizeResult.rows[0]) {
        throw new Error('No database size data returned');
      }
      
      const currentDbSizeBytes = parseInt(dbSizeResult.rows[0].current_size, 10);
      const currentDbSizePretty = dbSizeResult.rows[0].current_size_pretty || formatBytes(currentDbSizeBytes);
      
      // Determine available database size based on environment
      // AWS RDS typically has limits based on instance type, but we'll use a reasonable default
      // For local, we can use a larger default or check disk space
      const isProduction = process.env.NODE_ENV === 'production' || 
                          process.env.HOSTNAME === 'production' ||
                          (os.hostname && os.hostname().includes('ip-'));
      
      // AWS RDS db.t3.micro typically has 20GB, db.t3.small has 20GB, etc.
      // Use 20GB as the default for both production and local (can be configured via MAX_DB_SIZE_GB env)
      const maxDbSizeBytes = (parseInt(process.env.MAX_DB_SIZE_GB, 10) || 20) * 1024 * 1024 * 1024;
      
      const dbSizePercentage = maxDbSizeBytes > 0 
        ? ((currentDbSizeBytes / maxDbSizeBytes) * 100).toFixed(1)
        : '0.0';
      const maxDbSizePretty = formatBytes(maxDbSizeBytes);
      
      databaseData = {
        current: currentDbSizePretty,
        max: maxDbSizePretty,
        percentage: dbSizePercentage,
        currentBytes: currentDbSizeBytes,
        maxBytes: maxDbSizeBytes
      };
    } catch (dbError) {
      console.error('[SYSTEM-METRICS] Error getting database metrics:', dbError);
      databaseData = {
        current: 'Error',
        max: 'Error',
        percentage: '0.0',
        currentBytes: 0,
        maxBytes: 0
      };
    }
    
    res.json({
      success: true,
      memory: memoryData,
      database: databaseData
    });
  } catch (error) {
    console.error('[SYSTEM-METRICS] Error fetching system metrics:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Unknown error occurred'
    });
  }
});

module.exports = router;
