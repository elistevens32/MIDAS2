-- Migration 335: replace paper account DUT059793 with DUR448597 (2026-12-21)
--
-- IBKR deleted paper account DUT059793 when the live account was reactivated
-- and issued a new paper account, DUR448597 (verified with
-- scripts/verify-gateway.js on port 4002, 2026-12-21).
--
-- The old row stays, disabled and without a client_id, because historical
-- rows (control_cycles, mode_causes, ...) still reference it. Only the
-- forward-looking references move to the new account: the watchlist and the
-- strategy instances. client_id 1 moves with them (unique index on client_id).

-- UP
UPDATE accounts SET enabled = 0, client_id = NULL WHERE id = 'DUT059793';

INSERT OR IGNORE INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
VALUES ('DUR448597', 'paper', '127.0.0.1', 4002, 1, 1, 'Paper Trading', '#4CAF50', strftime('%s', 'now') * 1000);

-- The row may already exist (seeded, or left disabled by a rollback).
UPDATE accounts SET type = 'paper', gateway_host = '127.0.0.1', gateway_port = 4002, client_id = 1, enabled = 1
  WHERE id = 'DUR448597';

UPDATE watchlist SET account_id = 'DUR448597'
  WHERE account_id = 'DUT059793'
    AND con_id NOT IN (SELECT con_id FROM watchlist WHERE account_id = 'DUR448597');

UPDATE strategy_instances SET account_id = 'DUR448597' WHERE account_id = 'DUT059793';

-- DOWN
UPDATE strategy_instances SET account_id = 'DUT059793' WHERE account_id = 'DUR448597';

UPDATE watchlist SET account_id = 'DUT059793'
  WHERE account_id = 'DUR448597'
    AND con_id NOT IN (SELECT con_id FROM watchlist WHERE account_id = 'DUT059793');

UPDATE accounts SET enabled = 0, client_id = NULL WHERE id = 'DUR448597';

UPDATE accounts SET enabled = 1, client_id = 1 WHERE id = 'DUT059793';
