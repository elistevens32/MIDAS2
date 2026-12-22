-- Migration 340: scheduled tasks for alerts and connection visibility (Hookup Plan V2, H4)
--
-- The scheduler only runs tasks that are rows in scheduled_tasks; the YAML
-- (config/scheduled-tasks.yaml) is not loaded wholesale (see migration 336
-- and H1.3's task-config.js). These H4 tasks are added here, with the same
-- schedules as the YAML:
--
--   healthcheck_ping         H4.4 Healthchecks.io pings (nothing sent unless configured)
--   outbox_drain             H4.1 backstop for the outbox's own drain loop
--   escalation_check         H4.1 re-send unacknowledged critical alerts
--   gateway_restart_pending  H4.6 log the nightly Gateway restart (local time)
--   gateway_restart_verify   H4.6 record whether Gateway came back
--   cold_restart_pending     H4.6 Sunday 2FA heads-up alert, 30 min before
--
-- The three restart tasks run every 5 minutes and ask broker/restart-window;
-- if a row already exists with the old fixed UTC schedule, it is corrected.

-- UP
INSERT OR IGNORE INTO scheduled_tasks (id, name, schedule, catch_up_policy, failure_policy, enabled) VALUES
  ('healthcheck_ping', 'healthcheck_ping', '*/5 * * * *', 'skip', NULL, 1),
  ('outbox_drain', 'outbox_drain', '*/1 * * * *', 'skip', NULL, 1),
  ('escalation_check', 'escalation_check', '*/5 * * * *', 'skip', NULL, 1),
  ('gateway_restart_pending', 'gateway_restart_pending', '*/5 * * * *', 'skip', NULL, 1),
  ('gateway_restart_verify', 'gateway_restart_verify', '*/5 * * * *', 'skip', NULL, 1),
  ('cold_restart_pending', 'cold_restart_pending', '*/5 * * * *', 'skip', NULL, 1);

UPDATE scheduled_tasks SET schedule = '*/5 * * * *', catch_up_policy = 'skip', next_run_at = NULL
WHERE id IN ('gateway_restart_pending', 'gateway_restart_verify', 'cold_restart_pending')
  AND schedule != '*/5 * * * *';

-- DOWN
DELETE FROM scheduled_tasks WHERE id IN ('healthcheck_ping', 'outbox_drain', 'escalation_check',
  'gateway_restart_pending', 'gateway_restart_verify', 'cold_restart_pending');
