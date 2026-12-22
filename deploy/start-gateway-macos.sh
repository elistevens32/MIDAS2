#!/bin/bash
# ═══════════════════════════════════════════════════════════════════════════
# Start IB Gateway on macOS (local development) through the login guard
# ═══════════════════════════════════════════════════════════════════════════
#
# Runs IBC's gatewaystartmacos.sh (-inline, no new Terminal window) under
# deploy/gateway-login-guard.sh, which:
#   - refuses to launch after a recent failed login, too soon after the last
#     launch, after too many launches in 24h, or while Gateway is running
#   - stops Gateway at the FIRST failed login (IBC otherwise re-tries within
#     seconds and can hit IBKR's 10-failures-per-24h lockout)
#
# Which config IBC uses (paper/live) is set inside gatewaystartmacos.sh
# (IBC_INI, TRADING_MODE). This script does not read or change credentials.
#
# Usage (keeps running after the terminal closes):
#   nohup deploy/start-gateway-macos.sh > ~/ibc/logs/guard-$(date +%F).out 2>&1 &
#
# After a lockout: fix the cause, wait, then
#   deploy/gateway-login-guard.sh status
#   deploy/gateway-login-guard.sh clear
#
# Overrides: IBC_START_SCRIPT, IBC_LOG_DIR, GUARD_API_PORT (and the guard's
# other GUARD_* vars).
# ═══════════════════════════════════════════════════════════════════════════

set -u

IBC_START_SCRIPT="${IBC_START_SCRIPT:-$HOME/Documents/ibc-install/resources/gatewaystartmacos.sh}"
export IBC_LOG_DIR="${IBC_LOG_DIR:-$HOME/ibc/logs}"
# API port the guard watches: refuse if already in use, stop Gateway if it
# never comes up (blocking dialog, unapproved 2FA). 4002 = paper.
export GUARD_API_PORT="${GUARD_API_PORT:-4002}"

if [ ! -x "$IBC_START_SCRIPT" ]; then
    echo "[start-gateway-macos] not found or not executable: $IBC_START_SCRIPT" >&2
    exit 1
fi

GUARD="$(cd "$(dirname "$0")" && pwd)/gateway-login-guard.sh"
cd "$(dirname "$IBC_START_SCRIPT")" || exit 1
exec "$GUARD" launch -- "$IBC_START_SCRIPT" -inline
