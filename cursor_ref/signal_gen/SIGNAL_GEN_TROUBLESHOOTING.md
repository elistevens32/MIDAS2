# Signal Gen Troubleshooting Guide

**Last Updated:** December 2024  
**Version:** 1.0

## Table of Contents

1. [Common Issues](#common-issues)
2. [No Signals Generated](#no-signals-generated)
3. [Signals Inconsistent](#signals-inconsistent)
4. [Performance Issues](#performance-issues)
5. [Database Errors](#database-errors)
6. [Redis Errors](#redis-errors)
7. [TSN Filter Issues](#tsn-filter-issues)
8. [Strategy Issues](#strategy-issues)
9. [Deployment Issues](#deployment-issues)
10. [Debugging Tips](#debugging-tips)

## Common Issues

### Issue: No Signals Generated

**Symptoms:**
- Deployments are active but no signals appear
- Dashboard shows 0 signals today

**Possible Causes:**

1. **TSN Filters Blocking**
   - Check TSN filter results in database
   - Review `tsn_filter_results` table
   - Check filter thresholds in config

2. **Position Already Open**
   - Check `current_position` in `strategy_deployments` table
   - Verify Trade Hub position state

3. **Insufficient Bars**
   - Check bar count in cache
   - Verify `data_snapshots` table has entries
   - Check `minBarsRequired` in config

4. **Deployment Paused**
   - Check `paused_until` timestamp
   - Check Redis pause flag: `deployment:{id}:paused`

5. **Trading Halted Globally**
   - Check Redis flag: `midas:trading:halted`
   - Review halt reason

**Solutions:**

```sql
-- Check TSN filter blocks
SELECT * FROM tsn_filter_results 
WHERE deployment_id = 1 
ORDER BY created_at DESC 
LIMIT 10;

-- Check deployment status
SELECT id, name, active, current_position, paused_until, consecutive_losses
FROM strategy_deployments 
WHERE id = 1;

-- Check bar count
SELECT COUNT(*) FROM data_snapshots WHERE symbol = 'ES' AND timeframe = '5m';
```

### Issue: Signals Inconsistent

**Symptoms:**
- Same deployment produces different signals
- Signals don't match backtest results

**Possible Causes:**

1. **Different Data Source**
   - Verify using same `snapshot_id`
   - Check `data_snapshots` table for correct snapshot

2. **State Leakage**
   - Check for instance variables in strategy
   - Verify strategy is stateless

3. **Indicator Calculation Issues**
   - Verify using indicator wrappers (not raw library)
   - Check for floating-point precision issues

4. **Parameter Changes**
   - Verify parameters haven't changed
   - Check `parameters` column in database

**Solutions:**

```javascript
// Verify reproducibility
const bars1 = await loadBarsForDeployment(deployment);
const bars2 = await loadBarsForDeployment(deployment);

// Bars should be identical
assert(JSON.stringify(bars1) === JSON.stringify(bars2));

// Verify strategy is stateless
const strategy1 = new TripleMaRsi(params);
const strategy2 = new TripleMaRsi(params);
const signal1 = strategy1.generateSignal(bars, positionState);
const signal2 = strategy2.generateSignal(bars, positionState);
// Signals should be identical
```

### Issue: Performance Issues

**Symptoms:**
- Signal generation takes too long
- High CPU usage
- Slow dashboard loading

**Possible Causes:**

1. **Large Bar Counts**
   - Check `defaultLookback` in config
   - Reduce bar count if too high

2. **Redis Cache Misses**
   - Check Redis connection
   - Verify cache TTL settings
   - Check cache hit rate

3. **Too Many Concurrent Deployments**
   - Check number of active deployments
   - Consider batching or throttling

4. **Database Query Issues**
   - Check for slow queries
   - Verify indexes exist
   - Check connection pool size

**Solutions:**

```javascript
// Check cache hit rate
const cacheKey = `signal-gen:bars:ES:5m`;
const cached = await redis.get(cacheKey);
if (!cached) {
  console.log('Cache miss - loading from database');
}

// Reduce bar count
const config = configLoader.loadConfig();
config.cache.defaultLookback = 200; // Reduce from 300
```

### Issue: Database Errors

**Symptoms:**
- Database connection errors
- Query failures
- Missing tables

**Possible Causes:**

1. **Connection Issues**
   - Check database connection string
   - Verify database is running
   - Check connection pool settings

2. **Missing Tables**
   - Verify tables exist: `strategy_deployments`, `trade_signals`, `tsn_filter_results`
   - Run `1-create-db-tables.js` script

3. **Schema Mismatch**
   - Check column names match code
   - Verify data types match

**Solutions:**

```sql
-- Check table existence
SELECT table_name 
FROM information_schema.tables 
WHERE table_schema = 'public' 
AND table_name IN ('strategy_deployments', 'trade_signals', 'tsn_filter_results');

-- Check table structure
\d strategy_deployments
\d trade_signals
\d tsn_filter_results
```

### Issue: Redis Errors

**Symptoms:**
- Redis connection errors
- Cache not working
- BullMQ jobs not processing

**Possible Causes:**

1. **Connection Issues**
   - Check Redis connection string
   - Verify Redis is running
   - Check Redis password/auth

2. **Memory Issues**
   - Check Redis memory usage
   - Verify maxmemory settings
   - Check for memory leaks

3. **Network Issues**
   - Check network connectivity
   - Verify firewall rules
   - Check Redis port accessibility

**Solutions:**

```bash
# Check Redis connection
redis-cli ping
# Should return: PONG

# Check Redis memory
redis-cli info memory

# Check Redis keys
redis-cli keys "signal-gen:*"
```

### Issue: TSN Filter Issues

**Symptoms:**
- Filters blocking too many signals
- Filters not blocking when they should
- Filter state not resetting

**Possible Causes:**

1. **Configuration Issues**
   - Check TSN filter config in `config.json`
   - Verify deployment overrides
   - Check threshold values

2. **State Issues**
   - Check `tsn_filter_state` table
   - Verify consecutive loss counts
   - Check pause timestamps

3. **Data Issues**
   - Verify bars have correct timestamps
   - Check ADX/VIX data availability
   - Verify session time calculations

**Solutions:**

```sql
-- Check TSN filter state
SELECT * FROM tsn_filter_state WHERE deployment_id = 1;

-- Check consecutive losses
SELECT consecutive_losses, last_loss_time, paused_until
FROM strategy_deployments 
WHERE id = 1;

-- Check filter results
SELECT filter_name, blocked, reason, created_at
FROM tsn_filter_results 
WHERE deployment_id = 1 
ORDER BY created_at DESC 
LIMIT 20;
```

### Issue: Strategy Issues

**Symptoms:**
- Strategy not generating signals
- Strategy generating invalid signals
- Strategy errors

**Possible Causes:**

1. **Missing Implementation**
   - Verify `generateSignal()` is implemented
   - Check for required methods

2. **Invalid Signal Structure**
   - Check signal validation errors
   - Verify all required fields present
   - Check field types

3. **Indicator Errors**
   - Check indicator calculations
   - Verify sufficient bars for indicators
   - Check for null values

**Solutions:**

```javascript
// Test strategy directly
const strategy = new TripleMaRsi({ fast: 20, mid: 50, slow: 200 });
const bars = createTestBars(300);
const signal = strategy.generateSignal(bars, { currentPosition: 'flat', barsSinceEntry: 0 });

if (signal) {
  // Validate signal
  const validation = validateSignal(signal);
  if (!validation.valid) {
    console.error('Signal validation errors:', validation.errors);
  }
}
```

### Issue: Deployment Issues

**Symptoms:**
- Deployment not processing
- Deployment stuck in paused state
- Deployment not found

**Possible Causes:**

1. **Missing Snapshot**
   - Verify `snapshot_id` exists in `data_snapshots` table
   - Check snapshot has `redis_key`
   - Verify bars exist in Redis

2. **Active Flag**
   - Check `active` flag is true
   - Verify deployment not soft-deleted

3. **BullMQ Job Issues**
   - Check BullMQ jobs are scheduled
   - Verify worker is running
   - Check job queue status

**Solutions:**

```sql
-- Check deployment
SELECT id, name, active, snapshot_id, current_position, paused_until
FROM strategy_deployments 
WHERE id = 1;

-- Check snapshot
SELECT id, symbol, timeframe, redis_key, bar_count
FROM data_snapshots 
WHERE id = (SELECT snapshot_id FROM strategy_deployments WHERE id = 1);

-- Check Redis key
redis-cli GET "run-engine:snapshot:{snapshot_id}"
```

## Debugging Tips

### Enable Debug Logging

```javascript
// Set log level to debug
process.env.LOG_LEVEL = 'debug';

// Or in config
const logger = require('./utils/logger');
logger.level = 'debug';
```

### Check Signal Generation Flow

```javascript
// Add logging to engine.js
logger.debug('Processing deployment', { deploymentId: deployment.id });
logger.debug('Bars loaded', { barCount: bars.length });
logger.debug('TSN filter result', { blocked: filterResult.blocked });
logger.debug('Signal generated', { signal });
```

### Verify Bar Data

```javascript
// Check bars
const bars = await cache.getCachedBars('ES', '5m', 300);
console.log('Bar count:', bars.length);
console.log('Latest bar:', bars[bars.length - 1]);
console.log('Bar timestamps:', bars.map(b => new Date(b.timestamp).toISOString()));
```

### Test TSN Filters Individually

```javascript
// Test ADX filter
const { checkAdxFilter } = require('./signal-gen/tsn/adxFilter');
const adxResult = checkAdxFilter(bars, 23);
console.log('ADX filter result:', adxResult);

// Test session filter
const { checkSessionFilter } = require('./signal-gen/tsn/sessionFilter');
const sessionResult = checkSessionFilter(Date.now(), '09:45', '15:30', 15, 15);
console.log('Session filter result:', sessionResult);
```

### Monitor BullMQ Jobs

```javascript
// Check queue status
const { signalGenerationQueue } = require('./jobs/queues');
const jobs = await signalGenerationQueue.getJobs(['waiting', 'active']);
console.log('Active jobs:', jobs.length);
```

### Check Database Queries

```sql
-- Check recent signals
SELECT * FROM trade_signals 
WHERE deployment_id = 1 
ORDER BY created_at DESC 
LIMIT 10;

-- Check TSN filter blocks
SELECT filter_name, COUNT(*) as blocks
FROM tsn_filter_results 
WHERE deployment_id = 1 
AND blocked = true
GROUP BY filter_name;

-- Check deployment performance
SELECT 
  deployment_id,
  COUNT(*) as signals,
  AVG(confidence) as avg_confidence,
  SUM(CASE WHEN blocked_by_tsn THEN 1 ELSE 0 END) as blocks
FROM trade_signals
WHERE deployment_id = 1
AND created_at > NOW() - INTERVAL '24 hours'
GROUP BY deployment_id;
```

## Performance Debugging

### Check Indicator Performance

```javascript
const { measureTime } = require('./tests/integration/signal-gen/performance.test');

const close = Array(500).fill(0).map((_, i) => 4000 + i * 0.5);
const { durationMs } = measureTime(() => {
  sma.calculate(close, 20);
});
console.log(`SMA calculation: ${durationMs}ms`);
```

### Check Strategy Performance

```javascript
const bars = createTestBars(300);
const strategy = new TripleMaRsi({ fast: 20, mid: 50, slow: 200 });
const start = Date.now();
const signal = strategy.generateSignal(bars, { currentPosition: 'flat', barsSinceEntry: 0 });
const duration = Date.now() - start;
console.log(`Strategy execution: ${duration}ms`);
```

### Check Cache Performance

```javascript
const start = Date.now();
const bars = await cache.getCachedBars('ES', '5m', 300);
const duration = Date.now() - start;
console.log(`Cache load: ${duration}ms`);
```

## Common Error Messages

### "No data snapshot found"

**Cause:** `data_snapshots` table has no entry for symbol/timeframe

**Solution:**
```sql
-- Check snapshots
SELECT * FROM data_snapshots WHERE symbol = 'ES' AND timeframe = '5m';

-- Create snapshot if missing (requires Run Engine)
```

### "Snapshot has no redis_key"

**Cause:** Snapshot exists but `redis_key` is null

**Solution:**
```sql
-- Check snapshot
SELECT id, redis_key FROM data_snapshots WHERE id = 1;

-- Update snapshot with redis_key if needed
```

### "Empty bars from snapshot"

**Cause:** Snapshot exists but Redis key has no data

**Solution:**
```bash
# Check Redis key
redis-cli GET "run-engine:snapshot:{redis_key}"

# Reload snapshot if needed
```

### "Signal validation failed"

**Cause:** Signal missing required fields

**Solution:**
```javascript
// Check validation errors
const validation = validateSignal(signal);
console.error('Validation errors:', validation.errors);
```

### "TSN filter error"

**Cause:** TSN filter threw an error (fails open)

**Solution:**
- Check filter logs
- Verify filter configuration
- Check data availability (ADX, VIX, etc.)

## Getting Help

### Check Logs

```bash
# Application logs
tail -f logs/midas-app.log | grep signal-gen

# Error logs
tail -f logs/midas-app-error.log | grep signal-gen
```

### Run Tests

```bash
# Run structure validation
npm run test:signal-gen-structure

# Run reproducibility tests
npm run test:signal-gen-reproducibility

# Run performance tests
npm run test:signal-gen-performance
```

### Check Configuration

```javascript
// Load and verify config
const configLoader = require('./signal-gen/config/configLoader');
const config = configLoader.loadConfig();
console.log('TSN Filters config:', config.tsnFilters);
console.log('Cache config:', config.cache);
```

## Next Steps

- Review [Architecture Overview](./SIGNAL_GEN_ARCHITECTURE.md)
- Check [Strategy Development Guide](./SIGNAL_GEN_STRATEGY_DEVELOPMENT.md)
- See [API Documentation](./SIGNAL_GEN_API.md)

