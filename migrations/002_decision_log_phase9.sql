-- Decision Log Phase 9 Additions
-- Adds columns needed for Phase 9 pipeline evaluation logging

-- UP

-- Add evaluation_id for unique evaluation tracking
ALTER TABLE decision_log ADD COLUMN evaluation_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_decision_eval_id ON decision_log(evaluation_id);

-- Add symbol column
ALTER TABLE decision_log ADD COLUMN symbol TEXT;

-- Add bar_timestamp (separate from tick_timestamp for clarity)
ALTER TABLE decision_log ADD COLUMN bar_timestamp INTEGER;

-- Add stages column for JSON stage results
ALTER TABLE decision_log ADD COLUMN stages TEXT;

-- Add error column for error messages
ALTER TABLE decision_log ADD COLUMN error TEXT;

-- Add duration_ms for evaluation timing
ALTER TABLE decision_log ADD COLUMN duration_ms INTEGER;

-- DOWN

-- SQLite doesn't support DROP COLUMN directly, so we can't easily reverse this
-- In practice, this migration should not be rolled back
