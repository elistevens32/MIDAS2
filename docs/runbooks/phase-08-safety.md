# Phase 8 Safety Runbooks

Operator guidance for Phase 8 Safety Infrastructure alerts.

**Critical principle:** Exits are NEVER blocked. Even in the most restricted
mode, closing positions is always allowed.

---

## Table of Contents

1. [Trading Mode Alerts](#trading-mode-alerts)
2. [Wind-Down Alerts](#wind-down-alerts)
3. [Kill Switch](#kill-switch)
4. [Orphan Orders](#orphan-orders)
5. [Pacer Queue](#pacer-queue)
6. [Watchdog Alerts](#watchdog-alerts)
7. [Shutdown Procedures](#shutdown-procedures)

---

## Trading Mode Alerts

### #mode-change

**Trigger:** Trading mode changed (normal → reduce_only → wind_down → flatten)

**What this means:**
- A detector raised a cause that restricts trading
- New entry orders may be blocked depending on the mode
- Exit orders are ALWAYS allowed

**Severity levels:**
- `reduce_only`: No new positions, can still exit existing
- `wind_down`: Actively closing positions with grace period
- `flatten`: Immediate position exit in progress

**Steps:**
1. Check the cause listed in the alert
2. Investigate why the cause was raised
3. If cause is false positive, clear it with:
   ```
   /clear-cause <cause-id> --reason "Investigated and resolved: <explanation>"
   ```
4. Never clear a cause without understanding why it was raised

**When to escalate:**
- Multiple causes active simultaneously
- Cause keeps recurring after clearing
- Unable to determine root cause

---

### #mode-cause-raised

**Trigger:** A new trading mode cause was raised

**What this means:**
- Some detector or safety check identified a condition
- The system automatically restricted trading appropriately

**Steps:**
1. Identify the specific cause from the alert
2. Check the source of the cause (which detector raised it)
3. Investigate the underlying condition
4. Once resolved, clear the cause with documented reason

**Common causes:**
| Cause ID | Meaning | Typical Resolution |
|----------|---------|-------------------|
| `stale_market_data` | Quote data stopped updating | Check TWS connection, restart data feed |
| `connection_lost` | Broker connection down | Check TWS/Gateway status |
| `naked_position` | Position without protective orders | Place missing stop/target orders |
| `reconciliation_break` | Position mismatch detected | Manual reconciliation needed |

---

## Wind-Down Alerts

### #wind-down-started

**Trigger:** Wind-down mode activated

**What this means:**
- System is closing all positions with a grace period
- Grace period default: 30 minutes
- After grace period, remaining positions force-flattened

**Steps:**
1. Monitor position closures in the dashboard
2. Check for any fills that might need attention
3. If you need to cancel wind-down before grace period:
   ```
   /cancel-wind-down --reason "Market conditions improved"
   ```
4. Note: Cannot cancel after force-flatten begins

**When to escalate:**
- Positions not closing as expected
- Fill prices significantly different from expected
- Wind-down triggered by unknown cause

---

### #wind-down-complete

**Trigger:** Wind-down finished successfully

**What this means:**
- All positions have been closed
- System is now flat

**Steps:**
1. Verify flat status in IBKR Client Portal
2. Review P&L for the session
3. Investigate root cause of wind-down
4. Document in incident log

---

## Kill Switch

### #kill-switch

**Trigger:** Kill switch activated

**What this means:**
- Emergency flatten sequence initiated
- All bracket children being cancelled
- Then all positions will be flattened
- System will poll until confirmed flat

**CRITICAL:** Do NOT interfere with the kill switch sequence. Let it complete.

**Steps:**
1. Monitor TWS/IBKR Client Portal for order activity
2. Do NOT place manual orders during kill switch
3. Wait for completion confirmation
4. After completion, investigate root cause

---

### #kill-switch-timeout

**Trigger:** Kill switch step timed out

**What this means:**
- A step in the sequence took longer than expected
- System proceeded to next step anyway
- Final state may need verification

**Steps:**
1. Check IBKR Client Portal immediately
2. Verify orders were processed
3. Check for any stuck or partial orders
4. Manual intervention may be needed

---

### #kill-switch-failed

**Trigger:** Kill switch could not flatten all positions

**What this means:**
- **CRITICAL ALERT:** Positions remain open
- System could not complete flatten
- Manual action required immediately

**Steps:**
1. **IMMEDIATELY** check IBKR Client Portal
2. Identify remaining positions
3. Manually close all remaining positions
4. Investigate why flatten failed
5. Document incident thoroughly

**When to escalate:**
- Cannot access IBKR platform
- Positions cannot be closed manually
- Significant P&L impact

---

### #kill-switch-recovery

**Trigger:** Kill switch completed, recovery guidance

**What this means:**
- Kill switch finished successfully
- All positions confirmed flat
- System needs reset before trading

**Steps:**
1. Review kill switch events in journal
2. Investigate root cause of kill switch trigger
3. Determine if safe to resume trading
4. Reset system when ready:
   ```
   /reset-after-kill-switch --reason "Investigation complete, safe to resume"
   ```

---

## Orphan Orders

### #orphan-order

**Trigger:** Orphaned journal entry detected at startup

**What this means:**
- Process terminated while an order was in-flight
- Order may or may not have reached the broker
- State is AMBIGUOUS

**Steps:**
1. Check IBKR Client Portal for the order
2. Find the order by client order ID
3. Determine actual status (filled, cancelled, rejected, or not found)
4. Resolve the orphan:
   ```
   /resolve-orphan <order-id> filled
   /resolve-orphan <order-id> cancelled
   /resolve-orphan <order-id> rejected
   ```

**NEVER guess the outcome.** Always verify in the broker platform.

---

## Pacer Queue

### #queue-depth-exceeded

**Trigger:** Order queue exceeded maximum depth

**What this means:**
- Orders backing up faster than they can be submitted
- Possible broker connection issue
- Possible strategy generating too many orders

**Steps:**
1. Check broker connection status
2. Review recent strategy activity for unusual order volume
3. Check if rate limit is appropriate
4. If needed, adjust rate limit:
   ```
   /set-pacer-rate <orders-per-second>
   ```

**When to escalate:**
- Queue continues growing despite investigation
- Broker rejecting orders
- Strategy malfunction suspected

---

## Watchdog Alerts

### #naked-position

**Trigger:** Position exists without protective orders

**What this means:**
- A position has no stop loss or profit target
- Unmanaged risk if system crashes
- Could be bracket orders in transit

**Steps:**
1. Check IBKR Client Portal for bracket order status
2. If brackets missing, place them manually:
   - Stop loss at appropriate level
   - Profit target at appropriate level
3. If intentional (rare), acknowledge:
   ```
   /ack-naked <symbol> --reason "Intentional: <explanation>"
   ```

**Grace period:** 10 seconds (allows time for bracket placement)

---

### #stale-data

**Trigger:** Market data not updating

**What this means:**
- Quote data older than threshold
- Trading decisions may use outdated prices
- New entries blocked automatically

**Steps:**
1. Check if market is open (holidays, weekends)
2. Check IBKR TWS connection status
3. Check network connectivity
4. Restart data subscription if needed:
   ```
   /restart-market-data
   ```

**Auto-clear:** When fresh data received

---

### #inflight-timeout

**Trigger:** Order submitted but never confirmed

**What this means:**
- Order in ambiguous state
- May or may not be active at broker
- Requires manual verification

**Steps:**
1. Check IBKR Client Portal for the order
2. Determine actual status
3. Resolve via orphan resolution process

---

### #connection-lost

**Trigger:** Broker connection dropped

**What this means:**
- Cannot submit or cancel orders
- System in wind-down mode automatically
- Will auto-reconnect when possible

**Steps:**
1. Check IBKR TWS/Gateway is running
2. Check network connectivity
3. Check IB server status
4. System will auto-recover when connected

**Auto-clear:** When connection restored

---

## Shutdown Procedures

### Graceful Shutdown

When SIGTERM/SIGINT received:

1. System stops accepting new orders
2. Pending pacer queue items cancelled
3. Waits for in-flight orders to confirm (30s timeout)
4. Closes database connections
5. Exits cleanly

**If shutdown hangs:**
- Second SIGTERM forces immediate exit
- May leave orphaned journal entries
- Run crash recovery on next startup

### Planned Maintenance Shutdown

```bash
# Request graceful shutdown
/shutdown --reason "Planned maintenance"

# Or from command line
kill -TERM <pid>
```

### Emergency Shutdown

```bash
# Kill switch first (flatten positions)
/kill-switch --reason "Emergency"

# Then shutdown after confirmed flat
/shutdown --reason "Post-emergency"
```

---

## Quick Reference

| Alert | Severity | Auto-resolves? | Manual Action Required? |
|-------|----------|----------------|------------------------|
| Mode change | info | Sometimes | Maybe |
| Wind-down started | warning | Yes | Monitor |
| Kill switch activated | critical | Yes | Monitor |
| Kill switch failed | critical | No | **Yes - immediate** |
| Orphan detected | warning | No | **Yes** |
| Queue depth | warning | Often | Investigate |
| Naked position | warning | Sometimes | Maybe |
| Stale data | warning | Yes | Maybe |
| Connection lost | error | Yes | Maybe |

---

## Escalation Contacts

Configure in `/config/alerts.yaml`:

```yaml
escalation:
  primary: "+1-xxx-xxx-xxxx"
  backup: "+1-xxx-xxx-xxxx"

  # Escalate after N minutes without resolution
  escalate_after_minutes: 15
```
