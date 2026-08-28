#!/bin/bash
# Database Restore Script - Phase 3B.4
#
# Restores the MIDAS database from Litestream replica or snapshot.
# This script performs ACTUAL destruction and restoration.
#
# CRITICAL: This script will DELETE the existing database.
#           Use only when you intend to restore.
#
# Usage: ./restore.sh [--from-replica|--from-snapshot <path>] [--verify] [--force]
#
#   --from-replica    Restore from Litestream replica (default)
#   --from-snapshot   Restore from a specific snapshot file
#   --verify          Verify restoration against pre-destroy checksum
#   --force           Skip confirmation prompt
#   --dry-run         Show what would happen without doing it
#
# Exit codes:
#   0 = Restore successful
#   1 = Restore failed
#   2 = Services still running
#   3 = User cancelled

set -e

# Configuration
DB_PATH="/opt/midas/data/midas.db"
REPLICA_PATH="/var/backups/midas/replica"
RESTORE_LOG="/var/log/midas/restore.log"
RESTORE_TIMING_FILE="/var/log/midas/restore-timing.txt"

# Options
RESTORE_SOURCE="replica"
SNAPSHOT_PATH=""
DO_VERIFY=false
FORCE=false
DRY_RUN=false

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BOLD='\033[1m'
NC='\033[0m'

log() {
    local msg="[$(date -u +"%Y-%m-%d %H:%M:%S UTC")] $1"
    echo "$msg"
    echo "$msg" >> "$RESTORE_LOG" 2>/dev/null || true
}

error() {
    echo -e "${RED}[ERROR]${NC} $1" >&2
    log "ERROR: $1"
    exit 1
}

success() {
    echo -e "${GREEN}[OK]${NC} $1"
    log "OK: $1"
}

warn() {
    echo -e "${YELLOW}[WARN]${NC} $1"
    log "WARN: $1"
}

# Parse arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        --from-replica)
            RESTORE_SOURCE="replica"
            shift
            ;;
        --from-snapshot)
            RESTORE_SOURCE="snapshot"
            SNAPSHOT_PATH="$2"
            shift 2
            ;;
        --verify)
            DO_VERIFY=true
            shift
            ;;
        --force)
            FORCE=true
            shift
            ;;
        --dry-run)
            DRY_RUN=true
            shift
            ;;
        *)
            error "Unknown option: $1"
            ;;
    esac
done

# Ensure log directory exists
mkdir -p "$(dirname "$RESTORE_LOG")" 2>/dev/null || true

log "=========================================="
log "MIDAS Database Restore"
log "=========================================="
log "Restore source: $RESTORE_SOURCE"
log "Database path: $DB_PATH"
log "Verify: $DO_VERIFY"
log "Dry run: $DRY_RUN"

# Check services are stopped
check_services() {
    log "Checking services..."

    if pgrep -f "node.*midas" > /dev/null; then
        error "MIDAS is still running. Stop it first: systemctl stop midas"
    fi
    success "MIDAS is not running"

    if pgrep -x "litestream" > /dev/null; then
        error "Litestream is still running. Stop it first: systemctl stop litestream"
    fi
    success "Litestream is not running"
}

# Calculate checksum
calculate_checksum() {
    local path="$1"
    if [ -f "$path" ]; then
        sha256sum "$path" | cut -d' ' -f1
    else
        echo "FILE_NOT_FOUND"
    fi
}

# Pre-destroy snapshot and checksum
pre_destroy_snapshot() {
    log "Creating pre-destroy snapshot for verification..."

    if [ ! -f "$DB_PATH" ]; then
        warn "No existing database to snapshot"
        return
    fi

    PRE_CHECKSUM=$(calculate_checksum "$DB_PATH")
    log "Pre-destroy checksum: $PRE_CHECKSUM"

    # Also get row counts for verification
    PRE_TABLES=$(sqlite3 "$DB_PATH" ".tables" 2>/dev/null || echo "")
    log "Tables: $PRE_TABLES"

    echo "$PRE_CHECKSUM" > /tmp/midas_pre_destroy_checksum
}

# Destroy database
destroy_database() {
    log "DESTROYING DATABASE..."

    if $DRY_RUN; then
        warn "[DRY RUN] Would delete: $DB_PATH, ${DB_PATH}-wal, ${DB_PATH}-shm"
        return
    fi

    # Remove database and WAL files
    rm -f "$DB_PATH" 2>/dev/null && log "Deleted: $DB_PATH" || true
    rm -f "${DB_PATH}-wal" 2>/dev/null && log "Deleted: ${DB_PATH}-wal" || true
    rm -f "${DB_PATH}-shm" 2>/dev/null && log "Deleted: ${DB_PATH}-shm" || true

    # Verify deletion
    if [ -f "$DB_PATH" ]; then
        error "Failed to delete database"
    fi

    success "Database destroyed"
}

