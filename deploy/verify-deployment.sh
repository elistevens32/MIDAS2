#!/bin/bash
# Deployment Verification Script - Phase 3B.1 and 3B.2
#
# Run this on the VPS after installing systemd units
# Verifies: service status, ordering, restart policy, Gateway settings
#
# Usage: ./verify-deployment.sh [--reboot]
#        --reboot: Actually reboot and verify (requires root)

set -e

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

PASS_COUNT=0
FAIL_COUNT=0

pass() {
    echo -e "${GREEN}[PASS]${NC} $1"
    ((PASS_COUNT++))
}

fail() {
    echo -e "${RED}[FAIL]${NC} $1"
    ((FAIL_COUNT++))
}

warn() {
    echo -e "${YELLOW}[WARN]${NC} $1"
}

info() {
    echo -e "[INFO] $1"
}

echo "=== MIDAS Deployment Verification ==="
echo "Date: $(date -u +"%Y-%m-%d %H:%M:%S UTC")"
echo ""

# -----------------------------------------------------------------------------
# Check 1: systemd units exist
# -----------------------------------------------------------------------------
echo "--- Checking systemd units ---"

if [ -f /etc/systemd/system/ibc-gateway.service ]; then
    pass "ibc-gateway.service exists"
else
    fail "ibc-gateway.service not found"
fi

if [ -f /etc/systemd/system/midas.service ]; then
    pass "midas.service exists"
else
    fail "midas.service not found"
fi

# -----------------------------------------------------------------------------
# Check 2: Units are enabled
# -----------------------------------------------------------------------------
echo ""
echo "--- Checking units are enabled ---"

if systemctl is-enabled ibc-gateway.service &>/dev/null; then
    pass "ibc-gateway.service is enabled"
else
    fail "ibc-gateway.service is NOT enabled (run: systemctl enable ibc-gateway)"
fi

if systemctl is-enabled midas.service &>/dev/null; then
    pass "midas.service is enabled"
else
    fail "midas.service is NOT enabled (run: systemctl enable midas)"
fi

# -----------------------------------------------------------------------------
# Check 3: Units are running (if applicable)
# -----------------------------------------------------------------------------
echo ""
echo "--- Checking service status ---"

if systemctl is-active ibc-gateway.service &>/dev/null; then
    pass "ibc-gateway.service is running"
    systemctl status ibc-gateway.service --no-pager -l | head -10
else
    warn "ibc-gateway.service is not running (may be intentional)"
fi

echo ""

if systemctl is-active midas.service &>/dev/null; then
    pass "midas.service is running"
    systemctl status midas.service --no-pager -l | head -10
else
    warn "midas.service is not running (may be intentional)"
fi

# -----------------------------------------------------------------------------
# Check 4: Verify ordering (After= without Requires=)
# -----------------------------------------------------------------------------
echo ""
echo "--- Checking systemd ordering ---"

MIDAS_AFTER=$(grep -E "^After=" /etc/systemd/system/midas.service 2>/dev/null || echo "")
if echo "$MIDAS_AFTER" | grep -q "ibc-gateway.service"; then
    pass "midas.service has After=ibc-gateway.service"
else
    fail "midas.service missing After=ibc-gateway.service"
fi

MIDAS_REQUIRES=$(grep -E "^Requires=" /etc/systemd/system/midas.service 2>/dev/null || echo "")
if echo "$MIDAS_REQUIRES" | grep -q "ibc-gateway.service"; then
    fail "midas.service has Requires=ibc-gateway.service (should NOT have this)"
else
    pass "midas.service does NOT have Requires=ibc-gateway.service (correct)"
fi

MIDAS_WANTS=$(grep -E "^Wants=.*ibc-gateway" /etc/systemd/system/midas.service 2>/dev/null || echo "")
if [ -n "$MIDAS_WANTS" ]; then
    fail "midas.service has Wants=ibc-gateway.service (should NOT have this)"
else
    pass "midas.service does NOT have Wants=ibc-gateway.service (correct)"
fi

# -----------------------------------------------------------------------------
# Check 5: Restart policy is bounded
# -----------------------------------------------------------------------------
echo ""
echo "--- Checking restart policy ---"

RESTART=$(grep -E "^Restart=" /etc/systemd/system/midas.service 2>/dev/null | cut -d= -f2)
if [ "$RESTART" = "on-failure" ]; then
    pass "midas.service Restart=on-failure (bounded)"
elif [ "$RESTART" = "always" ]; then
    warn "midas.service Restart=always (consider on-failure for bounded restarts)"
else
    fail "midas.service Restart policy not set or unexpected: $RESTART"
