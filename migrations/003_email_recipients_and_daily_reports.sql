CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  UNIQUE (id, user_id)
);
CREATE UNIQUE INDEX projects_owner_name ON projects (user_id, lower(name));

ALTER TABLE monitors ADD COLUMN project_id uuid;
ALTER TABLE monitors ADD CONSTRAINT monitors_project_owner FOREIGN KEY (project_id, user_id)
  REFERENCES projects(id, user_id) ON DELETE SET NULL (project_id);
CREATE INDEX monitors_project ON monitors(project_id) WHERE project_id IS NOT NULL;

CREATE TABLE notification_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  monitor_id uuid REFERENCES monitors ON DELETE CASCADE,
  project_id uuid REFERENCES projects ON DELETE CASCADE,
  email text NOT NULL,
  verified_at timestamptz,
  CHECK ((monitor_id IS NULL) <> (project_id IS NULL)),
  UNIQUE (monitor_id, email),
  UNIQUE (project_id, email)
);
CREATE INDEX notification_recipients_user ON notification_recipients(user_id);

ALTER TABLE access_mail ADD COLUMN recipient_id uuid REFERENCES notification_recipients ON DELETE CASCADE;
ALTER TABLE access_mail DROP CONSTRAINT access_mail_purpose_check;
ALTER TABLE access_mail ADD CHECK (purpose IN ('signin','onboard','alert','recipient'));
ALTER TABLE email_tokens ADD COLUMN recipient_id uuid REFERENCES notification_recipients ON DELETE CASCADE;
ALTER TABLE email_tokens DROP CONSTRAINT email_tokens_purpose_check;
ALTER TABLE email_tokens ADD CHECK (purpose IN ('signin','onboard','alert','recipient'));

ALTER TABLE notifications ADD COLUMN user_id uuid REFERENCES users ON DELETE CASCADE;
ALTER TABLE notifications ADD COLUMN report_date date;
ALTER TABLE notifications ADD COLUMN cancelled_at timestamptz;
ALTER TABLE notifications DROP CONSTRAINT notifications_event_check;
ALTER TABLE notifications ADD CHECK (event IN ('down','recovered','daily'));
ALTER TABLE notifications ADD CHECK (event <> 'daily' OR (user_id IS NOT NULL AND report_date IS NOT NULL));
ALTER TABLE notifications DROP CONSTRAINT notifications_incident_id_event_key;
ALTER TABLE notifications ADD UNIQUE (incident_id,event,recipient);
CREATE UNIQUE INDEX notifications_daily_recipient ON notifications (user_id,report_date,recipient) WHERE event='daily';
DROP INDEX notifications_due;
CREATE INDEX notifications_due ON notifications (next_at) WHERE sent_at IS NULL AND failed_at IS NULL AND cancelled_at IS NULL;

CREATE VIEW monitor_mail_targets AS
  SELECT m.id AS monitor_id,m.alert_email AS email FROM monitors m
    WHERE m.alert_verified AND NOT m.pending_owner AND m.archived_at IS NULL
  UNION
  SELECT m.id,r.email FROM notification_recipients r JOIN monitors m ON m.id=r.monitor_id AND m.user_id=r.user_id
    WHERE r.verified_at IS NOT NULL AND NOT m.pending_owner AND m.archived_at IS NULL
  UNION
  SELECT m.id,r.email FROM notification_recipients r JOIN monitors m ON m.project_id=r.project_id AND m.user_id=r.user_id
    WHERE r.verified_at IS NOT NULL AND NOT m.pending_owner AND m.archived_at IS NULL;
