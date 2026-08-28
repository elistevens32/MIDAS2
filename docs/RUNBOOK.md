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

## Escalation

If unable to resolve:
1. Record all actions taken and log outputs
2. Create snapshot before further changes: `/opt/midas/deploy/create-snapshot.sh`
3. Contact: [operator contact info]

---

*Last updated: Phase 3B*
