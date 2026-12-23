-- Migration 340: gateway_probes (Hookup Plan V2, H4.5)
--
-- One row per Gateway probe (every 5 minutes per paper account). The probe
-- tells "Gateway down" from "Gateway up but needs a login / 2FA":
--   healthy          API handshake completed (or MIDAS itself is connected)
--   unreachable      nothing listens on the API port and no Gateway is logging in
--   unauthenticated  Gateway is running but its API port has stayed closed past
--                    the login grace time, or the login guard locked out: a
--                    person must log in / approve 2FA
--   timeout          the port accepts a connection but the API handshake never
--                    completes (a Gateway dialog is blocking the API)
-- Rows older than 14 days are deleted by the probe service.

-- UP
CREATE TABLE IF NOT EXISTS gateway_probes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  probed_at INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'connect',
  latency_ms INTEGER,
  account_id_returned TEXT,
  server_version TEXT,
  detail TEXT,
  CHECK (outcome IN ('healthy','unreachable','unauthenticated','timeout')),
  CHECK (method IN ('connect','passive','port_check'))
);
CREATE INDEX IF NOT EXISTS idx_gateway_probes_recent ON gateway_probes(account_id, probed_at DESC);

-- DOWN
DROP INDEX IF EXISTS idx_gateway_probes_recent;
DROP TABLE IF EXISTS gateway_probes;
