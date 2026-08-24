/**
 * Workflow API Routes
 * 
 * Phase 2.2 - Check 9: One-Click Research → Deploy Workflow
 * 
 * Provides API endpoints for the end-to-end workflow:
 * - Run Full Alpha Research
 * - Deploy to Paper
 * - Go Live
 */

const express = require('express');
const router = express.Router();
const pool = require('../config/dbConfig');
const logger = require('../utils/logger');
const { userAuth } = require('../config/authConfig');
const {
  runResearchToDeployWorkflow,
  deployToPaper,
  checkGoLiveStatus,
  goLive
} = require('../shared/workflow/researchToDeployOrchestrator');

// Apply authentication middleware
router.use(userAuth);

/**
 * POST /api/workflow/research
 * Run Full Alpha Research
 * 
 * Triggers Alpha Miner research job and initiates the full workflow.
 */
router.post('/research', async (req, res) => {
  try {
    const {
      strategyFile,
      symbol,
      timeframe,
      dateRange,
      parameters
    } = req.body;
    
    logger.info('Full Alpha Research requested', {
      strategyFile,
      symbol,
      timeframe,
      userId: req.user?.id || req.user?.username
    });
    
    // TODO: Phase 2.2 - Check 9: Trigger Alpha Miner research job
    // For now, return placeholder response
    // Full implementation would:
    // 1. Queue Alpha Miner research job
    // 2. Return job ID for tracking
    // 3. Workflow orchestrator will handle rest automatically
    
    res.json({
      success: true,
      message: 'Alpha Miner research job queued',
      jobId: null, // Placeholder
      note: 'Full implementation pending - will trigger actual Alpha Miner research job'
    });
  } catch (error) {
    logger.error('Error triggering Alpha Miner research', {
      error: error.message,
      stack: error.stack
    });
    
    res.status(500).json({
      success: false,
      error: 'Failed to trigger Alpha Miner research',
      message: error.message
    });
  }
});

/**
 * POST /api/workflow/:strategyId/deploy-paper
 * Deploy strategy to paper trading
 * 
 * One-click paper deployment after Ultimate Backtester validation.
 */
router.post('/:strategyId/deploy-paper', async (req, res) => {
  try {
    const strategyId = parseInt(req.params.strategyId);
    
    logger.info('Paper deployment requested via workflow', {
      strategyId,
      userId: req.user?.id || req.user?.username
    });
    
    // Get strategy details
    const strategyResult = await pool.query(
      `SELECT * FROM strategies WHERE id = $1`,
      [strategyId]
    );
    
    if (strategyResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Strategy not found'
      });
    }
    
    const strategy = strategyResult.rows[0];
    
    // Get latest backtest run for this strategy
    const backtestResult = await pool.query(
      `SELECT * FROM backtest_runs 
       WHERE strategy_id = $1 
       ORDER BY created_at DESC 
       LIMIT 1`,
      [strategyId]
    );
    
    const backtestRunId = backtestResult.rows.length > 0 ? backtestResult.rows[0].id : null;
    
    // Parse parameters
    let parameters = {};
    if (strategy.parameters) {
      parameters = typeof strategy.parameters === 'string' 
        ? JSON.parse(strategy.parameters) 
        : strategy.parameters;
    }
    
    // Extract symbol and timeframe from strategy
    const symbol = strategy.name?.split('-')?.find(part => ['ES', 'NQ', 'YM', 'RTY'].includes(part)) || 'ES';
    const timeframe = strategy.bar_type || '5m';
    
    // Deploy to paper
    const result = await deployToPaper({
      strategyId,
      backtestRunId,
      symbol,
      timeframe,
      parameters
    });
    
    if (!result.success) {
      return res.status(400).json({
        success: false,
        error: result.error || 'Paper deployment failed'
      });
    }
    
    logger.info('Paper deployment successful via workflow', {
      strategyId,
      deploymentId: result.deploymentId,
      warmupUntil: result.warmupUntil
    });
    
    res.json({
      success: true,
      deploymentId: result.deploymentId,
      warmupUntil: result.warmupUntil,
      tradingMode: 'paper',
      message: 'Strategy deployed to paper trading. Warm-up period active.'
    });
  } catch (error) {
    logger.error('Error deploying to paper via workflow', {
      strategyId: req.params.strategyId,
      error: error.message,
      stack: error.stack
    });
    
    res.status(500).json({
      success: false,
      error: 'Failed to deploy to paper trading',
      message: error.message
    });
  }
});

/**
 * GET /api/workflow/:deploymentId/go-live-status
 * Check go-live status (warm-up period completion)
 */
router.get('/:deploymentId/go-live-status', async (req, res) => {
  try {
    const deploymentId = parseInt(req.params.deploymentId);
    
    const status = await checkGoLiveStatus(deploymentId);
    
    res.json({
      success: true,
      canGoLive: status.canGoLive,
      inWarmup: status.inWarmup,
      daysRemaining: status.daysRemaining,
      warmupUntil: status.warmupUntil
    });
  } catch (error) {
    logger.error('Error checking go-live status', {
      deploymentId: req.params.deploymentId,
      error: error.message
    });
    
    res.status(500).json({
      success: false,
      error: 'Failed to check go-live status',
      message: error.message
    });
  }
});

/**
 * POST /api/workflow/:deploymentId/go-live
 * Transition deployment from paper to live
 */
router.post('/:deploymentId/go-live', async (req, res) => {
  try {
    const deploymentId = parseInt(req.params.deploymentId);
    
    logger.info('Go-live requested', {
      deploymentId,
      userId: req.user?.id || req.user?.username
    });
    
    const result = await goLive(deploymentId);
    
    if (!result.success) {
      return res.status(400).json({
        success: false,
        error: result.error || 'Go-live failed',
        daysRemaining: result.daysRemaining,
        warmupUntil: result.warmupUntil
      });
    }
    
    logger.info('Deployment transitioned to live', {
      deploymentId,
      tradingMode: result.tradingMode
    });
    
    res.json({
      success: true,
      deploymentId: result.deploymentId,
      tradingMode: result.tradingMode,
      warmupUntil: result.warmupUntil,
      message: 'Deployment transitioned to live trading'
    });
  } catch (error) {
    logger.error('Error transitioning to live', {
      deploymentId: req.params.deploymentId,
      error: error.message,
      stack: error.stack
    });
    
    res.status(500).json({
      success: false,
      error: 'Failed to transition to live trading',
      message: error.message
    });
  }
});

module.exports = router;

