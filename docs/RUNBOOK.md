# MIDAS Runbook

Operational procedures for MIDAS alerts and incidents.

---

## Alert Index

| Alert | Severity | Source | Section |
|-------|----------|--------|---------|
| MIDAS service down | Critical | Healthchecks | [Service Down](#midas-service-down) |
| Litestream not running | Critical | Healthchecks | [Litestream Down](#litestream-not-running) |
| Replica lag exceeded | Warning | Cron job | [Replica Lag](#replica-lag-exceeded) |
| Restart loop detected | Critical | systemd | [Restart Loop](#restart-loop-detected) |
| Disk space low | Warning | Monitoring | [Disk Space](#disk-space-low) |
| Database integrity error | Critical | MIDAS | [Database Error](#database-integrity-error) |
| Gateway not connected | Warning | MIDAS | [Gateway Down](#gateway-not-connected) |
| Clock drift detected | Warning/Critical | MIDAS | [Clock Drift](#clock-drift-detected) |
| Market data not live | Critical | MIDAS | [Market Data Delayed](#market-data-not-live) |
| Account data stale | Critical | MIDAS | [Account Data Stale](#account-data-stale) |
| Contract resolution failed | Error | MIDAS | [Contract Error](#contract-resolution-failed) |

---

## MIDAS Service Down

### What triggered it
Healthchecks.io did not receive a ping within the configured grace period.

### How to confirm
```bash
sudo systemctl status midas
sudo journalctl -u midas -n 100
```

### What to do
1. Check if MIDAS is running:
   ```bash
   sudo systemctl status midas
   ```

2. If stopped, check why it stopped:
   ```bash
   sudo journalctl -u midas --since "1 hour ago"
   ```

3. If crashed, check for errors:
   ```bash
   sudo journalctl -u midas | grep -i error | tail -20
   ```

4. Restart if appropriate:
   ```bash
   sudo systemctl start midas
   ```

5. If in restart loop, see [Restart Loop](#restart-loop-detected).

### How to verify recovery
```bash
sudo systemctl status midas
# Check Healthchecks.io dashboard for resumed pings
```

---

## Litestream Not Running

### What triggered it
Litestream service stopped or crashed. Database replication is not active.

### How to confirm
```bash
sudo systemctl status litestream
pgrep -x litestream
```

### What to do
1. Check Litestream status:
   ```bash
   sudo systemctl status litestream
   sudo journalctl -u litestream -n 50
   ```

2. If MIDAS is still running, Litestream should be running. This is critical.

3. Restart Litestream:
   ```bash
   sudo systemctl start litestream
   ```

4. If Litestream won't start, check:
   - Database exists: `ls -la /opt/midas/data/midas.db`
   - WAL mode enabled: `sqlite3 /opt/midas/data/midas.db "PRAGMA journal_mode;"`
   - Config valid: `/opt/midas/deploy/litestream.yml`

### How to verify recovery
```bash
sudo systemctl status litestream
# Watch for replication messages:
sudo journalctl -u litestream -f
```

---

## Replica Lag Exceeded

### What triggered it
The freshness check detected replica is behind by more than the threshold.

### How to confirm
```bash
sudo /opt/midas/deploy/check-replica-freshness.sh
```

### What to do
1. Check Litestream is running:
   ```bash
   sudo systemctl status litestream
   ```

2. Check Litestream logs for errors:
   ```bash
   sudo journalctl -u litestream | grep -i error | tail -20
   ```

3. Check disk space:
   ```bash
   df -h /var/backups/midas/replica
   ```

4. If disk full, clean old generations:
   ```bash
   # Litestream manages retention, but check:
   ls -la /var/backups/midas/replica/generations/
   ```

5. Restart Litestream if needed:
   ```bash
   sudo systemctl restart litestream
   ```

### How to verify recovery
```bash
sudo /opt/midas/deploy/check-replica-freshness.sh
# Should show "Replica is fresh"
```

---

## Restart Loop Detected

### What triggered it
MIDAS has hit the restart limit (5 restarts in 5 minutes) and entered failed state.

### How to confirm
```bash
sudo systemctl status midas
# Look for "failed" state
sudo journalctl -u midas --since "10 minutes ago"
```

### What to do
1. Identify root cause from logs:
   ```bash
   sudo journalctl -u midas --since "1 hour ago" | grep -E "error|fail|crash" -i
   ```

2. Common causes:
   - Database corruption → [Database Error](#database-integrity-error)
   - Configuration error → Check `/opt/midas/config/.env`
   - Dependency missing → Check `node_modules`
   - Port conflict → Check if another process on same port

3. Fix the underlying issue before restarting.

4. Reset failed state and restart:
   ```bash
   sudo systemctl reset-failed midas
   sudo systemctl start midas
   ```

### How to verify recovery
```bash
sudo systemctl status midas
# Should be "active (running)"
# Watch logs for a few minutes:
sudo journalctl -u midas -f
```

---

## Disk Space Low

### What triggered it
Disk usage exceeded threshold on a monitored partition.

### How to confirm
```bash
df -h
```

### What to do
1. Identify what's using space:
   ```bash
   sudo du -sh /opt/midas/*
   sudo du -sh /var/log/*
   sudo du -sh /var/backups/midas/*
   ```

2. Clean old logs:
   ```bash
   sudo journalctl --vacuum-time=7d
   sudo logrotate -f /etc/logrotate.d/midas
   ```

3. Clean old snapshots (keep recent):
   ```bash
   ls -la /var/backups/midas/snapshots/
   # Remove old snapshots if needed
   ```

4. Clean old code backups:
   ```bash
   ls -la /var/backups/midas/code/
   # Remove old backups if needed
   ```

### How to verify recovery
```bash
df -h
# Should show acceptable usage
```

---

## Database Integrity Error

### What triggered it
SQLite integrity check failed or MIDAS detected corruption.

### How to confirm
```bash
sqlite3 /opt/midas/data/midas.db "PRAGMA integrity_check;"
```

### What to do
1. Stop MIDAS immediately:
   ```bash
   sudo systemctl stop midas litestream
   ```

2. Backup corrupted database (for analysis):
   ```bash
   sudo cp /opt/midas/data/midas.db /var/backups/midas/midas.db.corrupted
   ```

3. Restore from replica:
   ```bash
   sudo /opt/midas/deploy/restore.sh --from-replica --verify --force
   ```

4. If replica is also corrupted, restore from snapshot:
   ```bash
   ls -la /var/backups/midas/snapshots/
   sudo /opt/midas/deploy/restore.sh --from-snapshot /var/backups/midas/snapshots/midas_LATEST.db --verify
   ```

5. Start services:
   ```bash
   sudo systemctl start litestream midas
   ```

### How to verify recovery
```bash
sqlite3 /opt/midas/data/midas.db "PRAGMA integrity_check;"
# Should output: ok
sudo systemctl status midas
```

---

## Gateway Not Connected

### What triggered it
MIDAS cannot connect to IB Gateway, or Gateway is not authenticated.

### How to confirm
```bash
sudo systemctl status ibc-gateway
sudo journalctl -u ibc-gateway -n 50
```

### What to do
1. Check Gateway service:
   ```bash
   sudo systemctl status ibc-gateway
   ```

2. Check if this is during the daily restart window:
   - Gateway restarts ~04:45-05:15 UTC daily
   - This is expected; wait for restart to complete

3. Check if 2FA is required:
   - During credential window (Sunday 05:00-07:00 UTC)
   - May require manual login

4. Restart Gateway if needed:
   ```bash
   sudo systemctl restart ibc-gateway
   # Wait for authentication (can take 1-2 minutes)
   ```

5. MIDAS should automatically retry connection.

### How to verify recovery
```bash
# Check MIDAS logs for connection restored:
sudo journalctl -u midas | grep -i "connected" | tail -5
# Check Healthchecks.io broker subsystem
```

---

## Clock Drift Detected

### What triggered it
The system clock on the MIDAS server differs from the IBKR Gateway clock by more than the configured threshold.

**Warning threshold:** 500ms drift
**Alert threshold:** 2000ms drift (triggers `reduce_only` mode)

### How to confirm
```bash
# Check MIDAS health endpoint
curl -s http://localhost:3000/health | jq '.clockDrift'

# Check system time vs NTP
timedatectl status
ntpq -p
```

### What to do
1. Check if drift is transient or persistent:
   ```bash
   # Watch drift over time in MIDAS logs
   sudo journalctl -u midas | grep -i "clock drift" | tail -20
   ```

2. If persistent, sync system clock:
   ```bash
   sudo systemctl restart systemd-timesyncd
   # or if using ntpd:
   sudo ntpdate -b pool.ntp.org
   ```

3. If IBKR Gateway clock is wrong, restart Gateway:
   ```bash
   sudo systemctl restart ibc-gateway
   ```

4. MIDAS will automatically exit `reduce_only` when drift returns to normal.

### How to verify recovery
```bash
curl -s http://localhost:3000/health | jq '.clockDrift'
# Should show drift below thresholds
# Check trading mode returned to normal
curl -s http://localhost:3000/api/controls/status | jq '.tradingMode'
```

---

## Market Data Not Live

### What triggered it
IBKR is providing delayed or frozen market data instead of live data. This triggers immediate `reduce_only` mode.

### How to confirm
```bash
# Check market data type in health
curl -s http://localhost:3000/health | jq '.marketData'

# Check MIDAS logs
sudo journalctl -u midas | grep -i "market data type" | tail -10
```

### What to do
1. Check IBKR market data subscription:
   - Log into IBKR Account Management
   - Verify market data subscriptions are active
   - Check for any subscription expiration notices

2. Check Gateway authentication:
   ```bash
   sudo journalctl -u ibc-gateway | grep -i "auth\|login" | tail -10
   ```

3. Restart Gateway to refresh data subscriptions:
   ```bash
   sudo systemctl restart ibc-gateway
   # Wait for re-authentication
   sleep 60
   sudo systemctl restart midas
   ```

4. If problem persists, contact IBKR support about market data subscriptions.

### How to verify recovery
```bash
curl -s http://localhost:3000/health | jq '.marketData.type'
# Should show "LIVE"
# Trading mode should return to normal
```

---

## Account Data Stale

### What triggered it
Account equity and position data has not been updated within the staleness threshold (configured in `config/instruments.yaml`). This blocks position sizing and triggers `reduce_only` mode.

### How to confirm
```bash
# Check account data age in health
curl -s http://localhost:3000/health | jq '.account'

# Check last update time
sqlite3 /opt/midas/data/midas.db "SELECT * FROM account_snapshots ORDER BY taken_at DESC LIMIT 1;"
```

### What to do
1. Check IBKR Gateway connection:
   ```bash
   sudo journalctl -u midas | grep -i "account" | tail -20
   ```

2. Check if account requests are being made:
   ```bash
   sudo journalctl -u midas | grep -i "reqAccountSummary\|reqPositions" | tail -10
   ```

3. Restart MIDAS to force account refresh:
   ```bash
   sudo systemctl restart midas
   ```

4. If account data still not updating, check Gateway connection (see [Gateway Down](#gateway-not-connected)).

### How to verify recovery
```bash
curl -s http://localhost:3000/health | jq '.account.ageMs'
# Should be less than staleness threshold
# Trading mode should return to normal
```

---

## Contract Resolution Failed

### What triggered it
MIDAS could not resolve a symbol from `config/instruments.yaml` to a valid IBKR contract. The symbol is refused for trading.

**Causes:**
- Symbol returns ambiguous results (multiple contracts)
- Symbol not found in IBKR
- Network/connection error during resolution

### How to confirm
```bash
# Check contract resolution log
curl -s http://localhost:3000/health | jq '.instruments'

# Check database for resolution errors
sqlite3 /opt/midas/data/midas.db "SELECT * FROM instruments WHERE con_id IS NULL;"
```

### What to do
1. Check the specific error in logs:
   ```bash
   sudo journalctl -u midas | grep -i "contract\|ambiguous\|resolution" | tail -20
   ```

2. For ambiguous symbols, update `config/instruments.yaml` with more specific parameters:
   ```yaml
   SPY:
     exchange: ARCA    # Be specific about exchange
     currency: USD
     secType: STK
   ```

3. Trigger contract re-resolution:
   ```bash
   sudo systemctl restart midas
   ```

4. If symbol is valid but not resolving, check IBKR Gateway connection.

### How to verify recovery
```bash
# Check all instruments resolved
sqlite3 /opt/midas/data/midas.db "SELECT symbol, con_id FROM instruments;"
# All should have valid con_id values
```

---

## General Procedures

### Emergency Stop
```bash
sudo systemctl stop midas
# Positions remain at broker; stops new orders
```

### Full System Restart
```bash
sudo systemctl restart litestream ibc-gateway
sleep 30  # Wait for Gateway auth
sudo systemctl restart midas
```

### Check All Systems
```bash
sudo systemctl status litestream ibc-gateway midas
df -h /opt/midas /var/backups
sqlite3 /opt/midas/data/midas.db "PRAGMA integrity_check;"
/opt/midas/deploy/check-replica-freshness.sh
```

---

## Scripts Reference

Permanent diagnostic and operational scripts in `scripts/`.

### Database & Configuration

| Script | Purpose | Usage |
|--------|---------|-------|
| `run-migrations.js` | Run database migrations | `node scripts/run-migrations.js [--status\|--up\|--down]` |
| `seed-accounts.js` | Sync accounts from YAML to database | `node scripts/seed-accounts.js` |

### Gateway & Connection Diagnostics

| Script | Purpose | Usage |
|--------|---------|-------|
| `verify-gateway.js` | Verify IB Gateway is accessible | `node scripts/verify-gateway.js [--port 4002]` |
| `test-paper-connection.js` | Test paper trading connection | `IBKR_PORT=4002 node scripts/test-paper-connection.js` |
| `test-ibkr-state.js` | Verify IBKR state changes reflect in UI | `node scripts/test-ibkr-state.js` |
| `probe-client-lifecycle.js` | Debug event dispatcher listener lifecycle | `node scripts/probe-client-lifecycle.js` |

### Market Data & Trading

| Script | Purpose | Usage |
|--------|---------|-------|
| `test-market-data.js` | Test market data subscription | `node scripts/test-market-data.js [SYMBOL]` |
| `replay.js` | Replay historical bars through pipeline | `node scripts/replay.js --date 2024-01-15` |

### Integration Testing

| Script | Purpose | Usage |
|--------|---------|-------|
| `run-phase4-integration.js` | Run Control Strategy through real pipeline | `MIDAS_NO_TRADE=true node scripts/run-phase4-integration.js` |
| `run-harness-integration.js` | Run harness integration tests | `node scripts/run-harness-integration.js` |
| `run-scenario.js` | Run the eleven test scenarios | `node scripts/run-scenario.js` |

### Common Diagnostic Workflows

**Gateway won't connect:**
```bash
node scripts/verify-gateway.js --port 4002
# If fails, check Gateway is running
sudo systemctl status ibc-gateway
```

**Market data issues:**
```bash
node scripts/test-market-data.js SPY
# Shows subscription status and bar flow
```

**After account configuration changes:**
```bash
node scripts/seed-accounts.js
node scripts/run-migrations.js --status
```

---

## Escalation

If unable to resolve:
1. Record all actions taken and log outputs
2. Create snapshot before further changes: `/opt/midas/deploy/create-snapshot.sh`
3. Contact: [operator contact info]

---

*Last updated: Phase 5.5 (Scripts Reference added)*
