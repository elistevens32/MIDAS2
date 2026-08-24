# IBKR Account & TWS/Gateway Setup Guide
## Phase 0: Trade Hub Implementation

This guide walks you through setting up Interactive Brokers (IBKR) account access and configuring TWS/IB Gateway for the MIDAS Trade Hub integration.

---

## Prerequisites

- Interactive Brokers account (paper trading and/or live trading)
- Java Runtime Environment (JRE) installed (required for TWS/IB Gateway)
- Node.js application running (MIDAS)
- Access to IBKR Account Management portal

---

## Step 1: IBKR Account Setup

### 1.1 Enable API Access

1. Log in to your IBKR Account Management portal: https://www.interactivebrokers.com/portal/
2. Navigate to **Account Management** → **Settings** → **API** → **Settings**
3. Enable **"Enable ActiveX and Socket Clients"**
4. Note the following settings (you may need to configure them):
   - **Read-Only API**: Leave **UNCHECKED** (required for trading)
   - **Master API Client ID**: Leave as default or set to 0
   - **Trusted IPs**: Add your server IP if needed (optional for localhost)

### 1.2 Paper Trading Account

If you don't have a paper trading account:
1. Log in to TWS (Trader Workstation)
2. Go to **File** → **Global Configuration** → **API** → **Settings**
3. Enable paper trading account
4. Or create a paper trading account through IBKR Account Management

### 1.3 Account Credentials

**⚠️ IMPORTANT:** Never commit API credentials to version control. Store them securely in `.env` files.

**Understanding IBKR Authentication:**

The MIDAS application uses the **TWS API (socket-based)** via the `@stoqey/ibkr` package. This approach works as follows:

1. **IB Gateway/TWS** must be running and logged in manually with your IBKR credentials
2. The **Node.js application** connects to the already-authenticated Gateway via socket connection
3. **No credentials are passed from the Node.js app** - authentication happens at the Gateway level

**Why Store Username/Password in .env?**

The `IBKR_USERNAME` and `IBKR_PASSWORD` environment variables are stored for:
- **Documentation**: Clear reference of which account credentials are being used
- **Future Automation**: Potential support for automated Gateway launch/login (not currently implemented)
- **Configuration Management**: Centralized configuration in environment files

**Current Workflow:**
1. Launch IB Gateway manually
2. Log in with your paper trading username and password
3. Start the MIDAS application
4. The app connects to the authenticated Gateway via socket

---

## Step 2: TWS/IB Gateway Installation & Configuration

### 2.1 Download & Install

**Recommendation:** Use **IB Gateway** (headless mode) instead of TWS for reduced CPU/memory usage.

1. Download IB Gateway from: https://www.interactivebrokers.com/en/index.php?f=16457
2. Install IB Gateway on your server/local machine
3. Ensure Java Runtime Environment (JRE) is installed

### 2.2 Configure Paper Trading Gateway

1. Launch IB Gateway
2. Log in with your paper trading account credentials
3. Go to **Configure** → **Settings** → **API** → **Settings**
4. Configure the following:
   - ✅ **Enable ActiveX and Socket Clients**: Checked
   - **Socket Port**: `7497` (paper trading)
   - ✅ **Read-Only API**: **UNCHECKED** (required for trading)
   - **Trusted IPs**: Add `127.0.0.1` (localhost) or your server IP
   - **Master API Client ID**: Leave as default (0)
5. Save settings and restart IB Gateway
6. Keep IB Gateway running 23/5 (during market hours)

### 2.3 Configure Live Trading Gateway

**⚠️ WARNING:** Live trading uses real money. Use extreme caution.

1. Launch a **separate instance** of IB Gateway
2. Log in with your **live trading account** credentials
3. Go to **Configure** → **Settings** → **API** → **Settings**
4. Configure the following:
   - ✅ **Enable ActiveX and Socket Clients**: Checked
   - **Socket Port**: `7496` (live trading)
   - ✅ **Read-Only API**: **UNCHECKED** (required for trading)
   - **Trusted IPs**: Add `127.0.0.1` (localhost) or your server IP
   - **Master API Client ID**: Leave as default (0)
5. Save settings and restart IB Gateway
6. **Additional Security Measures:**
   - Configure OS firewall to restrict ports 7496/7497 to localhost only
   - Use VPN for additional security
   - Enable MFA (Multi-Factor Authentication) on IBKR account

### 2.4 Port Configuration Summary

| Trading Mode | IBKR Port | Application Port | Client ID |
|--------------|-----------|------------------|-----------|
| Paper        | 7497      | 3001             | 1         |
| Live         | 7496      | 3002             | 2         |
| Main App     | N/A       | 3000             | N/A       |

