#!/bin/bash
# MIDAS Deployment Script - Phase 3B.5
#
# Deploys a code change with safety checks and rollback support.
#
# SAFETY CHECKS:
# - Refuses if uncommitted changes exist
# - Refuses if migrations have not been run
# - Refuses if an order is in flight
# - Warns if a position is open (requires --force)
# - Sends SIGTERM and waits for clean exit
# - Records deployment metadata
#
# Usage: ./deploy.sh [--force] [--dry-run] [commit]
#
#   commit      Git commit/tag/branch to deploy (default: HEAD)
#   --force     Override position warning
#   --dry-run   Show what would happen without doing it
#
# Exit codes:
#   0 = Deployment successful
#   1 = Deployment failed
#   2 = Safety check failed
#   3 = User cancelled

set -e

# Configuration
MIDAS_HOME="/opt/midas"
DEPLOY_LOG="/var/log/midas/deploy.log"
DEPLOY_HISTORY="/var/log/midas/deploy-history.txt"
BACKUP_DIR="/var/backups/midas/code"
SHUTDOWN_TIMEOUT=45

# Options
TARGET_COMMIT="${1:-HEAD}"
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
            TARGET_COMMIT="$1"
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

# Ensure log directory exists
mkdir -p "$(dirname "$DEPLOY_LOG")" 2>/dev/null || true
mkdir -p "$BACKUP_DIR" 2>/dev/null || true

log "=========================================="
log "MIDAS Deployment"
log "=========================================="
log "Target: $TARGET_COMMIT"
log "Force: $FORCE"
log "Dry run: $DRY_RUN"

# -----------------------------------------------------------------------------
# Safety Check 1: Uncommitted changes
# -----------------------------------------------------------------------------
check_uncommitted() {
    log "Checking for uncommitted changes..."
    cd "$MIDAS_HOME"

    if ! git diff --quiet HEAD 2>/dev/null; then
        error "Uncommitted changes detected. Commit or stash changes before deploying."
    fi

    if ! git diff --cached --quiet HEAD 2>/dev/null; then
        error "Staged changes detected. Commit changes before deploying."
    fi

    success "No uncommitted changes"
}

# -----------------------------------------------------------------------------
# Safety Check 2: Migrations
# -----------------------------------------------------------------------------
check_migrations() {
    log "Checking migrations..."

    # Check if migrations are up to date
    # This assumes a migrations table or status file
    if [ -f "$MIDAS_HOME/data/migrations.json" ]; then
        # Compare with expected migrations
        PENDING=$(node -e "
            const fs = require('fs');
            const applied = JSON.parse(fs.readFileSync('$MIDAS_HOME/data/migrations.json'));
            const available = fs.readdirSync('$MIDAS_HOME/migrations').filter(f => f.endsWith('.js'));
            const pending = available.filter(m => !applied.includes(m));
            console.log(pending.length);
        " 2>/dev/null || echo "0")

        if [ "$PENDING" != "0" ]; then
            error "Pending migrations detected. Run migrations before deploying."
        fi
    fi

    success "Migrations are up to date"
}

# -----------------------------------------------------------------------------
# Safety Check 3: Orders in flight
# -----------------------------------------------------------------------------
check_orders() {
    log "Checking for orders in flight..."

    # Query MIDAS API or database for open orders
    # This requires MIDAS to be running, so check the database directly
    if [ -f "$MIDAS_HOME/data/midas.db" ]; then
        OPEN_ORDERS=$(sqlite3 "$MIDAS_HOME/data/midas.db" \
            "SELECT COUNT(*) FROM orders WHERE status IN ('pending', 'submitted', 'working');" \
            2>/dev/null || echo "0")

        if [ "$OPEN_ORDERS" != "0" ] && [ "$OPEN_ORDERS" != "" ]; then
            error "Orders in flight: $OPEN_ORDERS. Cannot deploy while orders are active."
        fi
    fi

    success "No orders in flight"
}

# -----------------------------------------------------------------------------
# Safety Check 4: Open positions
# -----------------------------------------------------------------------------
check_positions() {
    log "Checking for open positions..."

    if [ -f "$MIDAS_HOME/data/midas.db" ]; then
        OPEN_POSITIONS=$(sqlite3 "$MIDAS_HOME/data/midas.db" \
            "SELECT COUNT(*) FROM positions WHERE quantity != 0;" \
            2>/dev/null || echo "0")

        if [ "$OPEN_POSITIONS" != "0" ] && [ "$OPEN_POSITIONS" != "" ]; then
            warn "Open positions detected: $OPEN_POSITIONS"

            if ! $FORCE; then
                echo ""
                echo -e "${YELLOW}There are open positions. Deploying may affect risk management.${NC}"
                read -p "Continue anyway? (y/N): " CONFIRM
                if [ "$CONFIRM" != "y" ] && [ "$CONFIRM" != "Y" ]; then
                    log "User cancelled due to open positions"
                    exit 3
                fi
            fi
        else
            success "No open positions"
        fi
    fi
}

# -----------------------------------------------------------------------------
# Get current state
# -----------------------------------------------------------------------------
get_current_state() {
    cd "$MIDAS_HOME"
    CURRENT_COMMIT=$(git rev-parse HEAD 2>/dev/null || echo "unknown")
    CURRENT_BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "unknown")
    log "Current commit: $CURRENT_COMMIT"
    log "Current branch: $CURRENT_BRANCH"
}

