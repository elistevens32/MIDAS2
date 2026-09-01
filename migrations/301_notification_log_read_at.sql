-- Phase 3: Add read_at column to notification_log for UI tracking
-- UP

ALTER TABLE notification_log ADD COLUMN read_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_notification_unread ON notification_log(read_at) WHERE read_at IS NULL;

-- DOWN

-- SQLite doesn't support DROP COLUMN directly, so we need to rebuild the table
-- This is the rollback for development/testing only

DROP INDEX IF EXISTS idx_notification_unread;

-- Note: To fully rollback, you would need to recreate the table without read_at
-- For now, we just leave the column as it doesn't affect functionality
