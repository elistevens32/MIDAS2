#!/bin/bash
# Cleanup Old Backups - Phase 3B
#
# Removes old snapshots and code backups to free disk space.
# Run weekly via cron.
#
# Configuration (from deployment.yaml):
# - max_snapshots: 14
# - max_code_backups: 10
#
# Usage: ./cleanup-old-backups.sh [--dry-run]

set -e

# Configuration
SNAPSHOTS_DIR="/var/backups/midas/snapshots"
CODE_BACKUPS_DIR="/var/backups/midas/code"
MAX_SNAPSHOTS=14
MAX_CODE_BACKUPS=10

DRY_RUN=false

# Parse arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        --dry-run)
            DRY_RUN=true
            shift
            ;;
        *)
            echo "Unknown option: $1" >&2
            exit 1
            ;;
    esac
done

log() {
    echo "[$(date -u +"%Y-%m-%d %H:%M:%S UTC")] $1"
}

# Clean old snapshots
cleanup_snapshots() {
    log "Checking snapshots in $SNAPSHOTS_DIR..."

    if [ ! -d "$SNAPSHOTS_DIR" ]; then
        log "Snapshots directory does not exist"
        return
    fi

    # Count current snapshots
    SNAPSHOT_COUNT=$(find "$SNAPSHOTS_DIR" -name "*.db" -type f 2>/dev/null | wc -l)
    log "Current snapshot count: $SNAPSHOT_COUNT"

    if [ "$SNAPSHOT_COUNT" -le "$MAX_SNAPSHOTS" ]; then
        log "No cleanup needed (max: $MAX_SNAPSHOTS)"
        return
    fi

    # Get oldest snapshots to delete
    DELETE_COUNT=$((SNAPSHOT_COUNT - MAX_SNAPSHOTS))
    log "Removing $DELETE_COUNT old snapshots..."

    find "$SNAPSHOTS_DIR" -name "*.db" -type f -printf '%T+ %p\n' 2>/dev/null | \
        sort | head -n "$DELETE_COUNT" | cut -d' ' -f2- | while read -r snapshot; do
        if $DRY_RUN; then
            log "[DRY RUN] Would delete: $snapshot"
        else
            rm -f "$snapshot"
            log "Deleted: $snapshot"
        fi
    done
}

# Clean old code backups
cleanup_code_backups() {
    log "Checking code backups in $CODE_BACKUPS_DIR..."

    if [ ! -d "$CODE_BACKUPS_DIR" ]; then
        log "Code backups directory does not exist"
        return
    fi

    # Count current backups (directories)
    BACKUP_COUNT=$(find "$CODE_BACKUPS_DIR" -maxdepth 1 -type d | wc -l)
    BACKUP_COUNT=$((BACKUP_COUNT - 1))  # Subtract the directory itself
    log "Current backup count: $BACKUP_COUNT"

    if [ "$BACKUP_COUNT" -le "$MAX_CODE_BACKUPS" ]; then
        log "No cleanup needed (max: $MAX_CODE_BACKUPS)"
        return
    fi

    # Get oldest backups to delete
    DELETE_COUNT=$((BACKUP_COUNT - MAX_CODE_BACKUPS))
    log "Removing $DELETE_COUNT old code backups..."

    find "$CODE_BACKUPS_DIR" -maxdepth 1 -type d -printf '%T+ %p\n' 2>/dev/null | \
        sort | head -n "$DELETE_COUNT" | cut -d' ' -f2- | while read -r backup; do
        # Don't delete the root directory
        if [ "$backup" != "$CODE_BACKUPS_DIR" ]; then
            if $DRY_RUN; then
                log "[DRY RUN] Would delete: $backup"
            else
                rm -rf "$backup"
                log "Deleted: $backup"
            fi
        fi
    done
}

# Clean old logs (older than 30 days)
cleanup_old_logs() {
    log "Checking old logs..."

    LOG_DIR="/var/log/midas"
    if [ ! -d "$LOG_DIR" ]; then
        log "Log directory does not exist"
        return
    fi

    OLD_LOGS=$(find "$LOG_DIR" -name "*.log.*" -type f -mtime +30 2>/dev/null | wc -l)
    log "Old log files (>30 days): $OLD_LOGS"

    if [ "$OLD_LOGS" -gt 0 ]; then
        if $DRY_RUN; then
            log "[DRY RUN] Would delete $OLD_LOGS old log files"
        else
            find "$LOG_DIR" -name "*.log.*" -type f -mtime +30 -delete 2>/dev/null
            log "Deleted $OLD_LOGS old log files"
        fi
    fi
}

# Main
main() {
    log "=== MIDAS Backup Cleanup ==="

    if $DRY_RUN; then
        log "DRY RUN MODE - no files will be deleted"
    fi

    cleanup_snapshots
    cleanup_code_backups
    cleanup_old_logs

    log "Cleanup complete"
}

main
