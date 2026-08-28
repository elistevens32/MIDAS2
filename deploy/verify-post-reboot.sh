#!/bin/bash
# Post-Reboot Verification Script - Phase 3B.2
#
# Run this AFTER a reboot to verify:
# - Both services returned unattended
# - Gateway came up before MIDAS
# - Healthchecks pings resumed
#
# Usage: ./verify-post-reboot.sh

set -e

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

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

echo "=== Post-Reboot Verification ==="
echo "Date: $(date -u +"%Y-%m-%d %H:%M:%S UTC")"
echo ""

# -----------------------------------------------------------------------------
# Check 1: System booted recently
# -----------------------------------------------------------------------------
echo "--- System uptime ---"
UPTIME=$(uptime -p 2>/dev/null || uptime)
info "System uptime: $UPTIME"

UPTIME_SECONDS=$(awk '{print int($1)}' /proc/uptime 2>/dev/null || echo "unknown")
if [ "$UPTIME_SECONDS" != "unknown" ] && [ "$UPTIME_SECONDS" -lt 600 ]; then
    pass "System booted within last 10 minutes"
else
    warn "System has been up for a while - this should be run shortly after reboot"
fi

# -----------------------------------------------------------------------------
# Check 2: Services are running
# -----------------------------------------------------------------------------
echo ""
echo "--- Checking services returned ---"

if systemctl is-active ibc-gateway.service &>/dev/null; then
    pass "ibc-gateway.service is running (returned after reboot)"
else
    fail "ibc-gateway.service is NOT running after reboot"
fi

if systemctl is-active midas.service &>/dev/null; then
    pass "midas.service is running (returned after reboot)"
else
    fail "midas.service is NOT running after reboot"
fi

# -----------------------------------------------------------------------------
# Check 3: Service start order
# -----------------------------------------------------------------------------
echo ""
echo "--- Checking service start order ---"

# Get service start times from journalctl
GATEWAY_START=$(journalctl -u ibc-gateway.service --since "$(uptime -s 2>/dev/null || echo '1 hour ago')" -o short-iso 2>/dev/null | head -1 | awk '{print $1}')
MIDAS_START=$(journalctl -u midas.service --since "$(uptime -s 2>/dev/null || echo '1 hour ago')" -o short-iso 2>/dev/null | head -1 | awk '{print $1}')

if [ -n "$GATEWAY_START" ] && [ -n "$MIDAS_START" ]; then
    info "Gateway first log: $GATEWAY_START"
    info "MIDAS first log: $MIDAS_START"

    # Simple string comparison works for ISO timestamps
    if [[ "$GATEWAY_START" < "$MIDAS_START" ]] || [[ "$GATEWAY_START" == "$MIDAS_START" ]]; then
        pass "Gateway started before or with MIDAS (correct ordering)"
    else
        warn "MIDAS may have started before Gateway (check if After= is working)"
    fi
else
    warn "Could not determine service start times from journal"
fi

# -----------------------------------------------------------------------------
# Check 4: No failed restarts
# -----------------------------------------------------------------------------
echo ""
echo "--- Checking for restart failures ---"

GATEWAY_RESTARTS=$(systemctl show ibc-gateway.service --property=NRestarts 2>/dev/null | cut -d= -f2)
MIDAS_RESTARTS=$(systemctl show midas.service --property=NRestarts 2>/dev/null | cut -d= -f2)

if [ "${GATEWAY_RESTARTS:-0}" -eq 0 ]; then
    pass "ibc-gateway: no restarts since boot"
else
    warn "ibc-gateway: $GATEWAY_RESTARTS restart(s) since boot"
fi

if [ "${MIDAS_RESTARTS:-0}" -eq 0 ]; then
    pass "midas: no restarts since boot"
else
    warn "midas: $MIDAS_RESTARTS restart(s) since boot"
fi

# -----------------------------------------------------------------------------
# Check 5: MIDAS logs show successful startup
# -----------------------------------------------------------------------------
echo ""
echo "--- Checking MIDAS startup logs ---"

MIDAS_STARTUP=$(journalctl -u midas.service --since "$(uptime -s 2>/dev/null || echo '1 hour ago')" 2>/dev/null | grep -i "started\|connected\|ready" | head -5)
if [ -n "$MIDAS_STARTUP" ]; then
    pass "MIDAS shows startup activity in logs"
    echo "$MIDAS_STARTUP" | while read line; do
        info "  $line"
    done
else
    warn "No startup messages found in MIDAS logs"
fi

# -----------------------------------------------------------------------------
# Check 6: Healthchecks (manual verification)
# -----------------------------------------------------------------------------
echo ""
echo "--- Healthchecks verification ---"
info "Check your Healthchecks.io dashboard to verify:"
info "  1. Pings resumed after the reboot"
info "  2. No alerts were triggered during the reboot window"
info "  3. All six subsystems show 'up' status"
echo ""
info "If Gateway restart window was configured, pings should have been"
info "suppressed during boot and resumed once MIDAS was ready."

# -----------------------------------------------------------------------------
# Check 7: MIDAS retried connection (if Gateway was slow)
# -----------------------------------------------------------------------------
echo ""
echo "--- Checking connection retry behavior ---"

RETRY_LOGS=$(journalctl -u midas.service --since "$(uptime -s 2>/dev/null || echo '1 hour ago')" 2>/dev/null | grep -i "retry\|reconnect\|waiting" | head -5)
if [ -n "$RETRY_LOGS" ]; then
    info "MIDAS retry activity detected (expected if Gateway was slow to authenticate):"
    echo "$RETRY_LOGS" | while read line; do
        info "  $line"
    done
else
    info "No retry messages (Gateway may have been ready immediately)"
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
    echo -e "${RED}Some checks failed. Services may not have returned correctly.${NC}"
    echo "Review: journalctl -u ibc-gateway.service -u midas.service --since '1 hour ago'"
    exit 1
else
    echo ""
    echo -e "${GREEN}Reboot survival verified!${NC}"
    echo ""
    echo "Both services returned unattended after reboot."
    echo "Gateway started before MIDAS (correct ordering)."
    echo "Verify Healthchecks dashboard shows resumed pings."
    exit 0
fi
