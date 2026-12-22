# IB Gateway Setup Guide

Step-by-step instructions for setting up IB Gateway for MIDAS.

---

## Prerequisites

- IBKR account with paper trading enabled
- Linux server (Ubuntu/Debian recommended) or macOS for development
- Java 8+ installed
- Node.js 18+ installed
- MIDAS repository cloned

---

## Step 1: Download IB Gateway

1. Go to: https://www.interactivebrokers.com/en/trading/ibgateway-stable.php
2. Download the **stable** version (not latest) for your platform
3. Install:
   - **Linux**: `chmod +x ibgateway-stable-standalone-linux-x64.sh && sudo ./ibgateway-stable-standalone-linux-x64.sh`
   - **macOS**: Open the .dmg and drag to Applications

**Verify**: Gateway is installed at `/opt/Jts` (Linux) or `/Applications/IB Gateway` (macOS)

---

## Step 2: Download IBC

IBC automates Gateway login for unattended operation.

1. Go to: https://github.com/IbcAlpha/IBC/releases
2. Download the latest release zip
3. Extract to `/opt/ibc` (Linux) or `~/ibc` (macOS)
4. Make scripts executable: `chmod +x /opt/ibc/scripts/*.sh`

**Verify**: `/opt/ibc/scripts/ibcstart.sh` exists and is executable

---

## Step 3: Create Paper Trading Account

If you don't have a paper account:

1. Log in to Client Portal: https://www.interactivebrokers.com/portal
2. Go to: **User Settings** → **Paper Trading Account**
3. Click **Create Paper Trading Account**
4. Note the paper username (usually your live username + suffix)
5. Set a paper trading password

**Important**: Paper account IDs start with `D` (e.g., `DUR448597`).

---

## Step 4: Configure IBC

1. Copy the template:
   ```bash
   sudo cp /opt/midas/deploy/ibc/config-paper.ini.template /opt/ibc/config-paper.ini
   ```

2. Edit with your credentials:
   ```bash
   sudo nano /opt/ibc/config-paper.ini
   ```

   Replace:
   - `YOUR_PAPER_USERNAME` → Your paper trading username
   - `YOUR_PAPER_PASSWORD` → Your paper trading password

3. Secure the file:
   ```bash
   sudo chmod 600 /opt/ibc/config-paper.ini
   sudo chown midas:midas /opt/ibc/config-paper.ini
   ```

**Verify**: `cat /opt/ibc/config-paper.ini | grep IbLoginId` shows your username (not the placeholder)

---

## Step 5: Configure Gateway Settings (First Run)

The first time, run Gateway manually to configure settings:

1. Start Gateway GUI:
   ```bash
   /opt/Jts/ibgateway/1025/jars/ibgateway-1025.jar
   ```
   (Replace `1025` with your installed version number)

2. Log in with your paper credentials

3. Go to: **Configure** → **API** → **Settings**

4. Configure these settings:

   | Setting | Value | Why |
   |---------|-------|-----|
   | Enable ActiveX and Socket Clients | ✓ Checked | Required for API access |
   | Socket port | 4002 | Paper trading port |
   | Read-Only API | ☐ Unchecked | MIDAS needs to submit orders |
   | Download open orders on connection | ✓ Checked | Crash recovery |
   | Send instrument-specific attributes for dual-mode API client | ✓ Checked | Full contract details |
   | Allow connections from localhost only | ✓ Checked | Security |
   | Master API client ID | Leave blank | No restrictions |
   | Trusted IPs | Leave blank | Localhost only |

5. Go to: **Configure** → **Settings**

   | Setting | Value | Why |
   |---------|-------|-----|
   | Auto-restart | ✓ Yes | Recover from crashes |
   | Maintain and resubmit orders when connection is restored | ☐ **Unchecked** | **CRITICAL**: MIDAS owns recovery |

6. Click **Apply** and **OK**

7. Exit Gateway (File → Exit)

**Verify**: Settings are saved. Next login should remember them.