---

## Step 3: Environment Configuration

### 3.1 Create Environment Files

1. Copy the example environment file:
   ```bash
   cp .env.example .env
   ```

2. Edit `.env` and fill in your configuration:
   ```bash
   # Paper Trading Configuration
   NODE_ENV=development
   PORT=3001
   TRADING_MODE=paper
   IBKR_HOST=127.0.0.1
   IBKR_PORT=7497
   IBKR_CLIENT_ID=1
   
   # IBKR Paper Trading Credentials
   # These are your paper trading account username and password
   # Find them in: Client Portal → Settings → Paper Trading Account
   # Note: Currently, IB Gateway must be launched and logged in manually
   # These variables are stored for reference and potential future automation
   IBKR_USERNAME=your_paper_trading_username
   IBKR_PASSWORD=your_paper_trading_password
   
   DEBUG=ibkr:*
   ```

3. For live trading, update the same `.env` file with live trading settings:
   ```bash
   # Live Trading Configuration
   NODE_ENV=production
   PORT=3002
   TRADING_MODE=live
   IBKR_HOST=127.0.0.1
   IBKR_PORT=7496
   IBKR_CLIENT_ID=2
   
   # IBKR Live Trading Credentials
   # ⚠️ WARNING: Live trading uses real money
   # These are your live trading account username and password
   IBKR_USERNAME=your_live_trading_username
   IBKR_PASSWORD=your_live_trading_password
   
   DEBUG=ibkr:error
   ```

**Important Notes about IBKR Credentials:**

