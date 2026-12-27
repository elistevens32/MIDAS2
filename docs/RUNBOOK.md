# MIDAS Runbook

Operational procedures for MIDAS alerts and incidents.

---

## Alert Index

| Alert | Severity | Source | Section |
|-------|----------|--------|---------|
| MIDAS service down | Critical | Healthchecks | [Service Down](#midas-service-down) |
| Litestream not running | Critical | Healthchecks | [Litestream Down](#litestream-not-running) |
| Replica lag exceeded | Warning | Cron job | [Replica Lag](#replica-lag-exceeded) |
| Restart loop detected | Critical | systemd | [Restart Loop](#restart-loop-detected) |
| Disk space low | Warning | Monitoring | [Disk Space](#disk-space-low) |
| Database integrity error | Critical | MIDAS | [Database Error](#database-integrity-error) |
| Gateway not connected | Warning | MIDAS | [Gateway Down](#gateway-not-connected) |
| Computer slept, MIDAS froze, or on battery | Error/Critical | MIDAS | [Sleep, Freeze, Battery](#sleep-freeze-or-battery) |
| Clock drift detected | Warning/Critical | MIDAS | [Clock Drift](#clock-drift-detected) |
| Market data not live | Critical | MIDAS | [Market Data Delayed](#market-data-not-live) |
| Account data stale | Critical | MIDAS | [Account Data Stale](#account-data-stale) |
| Contract resolution failed | Error | MIDAS | [Contract Error](#contract-resolution-failed) |
| API refused while Gateway healthy | Critical | MIDAS | [Dialog Blocking API](#api-connections-refused-gateway-healthy) |
| Gateway missed daily restart | Warning | MIDAS | [Daily Restart Missed](#gateway-did-not-return-after-daily-restart) |
| Sunday 2FA not completed | Critical | IBC | [Sunday 2FA](#sunday-2fa-not-completed) |
| Gateway crashed unexpectedly | Critical | systemd | [Gateway Crash](#gateway-crashed-outside-restart-window) |
| IBC login failed | Critical | IBC | [IBC Login Failed](#ibc-failed-to-log-in) |
| Snapshot quote incomplete | Warning | MIDAS | [Incomplete Snapshot](#incomplete-snapshot-quote-blocking-bracket-pricing) |
| Bar subscription not streaming | Warning | MIDAS | [Bars Not Streaming](#bar-subscription-requested-but-never-streaming) |
| Readiness gate timeout | Warning | MIDAS | [Readiness Timeout](#readiness-gate-timeout) |
| Orchestrator startup failed | Critical | MIDAS | [Orchestrator Failed](#orchestrator-failed-at-startup) |
| Session open deferred | Warning | MIDAS | [Session Deferred](#session-open-deferred) |

---

## MIDAS Service Down

### What triggered it
Healthchecks.io did not receive a ping within the configured grace period.

### How to confirm
```bash
sudo systemctl status midas
sudo journalctl -u midas -n 100
```

### What to do
1. Check if MIDAS is running:
   ```bash
   sudo systemctl status midas
   ```

2. If stopped, check why it stopped:
   ```bash
   sudo journalctl -u midas --since "1 hour ago"
   ```

3. If crashed, check for errors:
   ```bash
   sudo journalctl -u midas | grep -i error | tail -20
   ```

4. Restart if appropriate:
   ```bash
   sudo systemctl start midas
   ```

5. If in restart loop, see [Restart Loop](#restart-loop-detected).

### How to verify recovery
```bash
sudo systemctl status midas
# Check Healthchecks.io dashboard for resumed pings
```

---

## Litestream Not Running

### What triggered it
Litestream service stopped or crashed. Database replication is not active.

### How to confirm
```bash
sudo systemctl status litestream
pgrep -x litestream
```

### What to do
1. Check Litestream status:
   ```bash
   sudo systemctl status litestream
   sudo journalctl -u litestream -n 50
   ```

2. If MIDAS is still running, Litestream should be running. This is critical.

3. Restart Litestream:
   ```bash
   sudo systemctl start litestream
   ```

4. If Litestream won't start, check:
   - Database exists: `ls -la /opt/midas/data/midas.db`
   - WAL mode enabled: `sqlite3 /opt/midas/data/midas.db "PRAGMA journal_mode;"`
   - Config valid: `/opt/midas/deploy/litestream.yml`

### How to verify recovery
```bash
sudo systemctl status litestream
# Watch for replication messages:
sudo journalctl -u litestream -f
```

---

## Replica Lag Exceeded

### What triggered it
The freshness check detected replica is behind by more than the threshold.

### How to confirm
```bash
sudo /opt/midas/deploy/check-replica-freshness.sh
```

### What to do
1. Check Litestream is running:
   ```bash
   sudo systemctl status litestream
   ```

2. Check Litestream logs for errors:
   ```bash
   sudo journalctl -u litestream | grep -i error | tail -20
   ```

3. Check disk space:
   ```bash
   df -h /var/backups/midas/replica
   ```

4. If disk full, clean old generations:
   ```bash
   # Litestream manages retention, but check:
   ls -la /var/backups/midas/replica/generations/
   ```

5. Restart Litestream if needed:
   ```bash
   sudo systemctl restart litestream
   ```

### How to verify recovery
```bash
sudo /opt/midas/deploy/check-replica-freshness.sh
# Should show "Replica is fresh"
```

---

## Restart Loop Detected

### What triggered it
MIDAS has hit the restart limit (5 restarts in 5 minutes) and entered failed state.

### How to confirm
```bash
sudo systemctl status midas
# Look for "failed" state
sudo journalctl -u midas --since "10 minutes ago"
```

### What to do
1. Identify root cause from logs:
   ```bash
   sudo journalctl -u midas --since "1 hour ago" | grep -E "error|fail|crash" -i
   ```

2. Common causes:
   - Database corruption → [Database Error](#database-integrity-error)
   - Configuration error → Check `/opt/midas/config/.env`
   - Dependency missing → Check `node_modules`
   - Port conflict → Check if another process on same port

3. Fix the underlying issue before restarting.

4. Reset failed state and restart:
   ```bash
   sudo systemctl reset-failed midas
   sudo systemctl start midas
   ```

### How to verify recovery
```bash
sudo systemctl status midas
# Should be "active (running)"
# Watch logs for a few minutes:
sudo journalctl -u midas -f
```

---

## Disk Space Low

### What triggered it
Disk usage exceeded threshold on a monitored partition.

### How to confirm
```bash
df -h
```

### What to do
1. Identify what's using space:
   ```bash
   sudo du -sh /opt/midas/*
   sudo du -sh /var/log/*
   sudo du -sh /var/backups/midas/*
   ```

2. Clean old logs:
   ```bash
   sudo journalctl --vacuum-time=7d
   sudo logrotate -f /etc/logrotate.d/midas
   ```

3. Clean old snapshots (keep recent):
   ```bash
   ls -la /var/backups/midas/snapshots/
   # Remove old snapshots if needed
   ```

4. Clean old code backups:
   ```bash
   ls -la /var/backups/midas/code/
   # Remove old backups if needed
   ```

### How to verify recovery
```bash
df -h
# Should show acceptable usage
```

---

## Database Integrity Error

### What triggered it
SQLite integrity check failed or MIDAS detected corruption.

### How to confirm
```bash
sqlite3 /opt/midas/data/midas.db "PRAGMA integrity_check;"
```

### What to do
1. Stop MIDAS immediately:
   ```bash
   sudo systemctl stop midas litestream
   ```

2. Backup corrupted database (for analysis):
   ```bash
   sudo cp /opt/midas/data/midas.db /var/backups/midas/midas.db.corrupted
   ```

3. Restore from replica:
   ```bash
   sudo /opt/midas/deploy/restore.sh --from-replica --verify --force
   ```

4. If replica is also corrupted, restore from snapshot:
   ```bash
   ls -la /var/backups/midas/snapshots/
   sudo /opt/midas/deploy/restore.sh --from-snapshot /var/backups/midas/snapshots/midas_LATEST.db --verify
   ```

5. Start services:
   ```bash
   sudo systemctl start litestream midas
   ```

### How to verify recovery
```bash
sqlite3 /opt/midas/data/midas.db "PRAGMA integrity_check;"
# Should output: ok
sudo systemctl status midas
```

---

## Gateway Not Connected

### What triggered it
MIDAS cannot connect to IB Gateway, or Gateway is not authenticated.

### How to confirm
```bash
sudo systemctl status ibc-gateway
sudo journalctl -u ibc-gateway -n 50
```

### What to do
1. Check Gateway service:
   ```bash
   sudo systemctl status ibc-gateway
   ```

2. Check if this is during the daily restart window:
   - Gateway restarts ~04:45-05:15 UTC daily
   - This is expected; wait for restart to complete

3. Check if 2FA is required:
   - During credential window (Sunday 05:00-07:00 UTC)
   - May require manual login

4. Restart Gateway if needed:
   ```bash
   sudo systemctl restart ibc-gateway
   # Wait for authentication (can take 1-2 minutes)
   ```

5. MIDAS should automatically retry connection.

### How to verify recovery
```bash
# Check MIDAS logs for connection restored:
sudo journalctl -u midas | grep -i "connected" | tail -5
# Check Healthchecks.io broker subsystem
```

---

## Sleep, Freeze or Battery

### What triggered it
MIDAS checks every 5 seconds how much time really passed (`core/wake-monitor`), and once a minute whether the computer runs on battery (`core/power-monitor`).

| Alert | Means |
|---|---|
| `uptime.sleep` | The computer was asleep, so MIDAS was stopped. |
| `uptime.freeze` | The computer was awake but MIDAS did not run (blocked or suspended). |
| `uptime.battery` | On battery while the market is open or opens within an hour, or a position is open. Repeats hourly. |
| `uptime.battery.low` | 20% battery or less. |

Outside trading time with no open position, a gap is only written to the event log (`process_gap`). Alerts come at most once every 15 minutes, with a total.

### What to do
1. Plug the computer in, and turn off sleep on power adapter (System Settings > Battery > Options).
2. After a sleep, `/status` in Telegram shows the last gap and whether IBKR is connected.
3. After repeated freezes while awake, check CPU and disk load.

Stops and targets rest at IBKR and stay active during a gap. MIDAS's own exits (elapsed time, rules) do not run until it wakes.

Switch: `hookup.h4_uptime` in `config/system.yaml`.

### Old orders still shown as open
`node scripts/close-stale-orders.js` lists orders that never reached IBKR (dry run). Add `--apply` with MIDAS stopped to close them in the local database. It copies the database first and never contacts IBKR.

---

## Clock Drift Detected

### What triggered it
The system clock on the MIDAS server differs from the IBKR Gateway clock by more than the configured threshold.

**Warning threshold:** 500ms drift
**Alert threshold:** 2000ms drift (triggers `reduce_only` mode)

### How to confirm
```bash
# Check MIDAS health endpoint
curl -s http://localhost:3000/health | jq '.clockDrift'

# Check system time vs NTP
timedatectl status
ntpq -p
```

### What to do
1. Check if drift is transient or persistent:
   ```bash
   # Watch drift over time in MIDAS logs
   sudo journalctl -u midas | grep -i "clock drift" | tail -20
   ```

2. If persistent, sync system clock:
   ```bash
   sudo systemctl restart systemd-timesyncd
   # or if using ntpd:
   sudo ntpdate -b pool.ntp.org
   ```

3. If IBKR Gateway clock is wrong, restart Gateway:
   ```bash
   sudo systemctl restart ibc-gateway
   ```

4. MIDAS will automatically exit `reduce_only` when drift returns to normal.

### How to verify recovery
```bash
curl -s http://localhost:3000/health | jq '.clockDrift'
# Should show drift below thresholds
# Check trading mode returned to normal
curl -s http://localhost:3000/api/controls/status | jq '.tradingMode'
```

---

## Market Data Not Live

### What triggered it
IBKR is providing delayed or frozen market data instead of live data. This triggers immediate `reduce_only` mode.

### How to confirm
```bash
# Check market data type in health
curl -s http://localhost:3000/health | jq '.marketData'

# Check MIDAS logs
sudo journalctl -u midas | grep -i "market data type" | tail -10
```

### What to do
1. Check IBKR market data subscription:
   - Log into IBKR Account Management
   - Verify market data subscriptions are active
   - Check for any subscription expiration notices

2. Check Gateway authentication:
   ```bash
   sudo journalctl -u ibc-gateway | grep -i "auth\|login" | tail -10
   ```

3. Restart Gateway to refresh data subscriptions:
   ```bash
   sudo systemctl restart ibc-gateway
   # Wait for re-authentication
   sleep 60
   sudo systemctl restart midas
   ```

4. If problem persists, contact IBKR support about market data subscriptions.

### How to verify recovery
```bash
curl -s http://localhost:3000/health | jq '.marketData.type'
# Should show "LIVE"
# Trading mode should return to normal
```

---

## Account Data Stale

### What triggered it
Account equity and position data has not been updated within the staleness threshold (configured in `config/instruments.yaml`). This blocks position sizing and triggers `reduce_only` mode.

### How to confirm
```bash
# Check account data age in health
curl -s http://localhost:3000/health | jq '.account'

# Check last update time
sqlite3 /opt/midas/data/midas.db "SELECT * FROM account_snapshots ORDER BY taken_at DESC LIMIT 1;"
```

### What to do
1. Check IBKR Gateway connection:
   ```bash
   sudo journalctl -u midas | grep -i "account" | tail -20
   ```

2. Check if account requests are being made:
   ```bash
   sudo journalctl -u midas | grep -i "reqAccountSummary\|reqPositions" | tail -10
   ```

3. Restart MIDAS to force account refresh:
   ```bash
   sudo systemctl restart midas
   ```

4. If account data still not updating, check Gateway connection (see [Gateway Down](#gateway-not-connected)).

### How to verify recovery
```bash
curl -s http://localhost:3000/health | jq '.account.ageMs'
# Should be less than staleness threshold
# Trading mode should return to normal
```

---

## Contract Resolution Failed

### What triggered it
MIDAS could not resolve a symbol from `config/instruments.yaml` to a valid IBKR contract. The symbol is refused for trading.

**Causes:**
- Symbol returns ambiguous results (multiple contracts)
- Symbol not found in IBKR
- Network/connection error during resolution

### How to confirm
```bash
# Check contract resolution log
curl -s http://localhost:3000/health | jq '.instruments'

# Check database for resolution errors
sqlite3 /opt/midas/data/midas.db "SELECT * FROM instruments WHERE con_id IS NULL;"
```

### What to do
1. Check the specific error in logs:
   ```bash
   sudo journalctl -u midas | grep -i "contract\|ambiguous\|resolution" | tail -20
   ```

2. For ambiguous symbols, update `config/instruments.yaml` with more specific parameters:
   ```yaml
   SPY:
     exchange: ARCA    # Be specific about exchange
     currency: USD
     secType: STK
   ```

3. Trigger contract re-resolution:
   ```bash
   sudo systemctl restart midas
   ```

4. If symbol is valid but not resolving, check IBKR Gateway connection.

### How to verify recovery
```bash
# Check all instruments resolved
sqlite3 /opt/midas/data/midas.db "SELECT symbol, con_id FROM instruments;"
# All should have valid con_id values
```

---

## API Connections Refused Gateway Healthy

**THIS IS THE MOST COMMON AND MOST FRUSTRATING GATEWAY PROBLEM.**

### What it looks like

Everything appears healthy:
- IBC logs show successful login
- Gateway window shows the account is connected
- `netstat` shows port 4001/4002 is LISTENING
- `systemctl status ibc-gateway` shows active (running)

But every API connection attempt fails with "Connection refused" or times out.

### What to check FIRST

**Check `AcceptNonBrokerageAccountWarning` in your IBC config BEFORE anything else.**

```bash
grep -i "AcceptNonBrokerageAccountWarning" ~/ibc/config.ini
```

This setting MUST be `yes`. If it is `no` or missing, an invisible modal dialog is blocking all API access. The Gateway is waiting for a human to click a button, but there is no human, and the button is not visible via VNC because it's a tiny dialog that may be off-screen or behind other windows.

### Why this happens

IB Gateway displays a "Non-Brokerage Account Warning" dialog on login for certain account types. This dialog:
- Blocks ALL API connections until dismissed
- Is invisible to most diagnostic tools
- Does not appear in logs as an error
- Port still shows as LISTENING (the socket is open, but nothing is reading from it)

### How to fix

1. **Immediate fix**: Connect via VNC and look for any dialog boxes. Click OK/Accept on any you find.

2. **Permanent fix**: Edit IBC config:
   ```bash
   nano ~/ibc/config.ini
   # Find or add:
   AcceptNonBrokerageAccountWarning=yes
   ```

3. Restart Gateway:
   ```bash
   sudo systemctl restart ibc-gateway
   ```

### What to do if it recurs

If this happens again after setting `AcceptNonBrokerageAccountWarning=yes`:
1. Check IBC is reading the correct config file:
   ```bash
   sudo journalctl -u ibc-gateway | grep "ini file is"
   # This line proves which config file was actually loaded
   ```

2. There may be OTHER dialogs with similar settings. Check all Accept* settings in IBC config:
   ```bash
   grep -i "Accept" ~/ibc/config.ini
   ```

3. Common culprits: `AcceptIncomingConnectionAction`, `AcceptNonBrokerageAccountWarning`, various disclaimer dialogs.

### How to verify recovery
```bash
# Test TCP connection
nc -zv localhost 4002

# Test API connection
node scripts/verify-gateway.js --port 4002

# Check MIDAS logs for successful connection
sudo journalctl -u midas | grep -i "connected\|ready" | tail -5
```

---

## Gateway Did Not Return After Daily Restart

### What it means

The Gateway performs a daily restart at approximately 23:45-23:50 ET (03:45-03:50 UTC, 04:45-04:50 UTC during DST). Normally it comes back within 2-5 minutes. If it hasn't returned after 15 minutes, something is wrong.

### What to check FIRST

```bash
# Check Gateway service status
sudo systemctl status ibc-gateway

# Check last Gateway logs
sudo journalctl -u ibc-gateway --since "30 minutes ago" | tail -50
```

### Common causes

1. **IBC crashed during restart** - Check for Java exceptions in logs
2. **Network issue during re-authentication** - IBKR servers may be slow
3. **Credential problem** - Password changed, account locked
4. **Dialog blocking** - See [Dialog Blocking API](#api-connections-refused-gateway-healthy)

### How to fix

1. If Gateway is stopped, restart it:
   ```bash
   sudo systemctl restart ibc-gateway
   ```

2. If Gateway starts but doesn't authenticate, check credentials:
   ```bash
   sudo journalctl -u ibc-gateway | grep -i "login\|auth\|error" | tail -20
   ```

3. If stuck in a loop, kill and restart:
   ```bash
   sudo systemctl stop ibc-gateway
   pkill -f "java.*ibgateway"
   sleep 5
   sudo systemctl start ibc-gateway
   ```

### What to do if it recurs

1. Check if IBKR had an outage: https://www.interactivebrokers.com/en/index.php?f=2225
2. Review IBC logs for patterns:
   ```bash
   grep -i "error\|exception\|fail" ~/ibc/logs/*.txt | tail -50
   ```

### How to verify recovery
```bash
# Gateway should show authenticated
sudo journalctl -u ibc-gateway | grep -i "authenticated\|logged in" | tail -3

# MIDAS should reconnect automatically
sudo journalctl -u midas | grep -i "connected\|ready" | tail -5
```

---

## Sunday 2FA Not Completed

### What it means

IBKR requires a full 2FA re-authentication weekly, typically enforced during the Sunday maintenance window (approximately 12:00-17:00 ET). If this 2FA is not completed, the Gateway cannot authenticate for the new week.

**This is TIME-CRITICAL: Must be resolved before Sunday 18:00 ET (futures open) or Monday 04:00 ET (pre-market).**

### What to check FIRST

```bash
# Check Gateway logs for 2FA prompt
sudo journalctl -u ibc-gateway | grep -i "second factor\|2fa\|challenge" | tail -10

# Check if Gateway is waiting for 2FA
sudo journalctl -u ibc-gateway | grep -i "waiting\|manual" | tail -5
```

### How to fix

1. **You must manually complete 2FA.** IBC cannot automate this.

2. Connect via VNC to the Gateway machine:
   ```bash
   # Your VNC connection method here
   ```

3. Open IB Gateway (if not already open) and complete the login with your 2FA device.

4. Once authenticated, verify Gateway shows the account.

5. Restart MIDAS to reconnect:
   ```bash
   sudo systemctl restart midas
   ```

### What to do if it recurs

This will recur EVERY Sunday. Plan for it:
1. Set a calendar reminder for Sunday afternoon
2. Consider IBKR's "SLS" (Secure Login System) options for less frequent 2FA
3. Document your VNC access procedure so it's quick

### How to verify recovery
```bash
# Gateway should show authenticated
sudo journalctl -u ibc-gateway | grep -i "authenticated" | tail -3

# Check MIDAS connected
curl -s http://localhost:3000/health | jq '.gateway'
```

---

## Gateway Crashed Outside Restart Window

### What it means

The Gateway process died unexpectedly, not during a scheduled restart window. This is abnormal and requires investigation.

**Important**: IBC's auto-restart does NOT recover from a crash. It only handles the daily scheduled restart. A crash requires manual intervention.

### What to check FIRST

```bash
# Check if Gateway process exists
pgrep -f "java.*ibgateway"

# Check systemd status
sudo systemctl status ibc-gateway

# Find crash logs
sudo journalctl -u ibc-gateway | grep -i "error\|exception\|killed\|crash" | tail -30
```

### Common causes

1. **Out of memory** - Java heap exhausted
2. **IBKR server disconnection** - Network issue
3. **Java crash** - Bug in Gateway or IBC
4. **System restart** - Server rebooted

### How to fix

1. Restart Gateway:
   ```bash
   sudo systemctl restart ibc-gateway
   ```

2. If it keeps crashing, check for Java heap issues:
   ```bash
   # Increase heap in IBC startup script if needed
   grep -i "Xmx" ~/ibc/scripts/ibcstart.sh
   ```

3. Check system resources:
   ```bash
   free -h
   df -h
   ```

### What to do if it recurs

1. Set up crash monitoring:
   ```bash
   # Add to crontab - check every 5 minutes
   */5 * * * * pgrep -f "java.*ibgateway" || sudo systemctl restart ibc-gateway
   ```

2. Review crash frequency:
   ```bash
   sudo journalctl -u ibc-gateway | grep -i "started\|stopped" | tail -20
   ```

3. If crashing frequently, contact IBKR support with Gateway logs.

### How to verify recovery
```bash
sudo systemctl status ibc-gateway
# Should be "active (running)"

# Wait for authentication (1-2 minutes), then check MIDAS
curl -s http://localhost:3000/health | jq '.gateway.status'
```

---

## IBC Failed to Log In

### What it means

IBC (IB Controller) started the Gateway but could not authenticate with IBKR credentials.

### What to check FIRST

**Check which config file IBC actually loaded:**
```bash
sudo journalctl -u ibc-gateway | grep "ini file is"
```

This is the ONLY way to know which config was used. If this doesn't match what you expect, that's your problem.

### Common causes

1. **Wrong config file loaded** - IBC has a complex config file search path
2. **Credentials incorrect** - Password changed, typo in config
3. **Account locked** - Too many failed attempts
4. **2FA required** - See [Sunday 2FA](#sunday-2fa-not-completed)

### How to fix

1. Verify credentials in the actual config file being loaded:
   ```bash
   # Get the path from the log line above, then:
   cat /path/to/config.ini | grep -i "IbLoginId\|IbPassword"
   # (Password is obscured, but check IbLoginId matches)
   ```

2. Check IBC logs for specific error:
   ```bash
   ls -la ~/ibc/logs/
   cat ~/ibc/logs/ibc-*.txt | tail -100
   ```

3. Test credentials manually by logging into IBKR web portal.

4. If account locked, wait 15 minutes or contact IBKR.

### What to do if it recurs

1. Ensure only ONE config file exists, or that the correct one is explicitly specified
2. Set up credential change monitoring
3. Document the exact config file path in your deployment docs

### How to verify recovery
```bash
sudo journalctl -u ibc-gateway | grep -i "authenticated\|logged in" | tail -3
```

---

## Incomplete Snapshot Quote Blocking Bracket Pricing

### What it means

MIDAS requested a market snapshot to price bracket orders (stop-loss, take-profit), but the snapshot is missing critical fields (bid, ask, or last price). Without complete pricing data, MIDAS cannot calculate safe order prices.

### What to check FIRST

```bash
# Check which tick types are missing
sudo journalctl -u midas | grep -i "snapshot\|tick\|missing" | tail -20

# Check market data subscription status
curl -s http://localhost:3000/health | jq '.marketData'
```

### Common causes

1. **Thin market** - The instrument has no active quotes (after hours, illiquid)
2. **Subscription issue** - Market data subscription not active for this instrument
3. **Delayed data** - Receiving delayed instead of live quotes
4. **Request timeout** - Snapshot request timed out before all ticks arrived

### How to fix

1. **If thin market (after hours)**: This is expected. MIDAS should defer orders until market opens.

2. **If subscription issue**:
   - Check IBKR Account Management for market data subscriptions
   - Verify the instrument has live data subscription

3. **If delayed data**: See [Market Data Not Live](#market-data-not-live)

4. Force snapshot refresh:
   ```bash
   sudo systemctl restart midas
   ```

### What to do if it recurs

1. Check if it's always the same instrument - may need specific subscription
2. Check if it's always at the same time - thin market window
3. Increase snapshot timeout in config if network is slow

### How to verify recovery
```bash
# Check bracket pricing is working
sudo journalctl -u midas | grep -i "bracket\|snapshot" | tail -10
# Should show successful price calculations
```

---

## Bar Subscription Requested But Never Streaming

### What it means

MIDAS requested 5-second bar data for an instrument, but no bars are arriving. The strategy cannot evaluate without bar data.

### What to check FIRST

```bash
# Check subscription status
sudo journalctl -u midas | grep -i "realTimeBars\|subscription" | tail -20

# Check for errors
sudo journalctl -u midas | grep -i "error.*bar\|bar.*error" | tail -10
```

### Common causes

1. **Market closed** - Bars don't stream outside market hours
2. **Subscription rejected** - IBKR rejected the bar subscription
3. **Rate limit** - Too many simultaneous bar subscriptions
4. **Connection issue** - Gateway connected but data feed broken

### How to fix

1. **If market closed**: Expected. Wait for market open.

2. **If rejected**: Check the rejection reason in logs:
   ```bash
   sudo journalctl -u midas | grep -i "reject\|error" | tail -20
   ```

3. **If rate limited**: IBKR limits concurrent bar subscriptions. Reduce active instruments.

4. Cancel and resubscribe:
   ```bash
   sudo systemctl restart midas
   ```

### What to do if it recurs

1. Monitor number of concurrent subscriptions
2. Check if IBKR has changed rate limits
3. Test with single instrument:
   ```bash
   node scripts/test-market-data.js SPY
   ```

### How to verify recovery
```bash
# Check bars are flowing
sudo journalctl -u midas | grep -i "bar received\|realtimebar" | tail -5
# Should see bars arriving every 5 seconds during market hours
```

---

## Readiness Gate Timeout

### What it means

MIDAS connected to the Gateway at the TCP level, but the "ready" event never arrived within the timeout period (30 seconds). The connection is in a half-ready state.

### What to check FIRST

```bash
# Check which event is missing
sudo journalctl -u midas | grep -i "readiness\|waiting\|timeout" | tail -20

# Check connection state
curl -s http://localhost:3000/health | jq '.gateway'
```

### Common causes

1. **Dialog blocking** - See [Dialog Blocking API](#api-connections-refused-gateway-healthy) - **CHECK THIS FIRST**
2. **Account data never arrived** - reqManagedAccts response missing
3. **Network latency** - Connection slow, timeout too short
4. **Gateway overloaded** - Too many simultaneous connections

### How to fix

1. **First, check for dialog blocking**:
   ```bash
   grep -i "AcceptNonBrokerageAccountWarning" ~/ibc/config.ini
   ```

2. If no dialog, restart MIDAS to retry:
   ```bash
   sudo systemctl restart midas
   ```

3. If persists, restart Gateway:
   ```bash
   sudo systemctl restart ibc-gateway
   sleep 60
   sudo systemctl restart midas
   ```

### What to do if it recurs

1. Increase readiness timeout if network is slow
2. Check Gateway isn't being hit by multiple MIDAS instances
3. Review Gateway logs for slow responses:
   ```bash
   sudo journalctl -u ibc-gateway | grep -i "slow\|timeout" | tail -20
   ```

### How to verify recovery
```bash
# Check MIDAS shows ready
curl -s http://localhost:3000/health | jq '.gateway.status'
# Should show "connected" or "ready"
```

---

## Orchestrator Failed at Startup

### What it means

The MIDAS orchestrator (the component that initializes connections, scheduler, and trading pipeline) failed during startup. **Express is still running** - the Health Dashboard remains accessible for diagnostics.

This is a CONTAINED failure. The web server is operational; only the trading system is down.

### What to check FIRST

```bash
# Check MIDAS logs for orchestrator error
sudo journalctl -u midas | grep -i "orchestrator\|startup" | tail -30

# Check Health Dashboard (should be accessible)
curl -s http://localhost:3000/health | jq '.'
```

### Common causes

1. **Gateway not available** - Connection failed or timed out
2. **Database error** - Migrations needed or corruption
3. **Configuration error** - Invalid settings in config files
4. **Missing dependency** - Required module not found

### How to fix

1. Check the specific error in logs:
   ```bash
   sudo journalctl -u midas | grep -i "error\|fail" | tail -30
   ```

2. Fix the underlying issue based on error message.

3. Restart MIDAS:
   ```bash
   sudo systemctl restart midas
   ```

4. If database related:
   ```bash
   node scripts/run-migrations.js --status
   node scripts/run-migrations.js --up
   ```

### What to do if it recurs

1. The orchestrator sets `reduce_only` mode on failure - trading is blocked until fixed
2. Check Health Dashboard for specific cause:
   ```bash
   curl -s http://localhost:3000/health | jq '.tradingMode'
   ```
3. Review what changed since last successful startup

### How to verify recovery
```bash
# Check orchestrator completed
sudo journalctl -u midas | grep "MIDAS V2 operational"

# Check health status
curl -s http://localhost:3000/health | jq '.gateway.startup_phase'
# Should show "complete"
```

---

## Session Open Deferred

### What it means

The scheduler attempted to emit `session_open` (start of trading day), but the Gateway connection was not ready. The session open was deferred until connection is established.

**This is a safety feature, not a failure.** MIDAS will not start trading without a confirmed connection.

### What to check FIRST

```bash
# Check connection status
curl -s http://localhost:3000/health | jq '.gateway.status'

# Check what's blocking readiness
sudo journalctl -u midas | grep -i "deferred\|waiting\|connection" | tail -20
```

### Common causes

1. **Gateway restart timing** - Session tried to open during daily restart window
2. **Connection not yet established** - MIDAS started just before session open
3. **Gateway down** - See [Gateway Not Connected](#gateway-not-connected)

### How to fix

1. **If during restart window**: Wait for Gateway to return. Session will open automatically.

2. **If connection issue**: Fix the connection issue first:
   ```bash
   sudo systemctl status ibc-gateway
   ```

3. **If MIDAS was just started**: Wait for connection to establish (30-60 seconds).

4. Session open will be emitted automatically once connection is ready. No manual action needed.

### What to do if it recurs

1. If consistently happening at market open, check:
   - Is MIDAS starting too close to market open?
   - Is Gateway restart window overlapping with pre-market?

2. Consider starting MIDAS earlier to establish connection before session_open

### How to verify recovery
```bash
# Check if session eventually opened
sudo journalctl -u midas | grep -i "session_open" | tail -5

# Check current phase
curl -s http://localhost:3000/health | jq '.scheduler.phase'
```

---

## General Procedures

### Emergency Stop
```bash
sudo systemctl stop midas
# Positions remain at broker; stops new orders
```

### Full System Restart
```bash
sudo systemctl restart litestream ibc-gateway
sleep 30  # Wait for Gateway auth
sudo systemctl restart midas
```

### Check All Systems
```bash
sudo systemctl status litestream ibc-gateway midas
df -h /opt/midas /var/backups
sqlite3 /opt/midas/data/midas.db "PRAGMA integrity_check;"
/opt/midas/deploy/check-replica-freshness.sh
```

---

## Scripts Reference

Permanent diagnostic and operational scripts in `scripts/`.

### Database & Configuration

| Script | Purpose | Usage |
|--------|---------|-------|
| `run-migrations.js` | Run database migrations | `node scripts/run-migrations.js [--status\|--up\|--down]` |
| `seed-accounts.js` | Sync accounts to the database; the numbers come from `IBKR_PAPER_ACCOUNT_ID` and `IBKR_LIVE_ACCOUNT_ID` in `.env` | `node scripts/seed-accounts.js` |
| `set-ui-password.js` | Create a dashboard login or change its password (kept in `config/ui-users.json`, not in git) | `node scripts/set-ui-password.js <username>` |

### Gateway & Connection Diagnostics

| Script | Purpose | Usage |
|--------|---------|-------|
| `verify-gateway.js` | Verify IB Gateway is accessible | `node scripts/verify-gateway.js [--port 4002]` |
| `test-paper-connection.js` | Test paper trading connection | `IBKR_PORT=4002 node scripts/test-paper-connection.js` |
| `test-ibkr-state.js` | Verify IBKR state changes reflect in UI | `node scripts/test-ibkr-state.js` |
| `probe-client-lifecycle.js` | Debug event dispatcher listener lifecycle | `node scripts/probe-client-lifecycle.js` |

### Market Data & Trading

| Script | Purpose | Usage |
|--------|---------|-------|
| `test-market-data.js` | Test market data subscription | `node scripts/test-market-data.js [SYMBOL]` |
| `replay.js` | Replay historical bars through pipeline | `node scripts/replay.js --date 2024-01-15` |

### Integration Testing

| Script | Purpose | Usage |
|--------|---------|-------|
| `run-phase4-integration.js` | Run Control Strategy through real pipeline | `MIDAS_NO_TRADE=true node scripts/run-phase4-integration.js` |
| `run-harness-integration.js` | Run harness integration tests | `node scripts/run-harness-integration.js` |
| `run-scenario.js` | Run the eleven test scenarios | `node scripts/run-scenario.js` |

### Common Diagnostic Workflows

**Gateway won't connect:**
```bash
node scripts/verify-gateway.js --port 4002
# If fails, check Gateway is running
sudo systemctl status ibc-gateway
```

**Market data issues:**
```bash
node scripts/test-market-data.js SPY
# Shows subscription status and bar flow
```

**After account configuration changes:**
```bash
node scripts/seed-accounts.js
node scripts/run-migrations.js --status
```

---

## Escalation

If unable to resolve:
1. Record all actions taken and log outputs
2. Create snapshot before further changes: `/opt/midas/deploy/create-snapshot.sh`
3. Contact: [operator contact info]

---

*Last updated: Phase 5.6 (Gateway and Connection runbook entries added)*
