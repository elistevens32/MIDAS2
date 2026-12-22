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
#     - MAX_LAUNCHES_24H UNSUCCESSFUL launches in the last 24 hours
#       (a launch whose API port came up is marked successful and does not
#       count: it logged in fine, so it cannot add to IBKR's failed logins)
#     - GUARD_API_PORT is set and something already listens on it (a Gateway
#       started by hand, which the process pattern may not see)
#   During the run, watches IBC output and the newest IBC log. At the FIRST
#   sign of a failed login it stops Gateway, writes a lockout, and exits 76.
#   The lockout stays until a person runs `clear` after fixing the cause.
#   With GUARD_API_PORT set it also watches the API port: if the port is not
#   listening for GUARD_LOGIN_TIMEOUT_SEC after launch, or after Gateway's
#   daily restart, Gateway is stuck (a blocking dialog such as "API support
#   is not available for accounts that support free trading", or 2FA not
#   approved). The guard stops it and exits 77 WITHOUT a lockout: no login
#   failed, so a later launch may retry within the interval and 24h limits.
#   The IBKR Lite dialog ("API support is not available for accounts that
#   support free trading") comes AFTER a good login: the guard stops Gateway
#   at once and exits 78, also without a lockout (it clears once the account
#   is IBKR Pro, which needs no action here).
#
# USAGE:
#   gateway-login-guard.sh launch -- <command that starts IBC/Gateway...>
#   gateway-login-guard.sh check        # pre-launch checks only (no record)
#   gateway-login-guard.sh status       # show lockout + recent launches
#   gateway-login-guard.sh wait-time    # seconds until the interval and 24h
#                                       # limits allow a launch (0 = now), or
#                                       # "locked" during a lockout
#   gateway-login-guard.sh clear        # remove lockout and launch history
#
# ENVIRONMENT:
#   MIDAS_GATEWAY_GUARD_DIR   state dir   (default: $HOME/.midas/gateway-guard)
#   IBC_LOG_DIR               IBC log dir to watch (ibc-*.txt); optional
#   GUARD_MAX_LAUNCHES_24H    default 4
#   GUARD_MIN_INTERVAL_SEC    default 600 (10 minutes)
#   GUARD_POLL_SEC            default 1
#   GUARD_PROCESS_PATTERN     pgrep -f pattern for a running IBC/Gateway
#                             (default: IBC, ibcstart.sh, or the macOS
#                             "IB Gateway N.NN" app started by hand)
#   GUARD_API_PORT            API port to watch (e.g. 4002 paper); optional
#   GUARD_LOGIN_TIMEOUT_SEC   default 240: time allowed for the API port to
#                             come up (covers approving 2FA on the phone)
#
# EXIT CODES: 75 = launch refused, 76 = stopped after a failed login,
#             77 = stopped because the API port never came up (stuck),
#             78 = stopped at the IBKR Lite "free trading" dialog,
#             otherwise the launched command's own exit status.
# ═══════════════════════════════════════════════════════════════════════════

set -u

STATE_DIR="${MIDAS_GATEWAY_GUARD_DIR:-$HOME/.midas/gateway-guard}"
LOCKOUT_FILE="$STATE_DIR/LOCKOUT"
LAUNCH_LOG="$STATE_DIR/launches.log"
MAX_LAUNCHES="${GUARD_MAX_LAUNCHES_24H:-4}"
MIN_INTERVAL="${GUARD_MIN_INTERVAL_SEC:-600}"
POLL_SEC="${GUARD_POLL_SEC:-1}"
PROC_PATTERN="${GUARD_PROCESS_PATTERN:-ibcalpha\.ibc\.Ibc|ibcstart\.sh|IB Gateway [0-9.]+(-[0-9]+)?\.app/Contents/MacOS}"
IBC_LOG_DIR="${IBC_LOG_DIR:-}"
API_PORT="${GUARD_API_PORT:-}"
LOGIN_TIMEOUT="${GUARD_LOGIN_TIMEOUT_SEC:-240}"

EXIT_REFUSED=75
EXIT_LOGIN_FAILED=76
EXIT_STUCK=77
EXIT_ACCOUNT_BLOCKED=78

# Lines that mean a login failed. Matching any of them stops Gateway.
# "Login attempt: N" with N >= 2 means IBC is re-trying after a failure.
FAIL_PATTERN='Too many failed login attempts|Login attempt: ([2-9]|[1-9][0-9]+)([^0-9]|$)|Unrecognized Username or Password|Invalid username or password|Login failed|does not have a Paper Trading user'

# Shown after a GOOD login when the account cannot use the API (IBKR Lite).
# Not a failed login: stop Gateway (nobody is there to click OK) but no lockout.
BLOCKED_PATTERN='API support is not available|accounts that support free trading'