- **Paper Trading Username/Password**: Your paper trading account has a unique username (often starts with "DU" or similar, e.g., DU1234567) and its own password, different from your live account.
  - To find these: Log in to [IBKR Client Portal](https://www.interactivebrokers.com) → Click user icon (top-right) → Settings → Paper Trading Account
  - You can reset your paper trading password from this page if needed

- **Current Implementation**: The application uses the TWS API (socket-based) which connects to IB Gateway. Currently, **IB Gateway must be launched and logged in manually** before the application connects. The `IBKR_USERNAME` and `IBKR_PASSWORD` environment variables are stored for documentation and potential future automation support.

- **How It Works**: 
  1. You manually launch IB Gateway and log in with your paper trading credentials
  2. The Node.js application connects to the already-authenticated Gateway via socket (ports 7497 for paper, 7496 for live)
  3. No credentials are passed from the Node.js app to IBKR - authentication happens at the Gateway level

### 3.2 Database & Redis Configuration

The environment files inherit database and Redis settings from your main `.env` file. If you need separate databases for paper/live trading, uncomment and configure:

```bash
# Database Configuration
DB_USER_LOCAL=your_db_user
DB_HOST_LOCAL=localhost
DB_NAME_LOCAL=your_db_name
DB_PASSWORD_LOCAL=your_db_password
DB_PORT_LOCAL=5432

# Redis Configuration
REDIS_HOST_AWS=your_redis_host
REDIS_PORT_AWS=6379
```

**Note:** If using shared PostgreSQL/Redis, prefix keys/tables with `TRADING_MODE` (e.g., `paper-ibkr_orders`) to avoid data overlap.

---

## Step 4: Subdomain Infrastructure (Optional)

### 4.1 Local Development Setup

For local development with subdomains:

1. **Edit hosts file:**
   - **Mac/Linux:** `/etc/hosts`
   - **Windows:** `C:\Windows\System32\drivers\etc\hosts`
   
   Add these lines:
   ```
   127.0.0.1 paper.localhost
   127.0.0.1 live.localhost
   ```

2. **Test subdomain resolution:**
   ```bash
   ping paper.localhost
   ping live.localhost
   ```

3. **Configure Nginx (optional):**
   - Install Nginx: `brew install nginx` (Mac) or `sudo apt-get install nginx` (Linux)
   - Create configuration file: `/etc/nginx/sites-available/midas`
   - See `cursor_ref/NODE_IBKR_PLAN.md` for Nginx configuration details

### 4.2 Production Setup

For production subdomains (`paper.midasapp.xyz` and `live.midasapp.xyz`):
- Configure DNS records to point to your server
- Set up SSL certificates for HTTPS
- Configure Nginx reverse proxy (see `cursor_ref/NODE_IBKR_PLAN.md`)

---

## Step 5: PM2 Process Management

### 5.1 Start All Instances

The PM2 ecosystem configuration includes three instances:
- **midas-app**: Main application (port 3000)
- **midas-paper**: Paper trading instance (port 3001)
- **midas-live**: Live trading instance (port 3002)

Start all instances:
```bash
pm2 start scripts/pm2/ecosystem.config.js
```

### 5.2 Start Individual Instances

Start only paper trading:
```bash
pm2 start scripts/pm2/ecosystem.config.js --only midas-paper
```

Start only live trading:
```bash
pm2 start scripts/pm2/ecosystem.config.js --only midas-live
```

### 5.3 Monitor Instances

```bash
# List all processes
pm2 list

# View logs
pm2 logs midas-paper
pm2 logs midas-live

# Monitor resources
pm2 monit

# Restart an instance
pm2 restart midas-paper
```

### 5.4 PM2 Log Management

Install PM2 logrotate module:
```bash
pm2 install pm2-logrotate
```

---

## Step 6: Verification & Testing

### 6.1 Verify IBKR Connection

1. Ensure IB Gateway is running and logged in
2. Check that the correct port is configured (7497 for paper, 7496 for live)
3. Start the MIDAS application instance
4. Check application logs for connection status:
   ```bash
   pm2 logs midas-paper --lines 50
   ```

### 6.2 Test Connection Manually

You can test the IBKR connection using IB's provided sample scripts or wait for Phase 1 implementation.

### 6.3 Verify Trading Mode Indicator

1. Access the application:
   - Paper: `http://paper.localhost:3001` or `http://localhost:3001`
   - Live: `http://live.localhost:3002` or `http://localhost:3002`
2. Check the topbar for the trading mode indicator:
   - **PAPER TRADING** badge (blue) for paper mode
   - **LIVE TRADING** badge (red) for live mode

---

## Step 7: Security Best Practices

### 7.1 Firewall Configuration

Restrict IBKR ports to localhost only:

**Linux (ufw):**
```bash
sudo ufw allow from 127.0.0.1 to any port 7496
sudo ufw allow from 127.0.0.1 to any port 7497
sudo ufw deny 7496
sudo ufw deny 7497
```

**macOS (pfctl):**
```bash
# Add to /etc/pf.conf
block in on en0 proto tcp from any to any port 7496
block in on en0 proto tcp from any to any port 7497
pass in on lo0 proto tcp from 127.0.0.1 to any port 7496
pass in on lo0 proto tcp from 127.0.0.1 to any port 7497
```

### 7.2 Environment File Security

- Never commit `.env` to version control
- Use strong passwords for database and Redis
- Rotate `IBKR_CLIENT_ID` periodically
- Enable MFA on IBKR account

### 7.3 Live Trading Security

- Use VPN for additional security
- Restrict access to live trading subdomain
- Enable additional authentication layers
- Monitor all live trading activity closely

---

## Troubleshooting

### Connection Issues

**Problem:** Cannot connect to IBKR Gateway
- **Solution:** Verify IB Gateway is running and logged in
- **Solution:** Check that the correct port is configured (7497 for paper, 7496 for live)
- **Solution:** Verify firewall allows localhost connections

**Problem:** "Read-Only API" error
- **Solution:** Ensure "Read-Only API" is **UNCHECKED** in IB Gateway settings

**Problem:** Port already in use
- **Solution:** Ensure only one instance of IB Gateway is running per port
- **Solution:** Check for other applications using ports 7496/7497

### PM2 Issues

**Problem:** PM2 instance won't start
- **Solution:** Check that `.env` file exists and `TRADING_MODE` is set correctly
- **Solution:** Verify environment variables are set correctly
- **Solution:** Check PM2 logs: `pm2 logs <instance-name>`

**Problem:** Wrong trading mode displayed
- **Solution:** Verify `TRADING_MODE` environment variable is set correctly
- **Solution:** Check subdomain detection in `app.js` middleware

---

## Next Steps

After completing Phase 0 setup:

1. ✅ IBKR API access enabled
2. ✅ IB Gateway configured and running
3. ✅ Environment files created
4. ✅ PM2 processes configured
5. ✅ Trading mode indicators visible

**Proceed to Phase 1:** IBKR Connection & Core Service

See `cursor_ref/TRADE_HUB.md` for the complete implementation plan.

---

## Additional Resources

- **IBKR TWS API Documentation:** https://interactivebrokers.github.io/tws-api/
- **@stoqey/ibkr Package:** https://github.com/stoqey/ibkr
- **NODE_IBKR_PLAN.md:** `cursor_ref/NODE_IBKR_PLAN.md` (detailed infrastructure setup)
- **TRADE_HUB.md:** `cursor_ref/TRADE_HUB.md` (complete implementation plan)

---

**Last Updated:** Phase 0 Implementation  
**Status:** Ready for Phase 1

