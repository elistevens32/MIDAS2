# Signal Gen Production Configuration Guide

**Last Updated:** December 2024  
**Version:** 1.0

## Overview

This document outlines production configuration settings for Signal Gen, including recommended values, monitoring setup, and production best practices.

## Configuration Files

### Base Configuration
- **File:** `signal-gen/config/config.json`
- **Purpose:** Base configuration used in all environments
- **Usage:** Default values for development and production

### Production Configuration
- **File:** `signal-gen/config/production.config.json`
- **Purpose:** Production-specific overrides
- **Usage:** Merged with base config in production environment

## Configuration Review

### 1. Bar Cache TTL Settings

**Current Production Setting:**
```json
{
  "cache": {
    "ttlMinutes": 5,
    "defaultLookback": 500,
    "warmupBars": 1000
  }
}
```

**Recommendations:**
- **TTL:** 5 minutes (balances freshness with performance)
- **Default Lookback:** 500 bars (sufficient for most strategies)
- **Warmup Bars:** 1000 bars (ensures cache is warm on deployment)

**Production Considerations:**
- Lower TTL = fresher data but more database queries
- Higher TTL = better performance but potentially stale data
- Monitor cache hit rate - should be > 80%

### 2. Signal Confidence Thresholds

**Current Production Setting:**
```json
{
  "signal": {
    "minConfidenceThreshold": 50
  }
}
```

**Recommendations:**
- **Minimum Confidence:** 50 (signals below 50 are filtered out)
- **Optional:** Can be disabled by setting to 0
- **Strategy-Specific:** Strategies can set higher confidence

**Production Considerations:**
- Higher threshold = fewer signals but higher quality
- Lower threshold = more signals but potentially lower quality
- Monitor fill rate and win rate by confidence bucket

### 3. Killswitch Thresholds

**Current Production Settings:**
```json
{
  "tsnFilters": {
    "consecutiveLoss": {
      "maxLosses": 3,
      "pauseHours": 24
    }
  }
}
```

**Recommendations:**
- **Max Losses:** 3 (pause after 3 consecutive losses)
- **Pause Hours:** 24 (pause for 24 hours after max losses)
- **Action:** Automatic pause (prevents death spirals)

**Production Considerations:**
- Lower maxLosses = more conservative (pauses sooner)
- Higher maxLosses = more aggressive (allows more losses)
- Monitor consecutive loss frequency - adjust if too frequent/rare

### 4. Monitoring Intervals

**Current Production Settings:**
```json
{
  "monitoring": {
    "qualityMetricsWindows": ["1h", "24h", "7d"],
    "refreshIntervalSeconds": 30
  }
}
```

**Recommendations:**
- **Quality Metrics Windows:** 1h, 24h, 7d (short, medium, long-term)
- **Dashboard Refresh:** 30 seconds (real-time feel without overload)
- **Prometheus Scrape:** 15 seconds (standard Prometheus interval)

**Production Considerations:**
- Shorter intervals = more real-time but more load
- Longer intervals = less load but less real-time
- Balance between responsiveness and resource usage

### 5. TSN Filter Thresholds

**ADX Filter:**
- **Default Threshold:** 23 (blocks choppy markets)
- **Production Note:** Threshold of 23 recommended to avoid choppy markets
- **Impact:** +0.8-1.5 Sharpe improvement

**Session Filter:**
- **Skip First/Last:** 15 minutes
- **Production Note:** Prevents overnight gap risk and end-of-day illiquidity
- **Impact:** Huge drawdown reduction

**VIX Filter:**
- **Max VIX:** 35
- **Gap Threshold:** 2%
- **Production Note:** Triggers global pause - prevents trading in extreme volatility

**Consecutive Loss Filter:**
- **Max Losses:** 3
- **Pause Hours:** 24
- **Production Note:** Prevents death spirals before account wipe

**ATR Spike Filter:**
- **Max ATR Ratio:** 2.0
- **Lookback Days:** 20
- **Action:** BLOCK
- **Production Note:** BLOCK action recommended - halts trading during volatility explosions

## Production Monitoring Setup

### 1. Prometheus Metrics

**Endpoint:** `/metrics`

**Key Metrics:**
- `midas_signals_emitted_total` - Total signals emitted
- `midas_signals_blocked_total` - Total signals blocked by TSN filters
- `midas_active_deployments` - Current active deployments
- `midas_trading_halted` - Trading halted flag (1 = halted, 0 = active)

**Setup:**
```javascript
// Already integrated in signal-gen/monitoring/prometheusMetrics.js
// Metrics automatically updated during signal generation
```

### 2. Alert Channels

**Current Production Settings:**
```json
{
  "alerts": {
    "enabled": true,
    "channels": ["database", "email"],
    "criticalOnly": false
  }
}
```

**Alert Types:**
- **Database:** Alerts stored in alerts table
- **Email:** Email notifications sent
- **Critical Only:** Set to false (all alerts sent)

**Recommended Alerts:**
- High TSN block rate (> 50% blocks)
- Low signal fill rate (< 50%)
- High consecutive loss count
- Trading halted globally
- Stale bar detection
- Performance degradation

### 3. Dashboard Access

**Endpoints:**
- `/signal-gen` - Main dashboard
- `/signal-gen/tsn-filters` - TSN filters page
- `/signal-gen/backtests` - Backtests page (stub)

