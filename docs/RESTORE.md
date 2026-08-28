# MIDAS Database Restore Procedures

This document covers database restoration from Litestream replicas and snapshots, integrity verification, and bringing MIDAS up against a restored database.

---

## Overview

MIDAS uses SQLite with Litestream for continuous replication. There are two restore paths:

| Method | Use Case | Recovery Time | Data Loss |
|--------|----------|---------------|-----------|
| **Litestream Replica** | Primary restore method | ~1-5 minutes | Minimal (seconds) |
| **Snapshot** | Point-in-time recovery | ~1-2 minutes | To snapshot time |

---

## Prerequisites

Before restoring:

1. **Stop MIDAS and Litestream**
   ```bash
   sudo systemctl stop midas
   sudo systemctl stop litestream
   ```

2. **Verify services are stopped**
   ```bash
   pgrep -f "node.*midas" && echo "MIDAS still running!"
   pgrep -x "litestream" && echo "Litestream still running!"
   ```

3. **Confirm you have a valid restore source**
   - Replica: `/var/backups/midas/replica/`
   - Snapshot: `/var/backups/midas/snapshots/midas_*.db`

---

## Restore from Litestream Replica

This is the primary restore method. It recovers to the most recent replicated state.

### Quick Restore

```bash
# Stop services
sudo systemctl stop midas litestream

# Run restore script
sudo /opt/midas/deploy/restore.sh --from-replica --verify

# Start services
sudo systemctl start litestream
sudo systemctl start midas
```

### Manual Restore

If the script fails, perform manual restore:

```bash
# 1. Stop services
sudo systemctl stop midas litestream

# 2. Backup existing database (optional)
sudo mv /opt/midas/data/midas.db /opt/midas/data/midas.db.broken

# 3. Restore from replica
sudo litestream restore -o /opt/midas/data/midas.db /var/backups/midas/replica

# 4. Verify integrity
sqlite3 /opt/midas/data/midas.db "PRAGMA integrity_check;"

# 5. Ensure WAL mode
sqlite3 /opt/midas/data/midas.db "PRAGMA journal_mode=WAL;"

# 6. Set permissions
sudo chown midas:midas /opt/midas/data/midas.db
sudo chmod 644 /opt/midas/data/midas.db

# 7. Start services
sudo systemctl start litestream
sudo systemctl start midas
```

---

## Restore from Snapshot

Use this for point-in-time recovery when you need to restore to a specific state.

### List Available Snapshots

```bash
ls -la /var/backups/midas/snapshots/
```

### Restore from Snapshot

```bash
# Stop services
sudo systemctl stop midas litestream

# Restore from specific snapshot
sudo /opt/midas/deploy/restore.sh --from-snapshot /var/backups/midas/snapshots/midas_20260828_120000.db --verify

# Start services
sudo systemctl start litestream
sudo systemctl start midas
```

### Create a Snapshot Before Risky Operations

```bash
# Create snapshot (safe while database is in use)
sudo /opt/midas/deploy/create-snapshot.sh

# Output shows snapshot path, e.g.:
# /var/backups/midas/snapshots/midas_20260828_143022.db
```

---

## Integrity Verification

Always verify the restored database before starting MIDAS.

### Automatic Verification

The restore script runs verification automatically with `--verify`:

```bash
sudo /opt/midas/deploy/restore.sh --from-replica --verify
```

### Manual Verification

```bash
# Check integrity
sqlite3 /opt/midas/data/midas.db "PRAGMA integrity_check;"
# Expected output: ok

# Check journal mode
sqlite3 /opt/midas/data/midas.db "PRAGMA journal_mode;"
# Expected output: wal

# Check tables exist
sqlite3 /opt/midas/data/midas.db ".tables"

# Check row counts
sqlite3 /opt/midas/data/midas.db "SELECT name, (SELECT COUNT(*) FROM pragma_table_info(name)) as columns FROM sqlite_master WHERE type='table';"
```

### Verify Against Pre-Disaster Checksum

If you have a pre-disaster checksum:

```bash
sha256sum /opt/midas/data/midas.db
# Compare with stored checksum
```

---

## Bringing MIDAS Up After Restore

### Service Start Order

**Critical:** Litestream must start before MIDAS.

