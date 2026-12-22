#!/bin/bash
# ═══════════════════════════════════════════════════════════════════════════
# Gateway Login Guard
# ═══════════════════════════════════════════════════════════════════════════
#
# Every IB Gateway launch (systemd or manual) must go through this guard.
#
# WHY: IBKR locks a username after 10 failed logins in 24 hours and may then
# demand identity verification. IBC re-attempts a failed login on its own
# within seconds ("Login attempt: 2..5"), and a restart loop (systemd
# Restart=always, or a person relaunching) adds a fresh login each time.
# One bad credential can burn the whole 24-hour budget in under a minute.
#
# WHAT IT DOES:
#   Before launch, refuses (exit 75) if:
#     - a lockout is in place (set after any failed login, see below)
#     - an IBC/Gateway process is already running (two sessions fight)
#     - the last launch was less than MIN_INTERVAL_SEC ago
#     - MAX_LAUNCHES_24H launches already happened in the last 24 hours
#   During the run, watches IBC output and the newest IBC log. At the FIRST
#   sign of a failed login it stops Gateway, writes a lockout, and exits 76.
#   The lockout stays until a person runs `clear` after fixing the cause.
#
# USAGE:
#   gateway-login-guard.sh launch -- <command that starts IBC/Gateway...>
#   gateway-login-guard.sh check        # pre-launch checks only (no record)
#   gateway-login-guard.sh status       # show lockout + recent launches
#   gateway-login-guard.sh clear        # remove lockout and launch history
#
# ENVIRONMENT:
#   MIDAS_GATEWAY_GUARD_DIR   state dir   (default: $HOME/.midas/gateway-guard)
#   IBC_LOG_DIR               IBC log dir to watch (ibc-*.txt); optional
#   GUARD_MAX_LAUNCHES_24H    default 4
#   GUARD_MIN_INTERVAL_SEC    default 600 (10 minutes)
#   GUARD_POLL_SEC            default 1
#   GUARD_PROCESS_PATTERN     pgrep -f pattern for a running IBC/Gateway
#                             (default: ibcalpha\.ibc\.Ibc|ibcstart\.sh)
#
# EXIT CODES: 75 = launch refused, 76 = stopped after a failed login,
#             otherwise the launched command's own exit status.
# ═══════════════════════════════════════════════════════════════════════════

set -u

STATE_DIR="${MIDAS_GATEWAY_GUARD_DIR:-$HOME/.midas/gateway-guard}"
LOCKOUT_FILE="$STATE_DIR/LOCKOUT"
LAUNCH_LOG="$STATE_DIR/launches.log"
MAX_LAUNCHES="${GUARD_MAX_LAUNCHES_24H:-4}"
MIN_INTERVAL="${GUARD_MIN_INTERVAL_SEC:-600}"
POLL_SEC="${GUARD_POLL_SEC:-1}"
PROC_PATTERN="${GUARD_PROCESS_PATTERN:-ibcalpha\.ibc\.Ibc|ibcstart\.sh}"
IBC_LOG_DIR="${IBC_LOG_DIR:-}"

EXIT_REFUSED=75
EXIT_LOGIN_FAILED=76

# Lines that mean a login failed. Matching any of them stops Gateway.
# "Login attempt: N" with N >= 2 means IBC is re-trying after a failure.
FAIL_PATTERN='Too many failed login attempts|Login attempt: ([2-9]|[1-9][0-9]+)([^0-9]|$)|Unrecognized Username or Password|Invalid username or password|Login failed|does not have a Paper Trading user'

log() { echo "[gateway-guard] $*"; }

now() { date +%s; }

ensure_state_dir() {
    mkdir -p "$STATE_DIR" && chmod 700 "$STATE_DIR" 2>/dev/null
    touch "$LAUNCH_LOG"
}

# Count launches recorded in the last 24 hours; also sets LAST_LAUNCH.
count_recent_launches() {
    local cutoff ts n=0
    cutoff=$(( $(now) - 86400 ))
    LAST_LAUNCH=0
    while IFS= read -r ts; do
        case "$ts" in ''|*[!0-9]*) continue ;; esac
        if [ "$ts" -ge "$cutoff" ]; then n=$((n + 1)); fi
        if [ "$ts" -gt "$LAST_LAUNCH" ]; then LAST_LAUNCH=$ts; fi
    done < "$LAUNCH_LOG"
    RECENT_LAUNCHES=$n
}

gateway_running() {
    pgrep -f "$PROC_PATTERN" >/dev/null 2>&1
}

# Returns 0 if a launch is allowed, prints the reason and returns 1 if not.
preflight() {
    ensure_state_dir
    if [ -f "$LOCKOUT_FILE" ]; then
        log "REFUSED: login lockout in place:"
        sed 's/^/    /' "$LOCKOUT_FILE"
        log "Fix the cause (credentials, IBKR verification), wait, then run: $0 clear"
        return 1
    fi
    if gateway_running; then
        log "REFUSED: an IBC/Gateway process is already running. Stop it first."
        return 1
    fi
    count_recent_launches
    local since=$(( $(now) - LAST_LAUNCH ))
    if [ "$LAST_LAUNCH" -gt 0 ] && [ "$since" -lt "$MIN_INTERVAL" ]; then
        log "REFUSED: last launch was ${since}s ago (minimum ${MIN_INTERVAL}s between launches)."
        return 1
    fi
    if [ "$RECENT_LAUNCHES" -ge "$MAX_LAUNCHES" ]; then
        log "REFUSED: ${RECENT_LAUNCHES} launches in the last 24h (limit ${MAX_LAUNCHES})."
        log "IBKR locks the username after 10 failed logins in 24h. Run '$0 clear' only if you are sure."
        return 1
    fi
    return 0
}

