/**
 * Trading Hours Constants
 *
 * Trading hours and session rules
 * All times in EST (America/New_York) per MIDAS standards
 */

export const TRADING_HOURS = {
  // Regular trading hours (EST)
  REGULAR_OPEN: '09:30',
  REGULAR_CLOSE: '16:00',

  // Extended hours
  PRE_MARKET_OPEN: '04:00',
  AFTER_HOURS_CLOSE: '20:00',

  // Session blocks
  SESSION_END_BLOCK_MINUTES: 15, // Block new trades in last 15 minutes
  SESSION_START_BLOCK_MINUTES: 30, // Block new trades in first 30 minutes

  // Market holidays (add as needed)
  HOLIDAYS: [
    '2025-01-01', // New Year's Day
    '2025-07-04', // Independence Day
    '2025-12-25', // Christmas
    // ... add more
  ],
} as const;
