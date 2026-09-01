#!/bin/bash
# Service Installation Script - Phase 3B
#
# Installs and enables systemd units for IBC-Gateway, Litestream, and MIDAS
# Run on the VPS with sudo
#
# Order: Litestream -> MIDAS -> (Gateway is independent but ordered before MIDAS)
#
# Usage: sudo ./install-services.sh

set -e

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

info() {
    echo -e "[INFO] $1"
}

success() {
    echo -e "${GREEN}[OK]${NC} $1"
}

error() {
    echo -e "${RED}[ERROR]${NC} $1"
    exit 1
}

warn() {
    echo -e "${YELLOW}[WARN]${NC} $1"
}

# Check root
if [ "$(id -u)" -ne 0 ]; then
    error "This script must be run as root (use sudo)"
fi

echo "=== MIDAS Service Installation ==="
echo ""

# -----------------------------------------------------------------------------
# Check prerequisites
# -----------------------------------------------------------------------------
info "Checking prerequisites..."

# Check for midas user
if id "midas" &>/dev/null; then
    success "User 'midas' exists"
else
    error "User 'midas' does not exist. Create it first: useradd -r -s /bin/bash -d /home/midas midas"
fi

# Check directories
for dir in /opt/midas /opt/ibc /opt/Jts; do
    if [ -d "$dir" ]; then
        success "Directory exists: $dir"
    else
        warn "Directory missing: $dir (create before starting services)"
    fi
done

# Check if unit files exist in deploy directory
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -f "$SCRIPT_DIR/ibc-gateway.service" ]; then
    success "Found ibc-gateway.service"
else
    error "ibc-gateway.service not found in $SCRIPT_DIR"
fi

if [ -f "$SCRIPT_DIR/midas.service" ]; then
    success "Found midas.service"
else
    error "midas.service not found in $SCRIPT_DIR"
fi

if [ -f "$SCRIPT_DIR/litestream.service" ]; then
    success "Found litestream.service"
else
    error "litestream.service not found in $SCRIPT_DIR"
fi

# Check Litestream is installed
if command -v litestream &>/dev/null; then
    success "Litestream is installed: $(litestream version 2>/dev/null || echo 'unknown version')"
else
    warn "Litestream not found. Install it: https://litestream.io/install/"
fi

# -----------------------------------------------------------------------------
# Create required directories
# -----------------------------------------------------------------------------
echo ""
info "Creating required directories..."

mkdir -p /var/backups/midas/replica
mkdir -p /var/backups/midas/snapshots
mkdir -p /var/backups/midas/code
mkdir -p /var/log/midas
chown root:root /var/backups/midas/replica
chmod 700 /var/backups/midas/replica
success "Created backup directories"

# -----------------------------------------------------------------------------
# Install units
# -----------------------------------------------------------------------------
echo ""
info "Installing systemd units..."

cp "$SCRIPT_DIR/ibc-gateway.service" /etc/systemd/system/
success "Installed ibc-gateway.service"

cp "$SCRIPT_DIR/litestream.service" /etc/systemd/system/
success "Installed litestream.service"

cp "$SCRIPT_DIR/midas.service" /etc/systemd/system/
success "Installed midas.service"

# Copy Litestream config
cp "$SCRIPT_DIR/litestream.yml" /opt/midas/deploy/ 2>/dev/null || warn "Could not copy litestream.yml"

# Set permissions
chmod 644 /etc/systemd/system/ibc-gateway.service
chmod 644 /etc/systemd/system/litestream.service
chmod 644 /etc/systemd/system/midas.service
success "Set unit file permissions"

# -----------------------------------------------------------------------------
# Reload systemd
# -----------------------------------------------------------------------------
echo ""
info "Reloading systemd daemon..."
systemctl daemon-reload
success "Systemd daemon reloaded"

# -----------------------------------------------------------------------------
# Enable units
# -----------------------------------------------------------------------------
echo ""
info "Enabling services..."

systemctl enable ibc-gateway.service
success "Enabled ibc-gateway.service"

systemctl enable litestream.service
success "Enabled litestream.service"

systemctl enable midas.service
success "Enabled midas.service"

# -----------------------------------------------------------------------------
# Install cron jobs
# -----------------------------------------------------------------------------
echo ""
info "Installing cron jobs..."

if [ -d "$SCRIPT_DIR/cron.d" ] && [ -f "$SCRIPT_DIR/cron.d/midas-monitoring" ]; then
    cp "$SCRIPT_DIR/cron.d/midas-monitoring" /etc/cron.d/
    chmod 644 /etc/cron.d/midas-monitoring
    success "Installed midas-monitoring cron jobs"

    echo "  - Replica freshness check: every 5 minutes"
    echo "  - Database snapshot: daily at 03:00 UTC"
    echo "  - Backup cleanup: weekly on Sundays at 04:00 UTC"
    echo "  - Disk space check: every 15 minutes"
else
    warn "Cron configuration not found at $SCRIPT_DIR/cron.d/midas-monitoring"
fi

# -----------------------------------------------------------------------------
# Verify
# -----------------------------------------------------------------------------
echo ""
info "Verifying installation..."

echo ""
echo "ibc-gateway.service status:"
systemctl status ibc-gateway.service --no-pager || true

echo ""
echo "litestream.service status:"
systemctl status litestream.service --no-pager || true

echo ""
echo "midas.service status:"
systemctl status midas.service --no-pager || true

# -----------------------------------------------------------------------------
# Summary
# -----------------------------------------------------------------------------
echo ""
echo "=== Installation Complete ==="
echo ""
echo "All services are installed and enabled."
echo ""
echo "Next steps:"
echo "  1. Configure IBC: cp $SCRIPT_DIR/ibc-config.ini.template /opt/ibc/config.ini"
echo "  2. Edit /opt/ibc/config.ini with your IBKR credentials"
echo "  3. Ensure MaintenanceResubmitOrders=no (CRITICAL)"
echo "  4. Create /opt/midas/config/.env with MIDAS configuration"
echo "  5. Ensure database is in WAL mode: ./ensure-wal-mode.sh"
echo "  6. Start services in order:"
echo "     systemctl start ibc-gateway"
echo "     sleep 30  # Wait for Gateway authentication"
echo "     systemctl start litestream"
echo "     systemctl start midas"
echo "  7. Verify: ./verify-deployment.sh"
echo "  8. Test reboot: sudo reboot"
echo "  9. After reboot: ./verify-post-reboot.sh"
echo ""
echo "Service order:"
echo "  START: ibc-gateway -> litestream -> midas"
echo "  STOP:  midas -> litestream -> ibc-gateway"
