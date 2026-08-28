#!/bin/bash
# Ensure SQLite WAL Mode - Phase 3B.3
#
# Verifies the database is in WAL mode, which is required for Litestream.
# If not in WAL mode, converts it (requires exclusive access).
#
# CRITICAL: Run this BEFORE starting Litestream for the first time.
#
# Usage: ./ensure-wal-mode.sh [database_path]
#
# Exit codes:
#   0 = WAL mode confirmed
#   1 = Conversion failed
#   2 = Database not found

set -e

DB_PATH="${1:-/opt/midas/data/midas.db}"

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

log "Checking journal mode for: $DB_PATH"

# Get current journal mode
JOURNAL_MODE=$(sqlite3 "$DB_PATH" "PRAGMA journal_mode;" 2>/dev/null)

log "Current journal mode: $JOURNAL_MODE"

if [ "$JOURNAL_MODE" = "wal" ]; then
    success "Database is already in WAL mode"
    exit 0
fi

# Need to convert to WAL mode
warn "Database is in $JOURNAL_MODE mode, converting to WAL..."

# Check if MIDAS is running
if pgrep -f "node.*midas" > /dev/null; then
    error "MIDAS is running. Stop MIDAS before converting to WAL mode."
fi

# Check if Litestream is running
if pgrep -x "litestream" > /dev/null; then
    error "Litestream is running. Stop Litestream before converting to WAL mode."
fi

# Convert to WAL mode
log "Converting to WAL mode..."
sqlite3 "$DB_PATH" "PRAGMA journal_mode=WAL;"

# Verify
NEW_MODE=$(sqlite3 "$DB_PATH" "PRAGMA journal_mode;" 2>/dev/null)

if [ "$NEW_MODE" = "wal" ]; then
    success "Successfully converted to WAL mode"

    # Check for WAL file
    if [ -f "${DB_PATH}-wal" ]; then
        log "WAL file created: ${DB_PATH}-wal"
    fi

    # Check for SHM file
    if [ -f "${DB_PATH}-shm" ]; then
        log "SHM file created: ${DB_PATH}-shm"
    fi

    exit 0
else
    error "Failed to convert to WAL mode. Current mode: $NEW_MODE"
fi