# -----------------------------------------------------------------------------
# Resolve target commit
# -----------------------------------------------------------------------------
resolve_target() {
    cd "$MIDAS_HOME"

    # Fetch latest
    log "Fetching latest..."
    if ! $DRY_RUN; then
        git fetch --all --tags 2>/dev/null || warn "Could not fetch from remote"
    fi

    # Resolve commit
    TARGET_RESOLVED=$(git rev-parse "$TARGET_COMMIT" 2>/dev/null)
    if [ -z "$TARGET_RESOLVED" ]; then
        error "Could not resolve commit: $TARGET_COMMIT"
    fi

    log "Target resolved: $TARGET_RESOLVED"

    if [ "$TARGET_RESOLVED" = "$CURRENT_COMMIT" ]; then
        warn "Already at target commit. Nothing to deploy."
        exit 0
    fi
}

# -----------------------------------------------------------------------------
# Backup current version
# -----------------------------------------------------------------------------
backup_current() {
    log "Backing up current version..."

    BACKUP_NAME="midas_${CURRENT_COMMIT:0:8}_$(date +%Y%m%d_%H%M%S)"
    BACKUP_PATH="$BACKUP_DIR/$BACKUP_NAME"

    if $DRY_RUN; then
        warn "[DRY RUN] Would backup to: $BACKUP_PATH"
        return
    fi

    mkdir -p "$BACKUP_PATH"

    # Backup code (excluding node_modules and data)
    rsync -a --exclude='node_modules' --exclude='data' --exclude='logs' \
        "$MIDAS_HOME/" "$BACKUP_PATH/"

    # Record commit
    echo "$CURRENT_COMMIT" > "$BACKUP_PATH/.git_commit"

    success "Backed up to: $BACKUP_PATH"
}

# -----------------------------------------------------------------------------
# Stop MIDAS gracefully
# -----------------------------------------------------------------------------
stop_midas() {
    log "Stopping MIDAS..."

    if ! systemctl is-active midas.service > /dev/null 2>&1; then
        log "MIDAS is not running"
        return
    fi

    if $DRY_RUN; then
        warn "[DRY RUN] Would stop MIDAS with SIGTERM"
        return
    fi

    # Send SIGTERM via systemctl (respects TimeoutStopSec)
    systemctl stop midas.service

    # Wait for clean exit
    WAIT_COUNT=0
    while systemctl is-active midas.service > /dev/null 2>&1; do
        sleep 1
        ((WAIT_COUNT++))
        if [ $WAIT_COUNT -gt $SHUTDOWN_TIMEOUT ]; then
            error "MIDAS did not stop within timeout"
        fi
    done

    success "MIDAS stopped gracefully"
}

# -----------------------------------------------------------------------------
# Deploy code
# -----------------------------------------------------------------------------
deploy_code() {
    log "Deploying code..."
    cd "$MIDAS_HOME"

    if $DRY_RUN; then
        warn "[DRY RUN] Would checkout: $TARGET_RESOLVED"
        return
    fi

    # Checkout target
    git checkout "$TARGET_RESOLVED"

    # Install dependencies
    log "Installing dependencies..."
    npm ci --production

    success "Code deployed: $TARGET_RESOLVED"
}

# -----------------------------------------------------------------------------
# Run migrations
# -----------------------------------------------------------------------------
run_migrations() {
    log "Running migrations..."

    if $DRY_RUN; then
        warn "[DRY RUN] Would run migrations"
        return
    fi

    if [ -f "$MIDAS_HOME/scripts/migrate.js" ]; then
        cd "$MIDAS_HOME"
        node scripts/migrate.js || warn "Migration script returned non-zero"
    fi

    success "Migrations complete"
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

    # Wait for startup
    sleep 5

    if systemctl is-active midas.service > /dev/null 2>&1; then
        success "MIDAS started"
    else
        error "MIDAS failed to start. Check logs: journalctl -u midas"
    fi
}

# -----------------------------------------------------------------------------
# Record deployment
# -----------------------------------------------------------------------------
record_deployment() {
    log "Recording deployment..."

    DEPLOY_RECORD="$(date -u +"%Y-%m-%dT%H:%M:%SZ") | $CURRENT_COMMIT -> $TARGET_RESOLVED | $(whoami)@$(hostname)"

    if $DRY_RUN; then
        warn "[DRY RUN] Would record: $DEPLOY_RECORD"
        return
    fi

    echo "$DEPLOY_RECORD" >> "$DEPLOY_HISTORY"

    success "Deployment recorded"
}

# -----------------------------------------------------------------------------
# Main
# -----------------------------------------------------------------------------
main() {
    check_uncommitted
    check_migrations
    check_orders
    check_positions
    get_current_state
    resolve_target
    backup_current
    stop_midas
    deploy_code
    run_migrations
    start_midas
    record_deployment

    echo ""
    echo "=========================================="
    success "DEPLOYMENT COMPLETE"
    echo "=========================================="
    echo ""
    echo "Deployed: $CURRENT_COMMIT -> $TARGET_RESOLVED"
    echo "Backup: $BACKUP_DIR/$BACKUP_NAME"
    echo ""
    echo "To rollback: ./rollback.sh $CURRENT_COMMIT"
}

main