---

## Step 6: Test Manual Connection

Before setting up systemd, verify manual connection works:

1. Start Gateway manually:
   ```bash
   /opt/ibc/scripts/ibcstart.sh --gateway --mode=paper --ini=/opt/ibc/config-paper.ini
   ```

2. Wait for login (watch for "IB Gateway is ready" in output)

3. In another terminal, run the verification script:
   ```bash
   cd /opt/midas
   node scripts/verify-gateway.js
   ```

4. Expected output:
   ```
   ✓ Connected to Gateway
   ✓ Server version: XXX
   ✓ Next valid order ID: XXXX
   ✓ Managed accounts: DUTXXXXXX
     Account type: PAPER (starts with D)

   VERIFICATION PASSED
   ```

5. Stop Gateway: Ctrl+C in the Gateway terminal

**If verification fails:**
- Check Gateway is fully logged in (no login dialogs)
- Check port 4002 is correct: `netstat -tlnp | grep 4002`
- Check API is enabled (Step 5)

---

## Step 7: Install systemd Services (Linux)

For unattended operation:

1. Install Xvfb (headless display):
   ```bash
   sudo apt-get install xvfb
   ```

2. Copy service files:
   ```bash
   sudo cp /opt/midas/deploy/systemd/ibc-gateway-paper.service /etc/systemd/system/
   sudo cp /opt/midas/deploy/systemd/midas.service /etc/systemd/system/
   ```

3. Create midas user (if needed):
   ```bash
   sudo useradd -r -m -d /home/midas midas
   ```

4. Reload systemd:
   ```bash
   sudo systemctl daemon-reload
   ```

5. Enable services:
   ```bash
   sudo systemctl enable ibc-gateway-paper
   sudo systemctl enable midas
   ```

6. Start Gateway:
   ```bash
   sudo systemctl start ibc-gateway-paper
   ```

7. Wait 30 seconds for login, then verify:
   ```bash
   node scripts/verify-gateway.js
   ```

8. If successful, start MIDAS:
   ```bash
   sudo systemctl start midas
   ```

---

## Step 8: Verify Account ID

MIDAS needs to know the account ID. After Gateway is running:

```bash
node scripts/verify-gateway.js
```

Note the Account ID (e.g., `DUR448597`).

Update your `.env`:
```bash
IBKR_PAPER_ACCOUNT_ID=DUR448597  # Replace with your actual ID
```

---

## Troubleshooting

### Connection Refused (code 502)

- Gateway not running: `systemctl status ibc-gateway-paper`
- Gateway not logged in: Check journalctl for login errors
- Wrong port: Verify `IBKR_PORT=4002` in .env
- API not enabled: Redo Step 5

### Timeout Waiting for Handshake

- Gateway is starting but not ready
- Wait longer and retry
- Check for 2FA prompts (may need manual intervention first time)

### "Read-Only API" Error

- Gateway has Read-Only API enabled
- Redo Step 5, ensure Read-Only API is **unchecked**

### Account ID Doesn't Start with D

- You're connected to live, not paper
- Check `IBKR_PORT=4002` (not 4001)
- Check IBC config has `TradingMode=paper`

---

## Daily Operations

### Check Status

```bash
# Gateway status
sudo systemctl status ibc-gateway-paper

# MIDAS status
sudo systemctl status midas

# Verify connection
node scripts/verify-gateway.js
```

### View Logs

```bash
# Gateway logs
journalctl -u ibc-gateway-paper -f

# MIDAS logs
journalctl -u midas -f
```

### Restart Services

```bash
# Restart Gateway (MIDAS will reconnect automatically)
sudo systemctl restart ibc-gateway-paper

# Restart MIDAS only
sudo systemctl restart midas
```

---

## Security Notes

1. **Never commit credentials** to version control
2. **Use localhost only** for API connections
3. **Secure config files**: `chmod 600 /opt/ibc/*.ini`
4. **Use paper for development**: Live credentials should only exist on production
