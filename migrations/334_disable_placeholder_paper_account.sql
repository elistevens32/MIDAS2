-- Migration 334: disable the placeholder 'paper' account (overnight 2026-12-21)
--
-- Migration 304 inserted an account with id 'paper' so the Control instance
-- had something to point at (FK). It has no gateway port and IBKR does not
-- know it, yet it was enabled, so startup tried to connect it and the
-- paper-only guard (correctly) refuses to allow trading while an enabled
-- account is not a real paper (DU) account.
--
-- Point the Control instance at the real paper account with
--   node scripts/run-harness-integration.js assign-account
-- The row stays (instances and old rows still reference it); it is only
-- disabled, and only when it has no gateway port.

-- UP
UPDATE accounts SET enabled = 0 WHERE id = 'paper' AND gateway_port IS NULL;

-- DOWN
UPDATE accounts SET enabled = 1 WHERE id = 'paper' AND gateway_port IS NULL;
