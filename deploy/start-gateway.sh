#!/bin/bash
# Gateway Startup Wrapper Script
#
# Starts Xvfb and IBC-Gateway in the correct order
# Called by systemd ibc-gateway.service
#
# Usage: ./start-gateway.sh [--mode=paper|live]

set -e

MODE="${1:-paper}"
if [[ "$1" == "--mode="* ]]; then
    MODE="${1#--mode=}"
fi

# Configuration
DISPLAY_NUM=1
IBC_PATH="${IBC_PATH:-/opt/ibc}"
TWS_PATH="${TWS_PATH:-/opt/Jts}"
TWS_SETTINGS_PATH="${TWS_SETTINGS_PATH:-/home/midas/Jts}"

export DISPLAY=":${DISPLAY_NUM}"
export IBC_PATH
export TWS_PATH
export TWS_SETTINGS_PATH

# Start Xvfb if not running
if ! pgrep -x "Xvfb" > /dev/null; then
    echo "Starting Xvfb on display :${DISPLAY_NUM}..."
    Xvfb :${DISPLAY_NUM} -screen 0 1024x768x24 &
    XVFB_PID=$!
    sleep 2

    # Verify Xvfb started
    if ! kill -0 $XVFB_PID 2>/dev/null; then
        echo "ERROR: Xvfb failed to start"
        exit 1
    fi
    echo "Xvfb started (PID: $XVFB_PID)"
else
    echo "Xvfb already running"
fi

# Start IBC-Gateway
echo "Starting IBC-Gateway in ${MODE} mode..."
exec "${IBC_PATH}/scripts/ibcstart.sh" --gateway --mode="${MODE}"