log() { echo "[gateway-guard] $*"; }

now() { date +%s; }

ensure_state_dir() {
    mkdir -p "$STATE_DIR" && chmod 700 "$STATE_DIR" 2>/dev/null
    touch "$LAUNCH_LOG"
}

# launches.log lines: "<launch time>" when a launch starts, and
# "<launch time> ok" once that launch's API port came up (a good login).
# Sets RECENT_LAUNCHES (unsuccessful launches in the last 24h, the ones the
# cap counts), RECENT_OK (successful ones), LAST_LAUNCH (newest launch of
# any kind) and OLDEST_COUNTED (oldest unsuccessful launch in the window).
count_recent_launches() {
    local cutoff ts mark ok_list=" " n=0 okn=0
    cutoff=$(( $(now) - 86400 ))
    LAST_LAUNCH=0
    OLDEST_COUNTED=0
    while read -r ts mark; do
        case "$ts" in ''|*[!0-9]*) continue ;; esac
        [ "$mark" = "ok" ] && ok_list="$ok_list$ts "
    done < "$LAUNCH_LOG"
    while read -r ts mark; do
        case "$ts" in ''|*[!0-9]*) continue ;; esac
        [ -n "$mark" ] && continue
        if [ "$ts" -gt "$LAST_LAUNCH" ]; then LAST_LAUNCH=$ts; fi
        [ "$ts" -ge "$cutoff" ] || continue
        case "$ok_list" in
            *" $ts "*) okn=$((okn + 1)) ;;
            *) n=$((n + 1))
               if [ "$OLDEST_COUNTED" -eq 0 ] || [ "$ts" -lt "$OLDEST_COUNTED" ]; then OLDEST_COUNTED=$ts; fi ;;
        esac
    done < "$LAUNCH_LOG"
    RECENT_LAUNCHES=$n
    RECENT_OK=$okn
}

# Seconds until the interval and 24h limits allow a launch (0 = now).
# With MAX_LAUNCHES unsuccessful launches in the window, the next one is
# allowed when the oldest of them is 24h old.
seconds_until_allowed() {
    count_recent_launches
    local t wait=0 w
    t=$(now)
    if [ "$LAST_LAUNCH" -gt 0 ]; then
        w=$(( LAST_LAUNCH + MIN_INTERVAL - t ))
        [ "$w" -gt "$wait" ] && wait=$w
    fi
    if [ "$RECENT_LAUNCHES" -ge "$MAX_LAUNCHES" ] && [ "$OLDEST_COUNTED" -gt 0 ]; then
        w=$(( OLDEST_COUNTED + 86400 - t ))
        [ "$w" -gt "$wait" ] && wait=$w
    fi
    echo "$wait"
}

gateway_running() {
    pgrep -f "$PROC_PATTERN" >/dev/null 2>&1
}

