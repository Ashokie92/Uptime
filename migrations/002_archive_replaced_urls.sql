ALTER TABLE monitors ADD COLUMN archived_at timestamptz;
ALTER TABLE monitors ADD CONSTRAINT archived_monitor_is_paused CHECK (archived_at IS NULL OR paused);
ALTER TABLE monitors DROP CONSTRAINT monitors_user_id_url_key;
CREATE UNIQUE INDEX monitors_current_url ON monitors (user_id, url) WHERE archived_at IS NULL;
CREATE INDEX monitors_archived_user ON monitors (user_id, archived_at) WHERE archived_at IS NOT NULL;
