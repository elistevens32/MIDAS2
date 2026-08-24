const { dataValidationQueue } = require('../../queues');
const pool = require('../../../config/dbConfig');
const { logger } = require('../../../utils/logger');
const { addJobWithWorkerVerification } = require('../../../utils/workerVerification');
const moment = require('moment-timezone');
const { v4: uuidv4 } = require('uuid');
const validationConfig = require('./validation-config.json');
const alertManager = require('../../../services/alerting/alert-manager');

const PRICE_SPIKE_THRESHOLD_DEFAULT = 0.25; // 25%

const VALIDATION_METRICS_QUERY = `
WITH validation AS (
    SELECT 
    s.id AS stock_id,
      MIN(d.trade_date) AS start_ingestion_date,
      MAX(d.trade_date) AS end_ingestion_date,
      COUNT(d.trade_date) AS total_records,
      COUNT(DISTINCT d.trade_date) AS days_with_data,
    COALESCE(SUM(d.volume)::bigint, 0) AS total_volume,
    COUNT(*) FILTER (
    WHERE (
        ($3::boolean AND (
          d.low IS NULL OR d.high IS NULL OR d.open IS NULL OR d.close IS NULL OR
          d.low > d.high OR d.close > d.high OR d.close < d.low OR
          d.open > d.high OR d.open < d.low
        ))
        OR ($4::boolean AND d.volume < 0)
        OR ($5::boolean AND d.vw IS NOT NULL AND (
          -- VW range check with tolerance - flag only if outside BOTH tolerances
          (d.vw < d.low AND NOT (
            -- Within percentage tolerance (if specified)
            ($6::numeric IS NOT NULL AND (d.low - d.vw) / NULLIF(d.low, 0) <= $6::numeric / 100.0)
            -- OR within absolute tolerance (if specified)
            OR ($7::numeric IS NOT NULL AND (d.low - d.vw) <= $7::numeric)
          ))
          OR (d.vw > d.high AND NOT (
            -- Within percentage tolerance (if specified)
            ($6::numeric IS NOT NULL AND (d.vw - d.high) / NULLIF(d.high, 0) <= $6::numeric / 100.0)
            -- OR within absolute tolerance (if specified)
            OR ($7::numeric IS NOT NULL AND (d.vw - d.high) <= $7::numeric)
          ))
        ))
      )
    ) AS invalid_count
  FROM stock_data s
  LEFT JOIN daily_massive_stock_history d ON d.stock_id = s.id
  WHERE s.high_priority = true
    AND ($1::uuid[] IS NULL OR s.id = ANY($1))
  GROUP BY s.id
)
SELECT
  v.stock_id,
  v.start_ingestion_date,
  v.end_ingestion_date,
  v.total_records,
  v.days_with_data,
  v.total_volume,
  v.invalid_count,
  GREATEST(v.total_records - v.days_with_data, 0) AS duplicate_count,
  (v.total_records - v.days_with_data) > 0 AS duplicate_rows,
  COALESCE(spikes.spike_count, 0) AS spike_count
FROM validation v
LEFT JOIN LATERAL (
  SELECT CASE
    WHEN $2::numeric IS NULL THEN 0
    ELSE (
      SELECT COUNT(*)
    FROM (
      SELECT
          d.trade_date,
          d.close,
          LAG(d.close) OVER (ORDER BY d.trade_date) AS prev_close
        FROM daily_massive_stock_history d
        WHERE d.stock_id = v.stock_id
    ) t
      WHERE t.prev_close IS NOT NULL
        AND t.prev_close <> 0
        AND ABS((t.close - t.prev_close) / t.prev_close) > $2::numeric
    )
  END AS spike_count
) spikes ON true
ORDER BY v.stock_id;
`;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function lowerBound(array, value) {
  let low = 0;
  let high = array.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (array[mid] < value) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

function upperBound(array, value) {
  let low = 0;
  let high = array.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (array[mid] <= value) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

function toStartOfDayMs(date) {
  if (!date) {
    return null;
  }
  return moment(date).tz('America/New_York').startOf('day').valueOf();
}

function addDaysMs(dateMs, days) {
  // Phase 3: Use EST timezone for date calculations
  return moment.tz(dateMs, 'America/New_York').add(days, 'days').startOf('day').valueOf();
}

function countDatesBetween(sortedDatesMs, startMs, endMs) {
  if (startMs === null || endMs === null || !sortedDatesMs.length) {
    return 0;
  }
  if (startMs > endMs) {
    return 0;
  }
  const startIndex = lowerBound(sortedDatesMs, startMs);
  const endIndex = upperBound(sortedDatesMs, endMs);
  return Math.max(0, endIndex - startIndex);
}

function determineExpectedTradingDays(row, calendarDatesMs) {
  if (!row.start_ingestion_date || !row.end_ingestion_date) {
    return 0;
  }

  if (Array.isArray(calendarDatesMs) && calendarDatesMs.length > 0) {
    const startMs = toStartOfDayMs(row.start_ingestion_date);
    const endMs = toStartOfDayMs(row.end_ingestion_date);
    const calendarDays = countDatesBetween(calendarDatesMs, startMs, endMs);
    if (calendarDays > 0) {
      const observedDays = Number(row.days_with_data || 0);
      return Math.max(calendarDays, observedDays);
    }
  }

  // Fallback when calendar data is not available
  return Number(row.days_with_data || 0);
}

function determineRecencyLagDays(row, latestExpectedMs) {
  if (!row.end_ingestion_date || !latestExpectedMs) {
    return 0;
  }

  const endMs = toStartOfDayMs(row.end_ingestion_date);
  if (endMs === null) {
    return 0;
  }

  const differenceMs = latestExpectedMs - endMs;
  if (differenceMs <= 0) {
    return 0;
  }

  return Math.round(differenceMs / MS_PER_DAY);
}

async function buildCalendarContext(client, metricsRows) {
  const calendarDatesMs = [];
  let latestCalendarMs = null;

  const validRanges = metricsRows
    .filter((row) => row.start_ingestion_date && row.end_ingestion_date)
    .map((row) => ({
      startMs: toStartOfDayMs(row.start_ingestion_date),
      endMs: toStartOfDayMs(row.end_ingestion_date)
    }))
    .filter((range) => range.startMs !== null && range.endMs !== null);

  if (validRanges.length) {
    const minStartMs = Math.min(...validRanges.map((range) => range.startMs));
    const maxEndMs = Math.max(...validRanges.map((range) => range.endMs));

    const minStartDate = moment(minStartMs).tz('America/New_York').format('YYYY-MM-DD');
    const maxEndDate = moment(maxEndMs).tz('America/New_York').format('YYYY-MM-DD');

    const calendarResult = await client.query(
      `
        SELECT trade_date
        FROM market_calendar
        WHERE trade_date BETWEEN $1::date AND $2::date
          AND is_open = true
        ORDER BY trade_date
      `,
      [minStartDate, maxEndDate]
    );

    for (const row of calendarResult.rows) {
      const ms = toStartOfDayMs(row.trade_date);
      if (ms !== null) {
        calendarDatesMs.push(ms);
      }
    }

    if (calendarDatesMs.length) {
      latestCalendarMs = calendarDatesMs[calendarDatesMs.length - 1];
    }
  }

  const latestTradeResult = await client.query(
    `SELECT MAX(trade_date) AS max_trade_date FROM daily_massive_stock_history`
  );
  const latestTradeDate = latestTradeResult.rows[0]?.max_trade_date || null;
  const latestTradeMs = latestTradeDate ? toStartOfDayMs(latestTradeDate) : null;

  return {
    calendarDatesMs,
    latestCalendarMs,
    latestTradeMs
  };
}

function determineDuplicateCount(row) {
  const totalRecords = Number(row.total_records || 0);
  const daysWithData = Number(row.days_with_data || 0);
  return Math.max(0, totalRecords - daysWithData);
}

function determineGapDays(expectedTradingDays, daysWithData) {
  if (!expectedTradingDays) {
    return 0;
  }
  return Math.max(0, expectedTradingDays - (daysWithData || 0));
}

function determineCompleteness(expectedTradingDays, daysWithData) {
  if (!expectedTradingDays) {
    return 0;
  }
  if (!daysWithData) {
    return 0;
  }
  return Number(((daysWithData / expectedTradingDays) * 100).toFixed(2));
}

function determineErrorCode(metrics, staleThreshold, anomalyConfig = {}) {
  if (!metrics.start_ingestion_date || !metrics.end_ingestion_date) {
    return 'NO_DATA';
  }

  if (metrics.gap_days_count > 0) {
    return 'MISSING_DAYS';
  }

  if (metrics.duplicate_count > 0) {
    return 'DUPLICATES_FOUND';
  }

  // Severity-based flagging (Option 3)
  // Only flag stocks with anomaly_count >= minAnomalyCountToFlag
  // This filters out minor anomalies (1-4) and only flags significant issues (5+)
  const minAnomalyCount = Number.isFinite(anomalyConfig.minAnomalyCountToFlag) 
    ? Number(anomalyConfig.minAnomalyCountToFlag) 
    : 1;

  if (metrics.anomaly_count > 0) {
    // Only flag as DATA_ANOMALIES if anomaly count meets or exceeds threshold
    // With minAnomalyCountToFlag = 5, stocks with 1-4 anomalies will be marked as OK
    if (metrics.anomaly_count >= minAnomalyCount) {
      return 'DATA_ANOMALIES';
    } else {
      // Minor anomalies below threshold - don't flag as DATA_ANOMALIES
      return 'OK';
    }
  }

  if (metrics.recency_lag_days > (staleThreshold || 0)) {
    return 'STALE_DATA';
  }

  return 'OK';
}

function buildNotes(metrics) {
  const notes = [];

  if (metrics.gap_days_count > 0) {
    notes.push(`missing=${metrics.gap_days_count}`);
  }

  if (metrics.duplicate_count > 0) {
    notes.push(`duplicates=${metrics.duplicate_count}`);
  }

  if (metrics.anomaly_count > 0) {
    notes.push(`anomalies=${metrics.anomaly_count}`);
  }

  if (metrics.recency_lag_days > 0) {
    notes.push(`lag=${metrics.recency_lag_days}`);
  }

  return notes.length ? notes.join('; ') : null;
}

async function fetchValidationMetrics(client, stockIds, {
  priceSpikeThreshold,
  includeOHLCIntegrity,
  includeVolumeCheck,
  includeVWCheck,
  vwTolerancePercent,
  vwToleranceAbsolute
} = {}) {
  const queryParams = [
    stockIds && stockIds.length ? stockIds : null,
    priceSpikeThreshold,
    includeOHLCIntegrity,
    includeVolumeCheck,
    includeVWCheck,
    vwTolerancePercent,
    vwToleranceAbsolute
  ];
  const { rows } = await client.query(VALIDATION_METRICS_QUERY, queryParams);
  return rows;
}

async function persistValidationResults(client, metricsRows) {
  if (!metricsRows.length) {
    return { inserted: 0, updated: 0 };
  }

  const insertValues = [];
  const valueParams = [];

  metricsRows.forEach((row, idx) => {
    const parameterOffset = idx * 16;
    insertValues.push(`($${parameterOffset + 1}, $${parameterOffset + 2}, $${parameterOffset + 3}, $${parameterOffset + 4}, $${parameterOffset + 5}, $${parameterOffset + 6}, $${parameterOffset + 7}, $${parameterOffset + 8}, $${parameterOffset + 9}, $${parameterOffset + 10}, $${parameterOffset + 11}, $${parameterOffset + 12}, $${parameterOffset + 13}, $${parameterOffset + 14}, $${parameterOffset + 15}, $${parameterOffset + 16})`);

    valueParams.push(
      row.id,
      row.stock_id,
      row.validation_date,
      row.start_ingestion_date,
      row.end_ingestion_date,
      row.expected_trading_days,
      row.days_with_data,
      row.percentage,
      row.gap_days_count,
      row.duplicate_rows,
      row.duplicate_count,
      row.recency_lag_days,
      row.anomaly_count,
      row.total_volume,
      row.error_code,
      row.notes
    );
  });

  const upsertQuery = `
    INSERT INTO data_validation_massive (
      id,
      stock_id,
      validation_date,
      start_ingestion_date,
      end_ingestion_date,
      expected_trading_days,
      days_with_data,
      percentage,
      gap_days_count,
      duplicate_rows,
      duplicate_count,
      recency_lag_days,
      anomaly_count,
      total_volume,
      error_code,
      notes
    ) VALUES ${insertValues.join(', ')}
    ON CONFLICT (stock_id) DO UPDATE SET
      validation_date = EXCLUDED.validation_date,
      start_ingestion_date = EXCLUDED.start_ingestion_date,
      end_ingestion_date = EXCLUDED.end_ingestion_date,
      expected_trading_days = EXCLUDED.expected_trading_days,
      days_with_data = EXCLUDED.days_with_data,
      percentage = EXCLUDED.percentage,
      gap_days_count = EXCLUDED.gap_days_count,
      duplicate_rows = EXCLUDED.duplicate_rows,
      duplicate_count = EXCLUDED.duplicate_count,
      recency_lag_days = EXCLUDED.recency_lag_days,
      anomaly_count = EXCLUDED.anomaly_count,
      total_volume = EXCLUDED.total_volume,
      error_code = EXCLUDED.error_code,
      notes = EXCLUDED.notes;
  `;

  await client.query(upsertQuery, valueParams);

  return {
    inserted: metricsRows.length,
    updated: 0 // Upsert doesn't distinguish here, but count reflects processed rows
  };
}

async function processJob(data = {}) {
  const timestamp = moment.tz('America/New_York').toISOString();
  const {
    stockIds = [],
    priceSpikeThreshold: overridePriceSpikeThreshold,
    flowId = null
  } = data;

  let client;
  try {
    client = await pool.connect();
  } catch (error) {
    logger.error('[MASSIVE DATA VALIDATION] Database connection failed', {
      type: 'data_validation_db_connection_error',
      error: error.message
    });
    
    await alertManager.createAlert({
      type: 'massive-validation-db-connection-failure',
      category: 'database',
      severity: 'critical',
      title: 'Massive Data Validation - Database Connection Failed',
      message: `Failed to connect to database for data validation. Error: ${error.message}. Cannot perform validation checks on Massive historical data.`,
      context_data: {
        provider: 'validate-massive-daily-data',
        error: error.message,
        stack: error.stack,
        timestamp
      },
      source: 'validate-massive-daily-data'
    });
    throw error;
  }

  try {
    // Truncate data_validation_massive table before validation
    try {
      await client.query('TRUNCATE TABLE data_validation_massive');
      
      logger.info('[MASSIVE DATA VALIDATION] Truncated data_validation_massive table', {
        type: 'data_validation_table_truncated'
      });
    } catch (error) {
      logger.error('[MASSIVE DATA VALIDATION] Table truncation failed', {
        type: 'data_validation_truncate_error',
        error: error.message
      });
      
      await alertManager.createAlert({
        type: 'massive-validation-truncate-failure',
        category: 'database',
        severity: 'warning',
        title: 'Massive Data Validation - Table Truncation Failed',
        message: `Failed to truncate data_validation_massive table before validation. Error: ${error.message}. Old validation results may remain in database.`,
        context_data: {
          provider: 'validate-massive-daily-data',
          error: error.message,
          timestamp
        },
        source: 'validate-massive-daily-data'
      });
      // Continue with validation - old results will be overwritten
    }

    const anomalyConfig = validationConfig.anomalyDetection || {};
    const anomalyEnabled = anomalyConfig.enabled !== false;
    const includeOHLCIntegrity = anomalyEnabled && anomalyConfig.ohlcIntegrityCheck !== false;
    const includeVolumeCheck = anomalyEnabled && anomalyConfig.volumeCheck !== false;
    const includeVWCheck = anomalyEnabled && (anomalyConfig.vwCheck !== false && (anomalyConfig.vwRangeCheck?.enabled !== false));
    const includePriceSpike = anomalyEnabled && anomalyConfig.priceSpikeCheck !== false;

    // VW range check tolerance settings
    const vwToleranceConfig = anomalyConfig.vwRangeCheck || {};
    const vwTolerancePercent = includeVWCheck && Number.isFinite(vwToleranceConfig.tolerancePercent)
      ? Number(vwToleranceConfig.tolerancePercent)
      : null;
    const vwToleranceAbsolute = includeVWCheck && Number.isFinite(vwToleranceConfig.toleranceAbsolute)
      ? Number(vwToleranceConfig.toleranceAbsolute)
      : null;

    const effectivePriceSpikeThreshold = includePriceSpike
      ? (overridePriceSpikeThreshold ?? validationConfig.priceSpikeThreshold ?? PRICE_SPIKE_THRESHOLD_DEFAULT)
      : null;
    const staleDataThreshold = Number.isFinite(validationConfig.staleDataThreshold)
      ? Number(validationConfig.staleDataThreshold)
      : 0;

    logger.info('[MASSIVE DATA VALIDATION] Starting validation run', {
      type: 'data_validation_start',
      stockIdsCount: stockIds.length || null,
      priceSpikeThreshold: effectivePriceSpikeThreshold,
      vwTolerancePercent,
      vwToleranceAbsolute,
      anomalyChecks: {
        ohlcIntegrity: includeOHLCIntegrity,
        volume: includeVolumeCheck,
        vwRange: includeVWCheck,
        priceSpike: includePriceSpike
      }
    });

    let metricsRows;
    try {
      metricsRows = await fetchValidationMetrics(client, stockIds, {
        priceSpikeThreshold: effectivePriceSpikeThreshold,
        includeOHLCIntegrity,
        includeVolumeCheck,
        includeVWCheck,
        vwTolerancePercent,
        vwToleranceAbsolute
      });
    } catch (error) {
      logger.error('[MASSIVE DATA VALIDATION] Metrics query failed', {
        type: 'data_validation_metrics_query_error',
        error: error.message,
        stockIdsCount: stockIds.length
      });
      
      await alertManager.createAlert({
        type: 'massive-validation-metrics-query-failure',
        category: 'database',
        severity: 'critical',
        title: 'Massive Data Validation - Metrics Query Failed',
        message: `Failed to query validation metrics from database. Error: ${error.message}. Cannot retrieve stock data for validation. Stock IDs: ${JSON.stringify(stockIds)}.`,
        context_data: {
          provider: 'validate-massive-daily-data',
          error: error.message,
          stockIds: stockIds,
          priceSpikeThreshold: effectivePriceSpikeThreshold,
          timestamp
        },
        source: 'validate-massive-daily-data'
      });
      throw error;
    }

    let calendarContext;
    try {
      calendarContext = await buildCalendarContext(client, metricsRows);
    } catch (error) {
      logger.error('[MASSIVE DATA VALIDATION] Calendar context build failed', {
        type: 'data_validation_calendar_error',
        error: error.message,
        metricsRowsCount: metricsRows.length
      });
      
      await alertManager.createAlert({
        type: 'massive-validation-calendar-failure',
        category: 'validation',
        severity: 'warning',
        title: 'Massive Data Validation - Calendar Context Failed',
        message: `Failed to build calendar context for validation. Error: ${error.message}. Expected trading days calculation may be inaccurate.`,
        context_data: {
          provider: 'validate-massive-daily-data',
          error: error.message,
          metricsRowsCount: metricsRows.length,
          timestamp
        },
        source: 'validate-massive-daily-data'
      });
      // Continue with fallback - use days_with_data as expected trading days
      calendarContext = {
        calendarDatesMs: [],
        latestCalendarMs: null,
        latestTradeMs: null
      };
    }
    
    const latestExpectedMs = calendarContext.latestCalendarMs ?? calendarContext.latestTradeMs ?? null;

    logger.info('[MASSIVE DATA VALIDATION] Calendar context resolved', {
      type: 'data_validation_calendar_context',
      calendarDaysCached: calendarContext.calendarDatesMs.length,
      latestCalendarDate: calendarContext.latestCalendarMs
        ? moment(calendarContext.latestCalendarMs).tz('America/New_York').format('YYYY-MM-DD')
        : null,
      latestTradeDate: calendarContext.latestTradeMs
        ? moment(calendarContext.latestTradeMs).tz('America/New_York').format('YYYY-MM-DD')
        : null
    });

    const processedRows = metricsRows.map((row) => {
      const fallbackDate = (() => {
        if (row.start_ingestion_date instanceof Date) {
          return row.start_ingestion_date;
        }
        if (row.end_ingestion_date instanceof Date) {
          return row.end_ingestion_date;
        }
        if (calendarContext.latestCalendarMs) {
          return moment(calendarContext.latestCalendarMs).tz('America/New_York').startOf('day').toDate();
        }
        if (calendarContext.latestTradeMs) {
          return moment(calendarContext.latestTradeMs).tz('America/New_York').startOf('day').toDate();
        }
        return moment().tz('America/New_York').startOf('day').toDate();
      })();

      const normalizedRow = {
        ...row,
        start_ingestion_date: row.start_ingestion_date || fallbackDate,
        end_ingestion_date: row.end_ingestion_date || fallbackDate
      };

      const daysWithData = Number(row.days_with_data || 0);
      const expectedTradingDays = determineExpectedTradingDays(normalizedRow, calendarContext.calendarDatesMs);
      const duplicateCount = determineDuplicateCount(row);
      const recencyLagDays = determineRecencyLagDays(normalizedRow, latestExpectedMs);
      const gapDaysCount = determineGapDays(expectedTradingDays, daysWithData);
      const anomalyCount = (row.invalid_count || 0) + (row.spike_count || 0);
      const percentage = determineCompleteness(expectedTradingDays, daysWithData);
      
      // Calculate extreme VW deviation count (for severity-based flagging)
      // This will be calculated separately in a follow-up query if needed
      // For now, we'll use 0 as a placeholder - can be enhanced later
      const extremeVWDeviationCount = row.extreme_vw_deviation_count || 0;

      const metrics = {
        stock_id: row.stock_id,
        start_ingestion_date: normalizedRow.start_ingestion_date,
        end_ingestion_date: normalizedRow.end_ingestion_date,
        expected_trading_days: expectedTradingDays,
        days_with_data: daysWithData,
        percentage,
        gap_days_count: gapDaysCount,
        duplicate_count: duplicateCount,
        duplicate_rows: duplicateCount > 0,
        recency_lag_days: recencyLagDays,
        anomaly_count: anomalyCount,
        extreme_vw_deviation_count: extremeVWDeviationCount,
        total_volume: Number(row.total_volume || 0)
      };

      const errorCode = determineErrorCode(metrics, staleDataThreshold, anomalyConfig);
      const notes = buildNotes(metrics);

      return {
        ...metrics,
        id: uuidv4(),
        validation_date: moment().tz('America/New_York').format('YYYY-MM-DD'),
        error_code: errorCode,
        notes
      };
    });

    if (!processedRows.length) {
      logger.warn('[MASSIVE DATA VALIDATION] No records with ingestion history found');
      return {
        processed: 0,
        inserted: 0,
        updated: 0
      };
    }

    let persistResult;
    try {
      persistResult = await persistValidationResults(client, processedRows);
    } catch (error) {
      logger.error('[MASSIVE DATA VALIDATION] Results persistence failed', {
        type: 'data_validation_persistence_error',
        error: error.message,
        rowsProcessed: processedRows.length
      });
      
      await alertManager.createAlert({
        type: 'massive-validation-persistence-failure',
        category: 'database',
        severity: 'critical',
        title: 'Massive Data Validation - Results Persistence Failed',
        message: `Failed to persist validation results to database. Error: ${error.message}. Validation metrics were calculated but not saved. Rows processed: ${processedRows.length}.`,
        context_data: {
          provider: 'validate-massive-daily-data',
          error: error.message,
          rowsProcessed: processedRows.length,
          inserted: 0,
          updated: 0,
          timestamp
        },
        source: 'validate-massive-daily-data'
      });
      throw error;
    }

    logger.info('[MASSIVE DATA VALIDATION] Validation run complete', {
      type: 'data_validation_complete',
      processed: processedRows.length
    });

    return {
      processed: processedRows.length,
      inserted: persistResult.inserted
    };
  } catch (error) {
    logger.error('[MASSIVE DATA VALIDATION] Validation run failed', {
      type: 'data_validation_error',
      error: error.message
    });
    
    // Check if this is a transaction/rollback error
    if (error.message && (
      error.message.includes('transaction') ||
      error.message.includes('rollback') ||
      error.message.includes('commit')
    )) {
      try {
        await alertManager.createAlert({
          type: 'massive-validation-transaction-failure',
          category: 'database',
          severity: 'critical',
          title: 'Massive Data Validation - Transaction Failure',
          message: `Database transaction failed and rollback encountered an error. Error: ${error.message}. Database state may be inconsistent.`,
          context_data: {
            provider: 'validate-massive-daily-data',
            error: error.message,
            stack: error.stack,
            timestamp
          },
          source: 'validate-massive-daily-data'
        });
      } catch (alertError) {
        logger.error('[MASSIVE DATA VALIDATION] Failed to create transaction failure alert', {
          error: alertError.message
        });
      }
    }
    
    throw error;
  } finally {
    if (client) {
      client.release();
    }
  }
}

module.exports = {
  jobConfig: {
    name: 'validate-massive-daily-data',
    description: 'Validate daily Massive historical data completeness and integrity',
    queue: 'data-validation-queue',
    data: {
      type: 'data-validation',
      script: 'validate-massive-daily-data.js'
    },
    options: {
      priority: 1,
      attempts: 1,
      removeOnComplete: 100,
      removeOnFail: 50
    }
  },

  createJobs: async function(parameters = {}, flowId = null) {
    const startTime = Date.now();
    const timestamp = moment.tz('America/New_York').toISOString();
    
    try {
      logger.info('[MASSIVE DATA VALIDATION] Starting job creation', {
        type: 'data_validation_job_creation_start',
        flowId,
        timestamp
      });
      
      // Verify worker availability first
      const { isWorkerAvailable } = require('../../../utils/workerVerification');
      const workerAvailable = await isWorkerAvailable('data-validation-queue');
      
      if (!workerAvailable) {
        logger.warn('[MASSIVE DATA VALIDATION] Worker not available, but will create job anyway', {
          type: 'data_validation_worker_unavailable',
          flowId,
          queue: 'data-validation-queue',
          timestamp
        });
        
        // Alert but don't block - job will be processed when worker comes online
        await alertManager.createAlert({
          type: 'massive-validation-worker-unavailable',
          category: 'data-validation',
          severity: 'warning',
          title: 'Massive Data Validation - Worker Unavailable',
          message: `No active workers found for data-validation-queue. Job will be created but may not process immediately. Worker should be restarted.`,
          context_data: {
            provider: 'validate-massive-daily-data',
            flowId,
            queue: 'data-validation-queue',
            timestamp
          },
          source: 'validate-massive-daily-data'
        });
      }
      
      // Create job with explicit error handling
      let job;
      try {
        job = await dataValidationQueue.add('validate-massive-daily-data', {
          ...parameters,
          flowId
        }, {
          removeOnComplete: 50,
          removeOnFail: 25,
          jobId: `validate-massive-daily-data-${flowId || Date.now()}`
        });
        
        logger.info('[MASSIVE DATA VALIDATION] Job created successfully', {
          type: 'data_validation_job_created',
          jobId: job.id,
          flowId,
          timestamp
        });
        
      } catch (jobError) {
        logger.error('[MASSIVE DATA VALIDATION] Job creation failed', {
          type: 'data_validation_job_creation_error',
          error: jobError.message,
          errorCode: jobError.code,
          stack: jobError.stack,
          flowId,
          timestamp
        });
        
        await alertManager.createAlert({
          type: 'massive-validation-job-creation-failed',
          category: 'data-validation',
          severity: 'critical',
          title: 'Massive Data Validation - Job Creation Failed',
          message: `Failed to create validation job in data-validation-queue. Error: ${jobError.message}. Validation cannot proceed.`,
          context_data: {
            provider: 'validate-massive-daily-data',
            flowId,
            error: jobError.message,
            errorCode: jobError.code,
            stack: jobError.stack,
            timestamp
          },
          source: 'validate-massive-daily-data'
        });
        
        throw jobError;
      }
      
      // Verify job exists in queue
      try {
        const jobInQueue = await dataValidationQueue.getJob(job.id);
        if (!jobInQueue) {
          throw new Error(`Job ${job.id} was created but not found in queue`);
        }
        
        logger.info('[MASSIVE DATA VALIDATION] Job verified in queue', {
          type: 'data_validation_job_verified',
          jobId: job.id,
          flowId
        });
      } catch (verifyError) {
        logger.error('[MASSIVE DATA VALIDATION] Job verification failed', {
          type: 'data_validation_job_verification_error',
          jobId: job.id,
          error: verifyError.message,
          flowId
        });
        
        // Don't throw - job may still be processing
        // But alert for investigation
        await alertManager.createAlert({
          type: 'massive-validation-job-verification-failed',
          category: 'data-validation',
          severity: 'warning',
          title: 'Massive Data Validation - Job Verification Failed',
          message: `Job ${job.id} was created but could not be verified in queue. This may indicate a queue synchronization issue.`,
          context_data: {
            provider: 'validate-massive-daily-data',
            jobId: job.id,
            flowId,
            error: verifyError.message,
            timestamp
          },
          source: 'validate-massive-daily-data'
        });
      }
      
      const duration = Date.now() - startTime;
      
      // Return proper result object for flow manager
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration,
        jobId: job.id,
        flowId
      };
      
    } catch (error) {
      const duration = Date.now() - startTime;
      
      logger.error('[MASSIVE DATA VALIDATION] Job creation failed', {
        type: 'data_validation_job_creation_error',
        error: error.message,
        errorCode: error.code,
        stack: error.stack,
        duration,
        flowId,
        timestamp
      });
      
      // Alert already created in inner catch, but ensure we return proper error
      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 1,
        duration,
        error: error.message,
        flowId
      };
    }
  },

  processJob
};

