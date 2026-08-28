#!/bin/bash
# Safe Snapshot Creation - Phase 3B.3
#
# Creates a consistent snapshot of the database using VACUUM INTO.
# NEVER copies a live SQLite file directly.
#
# CRITICAL CONSTRAINTS:
# - Uses VACUUM INTO for atomic, consistent snapshot
# - Does NOT run VACUUM on the live database (would force Litestream resync)
# - Snapshot is created in a separate location
#
# Usage: ./create-snapshot.sh [output_path]
#        Default output: /var/backups/midas/snapshots/midas_YYYYMMDD_HHMMSS.db
#
# Exit codes:
#   0 = Snapshot created successfully
#   1 = Snapshot failed
#   2 = Database not found

set -e

DB_PATH="/opt/midas/data/midas.db"
SNAPSHOT_DIR="/var/backups/midas/snapshots"
TIMESTAMP=$(date -u +"%Y%m%d_%H%M%S")
OUTPUT_PATH="${1:-${SNAPSHOT_DIR}/midas_${TIMESTAMP}.db}"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

log() {
    echo "[$(date -u +"%Y-%m-%d %H:%M:%S UTC")] $1"
}

error() {
    echo -e "${RED}[ERROR]${NC} $1" >&2
    exit 1
}

success() {
    echo -e "${GREEN}[OK]${NC} $1"
}

warn() {
    echo -e "${YELLOW}[WARN]${NC} $1"
}

# Check database exists
if [ ! -f "$DB_PATH" ]; then
    error "Database not found: $DB_PATH"
fi

# Ensure snapshot directory exists
mkdir -p "$SNAPSHOT_DIR"

log "Creating snapshot..."
log "  Source: $DB_PATH"
log "  Target: $OUTPUT_PATH"

# Get source size
SOURCE_SIZE=$(stat -c %s "$DB_PATH" 2>/dev/null || stat -f %z "$DB_PATH" 2>/dev/null)
log "  Source size: $((SOURCE_SIZE / 1024 / 1024)) MB"

# Check disk space (need at least 2x source size)
AVAILABLE=$(df -B1 "$SNAPSHOT_DIR" 2>/dev/null | tail -1 | awk '{print $4}' || echo "0")
REQUIRED=$((SOURCE_SIZE * 2))

if [ "$AVAILABLE" -lt "$REQUIRED" ]; then
    warn "Low disk space: ${AVAILABLE} bytes available, ${REQUIRED} bytes recommended"
fi

# Start timer
START_TIME=$(date +%s.%N)

# VACUUM INTO creates a new, compacted database file
# This is safe to run while the database is in use
# It does NOT modify the original database
log "Running VACUUM INTO (this may take a while for large databases)..."

if sqlite3 "$DB_PATH" "VACUUM INTO '$OUTPUT_PATH';" 2>/dev/null; then
    END_TIME=$(date +%s.%N)
    DURATION=$(echo "$END_TIME - $START_TIME" | bc)

    # Get snapshot size
    SNAPSHOT_SIZE=$(stat -c %s "$OUTPUT_PATH" 2>/dev/null || stat -f %z "$OUTPUT_PATH" 2>/dev/null)

    success "Snapshot created successfully"
    log "  Duration: ${DURATION}s"
    log "  Snapshot size: $((SNAPSHOT_SIZE / 1024 / 1024)) MB"
    log "  Compression ratio: $(echo "scale=2; $SNAPSHOT_SIZE * 100 / $SOURCE_SIZE" | bc)%"

    # Verify integrity
    log "Verifying snapshot integrity..."
    INTEGRITY=$(sqlite3 "$OUTPUT_PATH" "PRAGMA integrity_check;" 2>/dev/null)

    if [ "$INTEGRITY" = "ok" ]; then
        success "Snapshot integrity verified"
    else
        warn "Integrity check returned: $INTEGRITY"
    fi

    # Record snapshot metadata
    METADATA_FILE="${OUTPUT_PATH}.meta"
    cat > "$METADATA_FILE" << EOF
snapshot_time=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
source_path=$DB_PATH
source_size=$SOURCE_SIZE
snapshot_size=$SNAPSHOT_SIZE
duration_seconds=$DURATION
integrity=$INTEGRITY
created_by=$(whoami)
hostname=$(hostname)
EOF

    log "Metadata saved to: $METADATA_FILE"
    echo "$OUTPUT_PATH"
    exit 0
else
    error "VACUUM INTO failed"
fi
