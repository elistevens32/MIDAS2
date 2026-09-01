-- Migration 303: Control Cycle Events Table
--
-- Records every event within a cycle for timeline reconstruction.
-- Used by the diagnostic page drill-down to show exactly what happened.
--
-- Each row is a pipeline stage with its timestamp and duration.
-- This enables:
-- - Order lifecycle timeline (decision → submit → ack → fill)
-- - Latency breakdown (MIDAS overhead vs network vs market)
-- - Identifying which stage is slow

-- UP

CREATE TABLE IF NOT EXISTS control_cycle_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cycle_number INTEGER NOT NULL,
  stage TEXT NOT NULL,                  -- one of the 20 pipeline stages
  timestamp INTEGER NOT NULL,           -- ms since epoch
  duration_us INTEGER,                  -- microseconds spent in this stage
  detail TEXT,                          -- JSON with stage-specific data
  FOREIGN KEY (cycle_number) REFERENCES control_cycles(cycle_number)
);

-- Fast lookup of events for a cycle (in order)
CREATE INDEX IF NOT EXISTS idx_cycle_events ON control_cycle_events(cycle_number, timestamp);

-- Lookup by stage for aggregate latency analysis
CREATE INDEX IF NOT EXISTS idx_cycle_events_stage ON control_cycle_events(stage, timestamp DESC);

-- DOWN

DROP INDEX IF EXISTS idx_cycle_events_stage;
DROP INDEX IF EXISTS idx_cycle_events;
DROP TABLE IF EXISTS control_cycle_events;
