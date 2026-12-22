-- Migration 336: scheduled task connection_daily_reset (Hookup Plan V2, H0.4)
--
-- ConnectionSupervisor.resetDailyCounters() (disconnectsToday, error 326
-- count) had no caller. Run it at session open minus 60 minutes.
--
-- The scheduler reads its tasks from this table; config/scheduled-tasks.yaml
-- is not loaded into it by any code (the table was empty on 2026-12-22), so
-- the task is added here and the YAML entry is kept in step by hand. Loading
-- the whole YAML is a separate decision: it would switch on session_open,
-- end_of_day_flatten and the data-cleanup tasks too.

-- UP
INSERT OR IGNORE INTO scheduled_tasks (id, name, schedule, catch_up_policy, failure_policy, enabled)
VALUES ('connection_daily_reset', 'connection_daily_reset', 'open-60m', 'run_late', NULL, 1);

-- DOWN
DELETE FROM scheduled_tasks WHERE id = 'connection_daily_reset';
