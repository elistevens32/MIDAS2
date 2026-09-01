#!/bin/bash
# Disk Space Check - Phase 3B
#
# Standalone disk space checker for cron-based monitoring.
# Acts as a safety net in case MIDAS's internal disk monitor fails.
#
# Thresholds:
# - Warning: 10% free
# - Critical: 5% free
# - Emergency: 2% free
#
# Usage: ./check-disk-space.sh [--alert]
#        --alert: Send alert via MIDAS notification endpoint
#
# Exit codes:
#   0 = All paths OK
#   1 = Warning threshold exceeded
#   2 = Critical threshold exceeded
#   3 = Emergency threshold exceeded

set -e

# Configuration
PATHS_TO_CHECK=(
    "/opt/midas/data"
    "/opt/midas/logs"
    "/var/backups/midas"
)

THRESHOLD_WARNING=10
THRESHOLD_CRITICAL=5
THRESHOLD_EMERGENCY=2

ALERT_ENDPOINT="${MIDAS_ALERT_ENDPOINT:-}"
DO_ALERT=false

# Parse arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        --alert)
            DO_ALERT=true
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

warn() {
    echo "[WARN] $1"
}

error() {
    echo "[ERROR] $1"
}

# Send alert
send_alert() {
    local message="$1"
    local severity="${2:-warning}"

    log "ALERT [$severity]: $message"

    if [ -n "$ALERT_ENDPOINT" ]; then
        curl -s -X POST "$ALERT_ENDPOINT" \
            -H "Content-Type: application/json" \
            -d "{\"message\": \"$message\", \"severity\": \"$severity\", \"source\": \"cron-disk-check\"}" \
            > /dev/null 2>&1 || true
    fi
}

# Check a single path
check_path() {
    local path="$1"

    if [ ! -d "$path" ]; then
        warn "Path does not exist: $path"
        return 0
    fi

    # Get disk usage
    local df_output
    df_output=$(df -P "$path" 2>/dev/null | tail -1)

    local total used free percent_used mount
    read -r _ total used free percent_used mount <<< "$df_output"

    # Remove % sign from percent_used
    percent_used=${percent_used%\%}
    local percent_free=$((100 - percent_used))

    # Determine status
    local status="ok"
    local exit_code=0

    if [ "$percent_free" -le "$THRESHOLD_EMERGENCY" ]; then
        status="emergency"
        exit_code=3
    elif [ "$percent_free" -le "$THRESHOLD_CRITICAL" ]; then
        status="critical"
        exit_code=2
    elif [ "$percent_free" -le "$THRESHOLD_WARNING" ]; then
        status="warning"
        exit_code=1
    fi

    log "$path: ${percent_free}% free (status: $status)"

    # Alert if needed
    if [ "$status" != "ok" ] && $DO_ALERT; then
        local severity="warning"
        if [ "$status" = "critical" ] || [ "$status" = "emergency" ]; then
            severity="critical"
        fi
        send_alert "Disk space low on $mount: ${percent_free}% free ($status)" "$severity"
    fi

    return $exit_code
}

# Main
main() {
    log "=== Disk Space Check ==="

    local worst_exit=0

    for path in "${PATHS_TO_CHECK[@]}"; do
        check_path "$path"
        local exit_code=$?
        if [ $exit_code -gt $worst_exit ]; then
            worst_exit=$exit_code
        fi
    done

    if [ $worst_exit -eq 0 ]; then
        log "All paths OK"
    else
        case $worst_exit in
            1) warn "One or more paths at WARNING threshold" ;;
            2) error "One or more paths at CRITICAL threshold" ;;
            3) error "One or more paths at EMERGENCY threshold" ;;
        esac
    fi

    exit $worst_exit
}

main