```bash
# 1. Start Litestream first
sudo systemctl start litestream

# 2. Verify Litestream is replicating
sudo journalctl -u litestream -f &
# Look for: "replicating" messages

# 3. Start MIDAS
sudo systemctl start midas

# 4. Verify MIDAS is running
sudo systemctl status midas

# 5. Check Healthchecks
# Verify pings resume on Healthchecks.io dashboard
```

### Verify Recovery

```bash
# Check MIDAS logs
sudo journalctl -u midas -f

# Look for:
# - "Database connection established"
# - "Scheduler started"
# - "Healthchecks ping sent"

# Check replica freshness
sudo /opt/midas/deploy/check-replica-freshness.sh
```

---

## Recovery Scenarios

### Scenario 1: Corrupted Database

Symptoms: MIDAS fails to start, integrity check fails

```bash
sudo systemctl stop midas litestream
sudo /opt/midas/deploy/restore.sh --from-replica --verify --force
sudo systemctl start litestream midas
```

### Scenario 2: Accidental Data Deletion

Symptoms: Missing data, incorrect state

```bash
# Find last good snapshot
ls -la /var/backups/midas/snapshots/

# Restore to specific point
sudo systemctl stop midas litestream
sudo /opt/midas/deploy/restore.sh --from-snapshot /var/backups/midas/snapshots/midas_YYYYMMDD_HHMMSS.db --verify
sudo systemctl start litestream midas
```

### Scenario 3: VPS Rebuild / New Server

```bash
# 1. Install MIDAS (deploy.sh)
# 2. Copy replica from backup location
sudo mkdir -p /var/backups/midas/replica
sudo rsync -av backup-server:/backups/midas/replica/ /var/backups/midas/replica/

# 3. Restore
sudo /opt/midas/deploy/restore.sh --from-replica --verify

# 4. Configure and start
sudo /opt/midas/deploy/ensure-wal-mode.sh
sudo systemctl enable litestream midas
sudo systemctl start litestream midas
```

### Scenario 4: Litestream Replica Unavailable

Fall back to most recent snapshot:

```bash
sudo systemctl stop midas litestream
sudo /opt/midas/deploy/restore.sh --from-snapshot /var/backups/midas/snapshots/$(ls -t /var/backups/midas/snapshots/ | head -1) --verify
sudo systemctl start litestream midas
```

---

## Recovery Time Objectives

| Metric | Target | Notes |
|--------|--------|-------|
| Litestream restore | < 5 min | For typical database size |
| Snapshot restore | < 2 min | File copy only |
| Total recovery | < 10 min | Including verification |

Restore times are logged to: `/var/log/midas/restore-timing.txt`

---

## Troubleshooting

### "Litestream restore failed"

1. Check replica exists: `ls -la /var/backups/midas/replica/`
2. Check disk space: `df -h /opt/midas/data/`
3. Check Litestream logs: `journalctl -u litestream`

### "Integrity check failed"

1. Try restoring from an earlier replica generation
2. Fall back to snapshot: `--from-snapshot`
3. Check for disk errors: `dmesg | grep -i error`

### "Permission denied"

```bash
sudo chown midas:midas /opt/midas/data/midas.db
sudo chmod 644 /opt/midas/data/midas.db
```

### "Journal mode is not WAL"

```bash
sudo /opt/midas/deploy/ensure-wal-mode.sh
```

### "MIDAS won't connect to restored database"

1. Check file exists: `ls -la /opt/midas/data/midas.db`
2. Check permissions: `ls -la /opt/midas/data/`
3. Check MIDAS config points to correct path
4. Check MIDAS logs: `journalctl -u midas`

---

## Preventive Measures

### Daily Snapshots

Add to crontab:
```bash
0 0 * * * /opt/midas/deploy/create-snapshot.sh >> /var/log/midas/snapshot.log 2>&1
```

### Replica Freshness Monitoring

Add to crontab:
```bash
*/5 * * * * /opt/midas/deploy/check-replica-freshness.sh --alert >> /var/log/midas/freshness.log 2>&1
```

### Offsite Backup

Configure Litestream with S3 replica (post-MVP):
```yaml
replicas:
  - name: s3
    type: s3
    bucket: midas-backups
    path: replica
```

---

## Emergency Contacts

- **VPS Provider:** [contact info]
- **Operator:** [contact info]

---

*Last updated: Phase 3B.4*
