#!/bin/bash
#
# PM2 Start All Wrapper for MIDAS
#
# This script ensures that `pm2 start all` works by automatically
# loading processes from ecosystem.config.js if no processes are saved.
#
# Usage:
#   ./scripts/pm2/pm2-start-all.sh [--env development|production]
#
# Or add to your PATH and use:
#   pm2-start-all [--env development|production]
#

set -e

# Get the directory where this script is located
SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
PROJECT_ROOT="$( cd "$SCRIPT_DIR/../.." && pwd )"
ECOSYSTEM_CONFIG="$SCRIPT_DIR/ecosystem.config.js"

# Default environment
ENV="${NODE_ENV:-development}"

# Parse command line arguments
if [[ "$1" == "--env" ]]; then
  ENV="$2"
  shift 2
fi

cd "$PROJECT_ROOT"

# Check if ecosystem config exists
if [ ! -f "$ECOSYSTEM_CONFIG" ]; then
  echo "❌ Error: Ecosystem config not found at: $ECOSYSTEM_CONFIG"
  exit 1
fi

# Check if PM2 has any processes (excluding modules like pm2-logrotate)
PM2_PROCESSES=$(pm2 jlist 2>/dev/null | jq -r '.[] | select(.name != null and (.name | startswith("pm2-") | not)) | .name' 2>/dev/null || echo "")

if [ -z "$PM2_PROCESSES" ]; then
  echo "📝 No PM2 processes found. Loading from ecosystem.config.js..."
  echo "📦 Environment: $ENV"
  
  # Start from ecosystem config
  pm2 start "$ECOSYSTEM_CONFIG" --env "$ENV"
  
  # Wait a moment for processes to initialize
  echo "⏳ Waiting for processes to initialize..."
  sleep 2
  
  # Save the process list so `pm2 start all` will work in the future
  echo "💾 Saving PM2 process list..."
  pm2 save
  
  echo "✅ Processes loaded and saved. `pm2 start all` will now work."
else
  echo "✅ PM2 processes already exist. Starting all processes..."
  pm2 start all
fi

# Show final status
echo ""
echo "📊 Current PM2 Status:"
pm2 list

echo ""
echo "✅ Startup complete!"
