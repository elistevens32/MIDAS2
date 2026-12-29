#!/bin/bash
# Gives Claude direct access to this server through Remote Control.
# Run on the server as root. Full steps: docs/runbooks/server-access.md
#
#   setup.sh install   create the user, install Claude Code, rules and service
#   setup.sh signin    sign in (or renew), trust the folder, start the service
#   setup.sh check     show whether access works (changes nothing)
#   setup.sh remove    take the access away again
#
# Never touches MIDAS, IB Gateway, SSH or the firewall.

set -euo pipefail

OPS_USER=claude-ops
WORK_DIR=/srv/midas-ops
UNIT=claude-remote
CLAUDE=/usr/bin/claude
MIN_VERSION=2.1.302   # first version whose folders a claude.ai project can use
KEY_FPR=31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE
KEYRING=/etc/apt/keyrings/claude-code.asc
APT_LIST=/etc/apt/sources.list.d/claude-code.list
APT_AUTO=/etc/apt/apt.conf.d/52claude-code
# Keep the same as ExecStart in claude-remote.service.
RC_ARGS=(remote-control --name "MIDAS server" --spawn same-dir --capacity 3)
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

die() { echo "ERROR: $*" >&2; exit 1; }
# Fresh login environment, so root's own variables never reach Claude.
as_ops() { (cd "$WORK_DIR" && runuser -u "$OPS_USER" -- env -i \
    HOME="/home/$OPS_USER" USER="$OPS_USER" LOGNAME="$OPS_USER" SHELL=/bin/bash \
    TERM="${TERM:-dumb}" LANG=C.UTF-8 PATH=/usr/local/bin:/usr/bin:/bin "$@"); }

version_ok() {
    local v
    v="$("$CLAUDE" --version 2>/dev/null | awk '{print $1}')" || return 1
    [ -n "$v" ] && [ "$(printf '%s\n' "$MIN_VERSION" "$v" | sort -V | head -1)" = "$MIN_VERSION" ]
}

install_claude() {
    if [ -x "$CLAUDE" ] && version_ok; then
        echo "Claude Code already installed: $("$CLAUDE" --version)"
        return
    fi
    apt-get update -q
    apt-get install -yq curl gnupg ca-certificates
    install -d -m 0755 /etc/apt/keyrings
    local tmp fprs
    tmp="$(mktemp)"
    curl -fsSL https://downloads.claude.ai/keys/claude-code.asc -o "$tmp"
    fprs="$(gpg --show-keys --with-colons "$tmp" | awk -F: '$1=="pub"{p=1} $1=="fpr"&&p{print $10; p=0}')"
    [ "$fprs" = "$KEY_FPR" ] || die "Claude Code signing key has the wrong fingerprint: $fprs"
    install -m 0644 "$tmp" "$KEYRING"
    rm -f "$tmp"
    echo "deb [signed-by=$KEYRING] https://downloads.claude.ai/claude-code/apt/stable stable main" > "$APT_LIST"
    # Let the server's normal unattended upgrades keep Claude Code current.
    echo 'Unattended-Upgrade::Origins-Pattern { "site=downloads.claude.ai"; };' > "$APT_AUTO"
    apt-get update -q
    apt-get install -yq claude-code
    version_ok || die "Claude Code $MIN_VERSION or newer is needed, found: $("$CLAUDE" --version)"
}

cmd_install() {
    id midas >/dev/null 2>&1 || die "user midas does not exist; is this the MIDAS server?"
    command -v visudo >/dev/null || die "sudo is not installed"
    visudo -cqf "$HERE/sudoers" || die "sudoers file is not valid on this server"

    install_claude

    id "$OPS_USER" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$OPS_USER"
    # The sign-in is stored in this home folder, so nobody else may read it,
    # including midas, which runs the trading code.
    chmod 0700 "/home/$OPS_USER"
    usermod -aG systemd-journal "$OPS_USER"

    install -d -m 0755 -o "$OPS_USER" -g "$OPS_USER" "$WORK_DIR"
    install -m 0644 -o root -g root "$HERE/SERVER-CLAUDE.md" "$WORK_DIR/CLAUDE.md"
    install -m 0440 -o root -g root "$HERE/sudoers" /etc/sudoers.d/claude-ops
    install -m 0644 -o root -g root "$HERE/claude-remote.service" "/etc/systemd/system/$UNIT.service"
    systemctl daemon-reload

    # Claude may restart these, so code that midas can edit must not run as root.
    local unit user
    for unit in midas-app ibgateway-paper; do
        user="$(systemctl show -p User --value "$unit")"
        [ "$user" = midas ] || echo "WARNING: $unit runs as '${user:-root}', expected midas."
    done
    echo "Installed. Next, from a terminal: $HERE/setup.sh signin"
}

cmd_signin() {
    [ -t 0 ] && [ -t 1 ] || die "run this from a terminal (ssh -t ...)"
    [ -f "/etc/systemd/system/$UNIT.service" ] || die "run '$0 install' first"
    systemctl stop "$UNIT"
    # Always sign in again: a sign-in has a fixed end date that use doesn't extend.
    echo "Step 1 of 2: sign in to Claude. Open the link, then paste the code here."
    as_ops "$CLAUDE" auth login --claudeai
    echo
    echo "Step 2 of 2: answer y to each question Claude asks."
    echo "Once it shows a claude.ai link, press Ctrl+C. The service takes over."
    echo
    trap : INT          # Ctrl+C ends Claude, not this script
    as_ops "$CLAUDE" "${RC_ARGS[@]}" || true
    trap - INT

    systemctl enable "$UNIT"
    systemctl start "$UNIT"
    echo "Checking that it stays up (20 seconds)..."
    sleep 20
    cmd_check
}

cmd_check() {
    local ok=0 auth
    if auth="$(as_ops "$CLAUDE" auth status --text 2>/dev/null)"; then
        echo "OK    signed in"
        # Access stops on this date. To renew, run signin again.
        echo "$auth" | grep '^Sign-in' || true
    else
        echo "FAIL  not signed in: run '$0 signin'"; ok=1
    fi
    if systemctl is-active --quiet "$UNIT"; then
        echo "OK    service running (restarts since start: $(systemctl show -p NRestarts --value "$UNIT"))"
    else
        echo "FAIL  service not running. Last log lines:"; ok=1
        journalctl -u "$UNIT" -n 15 --no-pager || true
    fi
    if systemctl is-enabled --quiet "$UNIT" 2>/dev/null; then
        echo "OK    starts at boot"
    else
        echo "FAIL  does not start at boot"; ok=1
    fi
    return "$ok"
}

cmd_remove() {
    systemctl disable --now "$UNIT" 2>/dev/null || true
    if id "$OPS_USER" >/dev/null 2>&1; then
        [ ! -x "$CLAUDE" ] || as_ops "$CLAUDE" auth logout || true
        pkill -KILL -u "$OPS_USER" || true
        sleep 1
        userdel --remove "$OPS_USER"
    fi
    rm -f /etc/sudoers.d/claude-ops "/etc/systemd/system/$UNIT.service"
    systemctl daemon-reload
    echo "Removed. $WORK_DIR and the claude-code package were left in place."
}

[ "$(id -u)" -eq 0 ] || die "run this as root"
case "${1:-}" in
    install|signin|check|remove) "cmd_$1" ;;
    *) sed -n '2,11p' "$0"; exit 2 ;;
esac
