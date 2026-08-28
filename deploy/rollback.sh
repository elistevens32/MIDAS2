#!/bin/bash
# MIDAS Rollback Script - Phase 3B.5
#
# Rolls back to a previous deployment.
#
# Usage: ./rollback.sh [commit|backup_name] [--force] [--dry-run]
#
#   commit/backup   Commit hash or backup directory name to rollback to
#                   Default: Previous deployment from history
#   --force         Skip confirmation
#   --dry-run       Show what would happen
#
# Exit codes:
#   0 = Rollback successful
#   1 = Rollback failed
#   2 = Target not found
#   3 = User cancelled

set -e

# Configuration
MIDAS_HOME="/opt/midas"
DEPLOY_LOG="/var/log/midas/deploy.log"
DEPLOY_HISTORY="/var/log/midas/deploy-history.txt"
BACKUP_DIR="/var/backups/midas/code"
SHUTDOWN_TIMEOUT=45

# Options
TARGET=""
FORCE=false
DRY_RUN=false

# Parse arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        --force)
            FORCE=true
            shift
            ;;
        --dry-run)
            DRY_RUN=true
            shift
            ;;
        -*)
            echo "Unknown option: $1" >&2
            exit 1
            ;;
        *)
            TARGET="$1"
            shift
            ;;
    esac
done

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BOLD='\033[1m'
NC='\033[0m'

