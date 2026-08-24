#!/bin/bash
#
# Schedule Audits Script
# Phase 3 Area 4: Periodic Audits
#
# This script sets up automated audit scheduling using system cron
# or PM2 cron jobs
#

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
AUDIT_SCRIPT="$SCRIPT_DIR/run-all-audits.js"
LOG_DIR="$PROJECT_ROOT/logs"

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

echo -e "${GREEN}📅 Setting up Audit Scheduling${NC}"
echo "=" | head -c 60
echo ""

# Create logs directory if it doesn't exist
mkdir -p "$LOG_DIR"

# Function to schedule with PM2
schedule_with_pm2() {
    echo -e "${YELLOW}Using PM2 Cron Scheduling${NC}"
    echo ""
    
    # Check if PM2 is installed
    if ! command -v pm2 &> /dev/null; then
        echo "❌ PM2 is not installed. Install with: npm install -g pm2"
        exit 1
    fi
    
    # Schedule weekly audit (Sunday at midnight)
    echo "📅 Scheduling weekly audit (Sunday at midnight)..."
    pm2 start "$AUDIT_SCRIPT" \
        --name "midas-audits" \
        --cron "0 0 * * 0" \
        --no-autorestart \
        --log "$LOG_DIR/audits.log" \
        --error "$LOG_DIR/audits-error.log" \
        --merge-logs
    
    echo "✅ Weekly audit scheduled with PM2"
    echo ""
    echo "To view scheduled jobs:"
    echo "  pm2 list"
    echo ""
    echo "To view logs:"
    echo "  pm2 logs midas-audits"
    echo ""
    echo "To remove scheduled job:"
    echo "  pm2 delete midas-audits"
}

# Function to schedule with system cron
schedule_with_cron() {
    echo -e "${YELLOW}Using System Cron Scheduling${NC}"
    echo ""
    
    # Create cron entry
    CRON_ENTRY="0 0 * * 0 cd $PROJECT_ROOT && node $AUDIT_SCRIPT --json-only >> $LOG_DIR/audits.log 2>&1"
    
    # Check if entry already exists
    if crontab -l 2>/dev/null | grep -q "$AUDIT_SCRIPT"; then
        echo "⚠️  Audit cron job already exists"
        echo "Current cron entry:"
        crontab -l | grep "$AUDIT_SCRIPT"
        echo ""
        echo "To update, remove existing entry and run this script again"
    else
        # Add to crontab
        (crontab -l 2>/dev/null; echo "$CRON_ENTRY") | crontab -
        echo "✅ Weekly audit scheduled with system cron"
        echo ""
        echo "Cron entry added:"
        echo "  $CRON_ENTRY"
        echo ""
        echo "To view cron jobs:"
        echo "  crontab -l"
        echo ""
        echo "To remove cron job:"
        echo "  crontab -e  # Then remove the audit entry"
    fi
}

while true; do
    echo "Select scheduling method:"
    echo "1) PM2 Cron (recommended if using PM2)"
    echo "2) System Cron"
    echo "3) Exit"
    echo ""
    read -p "Enter choice [1-3]: " choice

    case $choice in
        1)
            schedule_with_pm2
            ;;
        2)
            schedule_with_cron
            ;;
        3)
            echo "Exiting without creating additional schedules."
            break
            ;;
        *)
            echo "Invalid choice."
            continue
            ;;
    esac

    echo ""
    echo -e "${GREEN}✅ Audit scheduling complete!${NC}"
    echo ""
    echo "Audit will run weekly on Sunday at midnight"
    echo "Logs will be written to: $LOG_DIR/audits.log"
    echo ""

    read -p "Configure another scheduling method? (y/n): " again
    if [[ ! $again =~ ^[Yy]$ ]]; then
        break
    fi
done

