-- Migration 330: Add watchlist table
-- Phase 3.3: Subscription Manager Hookup
--
-- The watchlist differs from instruments:
--   instruments = contracts MIDAS can TRADE (tick size, multiplier, shortable)
--   watchlist   = symbols MIDAS SUBSCRIBES to — a SUPERSET of instruments
--
-- A strategy watching DIA to trade SPY needs DIA subscribed but never traded.
-- The instruments table cannot express that relationship.
--
-- ENFORCED constraints (not conventional):
--   - mode='watch' entries CANNOT receive orders
--   - mode='trade' entries without matching instruments row FAIL STARTUP VALIDATION

-- UP

CREATE TABLE IF NOT EXISTS watchlist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  symbol TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('watch', 'trade')),
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE(account_id, con_id)
);

CREATE INDEX IF NOT EXISTS idx_watchlist_account ON watchlist(account_id);
CREATE INDEX IF NOT EXISTS idx_watchlist_mode ON watchlist(mode);
CREATE INDEX IF NOT EXISTS idx_watchlist_enabled ON watchlist(account_id, enabled);

-- Ensure paper account exists before seeding watchlist (FK requirement)
INSERT OR IGNORE INTO accounts (id, type, enabled, display_name, accent_colour, created_at)
VALUES ('DUT059793', 'paper', 1, 'Paper Trading', '#2196F3', strftime('%s', 'now') * 1000);

-- Seed data for paper account with SPY (for subscription testing)
-- SPY contract ID: 756733 (IBKR)
INSERT OR IGNORE INTO watchlist (account_id, symbol, con_id, mode, enabled, created_at)
VALUES ('DUT059793', 'SPY', 756733, 'trade', 1, strftime('%s', 'now') * 1000);

-- Also add SPY to instruments if not present (required for mode='trade' validation)
INSERT OR IGNORE INTO instruments (con_id, symbol, sec_type, exchange, currency, multiplier, tick_size_cents, shortable, last_updated)
VALUES (756733, 'SPY', 'STK', 'SMART', 'USD', 1, 1, 1, strftime('%s', 'now') * 1000);


-- DOWN

DROP INDEX IF EXISTS idx_watchlist_enabled;
DROP INDEX IF EXISTS idx_watchlist_mode;
DROP INDEX IF EXISTS idx_watchlist_account;
DROP TABLE IF EXISTS watchlist;
-- Note: We don't remove SPY from instruments as other instances may use it
