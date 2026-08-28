#!/bin/bash
# Replica Freshness Check - Phase 3B.3
#
# Verifies Litestream replica is fresh and alerts if lag exceeds threshold.
# Run via cron or systemd timer.
#
# Usage: ./check-replica-freshness.sh [--alert]
#        --alert: Send alert via MIDAS notification system if stale
#
# Exit codes:
#   0 = Fresh (within threshold)
#   1 = Stale (exceeds threshold)
#   2 = Error (cannot check)

set -e

# Configuration
DB_PATH="/opt/midas/data/midas.db"
REPLICA_PATH="/var/backups/midas/replica"
MAX_LAG_SECONDS=300  # 5 minutes
ALERT_ENDPOINT="${MIDAS_ALERT_ENDPOINT:-}"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

log() {
    echo "[$(date -u +"%Y-%m-%d %H:%M:%S UTC")] $1"
}

error() {
    echo -e "${RED}[ERROR]${NC} $1" >&2
}

warn() {
    echo -e "${YELLOW}[WARN]${NC} $1"
}

success() {
    echo -e "${GREEN}[OK]${NC} $1"
}

# Check if Litestream is running
check_litestream_running() {
    if pgrep -x "litestream" > /dev/null; then
        return 0
    else
        return 1
    fi
}

# Get database modification time
get_db_mtime() {
    if [ -f "$DB_PATH" ]; then
        stat -c %Y "$DB_PATH" 2>/dev/null || stat -f %m "$DB_PATH" 2>/dev/null
    else
        echo "0"
    fi
}

# Get latest replica generation time
get_replica_mtime() {
    local latest_gen
    latest_gen=$(find "$REPLICA_PATH" -name "*.wal.lz4" -type f 2>/dev/null | sort -r | head -1)

    if [ -n "$latest_gen" ]; then
        stat -c %Y "$latest_gen" 2>/dev/null || stat -f %m "$latest_gen" 2>/dev/null
    else
        # Check for snapshot
        latest_gen=$(find "$REPLICA_PATH" -name "*.db.lz4" -type f 2>/dev/null | sort -r | head -1)
        if [ -n "$latest_gen" ]; then
            stat -c %Y "$latest_gen" 2>/dev/null || stat -f %m "$latest_gen" 2>/dev/null
        else
            echo "0"
        fi
    fi
}

# Calculate lag in seconds
calculate_lag() {
    local db_mtime replica_mtime now lag

    db_mtime=$(get_db_mtime)
    replica_mtime=$(get_replica_mtime)
    now=$(date +%s)

    if [ "$replica_mtime" -eq 0 ]; then
        # No replica found
        echo "-1"
        return
    fi

    # Lag is how far behind the replica is from now
    # (not from DB mtime, since DB might not have changed recently)
    lag=$((now - replica_mtime))
    echo "$lag"
}

# Send alert
send_alert() {
    local message="$1"
    local severity="${2:-warning}"

    log "ALERT: $message"

    if [ -n "$ALERT_ENDPOINT" ]; then
        curl -s -X POST "$ALERT_ENDPOINT" \
            -H "Content-Type: application/json" \
            -d "{\"message\": \"$message\", \"severity\": \"$severity\"}" \
            > /dev/null 2>&1 || true
    fi
}

# Main check
main() {
    local do_alert=false

    if [ "$1" = "--alert" ]; then
        do_alert=true
    fi

    log "Checking replica freshness..."

    # Check Litestream is running
    if ! check_litestream_running; then
        error "Litestream is not running!"
        if $do_alert; then
            send_alert "Litestream replication is not running" "critical"
        fi
        exit 2
    fi
    success "Litestream is running"

    # Check replica exists
    if [ ! -d "$REPLICA_PATH" ]; then
        error "Replica path does not exist: $REPLICA_PATH"
        if $do_alert; then
            send_alert "Replica path missing: $REPLICA_PATH" "critical"
        fi
        exit 2
    fi
    success "Replica path exists"

    # Calculate lag
    lag=$(calculate_lag)

    if [ "$lag" -eq -1 ]; then
        error "No replica files found"
        if $do_alert; then
            send_alert "No replica files found in $REPLICA_PATH" "critical"
        fi
        exit 2
    fi

    log "Replica lag: ${lag} seconds"

    # Check threshold
    if [ "$lag" -gt "$MAX_LAG_SECONDS" ]; then
        warn "Replica is stale! Lag: ${lag}s (threshold: ${MAX_LAG_SECONDS}s)"
        if $do_alert; then
            send_alert "Replica lag exceeded threshold: ${lag}s > ${MAX_LAG_SECONDS}s" "warning"
        fi
        exit 1
    fi

    success "Replica is fresh (lag: ${lag}s, threshold: ${MAX_LAG_SECONDS}s)"

    # Output metrics for monitoring
    echo "replica_lag_seconds=$lag"
    echo "replica_fresh=true"
    echo "check_timestamp=$(date -u +%s)"

    exit 0
}

main "$@"
