-- Migration 338: remove two unused rows (Eli, 2026-12-22)
--
-- 1. Strategy instance control-random-001 (seeded by migration 202). Its
--    strategy has no file in src/strategies, it is disabled, and nothing in
--    the real database references it. The control/control-random module
--    stays: the test-harness strategy uses its seeded random generator.
-- 2. The orphan strategy_state row of the old instance id
--    test-harness-SPY-paper (renamed to harness-SPY by migration 337; the
--    real database kept a stale September row under the old id).
--
-- If any table still references control-random-001, the foreign key stops
-- the delete and the migration fails rather than leaving dangling rows.

-- UP
DELETE FROM strategy_state WHERE instance_id IN ('control-random-001', 'test-harness-SPY-paper');
DELETE FROM strategy_instances WHERE id = 'control-random-001';

-- DOWN
-- Deleted rows are not restored (the instance can be re-created from 202).
SELECT 1;
