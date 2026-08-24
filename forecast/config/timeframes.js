/**
 * Forecast Engine Timeframe Configuration
 * 
 * Defines all supported timeframes for regime detection.
 * All times are in EST (America/New_York) per MIDAS standards.
 */

const TIMEFRAMES = [
  { name: '5min',    seconds: 300,     barsNeeded: 500 },
  { name: '15min',   seconds: 900,     barsNeeded: 500 },
  { name: '1hour',   seconds: 3600,    barsNeeded: 1000 },
  { name: '4hour',   seconds: 14400,   barsNeeded: 1000 },
  { name: 'daily',   seconds: 86400,   barsNeeded: 1000 },
  { name: 'weekly',  seconds: 604800,  barsNeeded: 520 },
  { name: 'monthly', seconds: 2592000, barsNeeded: 365 },
  { name: 'quarterly', seconds: 7776000, barsNeeded: 200 },
  { name: 'yearly',   seconds: 31536000, barsNeeded: 100 },
];

module.exports = { TIMEFRAMES };

