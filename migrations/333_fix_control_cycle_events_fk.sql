-- Migration 333: Remove the invalid foreign key on control_cycle_events
--
-- PROBLEM: Migration 303 declared
--   FOREIGN KEY (cycle_number) REFERENCES control_cycles(cycle_number)
-- but control_cycles.cycle_number is not unique (it restarts per instance and
-- per run). With foreign_keys = ON, SQLite then rejects EVERY insert into
-- control_cycles with "foreign key mismatch", so no Control cycle was ever
-- recorded by the running app.
--
-- CHANGE: rebuild control_cycle_events without that foreign key. Columns and
-- data are kept; events still carry cycle_number for lookups.

-- UP

PRAGMA foreign_keys = OFF;

CREATE TABLE control_cycle_events_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cycle_number INTEGER NOT NULL,
  stage TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  duration_us INTEGER,
  detail TEXT
);

-- Copy by position, not by name: some databases (including Eli's
-- data/midas.db) were built from an earlier 303 whose second column is
-- cycle_id (FK to control_cycles.id) instead of cycle_number. Both layouts
-- are (id, <cycle column>, stage, timestamp, duration_us, detail), so
-- SELECT * works for either. On a cycle_id database the copied values are
-- control_cycles.id values; data/midas.db had 0 rows when this was fixed.
INSERT INTO control_cycle_events_new (id, cycle_number, stage, timestamp, duration_us, detail)
SELECT * FROM control_cycle_events;

DROP TABLE control_cycle_events;
ALTER TABLE control_cycle_events_new RENAME TO control_cycle_events;

CREATE INDEX IF NOT EXISTS idx_cycle_events ON control_cycle_events(cycle_number, timestamp);
CREATE INDEX IF NOT EXISTS idx_cycle_events_stage ON control_cycle_events(stage, timestamp DESC);

PRAGMA foreign_keys = ON;

-- DOWN

-- Not restored: the original foreign key made control_cycles unwritable.
SELECT 1;