# True if something listens on API_PORT (no connection is made to it).
port_listening() {
    [ -n "$API_PORT" ] || return 1
    if command -v lsof >/dev/null 2>&1; then
        lsof -nP -iTCP:"$API_PORT" -sTCP:LISTEN >/dev/null 2>&1
    elif command -v ss >/dev/null 2>&1; then
        ss -ltn "sport = :$API_PORT" 2>/dev/null | grep -q LISTEN
    else
        return 1
    fi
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
    if port_listening; then
        log "REFUSED: something already listens on API port $API_PORT (a Gateway started by hand?). Stop it first."
        return 1
    fi
    count_recent_launches
    local since=$(( $(now) - LAST_LAUNCH ))
    if [ "$LAST_LAUNCH" -gt 0 ] && [ "$since" -lt "$MIN_INTERVAL" ]; then
        log "REFUSED: last launch was ${since}s ago (minimum ${MIN_INTERVAL}s between launches)."
        return 1
    fi
    if [ "$RECENT_LAUNCHES" -ge "$MAX_LAUNCHES" ]; then
        log "REFUSED: ${RECENT_LAUNCHES} unsuccessful launches in the last 24h (limit ${MAX_LAUNCHES}); next allowed in $(( OLDEST_COUNTED + 86400 - $(now) ))s."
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
    local launch_ts
    launch_ts=$(now)
    echo "$launch_ts" >> "$LAUNCH_LOG"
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

    # Sets hit and hit_kind: "fail" (failed login) or "blocked" (IBKR Lite).
    local hit_kind=""
    match_line() {
        hit=$(printf '%s\n' "$1" | grep -m1 -iE "$FAIL_PATTERN")
        if [ -n "$hit" ]; then hit_kind=fail; return 0; fi
        hit=$(printf '%s\n' "$1" | grep -m1 -iE "$BLOCKED_PATTERN")
        if [ -n "$hit" ]; then hit_kind=blocked; return 0; fi
        return 1
    }

    scan() {
        local size
        # Launched command's own output: echo it through and scan it.
        size=$(file_size "$out")
        if [ "${size:-0}" -gt "$out_off" ]; then
            chunk=$(read_range "$out" "$out_off" "$size"); out_off=$size
            printf '%s\n' "$chunk"
            match_line "$chunk" && return 1
        fi
        # IBC's own log file (gatewaystartmacos.sh writes there, not stdout).
        cur=$(newest_ibc_log)
        if [ -n "$cur" ]; then
            if [ "$cur" != "$ibc_file" ]; then ibc_file="$cur"; ibc_off=0; fi
            size=$(file_size "$ibc_file")
            if [ "${size:-0}" -gt "$ibc_off" ]; then
                chunk=$(read_range "$ibc_file" "$ibc_off" "$size"); ibc_off=$size
                match_line "$chunk" && return 1
            fi
        fi
        return 0
    }

    # Port watchdog: down_since = when the API port was last seen not
    # listening (launch time to start with); 0 while it is up.
    local down_since port_was_up=0
    down_since=$(now)

    while kill -0 "$child" 2>/dev/null; do
        if ! scan && [ "$hit_kind" = "blocked" ]; then
            log "ACCOUNT CANNOT USE THE API: $hit"
            log "  (IBKR Lite. Switch the account to IBKR Pro; it takes effect after IBKR's overnight reset.)"
            log "Stopping Gateway (exit $EXIT_ACCOUNT_BLOCKED). No lockout: the login itself worked."
            echo "$(date '+%Y-%m-%d %H:%M:%S %Z') account blocked: $hit" >> "$STATE_DIR/stuck.log"
            stop_gateway "$child"
            wait "$child" 2>/dev/null
            return $EXIT_ACCOUNT_BLOCKED
        fi
        if [ "$hit_kind" = "fail" ]; then
            log "FAILED LOGIN DETECTED: $hit"
            log "Stopping Gateway now so IBC cannot keep re-trying."
            write_lockout "$hit"
            stop_gateway "$child"
            wait "$child" 2>/dev/null
            log "Lockout written to $LOCKOUT_FILE. Relaunch is blocked until '$0 clear'."
            return $EXIT_LOGIN_FAILED
        fi
        if [ -n "$API_PORT" ]; then
            if port_listening; then
                if [ "$down_since" -gt 0 ]; then
                    log "API port $API_PORT is listening"
                    # Good login: this launch no longer counts toward the cap.
                    [ "$port_was_up" -eq 0 ] && echo "$launch_ts ok" >> "$LAUNCH_LOG"
                    down_since=0; port_was_up=1
                fi
            else
                if [ "$down_since" -eq 0 ]; then
                    down_since=$(now)
                    log "API port $API_PORT went down (Gateway restart?); allowing ${LOGIN_TIMEOUT}s to come back"
                fi
                if [ $(( $(now) - down_since )) -ge "$LOGIN_TIMEOUT" ]; then
                    local what="after launch"
                    [ "$port_was_up" -eq 1 ] && what="after it went down"
                    log "STUCK: API port $API_PORT not listening for ${LOGIN_TIMEOUT}s $what"
                    log "  (blocking dialog such as an IBKR Lite/'free trading' message, 2FA not approved, or a login problem)"
                    echo "$(date '+%Y-%m-%d %H:%M:%S %Z') stuck: API port $API_PORT not listening for ${LOGIN_TIMEOUT}s $what" >> "$STATE_DIR/stuck.log"
                    stop_gateway "$child"
                    wait "$child" 2>/dev/null
                    log "Gateway stopped (exit $EXIT_STUCK). No lockout: a later launch may retry within the launch limits."
                    return $EXIT_STUCK
                fi
            fi
        fi
        sleep "$POLL_SEC"
    done
    wait "$child"; status=$?
    if ! scan; then
        if [ "$hit_kind" = "blocked" ]; then
            log "ACCOUNT CANNOT USE THE API (after exit): $hit"
            return $EXIT_ACCOUNT_BLOCKED
        fi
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
    local wait
    wait=$(seconds_until_allowed)
    count_recent_launches
    echo "unsuccessful launches in last 24h: $RECENT_LAUNCHES (limit $MAX_LAUNCHES); successful: $RECENT_OK"
    if [ "$LAST_LAUNCH" -gt 0 ]; then
        echo "last launch: $(( $(now) - LAST_LAUNCH ))s ago (minimum interval ${MIN_INTERVAL}s)"
    fi
    echo "next launch allowed in: ${wait}s"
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
    wait-time)
        ensure_state_dir
        if [ -f "$LOCKOUT_FILE" ]; then echo locked; else seconds_until_allowed; fi ;;
    clear)  cmd_clear ;;
    *)      sed -n '2,64p' "$0"; exit 2 ;;
esac