newest_ibc_log() {
    [ -n "$IBC_LOG_DIR" ] && [ -d "$IBC_LOG_DIR" ] || return 0
    ls -t "$IBC_LOG_DIR"/ibc-*.txt 2>/dev/null | head -1
}

file_size() { wc -c < "$1" 2>/dev/null | tr -d ' '; }

# Print bytes [$2, $3) of file $1.
read_range() { tail -c +"$(( $2 + 1 ))" "$1" 2>/dev/null | head -c "$(( $3 - $2 ))"; }

stop_gateway() {
    local child="$1" i
    kill -TERM "$child" 2>/dev/null
    pkill -TERM -f "$PROC_PATTERN" 2>/dev/null
    for i in 1 2 3 4 5 6 7 8 9 10; do
        if ! kill -0 "$child" 2>/dev/null && ! gateway_running; then return 0; fi
        sleep 1
    done
    kill -KILL "$child" 2>/dev/null
    pkill -KILL -f "$PROC_PATTERN" 2>/dev/null
}

write_lockout() {
    {
        echo "time: $(date '+%Y-%m-%d %H:%M:%S %Z')"
        echo "reason: failed IBKR login detected; Gateway was stopped to prevent repeated logins"
        echo "matched: $1"
    } > "$LOCKOUT_FILE"
}

cmd_launch() {
    if [ "$#" -eq 0 ]; then
        log "usage: $0 launch -- <command...>"; return 2
    fi
    preflight || return $EXIT_REFUSED
    now >> "$LAUNCH_LOG"
    # Keep only the 20 most recent captured run outputs.
    ls -t "$STATE_DIR"/run-*.out 2>/dev/null | tail -n +20 | while IFS= read -r f; do rm -f "$f"; done

    local out="$STATE_DIR/run-$(now).out"
    local ibc_file ibc_off=0 out_off=0 chunk hit cur status

    # Offsets into the IBC daily log as it was before launch, so earlier
    # runs from the same day are never matched.
    ibc_file=$(newest_ibc_log)
    if [ -n "$ibc_file" ]; then ibc_off=$(file_size "$ibc_file"); fi

    : > "$out"
    "$@" >> "$out" 2>&1 &
    local child=$!
    trap 'kill -TERM '"$child"' 2>/dev/null; pkill -TERM -f "$PROC_PATTERN" 2>/dev/null' TERM INT HUP
    log "launched (pid $child); watching for failed logins"

    scan() {
        local size
        # Launched command's own output: echo it through and scan it.
        size=$(file_size "$out")
        if [ "${size:-0}" -gt "$out_off" ]; then
            chunk=$(read_range "$out" "$out_off" "$size"); out_off=$size
            printf '%s\n' "$chunk"
            hit=$(printf '%s\n' "$chunk" | grep -m1 -iE "$FAIL_PATTERN")
            [ -n "$hit" ] && return 1
        fi
        # IBC's own log file (gatewaystartmacos.sh writes there, not stdout).
        cur=$(newest_ibc_log)
        if [ -n "$cur" ]; then
            if [ "$cur" != "$ibc_file" ]; then ibc_file="$cur"; ibc_off=0; fi
            size=$(file_size "$ibc_file")
            if [ "${size:-0}" -gt "$ibc_off" ]; then
                chunk=$(read_range "$ibc_file" "$ibc_off" "$size"); ibc_off=$size
                hit=$(printf '%s\n' "$chunk" | grep -m1 -iE "$FAIL_PATTERN")
                [ -n "$hit" ] && return 1
            fi
        fi
        return 0
    }

    while kill -0 "$child" 2>/dev/null; do
        if ! scan; then
            log "FAILED LOGIN DETECTED: $hit"
            log "Stopping Gateway now so IBC cannot keep re-trying."
            write_lockout "$hit"
            stop_gateway "$child"
            wait "$child" 2>/dev/null
            log "Lockout written to $LOCKOUT_FILE. Relaunch is blocked until '$0 clear'."
            return $EXIT_LOGIN_FAILED
        fi
        sleep "$POLL_SEC"
    done
    wait "$child"; status=$?
    if ! scan; then
        log "FAILED LOGIN DETECTED (after exit): $hit"
        write_lockout "$hit"
        return $EXIT_LOGIN_FAILED
    fi
    log "launched command exited with status $status"
    return $status
}

cmd_status() {
    ensure_state_dir
    if [ -f "$LOCKOUT_FILE" ]; then
        echo "LOCKOUT: yes"; sed 's/^/    /' "$LOCKOUT_FILE"
    else
        echo "LOCKOUT: no"
    fi
    count_recent_launches
    echo "launches in last 24h: $RECENT_LAUNCHES (limit $MAX_LAUNCHES)"
    if [ "$LAST_LAUNCH" -gt 0 ]; then
        echo "last launch: $(( $(now) - LAST_LAUNCH ))s ago (minimum interval ${MIN_INTERVAL}s)"
    fi
    if gateway_running; then echo "gateway running: yes"; else echo "gateway running: no"; fi
}

cmd_clear() {
    ensure_state_dir
    rm -f "$LOCKOUT_FILE"
    : > "$LAUNCH_LOG"
    log "lockout and launch history cleared"
}

case "${1:-}" in
    launch) shift; [ "${1:-}" = "--" ] && shift; cmd_launch "$@" ;;
    check)  preflight && log "OK: launch would be allowed" || exit $EXIT_REFUSED ;;
    status) cmd_status ;;
    clear)  cmd_clear ;;
    *)      sed -n '2,45p' "$0"; exit 2 ;;
esac
