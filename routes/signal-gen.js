/**
 * Signal Gen API Routes
 * Phase 8.11: API Endpoints for Dashboard
 * 
 * Provides API endpoints for Signal Gen Dashboard functionality
 */

const express = require('express');
const router = express.Router();
const pool = require('../config/dbConfig');
const logger = require('../utils/logger');
const configLoader = require('../signal-gen/config/configLoader');

// Redis client (optional - only needed for pause-all endpoint)
let redis = null;
try {
    redis = require('../config/redisConfig');
} catch (error) {
    logger.warn('Redis not available for Signal Gen routes:', error.message);
}

// Apply authentication middleware to all routes
const { userAuth } = require('../config/authConfig');
router.use(userAuth);

/**
 * GET /api/signal-gen/config
 * Get Signal Gen configuration
 */
router.get('/config', async (req, res) => {
    try {
        const config = configLoader.loadConfig();
        res.json(config);
    } catch (error) {
        logger.error('Error loading Signal Gen config:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

/**
 * GET /api/signal-gen/overview
 * Get overview metrics for dashboard
 */
router.get('/overview', async (req, res) => {
    try {
        const now = new Date();
        const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        const last7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

        // Get active deployments count
        const deploymentsResult = await pool.query(
            `SELECT COUNT(*) as count FROM strategy_deployments WHERE active = true`
        );
        const activeDeployments = parseInt(deploymentsResult.rows[0].count) || 0;

        // Get signals generated in last 24h
        const signals24hResult = await pool.query(
            `SELECT COUNT(*) as count FROM trade_signals WHERE created_at >= $1`,
            [last24h]
        );
        const signals24h = parseInt(signals24hResult.rows[0].count) || 0;

        // Get signals generated in last 7d
        const signals7dResult = await pool.query(
            `SELECT COUNT(*) as count FROM trade_signals WHERE created_at >= $1`,
            [last7d]
        );
        const signals7d = parseInt(signals7dResult.rows[0].count) || 0;

        // Get signals filled (status = 'FILLED')
        const filledSignalsResult = await pool.query(
            `SELECT COUNT(*) as count FROM trade_signals WHERE status = 'FILLED' AND created_at >= $1`,
            [last24h]
        );
        const filledSignals24h = parseInt(filledSignalsResult.rows[0].count) || 0;

        // Get signals blocked by TSN
        const blockedSignalsResult = await pool.query(
            `SELECT COUNT(*) as count FROM trade_signals WHERE blocked_by_tsn = true AND created_at >= $1`,
            [last24h]
        );
        const blockedSignals24h = parseInt(blockedSignalsResult.rows[0].count) || 0;

        // Get average confidence
        const avgConfidenceResult = await pool.query(
            `SELECT AVG(confidence) as avg FROM trade_signals WHERE created_at >= $1 AND confidence IS NOT NULL`,
            [last24h]
        );
        const avgConfidence = parseFloat(avgConfidenceResult.rows[0].avg) || 0;

        // Get paused deployments
        const pausedDeploymentsResult = await pool.query(
            `SELECT COUNT(*) as count FROM strategy_deployments WHERE paused_until IS NOT NULL AND paused_until > NOW()`
        );
        const pausedDeployments = parseInt(pausedDeploymentsResult.rows[0].count) || 0;

        res.json({
            activeDeployments,
            signals24h,
            signals7d,
            filledSignals24h,
            blockedSignals24h,
            avgConfidence: Math.round(avgConfidence),
            pausedDeployments,
            fillRate: signals24h > 0 ? filledSignals24h / signals24h : 0
        });
    } catch (error) {
        logger.error('Error loading overview metrics:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

/**
 * GET /api/signal-gen/deployments
 * Get active deployments list
 * Query params: filter (all, active, paused, stopped)
 */
router.get('/deployments', async (req, res) => {
    try {
        const { filter = 'active' } = req.query;

        let query = `
            SELECT 
                sd.id,
                sd.strategy_id,
                sd.symbol,
                sd.timeframe,
                sd.active,
                sd.current_position,
                sd.consecutive_losses,
                sd.paused_until,
                sd.snapshot_id,
                s.name as strategy_name,
                s.bar_type
            FROM strategy_deployments sd
            LEFT JOIN strategies s ON sd.strategy_id = s.id
            WHERE 1=1
        `;

        const params = [];

        if (filter === 'active') {
            query += ` AND sd.active = true AND (sd.paused_until IS NULL OR sd.paused_until <= NOW())`;
        } else if (filter === 'paused') {
            query += ` AND sd.paused_until IS NOT NULL AND sd.paused_until > NOW()`;
        } else if (filter === 'stopped') {
            query += ` AND sd.active = false`;
        }
        // 'all' shows everything

        query += ` ORDER BY sd.id DESC`;

        const result = await pool.query(query, params);

        // Get signal counts for each deployment
        const deployments = await Promise.all(result.rows.map(async (deployment) => {
            const today = new Date();
            today.setHours(0, 0, 0, 0);

            const signalsResult = await pool.query(
                `SELECT COUNT(*) as count, MAX(created_at) as last_signal, AVG(confidence) as avg_confidence
                 FROM trade_signals 
                 WHERE deployment_id = $1 AND created_at >= $2`,
                [deployment.id, today]
            );

            const signalsToday = parseInt(signalsResult.rows[0].count) || 0;
            const lastSignalTime = signalsResult.rows[0].last_signal || null;
            const avgConfidence = parseFloat(signalsResult.rows[0].avg_confidence) || null;

            return {
                ...deployment,
                signals_today: signalsToday,
                last_signal_time: lastSignalTime,
                avg_confidence: avgConfidence ? Math.round(avgConfidence) : null
            };
        }));

        res.json(deployments);
    } catch (error) {
        logger.error('Error loading deployments:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

/**
 * GET /api/signal-gen/signals
 * Get recent signals (paginated)
 * Query params: limit, offset, deploymentId, status, signalType, dateFrom, dateTo
 */
router.get('/signals', async (req, res) => {
    try {
        const {
            limit = 50,
            offset = 0,
            deploymentId,
            status,
            signalType,
            dateFrom,
            dateTo
        } = req.query;

        let query = `
            SELECT 
                ts.*,
                sd.symbol,
                sd.timeframe,
                s.name as strategy_name
            FROM trade_signals ts
            LEFT JOIN strategy_deployments sd ON ts.deployment_id = sd.id
            LEFT JOIN strategies s ON ts.strategy_id = s.id::text OR ts.strategy_id = s.name
            WHERE 1=1
        `;

        const params = [];
        let paramIndex = 1;

        if (deploymentId) {
            query += ` AND ts.deployment_id = $${paramIndex}`;
            params.push(deploymentId);
            paramIndex++;
        }

        if (status) {
            query += ` AND ts.status = $${paramIndex}`;
            params.push(status);
            paramIndex++;
        }

        if (signalType) {
            query += ` AND ts.signal_type = $${paramIndex}`;
            params.push(signalType);
            paramIndex++;
        }

        if (dateFrom) {
            query += ` AND ts.created_at >= $${paramIndex}`;
            params.push(dateFrom);
            paramIndex++;
        }

        if (dateTo) {
            query += ` AND ts.created_at <= $${paramIndex}`;
            params.push(dateTo);
            paramIndex++;
        }

        query += ` ORDER BY ts.created_at DESC LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
        params.push(parseInt(limit), parseInt(offset));

        const result = await pool.query(query, params);

        // Get total count
        let countQuery = `
            SELECT COUNT(*) as count
            FROM trade_signals ts
            WHERE 1=1
        `;
        const countParams = [];
        let countParamIndex = 1;

        if (deploymentId) {
            countQuery += ` AND ts.deployment_id = $${countParamIndex}`;
            countParams.push(deploymentId);
            countParamIndex++;
        }

        if (status) {
            countQuery += ` AND ts.status = $${countParamIndex}`;
            countParams.push(status);
            countParamIndex++;
        }

        if (signalType) {
            countQuery += ` AND ts.signal_type = $${countParamIndex}`;
            countParams.push(signalType);
            countParamIndex++;
        }

        if (dateFrom) {
            countQuery += ` AND ts.created_at >= $${countParamIndex}`;
            countParams.push(dateFrom);
            countParamIndex++;
        }

        if (dateTo) {
            countQuery += ` AND ts.created_at <= $${countParamIndex}`;
            countParams.push(dateTo);
            countParamIndex++;
        }

        const countResult = await pool.query(countQuery, countParams);
        const total = parseInt(countResult.rows[0].count) || 0;

        res.json({
            signals: result.rows,
            pagination: {
                total,
                limit: parseInt(limit),
                offset: parseInt(offset),
                hasMore: (parseInt(offset) + parseInt(limit)) < total
            }
        });
    } catch (error) {
        logger.error('Error loading signals:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

/**
 * GET /api/signal-gen/tsn-activity
 * Get TSN filter activity data
 * Query params: limit, deploymentId
 */
router.get('/tsn-activity', async (req, res) => {
    try {
        const { limit = 50, deploymentId } = req.query;

        let query = `
            SELECT 
                tfr.*,
                sd.symbol,
                sd.timeframe,
                s.name as strategy_name
            FROM tsn_filter_results tfr
            LEFT JOIN strategy_deployments sd ON tfr.deployment_id = sd.id
            LEFT JOIN strategies s ON sd.strategy_id = s.id
            WHERE 1=1
        `;

        const params = [];
        let paramIndex = 1;

        if (deploymentId) {
            query += ` AND tfr.deployment_id = $${paramIndex}`;
            params.push(deploymentId);
            paramIndex++;
        }

        query += ` ORDER BY tfr.created_at DESC LIMIT $${paramIndex}`;
        params.push(parseInt(limit));

        const result = await pool.query(query, params);

        // Transform to match expected format
        const activity = result.rows.map(row => ({
            timestamp: row.created_at,
            filterName: row.filter_name,
            deploymentId: row.deployment_id,
            deploymentName: row.strategy_name ? `${row.strategy_name} - ${row.symbol}` : `Deployment ${row.deployment_id}`,
            blocked: row.blocked,
            currentValue: row.filter_value,
            threshold: row.threshold_value,
            action: row.action_taken,
            reason: row.reason
        }));

        res.json(activity);
    } catch (error) {
        logger.error('Error loading TSN activity:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

/**
 * GET /api/signal-gen/tsn-filters
 * Get TSN filter status and statistics
 * Query params: deploymentId
 */
router.get('/tsn-filters', async (req, res) => {
    try {
        const { deploymentId } = req.query;

        let deploymentsQuery = `
            SELECT 
                sd.id,
                sd.strategy_id,
                sd.symbol,
                sd.timeframe,
                s.name as strategy_name
            FROM strategy_deployments sd
            LEFT JOIN strategies s ON sd.strategy_id = s.id
            WHERE sd.active = true
        `;

        const deploymentsParams = [];

        if (deploymentId) {
            deploymentsQuery += ` AND sd.id = $1`;
            deploymentsParams.push(deploymentId);
        }

        const deploymentsResult = await pool.query(deploymentsQuery, deploymentsParams);
        const deployments = deploymentsResult.rows;

        // Get TSN filter status for each deployment
        const filters = [];

        for (const deployment of deployments) {
            const today = new Date();
            today.setHours(0, 0, 0, 0);

            // Get filter blocks today
            const blocksResult = await pool.query(
                `SELECT 
                    filter_name,
                    COUNT(*) as blocks_today
                 FROM tsn_filter_results
                 WHERE deployment_id = $1 AND blocked = true AND created_at >= $2
                 GROUP BY filter_name`,
                [deployment.id, today]
            );

            const blocksMap = {};
            blocksResult.rows.forEach(row => {
                blocksMap[row.filter_name] = parseInt(row.blocks_today) || 0;
            });

            // Get last blocked time for each filter
            const lastBlockedResult = await pool.query(
                `SELECT DISTINCT ON (filter_name)
                    filter_name,
                    created_at as last_blocked
                 FROM tsn_filter_results
                 WHERE deployment_id = $1 AND blocked = true
                 ORDER BY filter_name, created_at DESC`,
                [deployment.id]
            );

            const lastBlockedMap = {};
            lastBlockedResult.rows.forEach(row => {
                lastBlockedMap[row.filter_name] = row.last_blocked;
            });

            // Get current filter status (simplified - would need actual bar data for full status)
            const filterTypes = ['ADX', 'SESSION', 'VIX', 'CONSECUTIVE_LOSS', 'ATR_SPIKE'];
            
            for (const filterType of filterTypes) {
                filters.push({
                    filter_name: filterType,
                    deployment_id: deployment.id,
                    deployment_name: deployment.strategy_name ? `${deployment.strategy_name} - ${deployment.symbol}` : `Deployment ${deployment.id}`,
                    status: deployment.paused_until && new Date(deployment.paused_until) > new Date() ? 'paused' : 'active',
                    blocked: false, // Would need current bar data to determine
                    blocks_today: blocksMap[filterType] || 0,
                    last_blocked: lastBlockedMap[filterType] || null,
                    action: null // Would need current status
                });
            }
        }

        res.json(filters);
    } catch (error) {
        logger.error('Error loading TSN filters:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

/**
 * GET /api/signal-gen/tsn-filters/overview
 * Get TSN filters overview statistics
 */
router.get('/tsn-filters/overview', async (req, res) => {
    try {
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        // Total blocks today
        const totalBlocksResult = await pool.query(
            `SELECT COUNT(*) as count FROM tsn_filter_results WHERE blocked = true AND created_at >= $1`,
            [today]
        );
        const totalBlocksToday = parseInt(totalBlocksResult.rows[0].count) || 0;

        // Active filters (deployments with active TSN filters)
        const activeFiltersResult = await pool.query(
            `SELECT COUNT(DISTINCT deployment_id) as count 
             FROM strategy_deployments 
             WHERE active = true AND (paused_until IS NULL OR paused_until <= NOW())`
        );
        const activeFilters = parseInt(activeFiltersResult.rows[0].count) || 0;

        // Currently blocking (deployments paused by TSN filters)
        const currentlyBlockingResult = await pool.query(
            `SELECT COUNT(*) as count 
             FROM strategy_deployments 
             WHERE paused_until IS NOT NULL AND paused_until > NOW()`
        );
        const currentlyBlocking = parseInt(currentlyBlockingResult.rows[0].count) || 0;

        // Paused deployments
        const pausedDeploymentsResult = await pool.query(
            `SELECT COUNT(*) as count 
             FROM strategy_deployments 
             WHERE paused_until IS NOT NULL AND paused_until > NOW()`
        );
        const pausedDeployments = parseInt(pausedDeploymentsResult.rows[0].count) || 0;

        res.json({
            totalBlocksToday,
            activeFilters,
            currentlyBlocking,
            pausedDeployments
        });
    } catch (error) {
        logger.error('Error loading TSN filters overview:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

/**
 * GET /api/signal-gen/tsn-filters/:filterName
 * Get specific filter details
 */
router.get('/tsn-filters/:filterName', async (req, res) => {
    try {
        const { filterName } = req.params;
        const { deploymentId } = req.query;

        let query = `
            SELECT 
                tfr.*,
                sd.symbol,
                sd.timeframe,
                s.name as strategy_name
            FROM tsn_filter_results tfr
            LEFT JOIN strategy_deployments sd ON tfr.deployment_id = sd.id
            LEFT JOIN strategies s ON sd.strategy_id = s.id
            WHERE tfr.filter_name = $1
        `;

        const params = [filterName];
        let paramIndex = 2;

        if (deploymentId) {
            query += ` AND tfr.deployment_id = $${paramIndex}`;
            params.push(deploymentId);
            paramIndex++;
        }

        query += ` ORDER BY tfr.created_at DESC LIMIT 100`;

        const result = await pool.query(query, params);

        res.json(result.rows);
    } catch (error) {
        logger.error('Error loading filter details:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

/**
 * POST /api/signal-gen/tsn-filters/:filterName/reset
 * Reset a TSN filter for a deployment
 */
router.post('/tsn-filters/:filterName/reset', async (req, res) => {
    try {
        const { filterName } = req.params;
        const { deploymentId } = req.body;

        if (!deploymentId) {
            return res.status(400).json({
                success: false,
                error: 'deploymentId is required'
            });
        }

        // Reset consecutive losses if it's the consecutive loss filter
        if (filterName === 'CONSECUTIVE_LOSS') {
            await pool.query(
                `UPDATE strategy_deployments 
                 SET consecutive_losses = 0, 
                     last_loss_time = NULL,
                     paused_until = NULL
                 WHERE id = $1`,
                [deploymentId]
            );
        }

        res.json({
            success: true,
            message: `Filter ${filterName} reset for deployment ${deploymentId}`
        });
    } catch (error) {
        logger.error('Error resetting filter:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

/**
 * GET /api/signal-gen/backtests
 * Get backtest results (stub - returns empty array for now)
 */
router.get('/backtests', async (req, res) => {
    try {
        // Phase 2: Will load actual backtest results
        // For now, return empty array
        res.json([]);
    } catch (error) {
        logger.error('Error loading backtests:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

/**
 * GET /api/signal-gen/quality-metrics
 * Get signal quality metrics
 */
router.get('/quality-metrics', async (req, res) => {
    try {
        const { window = '24h' } = req.query;

        let timeWindow;
        switch (window) {
            case '1h':
                timeWindow = new Date(Date.now() - 60 * 60 * 1000);
                break;
            case '24h':
                timeWindow = new Date(Date.now() - 24 * 60 * 60 * 1000);
                break;
            case '7d':
                timeWindow = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
                break;
            default:
                timeWindow = new Date(Date.now() - 24 * 60 * 60 * 1000);
        }

        // Get confidence distribution
        const confidenceResult = await pool.query(
            `SELECT 
                CASE 
                    WHEN confidence < 20 THEN '0-20'
                    WHEN confidence < 40 THEN '21-40'
                    WHEN confidence < 60 THEN '41-60'
                    WHEN confidence < 80 THEN '61-80'
                    ELSE '81-100'
                END as bucket,
                COUNT(*) as count
             FROM trade_signals
             WHERE created_at >= $1 AND confidence IS NOT NULL
             GROUP BY bucket
             ORDER BY bucket`,
            [timeWindow]
        );

        const distribution = {
            '0-20': 0,
            '21-40': 0,
            '41-60': 0,
            '61-80': 0,
            '81-100': 0
        };

        confidenceResult.rows.forEach(row => {
            distribution[row.bucket] = parseInt(row.count) || 0;
        });

        // Get average confidence
        const avgConfidenceResult = await pool.query(
            `SELECT AVG(confidence) as avg FROM trade_signals WHERE created_at >= $1 AND confidence IS NOT NULL`,
            [timeWindow]
        );
        const avgConfidence = parseFloat(avgConfidenceResult.rows[0].avg) || 0;

        res.json({
            distribution,
            avgConfidence: Math.round(avgConfidence),
            window
        });
    } catch (error) {
        logger.error('Error loading quality metrics:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

/**
 * GET /api/signal-gen/deployment/:id/performance
 * Get deployment-specific performance metrics
 */
router.get('/deployment/:id/performance', async (req, res) => {
    try {
        const { id } = req.params;

        const now = new Date();
        const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        const last7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        const last30d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

        // Get deployment info
        const deploymentResult = await pool.query(
            `SELECT * FROM strategy_deployments WHERE id = $1`,
            [id]
        );

        if (deploymentResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Deployment not found'
            });
        }

        const deployment = deploymentResult.rows[0];

        // Signals 24h
        const signals24hResult = await pool.query(
            `SELECT COUNT(*) as count FROM trade_signals WHERE deployment_id = $1 AND created_at >= $2`,
            [id, last24h]
        );
        const signals24h = parseInt(signals24hResult.rows[0].count) || 0;

        // Signals 7d
        const signals7dResult = await pool.query(
            `SELECT COUNT(*) as count FROM trade_signals WHERE deployment_id = $1 AND created_at >= $2`,
            [id, last7d]
        );
        const signals7d = parseInt(signals7dResult.rows[0].count) || 0;

        // Signals 30d
        const signals30dResult = await pool.query(
            `SELECT COUNT(*) as count FROM trade_signals WHERE deployment_id = $1 AND created_at >= $2`,
            [id, last30d]
        );
        const signals30d = parseInt(signals30dResult.rows[0].count) || 0;

        // Fill rate
        const filledResult = await pool.query(
            `SELECT COUNT(*) as count FROM trade_signals WHERE deployment_id = $1 AND status = 'FILLED' AND created_at >= $2`,
            [id, last30d]
        );
        const filled = parseInt(filledResult.rows[0].count) || 0;
        const fillRate = signals30d > 0 ? filled / signals30d : 0;

        // Avg confidence
        const avgConfidenceResult = await pool.query(
            `SELECT AVG(confidence) as avg FROM trade_signals WHERE deployment_id = $1 AND created_at >= $2 AND confidence IS NOT NULL`,
            [id, last30d]
        );
        const avgConfidence = parseFloat(avgConfidenceResult.rows[0].avg) || 0;

        // Win rate (would need trade results - placeholder for now)
        const winRate = null;

        // TSN blocks by filter type
        const tsnBlocksResult = await pool.query(
            `SELECT 
                filter_name,
                COUNT(*) FILTER (WHERE created_at >= $2) as last24h,
                COUNT(*) FILTER (WHERE created_at >= $3) as last7d,
                COUNT(*) FILTER (WHERE created_at >= $4) as last30d
             FROM tsn_filter_results
             WHERE deployment_id = $1 AND blocked = true
             GROUP BY filter_name`,
            [id, last24h, last7d, last30d]
        );

        const tsnBlocks = {};
        tsnBlocksResult.rows.forEach(row => {
            tsnBlocks[row.filter_name] = {
                last24h: parseInt(row.last24h) || 0,
                last7d: parseInt(row.last7d) || 0,
                last30d: parseInt(row.last30d) || 0
            };
        });

        // Position state history (simplified - would need actual position tracking)
        const positionHistory = [];

        // Signal history over time (last 30 days)
        const signalHistoryResult = await pool.query(
            `SELECT 
                DATE(created_at) as date,
                COUNT(*) as count
             FROM trade_signals
             WHERE deployment_id = $1 AND created_at >= $2
             GROUP BY DATE(created_at)
             ORDER BY date ASC`,
            [id, last30d]
        );

        const signalHistory = signalHistoryResult.rows.map(row => ({
            date: row.date.toISOString().split('T')[0],
            count: parseInt(row.count) || 0
        }));

        res.json({
            signals24h,
            signals7d,
            signals30d,
            fillRate,
            avgConfidence: Math.round(avgConfidence),
            winRate,
            tsnBlocks,
            positionHistory,
            signalHistory
        });
    } catch (error) {
        logger.error('Error loading deployment performance:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

/**
 * POST /api/signal-gen/deployment/:id/pause
 * Pause a deployment
 */
router.post('/deployment/:id/pause', async (req, res) => {
    try {
        const { id } = req.params;
        const { reason, pauseUntil } = req.body;

        const pauseTimestamp = pauseUntil ? new Date(pauseUntil) : new Date(Date.now() + 24 * 60 * 60 * 1000); // Default 24h

        await pool.query(
            `UPDATE strategy_deployments 
             SET paused_until = $1
             WHERE id = $2`,
            [pauseTimestamp, id]
        );

        logger.info(`Deployment ${id} paused until ${pauseTimestamp}`, {
            deploymentId: id,
            reason: reason || 'Manual pause',
            pausedUntil: pauseTimestamp
        });

        res.json({
            success: true,
            message: `Deployment ${id} paused until ${pauseTimestamp}`
        });
    } catch (error) {
        logger.error('Error pausing deployment:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

/**
 * POST /api/signal-gen/deployment/:id/resume
 * Resume a deployment
 */
router.post('/deployment/:id/resume', async (req, res) => {
    try {
        const { id } = req.params;

        await pool.query(
            `UPDATE strategy_deployments 
             SET paused_until = NULL
             WHERE id = $1`,
            [id]
        );

        logger.info(`Deployment ${id} resumed`, {
            deploymentId: id
        });

        res.json({
            success: true,
            message: `Deployment ${id} resumed`
        });
    } catch (error) {
        logger.error('Error resuming deployment:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

/**
 * POST /api/v1/signal-gen/pause-all
 * Emergency pause all signals
 * STRONGLY RECOMMENDED: When you see something insane on the news, you need to stop everything in <2 seconds
 */
router.post('/v1/signal-gen/pause-all', async (req, res) => {
    try {
        const { reason = 'MANUAL_PAUSE' } = req.body;

        // Set global pause flag in Redis (if available)
        if (redis) {
            try {
                await redis.set('signal-gen:paused:global', 'true');
                await redis.set('signal-gen:paused:reason', reason);
                await redis.set('signal-gen:paused:timestamp', Date.now().toString());
            } catch (redisError) {
                logger.warn('Redis not available for pause-all, continuing with database pause:', redisError.message);
            }
        }

        // Pause all active deployments
        const pauseUntil = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours
        await pool.query(
            `UPDATE strategy_deployments 
             SET paused_until = $1
             WHERE active = true AND (paused_until IS NULL OR paused_until <= NOW())`,
            [pauseUntil]
        );

        logger.warn('EMERGENCY PAUSE: All signal generation paused', {
            reason,
            timestamp: new Date().toISOString(),
            pausedUntil: pauseUntil.toISOString()
        });

        res.json({
            success: true,
            message: 'All signal generation paused',
            reason,
            pausedUntil: pauseUntil.toISOString()
        });
    } catch (error) {
        logger.error('Error pausing all signals:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

/**
 * POST /api/signal-gen/strategy-passport/ingest
 * Ingest Strategy Passport JSON
 * 
 * Phase 1.7: Strategy Passport Ingestion API
 * 
 * Request body: Strategy Passport JSON object
 * Options (query params or body):
 *   - dryRun: boolean - Validate and transform but don't write to DB (default: false)
 *   - updateIfExists: boolean - Update existing strategy if duplicate found (default: false)
 *   - skipDuplicates: boolean - Skip if duplicate found (default: false)
 *   - autoCreateDeployment: boolean - Create deployment automatically (default: false)
 *   - deploymentActive: boolean - Set deployment active status (default: false)
 * 
 * Returns: { success: boolean, data: { strategyId, status, deployment } }
 */
router.post('/strategy-passport/ingest', async (req, res) => {
  try {
    const passportJson = req.body;
    
    // Validate request body
    if (!passportJson || typeof passportJson !== 'object') {
      return res.status(400).json({
        success: false,
        error: 'Request body must be a valid Strategy Passport JSON object'
      });
    }
    
    // Get options from query params or body
    const options = {
      dryRun: req.query.dryRun === 'true' || req.body.dryRun === true,
      updateIfExists: req.query.updateIfExists === 'true' || req.body.updateIfExists === true,
      skipDuplicates: req.query.skipDuplicates === 'true' || req.body.skipDuplicates === true,
      autoCreateDeployment: req.query.autoCreateDeployment === 'true' || req.body.autoCreateDeployment === true,
      deploymentActive: req.query.deploymentActive === 'true' || req.body.deploymentActive === true
    };
    
    // Import ingester
    const ingester = require('../signal-gen/strategy-passport/ingester');
    
    // Ingest Strategy Passport
    const result = await ingester.ingestStrategyPassport(passportJson, options);
    
    // Phase 4.4: Enhanced error handling with categorization
    if (result.errors && result.errors.length > 0) {
      // Determine status code based on error type and category
      let statusCode = 400; // Bad request for validation errors
      
      if (result.status === 'validation_failed' || 
          result.status === 'file_not_found' || 
          result.status === 'parameter_validation_failed') {
        statusCode = 400;
      } else if (result.status === 'duplicate' && !options.updateIfExists && !options.skipDuplicates) {
        statusCode = 409; // Conflict for duplicates
      } else if (result.status === 'error') {
        // Phase 4.4: More specific status codes based on error category
        if (result.errorCategory === 'database_connection') {
          statusCode = 503; // Service unavailable
        } else if (result.errorCategory === 'schema_mismatch') {
          statusCode = 500; // Server error (migration needed)
        } else {
          statusCode = 500; // Server error
        }
      }
      
      // Phase 4.4: Enhanced error response with category and actionable guidance
      return res.status(statusCode).json({
        success: false,
        error: result.errors.join('; '),
        errors: result.errors,
        status: result.status,
        errorCategory: result.errorCategory || null,
        errorCode: result.errorCode || null,
        errorCount: result.errorCount || result.errors.length,
        strategyId: result.strategyId,
        attemptedPaths: result.attemptedPaths || null
      });
    }
    
    // Success response
    res.json({
      success: true,
      data: {
        strategyId: result.strategyId,
        status: result.status,
        deployment: result.deployment || null,
        dryRun: result.dryRun || false
      }
    });
    
  } catch (error) {
    // Phase 4.4: Enhanced error handling with categorization
    const errorCategory = error.code === 'ECONNREFUSED' || error.code === 'ETIMEDOUT'
      ? 'database_connection'
      : error.message && error.message.includes('JSON')
      ? 'data_format'
      : 'unknown';
    
    logger.error('Error ingesting Strategy Passport', {
      errorCategory,
      errorCode: error.code || 'N/A',
      errorMessage: error.message,
      stack: error.stack,
      requestBody: req.body ? {
        strategy_id: req.body.strategy_id,
        strategy_name: req.body.strategy_name,
        symbol: req.body.symbol
      } : null
    });
    
    const statusCode = errorCategory === 'database_connection' ? 503 : 500;
    
    res.status(statusCode).json({
      success: false,
      error: `Ingestion error: ${error.message}`,
      errorCategory,
      errorCode: error.code || null
    });
  }
});

/**
 * POST /api/signal-gen/strategy-passport/validate
 * Validate Strategy Passport JSON without ingesting
 * 
 * Phase 1.7: Strategy Passport Validation API
 * 
 * Request body: Strategy Passport JSON object
 * 
 * Returns: { valid: boolean, errors: [], warnings: [] }
 */
router.post('/strategy-passport/validate', async (req, res) => {
  try {
    const passportJson = req.body;
    
    // Validate request body
    if (!passportJson || typeof passportJson !== 'object') {
      return res.status(400).json({
        valid: false,
        errors: ['Request body must be a valid Strategy Passport JSON object'],
        warnings: []
      });
    }
    
    // Import validator
    const validator = require('../signal-gen/strategy-passport/validator');
    const strategyMapper = require('../signal-gen/strategy-passport/strategyMapper');
    const transformer = require('../signal-gen/strategy-passport/transformer');
    const paramValidator = require('../signal-gen/strategy-passport/paramValidator');
    const ingester = require('../signal-gen/strategy-passport/ingester');
    
    const warnings = [];
    const errors = [];
    
    // 1. Validate against schema
    const validation = validator.validateStrategyPassport(passportJson);
    if (!validation.valid) {
      errors.push(...validation.errors.map(e => e.message));
      return res.json({
        valid: false,
        errors,
        warnings
      });
    }
    
    // 2. Check if strategy file exists
    const fileCheck = strategyMapper.validateStrategyFileExists(passportJson.strategy_name);
    if (!fileCheck.exists) {
      warnings.push(`Strategy file not found: ${passportJson.strategy_name}. Checked paths: ${fileCheck.attemptedPaths.join(', ')}`);
    }
    
    // 3. Transform to MIDAS format (to check transformation)
    try {
      const midasStrategy = transformer.transformPassportToMidas(passportJson);
      
      // 4. Map parameter names
      const mappedParameters = ingester.mapParameterNames(passportJson.parameters, passportJson.strategy_name);
      
      // 5. Validate parameters if file exists
      if (fileCheck.exists) {
        const paramValidation = await paramValidator.validateParameters(
          mappedParameters,
          fileCheck.filePath
        );
        if (!paramValidation.valid) {
          errors.push(...paramValidation.errors);
        }
      }
      
      // 6. Check for duplicate passport_id (if columns exist)
      try {
        const existing = await ingester.findStrategyByPassportId(passportJson.strategy_id);
        if (existing) {
          warnings.push(`Strategy with passport_id "${passportJson.strategy_id}" already exists (ID: ${existing.id})`);
        }
      } catch (error) {
        // Phase 4.4: Enhanced error handling
        if (error.code === '42703' || (error.message && error.message.includes('passport_id'))) {
          warnings.push('Passport columns not found - skipping duplicate check. Run migration: db/migrations/add-strategy-passport-columns.js');
        } else {
          logger.warn('Error checking for duplicate passport_id', {
            passportId: passportJson.strategy_id,
            error: error.message,
            errorCode: error.code || 'N/A'
          });
          warnings.push(`Could not check for duplicates: ${error.message}`);
        }
      }
      
    } catch (transformError) {
      errors.push(`Transformation error: ${transformError.message}`);
    }
    
    // Return validation result
    res.json({
      valid: errors.length === 0,
      errors,
      warnings
    });
    
  } catch (error) {
    // Phase 4.4: Enhanced error handling
    const errorCategory = error.code === 'ECONNREFUSED' || error.code === 'ETIMEDOUT'
      ? 'database_connection'
      : error.message && error.message.includes('JSON')
      ? 'data_format'
      : 'unknown';
    
    logger.error('Error validating Strategy Passport', {
      errorCategory,
      errorCode: error.code || 'N/A',
      errorMessage: error.message,
      stack: error.stack,
      requestBody: req.body ? {
        strategy_id: req.body.strategy_id,
        strategy_name: req.body.strategy_name
      } : null
    });
    
    const statusCode = errorCategory === 'database_connection' ? 503 : 500;
    
    res.status(statusCode).json({
      valid: false,
      errors: [`Validation error: ${error.message}`],
      warnings: [],
      errorCategory,
      errorCode: error.code || null
    });
  }
});

module.exports = router;