fi

START_LIMIT=$(grep -E "^StartLimitBurst=" /etc/systemd/system/midas.service 2>/dev/null | cut -d= -f2)
if [ -n "$START_LIMIT" ]; then
    pass "midas.service has StartLimitBurst=$START_LIMIT"
else
    warn "midas.service missing StartLimitBurst (restart not rate-limited)"
fi

# -----------------------------------------------------------------------------
# Check 6: Gateway setting - MaintenanceResubmitOrders=no
# -----------------------------------------------------------------------------
echo ""
echo "--- Checking Gateway settings ---"

IBC_CONFIG="/opt/ibc/config.ini"
if [ -f "$IBC_CONFIG" ]; then
    RESUBMIT=$(grep -i "MaintenanceResubmitOrders" "$IBC_CONFIG" 2>/dev/null | tail -1 | cut -d= -f2 | tr -d ' ')
    if [ "$RESUBMIT" = "no" ]; then
        pass "MaintenanceResubmitOrders=no (MIDAS owns recovery)"
    elif [ "$RESUBMIT" = "yes" ]; then
        fail "MaintenanceResubmitOrders=yes - MUST BE 'no' - MIDAS owns recovery!"
    else
        warn "MaintenanceResubmitOrders not found or unclear in $IBC_CONFIG"
    fi
else
    warn "IBC config not found at $IBC_CONFIG"
fi

# Also check via Gateway API if running
if systemctl is-active ibc-gateway.service &>/dev/null; then
    info "Gateway is running - verify 'Maintain and resubmit orders' is DISABLED in Gateway settings"
fi

# -----------------------------------------------------------------------------
# Check 7: TimeoutStopSec
# -----------------------------------------------------------------------------
echo ""
echo "--- Checking shutdown timeout ---"

TIMEOUT_STOP=$(grep -E "^TimeoutStopSec=" /etc/systemd/system/midas.service 2>/dev/null | cut -d= -f2)
if [ -n "$TIMEOUT_STOP" ]; then
    if [ "$TIMEOUT_STOP" -ge 45 ]; then
        pass "TimeoutStopSec=$TIMEOUT_STOP (exceeds shutdown drain timeout)"
    else
        warn "TimeoutStopSec=$TIMEOUT_STOP may be too short for graceful shutdown"
    fi
else
    warn "TimeoutStopSec not set in midas.service"
fi

# -----------------------------------------------------------------------------
# Check 8: Paths exist
# -----------------------------------------------------------------------------
echo ""
echo "--- Checking paths ---"

for path in /opt/midas /opt/midas/data /opt/midas/logs /opt/ibc; do
    if [ -d "$path" ]; then
        pass "Directory exists: $path"
    else
        fail "Directory missing: $path"
    fi
done

# -----------------------------------------------------------------------------
# Reboot survival test
# -----------------------------------------------------------------------------
echo ""
echo "--- Reboot Survival Test ---"

if [ "$1" = "--reboot" ]; then
    if [ "$(id -u)" -ne 0 ]; then
        fail "Reboot test requires root (run with sudo)"
    else
        info "Recording pre-reboot state..."

        # Record timestamp
        TIMESTAMP=$(date -u +"%Y-%m-%d %H:%M:%S UTC")
        echo "$TIMESTAMP" > /tmp/midas-reboot-test

        # Record service states
        systemctl is-active ibc-gateway.service > /tmp/midas-reboot-gateway-pre 2>&1 || true
        systemctl is-active midas.service > /tmp/midas-reboot-midas-pre 2>&1 || true

        info "Pre-reboot state recorded"
        info "Rebooting in 5 seconds... (Ctrl+C to cancel)"
        sleep 5

        info "Rebooting now..."
        reboot
    fi
else
    info "To test reboot survival, run: sudo ./verify-deployment.sh --reboot"
    info "After reboot, check:"
    info "  1. systemctl status ibc-gateway"
    info "  2. systemctl status midas"
    info "  3. Healthchecks dashboard for resumed pings"
fi

# -----------------------------------------------------------------------------
# Summary
# -----------------------------------------------------------------------------
echo ""
echo "=== Summary ==="
echo -e "Passed: ${GREEN}${PASS_COUNT}${NC}"
echo -e "Failed: ${RED}${FAIL_COUNT}${NC}"

if [ $FAIL_COUNT -gt 0 ]; then
    echo ""
    echo -e "${RED}Some checks failed. Review and fix before proceeding.${NC}"
    exit 1
else
    echo ""
    echo -e "${GREEN}All checks passed.${NC}"
    exit 0
fi
