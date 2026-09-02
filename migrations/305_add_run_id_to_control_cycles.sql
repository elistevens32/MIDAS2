-- Migration 305: Add run_id to control_cycles
--
-- Phase 2.5.4: Groups cycles by session/run.
--
-- Note: snapshot_age_ms already exists in 302.
-- This migration adds run_id for grouping cycles by test run.

-- UP

ALTER TABLE control_cycles ADD COLUMN run_id TEXT;

-- Create index for run_id lookups
CREATE INDEX IF NOT EXISTS idx_cycles_run_id ON control_cycles(run_id, cycle_number DESC);


-- DOWN

DROP INDEX IF EXISTS idx_cycles_run_id;

-- SQLite doesn't support DROP COLUMN directly; for down migration
-- you would need to recreate the table. In practice, we don't run down migrations.
