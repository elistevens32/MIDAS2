// Root PM2 ecosystem config entry point
// Re-exports the canonical config under scripts/pm2 for simpler CLI usage:
//   pm2 start ecosystem.config.js
// After running once (and pm2 save), `pm2 start all` will work.
module.exports = require('./scripts/pm2/ecosystem.config.js');
// ecosystem.config.js — THE FINAL PRODUCTION SCRIPT
// Phase 9.1: PM2 Production Configuration for Signal Gen System
module.exports = {
  apps: [
    {
      name: 'midas-alpha-miner',
      script: 'dist/alpha-miner.js',
      instances: 'max',           // use all CPU cores
      exec_mode: 'cluster',
      autorestart: true,
      watch: false,
      max_memory_restart: '2G',
      env: {
        NODE_ENV: 'production',
        RESEARCH_MODE: 'true',
        TZ: 'America/New_York'
      },
      // Logging - adapt paths for dev/prod
      error_file: process.env.NODE_ENV === 'production' 
        ? '/var/log/midas/alpha-miner.err.log' 
        : './logs/alpha-miner.err.log',
      out_file: process.env.NODE_ENV === 'production'
        ? '/var/log/midas/alpha-miner.out.log'
        : './logs/alpha-miner.out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true
    },
    {
      name: 'midas-signalgens',
      script: 'dist/signal-gens.js',
      instances: 12,              // one per active deployment + headroom
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '1G',
      env: {
        NODE_ENV: 'production',
        TZ: 'America/New_York'
      },
      // Logging - adapt paths for dev/prod
      out_file: process.env.NODE_ENV === 'production'
        ? '/var/log/midas/signal-gens.log'
        : './logs/signal-gens.log',
      error_file: process.env.NODE_ENV === 'production'
        ? '/var/log/midas/signal-gens.err.log'
        : './logs/signal-gens.err.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true
    },
    {
      name: 'midas-trade-manager',
      script: 'dist/trade-manager.js',
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '1G',
      env: {
        NODE_ENV: 'production',
        TZ: 'America/New_York'
      },
      // Logging
      error_file: process.env.NODE_ENV === 'production'
        ? '/var/log/midas/trade-manager.err.log'
        : './logs/trade-manager.err.log',
      out_file: process.env.NODE_ENV === 'production'
        ? '/var/log/midas/trade-manager.out.log'
        : './logs/trade-manager.out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true
    },
    {
      name: 'midas-execution',
      script: 'dist/execution.js',
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '800M',
      kill_timeout: 10000,        // give IBKR time to disconnect cleanly
      env: {
        NODE_ENV: 'production',
        TZ: 'America/New_York'
      },
      // Logging
      error_file: process.env.NODE_ENV === 'production'
        ? '/var/log/midas/execution.err.log'
        : './logs/execution.err.log',
      out_file: process.env.NODE_ENV === 'production'
        ? '/var/log/midas/execution.out.log'
        : './logs/execution.out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true
    },
    {
      name: 'midas-forecast-engine',
      script: 'dist/forecast-engine.js',
      cron_restart: '*/5 * * * *', // every 5 min (staggered internally)
      autorestart: true,
      watch: false,
      max_memory_restart: '1G',
      env: {
        NODE_ENV: 'production',
        TZ: 'America/New_York'
      },
      // Logging
      error_file: process.env.NODE_ENV === 'production'
        ? '/var/log/midas/forecast-engine.err.log'
        : './logs/forecast-engine.err.log',
      out_file: process.env.NODE_ENV === 'production'
        ? '/var/log/midas/forecast-engine.out.log'
        : './logs/forecast-engine.out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true
    },
    {
      name: 'midas-watchdog-holding',
      script: 'dist/maxHoldingWatchdog.js',
      cron_restart: '*/30 * * * * *', // every 30 seconds
      autorestart: true,
      watch: false,
      max_memory_restart: '200M',
      env: {
        NODE_ENV: 'production',
        TZ: 'America/New_York'
      },
      // Logging
      error_file: process.env.NODE_ENV === 'production'
        ? '/var/log/midas/watchdog-holding.err.log'
        : './logs/watchdog-holding.err.log',
      out_file: process.env.NODE_ENV === 'production'
        ? '/var/log/midas/watchdog-holding.out.log'
        : './logs/watchdog-holding.out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true
    },
    {
      name: 'midas-darkforest-monitor',
      script: 'dist/darkforest-monitor.js',
      cron_restart: '0 3 * * *',   // 3 AM daily
      autorestart: true,
      watch: false,
      max_memory_restart: '500M',
      env: {
        NODE_ENV: 'production',
        TZ: 'America/New_York'
      },
      // Logging
      error_file: process.env.NODE_ENV === 'production'
        ? '/var/log/midas/darkforest-monitor.err.log'
        : './logs/darkforest-monitor.err.log',
      out_file: process.env.NODE_ENV === 'production'
        ? '/var/log/midas/darkforest-monitor.out.log'
        : './logs/darkforest-monitor.out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true
    }
  ]
};