**Access Control:**
- Requires authentication
- Role-based access (if implemented)
- Log all access for audit

### 4. Log Aggregation

**Log Locations:**
- Application logs: `logs/midas-app.log`
- Error logs: `logs/midas-app-error.log`
- Signal Gen specific: Filter by `signal-gen` tag

**Log Levels (Production):**
- **Level:** `info` (not `debug`)
- **Log Signals:** `true` (log all signals)
- **Log TSN Filters:** `true` (log filter results)
- **Log Performance:** `false` (skip performance logs)

**Production Considerations:**
- Use log aggregation service (e.g., CloudWatch, Datadog)
- Set up log retention policies
- Monitor log volume
- Set up alerts for error spikes

## Production Checklist

### Pre-Deployment

- [ ] Review all configuration values
- [ ] Verify TSN filter thresholds
- [ ] Check cache TTL settings
- [ ] Verify monitoring intervals
- [ ] Test alert channels
- [ ] Verify database connections
- [ ] Verify Redis connections
- [ ] Check BullMQ job schedules
- [ ] Verify Prometheus metrics endpoint
- [ ] Test emergency pause-all endpoint

### Post-Deployment

- [ ] Monitor signal generation rate
- [ ] Check TSN filter block rate
- [ ] Monitor cache hit rate
- [ ] Check database query performance
- [ ] Monitor Redis memory usage
- [ ] Verify BullMQ jobs are running
- [ ] Check Prometheus metrics
- [ ] Test alert delivery
- [ ] Monitor error logs
- [ ] Verify dashboard access

### Ongoing Monitoring

- [ ] Daily review of signal quality metrics
- [ ] Weekly review of TSN filter effectiveness
- [ ] Monthly review of configuration effectiveness
- [ ] Monitor performance trends
- [ ] Review and adjust thresholds as needed

## Configuration Validation

### Validate Configuration on Startup

```javascript
// Add to app.js or signal-gen initialization
const configLoader = require('./signal-gen/config/configLoader');
const config = configLoader.loadConfig();

// Validate critical settings
if (config.cache.ttlMinutes < 1) {
  throw new Error('Cache TTL must be at least 1 minute');
}

if (config.tsnFilters.consecutiveLoss.maxLosses < 1) {
  throw new Error('Max consecutive losses must be at least 1');
}

if (config.strategy.minBarsRequired < 100) {
  throw new Error('Minimum bars required must be at least 100');
}
```

## Environment-Specific Settings

### Development Environment

```json
{
  "cache": {
    "ttlMinutes": 60  // Longer TTL for development
  },
  "monitoring": {
    "refreshIntervalSeconds": 10  // Faster refresh for testing
  },
  "logging": {
    "level": "debug"  // More verbose logging
  }
}
```

### Production Environment

```json
{
  "cache": {
    "ttlMinutes": 5  // Shorter TTL for freshness
  },
  "monitoring": {
    "refreshIntervalSeconds": 30  // Balanced refresh
  },
  "logging": {
    "level": "info"  // Production logging level
  }
}
```

## Performance Tuning

### Cache Optimization

- Monitor cache hit rate (target: > 80%)
- Adjust TTL based on data update frequency
- Consider Redis memory limits
- Monitor cache eviction rates

### Database Optimization

- Ensure indexes on `strategy_deployments` table
- Index on `trade_signals.deployment_id`
- Index on `trade_signals.created_at`
- Monitor query performance
- Consider connection pooling

### BullMQ Optimization

- Monitor job queue lengths
- Check worker processing times
- Verify job schedules are correct
- Monitor Redis memory for queues

## Security Considerations

### API Endpoints

- All endpoints require authentication
- Rate limiting on API endpoints
- Input validation on all inputs
- SQL injection prevention (parameterized queries)

### Configuration Security

- Never commit sensitive config to git
- Use environment variables for secrets
- Encrypt sensitive data at rest
- Rotate credentials regularly

## Backup and Recovery

### Database Backups

- Regular backups of `strategy_deployments` table
- Regular backups of `trade_signals` table
- Regular backups of `tsn_filter_results` table
- Test restore procedures

### Redis Backups

- Redis persistence enabled (RDB + AOF)
- Regular Redis backups
- Test Redis restore procedures

## Scaling Considerations

### Horizontal Scaling

- Signal Gen is stateless - can run multiple instances
- Use Redis for shared state
- Use database for persistent state
- Load balance API endpoints

### Vertical Scaling

- Monitor CPU and memory usage
- Scale up if needed
- Consider worker process count
- Monitor BullMQ worker performance

## Troubleshooting Production Issues

### High TSN Block Rate

- Check market conditions (ADX, VIX, etc.)
- Review filter thresholds
- Consider adjusting thresholds if too conservative
- Monitor filter effectiveness

### Low Signal Fill Rate

- Check signal quality
- Review confidence thresholds
- Check Trade Manager integration
- Monitor signal-to-trade conversion

### Performance Degradation

- Check cache hit rate
- Monitor database query times
- Check Redis performance
- Review BullMQ job processing times
- Check for memory leaks

## Next Steps

1. Review configuration values for your production environment
2. Set up monitoring and alerting
3. Configure log aggregation
4. Test emergency procedures
5. Document production-specific settings