log() {
    local msg="[$(date -u +"%Y-%m-%d %H:%M:%S UTC")] $1"
    echo "$msg"
    echo "$msg" >> "$DEPLOY_LOG" 2>/dev/null || true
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

log "=========================================="
log "MIDAS Rollback"
log "=========================================="

# -----------------------------------------------------------------------------
# Find rollback target
# -----------------------------------------------------------------------------
find_target() {
    if [ -z "$TARGET" ]; then
        # Get previous deployment from history
        if [ ! -f "$DEPLOY_HISTORY" ]; then
            error "No deployment history found. Specify a target commit or backup."
        fi

        # Parse last deployment to get "from" commit
        LAST_DEPLOY=$(tail -1 "$DEPLOY_HISTORY")
        TARGET=$(echo "$LAST_DEPLOY" | grep -oP '(?<=\| )[a-f0-9]+(?= ->)')

        if [ -z "$TARGET" ]; then
            error "Could not parse previous deployment from history"
        fi

        log "Rolling back to previous deployment: $TARGET"
    fi

    # Check if target is a backup directory
    if [ -d "$BACKUP_DIR/$TARGET" ]; then
        ROLLBACK_TYPE="backup"
        ROLLBACK_SOURCE="$BACKUP_DIR/$TARGET"

        # Get commit from backup
        if [ -f "$ROLLBACK_SOURCE/.git_commit" ]; then
            ROLLBACK_COMMIT=$(cat "$ROLLBACK_SOURCE/.git_commit")
        else
            ROLLBACK_COMMIT="unknown"
        fi

        log "Rollback from backup: $ROLLBACK_SOURCE"
        log "Backup commit: $ROLLBACK_COMMIT"
    else
        # Assume it's a git commit
        ROLLBACK_TYPE="git"
        cd "$MIDAS_HOME"

        ROLLBACK_COMMIT=$(git rev-parse "$TARGET" 2>/dev/null)
        if [ -z "$ROLLBACK_COMMIT" ]; then
            error "Could not resolve target: $TARGET"
        fi

        log "Rollback to git commit: $ROLLBACK_COMMIT"
    fi
}

# -----------------------------------------------------------------------------
# Get current state
# -----------------------------------------------------------------------------
get_current_state() {
    cd "$MIDAS_HOME"
    CURRENT_COMMIT=$(git rev-parse HEAD 2>/dev/null || echo "unknown")
    log "Current commit: $CURRENT_COMMIT"
}

# -----------------------------------------------------------------------------
# Confirmation
# -----------------------------------------------------------------------------
confirm_rollback() {
    if $FORCE || $DRY_RUN; then
        return
    fi

    echo ""
    echo -e "${BOLD}${YELLOW}ROLLBACK WARNING${NC}"
    echo "Current: $CURRENT_COMMIT"
    echo "Target:  $ROLLBACK_COMMIT"
    echo ""
    read -p "Proceed with rollback? (y/N): " CONFIRM

    if [ "$CONFIRM" != "y" ] && [ "$CONFIRM" != "Y" ]; then
        log "User cancelled rollback"
        exit 3
    fi
}

# -----------------------------------------------------------------------------
# Stop MIDAS
# -----------------------------------------------------------------------------
stop_midas() {
    log "Stopping MIDAS..."

    if ! systemctl is-active midas.service > /dev/null 2>&1; then
        log "MIDAS is not running"
        return
    fi

    if $DRY_RUN; then
        warn "[DRY RUN] Would stop MIDAS"
        return
    fi

    systemctl stop midas.service

    WAIT_COUNT=0
    while systemctl is-active midas.service > /dev/null 2>&1; do
        sleep 1
        ((WAIT_COUNT++))
        if [ $WAIT_COUNT -gt $SHUTDOWN_TIMEOUT ]; then
            error "MIDAS did not stop within timeout"
        fi
    done

    success "MIDAS stopped"
}

# -----------------------------------------------------------------------------
# Rollback code
# -----------------------------------------------------------------------------
rollback_code() {
    log "Rolling back code..."

    if $DRY_RUN; then
        warn "[DRY RUN] Would rollback to: $ROLLBACK_COMMIT"
        return
    fi

    if [ "$ROLLBACK_TYPE" = "backup" ]; then
        # Restore from backup
        log "Restoring from backup..."

        # Remove current (except data and logs)
        find "$MIDAS_HOME" -mindepth 1 -maxdepth 1 \
            ! -name 'data' ! -name 'logs' ! -name 'node_modules' \
            -exec rm -rf {} \;

        # Copy from backup
        rsync -a --exclude='node_modules' --exclude='data' --exclude='logs' \
            "$ROLLBACK_SOURCE/" "$MIDAS_HOME/"

        # Restore dependencies
        cd "$MIDAS_HOME"
        npm ci --production
    else
        # Git checkout
        cd "$MIDAS_HOME"
        git checkout "$ROLLBACK_COMMIT"
        npm ci --production
    fi

    success "Code rolled back"
}

# -----------------------------------------------------------------------------
# Start MIDAS
# -----------------------------------------------------------------------------
start_midas() {
    log "Starting MIDAS..."

    if $DRY_RUN; then
        warn "[DRY RUN] Would start MIDAS"
        return
    fi

    systemctl start midas.service

    sleep 5

    if systemctl is-active midas.service > /dev/null 2>&1; then
        success "MIDAS started"
    else
        error "MIDAS failed to start after rollback"
    fi
}

# -----------------------------------------------------------------------------
# Record rollback
# -----------------------------------------------------------------------------
record_rollback() {
    log "Recording rollback..."

    ROLLBACK_RECORD="$(date -u +"%Y-%m-%dT%H:%M:%SZ") | ROLLBACK $CURRENT_COMMIT -> $ROLLBACK_COMMIT | $(whoami)@$(hostname)"

    if $DRY_RUN; then
        warn "[DRY RUN] Would record: $ROLLBACK_RECORD"
        return
    fi

    echo "$ROLLBACK_RECORD" >> "$DEPLOY_HISTORY"

    success "Rollback recorded"
}

# -----------------------------------------------------------------------------
# Verify rollback
# -----------------------------------------------------------------------------
verify_rollback() {
    log "Verifying rollback..."

    cd "$MIDAS_HOME"
    NEW_COMMIT=$(git rev-parse HEAD 2>/dev/null || echo "unknown")

    if [ "$NEW_COMMIT" = "$ROLLBACK_COMMIT" ]; then
        success "Rollback verified: now at $NEW_COMMIT"
    else
        warn "Commit mismatch: expected $ROLLBACK_COMMIT, got $NEW_COMMIT"
    fi

    # Check MIDAS is responding
    if systemctl is-active midas.service > /dev/null 2>&1; then
        success "MIDAS is running"
    else
        warn "MIDAS is not running"
    fi
}

# -----------------------------------------------------------------------------
# List available backups
# -----------------------------------------------------------------------------
list_backups() {
    echo "Available backups:"
    ls -la "$BACKUP_DIR" 2>/dev/null | grep "^d" | tail -n +2 || echo "  (none)"
    echo ""
    echo "Recent deployments:"
    tail -5 "$DEPLOY_HISTORY" 2>/dev/null || echo "  (none)"
}

# -----------------------------------------------------------------------------
# Main
# -----------------------------------------------------------------------------
main() {
    if [ "$TARGET" = "--list" ]; then
        list_backups
        exit 0
    fi

    find_target
    get_current_state
    confirm_rollback
    stop_midas
    rollback_code
    start_midas
    record_rollback
    verify_rollback

    echo ""
    echo "=========================================="
    success "ROLLBACK COMPLETE"
    echo "=========================================="
    echo ""
    echo "Rolled back: $CURRENT_COMMIT -> $ROLLBACK_COMMIT"
}

main
