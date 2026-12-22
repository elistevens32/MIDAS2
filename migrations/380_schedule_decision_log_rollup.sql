-- Migration 380: schedule the nightly decision-log rollup (Hookup Plan V2, H6.2)
--
-- scheduled_tasks is the table the recurring-task scheduler reads; nothing
-- loads config/scheduled-tasks.yaml into it, so the H6.2 task is seeded here.
-- 06:20 UTC daily, after the 05:00 daily backup. The handler
-- (scheduler/handlers/reporting.js decisionLogRollup) does nothing when
-- hookup.h6 is false in config/system.yaml.

-- UP
INSERT OR IGNORE INTO scheduled_tasks (id, name, schedule, catch_up_policy, failure_policy, enabled)
VALUES ('decision_log_rollup', 'decision_log_rollup', '20 6 * * *', 'run_late', NULL, 1);

-- DOWN
DELETE FROM scheduled_tasks WHERE id = 'decision_log_rollup';