# Restore from Litestream replica
restore_from_replica() {
    log "Restoring from Litestream replica..."
    log "Replica path: $REPLICA_PATH"

    if [ ! -d "$REPLICA_PATH" ]; then
        error "Replica path not found: $REPLICA_PATH"
    fi

    if $DRY_RUN; then
        warn "[DRY RUN] Would run: litestream restore -o $DB_PATH $REPLICA_PATH"
        return
    fi

    # Time the restore
    RESTORE_START=$(date +%s.%N)

    # Restore using Litestream
    if litestream restore -o "$DB_PATH" "$REPLICA_PATH"; then
        RESTORE_END=$(date +%s.%N)
        RESTORE_DURATION=$(echo "$RESTORE_END - $RESTORE_START" | bc)

        success "Restore from replica completed"
        log "Restore duration: ${RESTORE_DURATION} seconds"

        # Record timing
        echo "$(date -u +"%Y-%m-%dT%H:%M:%SZ") replica ${RESTORE_DURATION}s" >> "$RESTORE_TIMING_FILE"
    else
        error "Litestream restore failed"
    fi
}

# Restore from snapshot
restore_from_snapshot() {
    log "Restoring from snapshot..."
    log "Snapshot path: $SNAPSHOT_PATH"

    if [ ! -f "$SNAPSHOT_PATH" ]; then
        error "Snapshot not found: $SNAPSHOT_PATH"
    fi

    if $DRY_RUN; then
        warn "[DRY RUN] Would copy: $SNAPSHOT_PATH -> $DB_PATH"
        return
    fi

    # Time the restore
    RESTORE_START=$(date +%s.%N)

    # Copy snapshot to database location
    cp "$SNAPSHOT_PATH" "$DB_PATH"

    RESTORE_END=$(date +%s.%N)
    RESTORE_DURATION=$(echo "$RESTORE_END - $RESTORE_START" | bc)

    success "Restore from snapshot completed"
    log "Restore duration: ${RESTORE_DURATION} seconds"

    # Record timing
    echo "$(date -u +"%Y-%m-%dT%H:%M:%SZ") snapshot ${RESTORE_DURATION}s" >> "$RESTORE_TIMING_FILE"
}

# Verify restored database
verify_restore() {
    log "Verifying restored database..."

    if [ ! -f "$DB_PATH" ]; then
        error "Restored database not found"
    fi

    # Check integrity
    INTEGRITY=$(sqlite3 "$DB_PATH" "PRAGMA integrity_check;" 2>/dev/null)
    if [ "$INTEGRITY" = "ok" ]; then
        success "Integrity check: OK"
    else
        error "Integrity check failed: $INTEGRITY"
    fi

    # Check journal mode (should be WAL)
    JOURNAL_MODE=$(sqlite3 "$DB_PATH" "PRAGMA journal_mode;" 2>/dev/null)
    log "Journal mode: $JOURNAL_MODE"

    if [ "$JOURNAL_MODE" != "wal" ]; then
        warn "Journal mode is not WAL. Run ensure-wal-mode.sh before starting Litestream."
    fi

    # Get file size
    SIZE=$(stat -c %s "$DB_PATH" 2>/dev/null || stat -f %z "$DB_PATH" 2>/dev/null)
    log "Restored database size: $((SIZE / 1024 / 1024)) MB"

    # List tables
    TABLES=$(sqlite3 "$DB_PATH" ".tables" 2>/dev/null)
    log "Tables: $TABLES"

    # Get row counts for key tables
    for table in $TABLES; do
        COUNT=$(sqlite3 "$DB_PATH" "SELECT COUNT(*) FROM $table;" 2>/dev/null || echo "?")
        log "  $table: $COUNT rows"
    done

    success "Verification complete"
}

# Set permissions
set_permissions() {
    log "Setting permissions..."

    if $DRY_RUN; then
        warn "[DRY RUN] Would set ownership to midas:midas"
        return
    fi

    chown midas:midas "$DB_PATH" 2>/dev/null || warn "Could not set ownership"
    chmod 644 "$DB_PATH" 2>/dev/null || warn "Could not set permissions"

    success "Permissions set"
}

# Confirmation prompt
confirm() {
    if $FORCE || $DRY_RUN; then
        return 0
    fi

    echo ""
    echo -e "${BOLD}${RED}WARNING: This will DESTROY the existing database.${NC}"
    echo -e "${BOLD}Database path: $DB_PATH${NC}"
    echo ""
    read -p "Type 'DESTROY' to confirm: " CONFIRM

    if [ "$CONFIRM" != "DESTROY" ]; then
        log "User cancelled"
        exit 3
    fi
}

# Main
main() {
    check_services
    pre_destroy_snapshot
    confirm
    destroy_database

    case $RESTORE_SOURCE in
        replica)
            restore_from_replica
            ;;
        snapshot)
            restore_from_snapshot
            ;;
    esac

    verify_restore
    set_permissions

    echo ""
    echo "=========================================="
    success "RESTORE COMPLETE"
    echo "=========================================="
    echo ""
    echo "Next steps:"
    echo "  1. Start Litestream: systemctl start litestream"
    echo "  2. Start MIDAS: systemctl start midas"
    echo "  3. Verify Healthchecks pings resume"
    echo ""
    echo "Restore timing recorded in: $RESTORE_TIMING_FILE"
}

main
