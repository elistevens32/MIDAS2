# PM2 Process Management for MIDAS

This directory contains PM2 configuration and scripts for managing all MIDAS application processes.

## Quick Start

### First Time Setup

Run this once to initialize PM2 with all MIDAS processes:

```bash
# Development (default)
npm run pm2:setup

# Or explicitly specify environment
npm run pm2:setup:dev
npm run pm2:setup:prod
```

This will:
1. Load all processes from `ecosystem.config.js`
2. Start all processes
3. Save the process list so `pm2 start all` will work in the future

### Starting All Processes

After initial setup, you can use:

```bash
# Using npm scripts (recommended)
npm run pm2:start

# Or directly with PM2 (after setup)
pm2 start all
```

### Other Useful Commands

```bash
# Stop all processes
npm run pm2:stop
# or: pm2 stop all

# Restart all processes
npm run pm2:restart
# or: pm2 restart all

# View process status
npm run pm2:status
# or: pm2 list

# View logs
npm run pm2:logs
# or: pm2 logs

# Delete all processes
npm run pm2:delete
# or: pm2 delete all
```

## Scripts

### `ecosystem.config.js`

The main PM2 configuration file that defines all MIDAS processes:
- `midas-app` - Main application (port 3000)
- `midas-workers-1`, `midas-workers-2`, `midas-workers-3` - Worker processes for job processing
- `midas-heartbeat` - Health monitoring service (port 4000)
- `midas-paper` - Paper trading instance (port 3001)
- `midas-live` - Live trading instance (port 3002)
- `midas-trade-watchdog` - Trade monitoring process

### `start-all.js`

Smart startup script that:
- Checks if PM2 has saved processes
- If not, loads from `ecosystem.config.js` and saves them
- If yes, starts all saved processes
- Ensures `pm2 start all` will work in the future

### `setup-pm2.js`

Initialization script that:
- Loads all processes from `ecosystem.config.js`
- Saves the process list
- Sets up PM2 so `pm2 start all` works

### `pm2-start-all.sh`

Bash wrapper script (alternative to Node.js script) that provides the same functionality.

## How It Works

PM2's `start all` command only works if processes have been saved using `pm2 save`. 

The setup and start scripts ensure that:
1. Processes are loaded from `ecosystem.config.js` if not already saved
2. The process list is saved so `pm2 start all` works
3. All processes are started

## Troubleshooting

### "No process found" when running `pm2 start all`

This means PM2 doesn't have any saved processes. Run:

```bash
npm run pm2:setup
```

This will load and save all processes from the ecosystem config.

### Processes not starting correctly

1. Check PM2 status: `pm2 list`
2. Check logs: `pm2 logs`
3. Delete all processes and re-setup: `pm2 delete all && npm run pm2:setup`

### Worker processes conflicting

Each worker instance uses a unique PID file (`.workers-1.pid`, `.workers-2.pid`, etc.) to prevent conflicts. If you see PID conflicts, ensure the PID files are cleaned up:

```bash
rm jobs/.workers-*.pid
```

## Environment Variables

Processes can be started with different environments:

- `development` (default) - Uses `env_development` settings
- `production` - Uses `env` settings

Specify with:
```bash
npm run pm2:start:dev
npm run pm2:start:prod
```

## Notes

- The ecosystem config automatically detects CPU count and validates instance counts
- Worker instances are configured with unique `WORKER_INSTANCE_ID` environment variables
- All processes use EST timezone (`America/New_York`)
- Processes are configured with memory limits and auto-restart settings
