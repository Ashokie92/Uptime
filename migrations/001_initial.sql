CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE monitors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  url text NOT NULL,
  interval_s integer NOT NULL DEFAULT 60 CHECK (interval_s BETWEEN 60 AND 3600),
  timeout_s integer NOT NULL DEFAULT 10 CHECK (timeout_s BETWEEN 1 AND 30),
  alert_email text NOT NULL,
  alert_verified boolean NOT NULL DEFAULT false,
  pending_email text,
  pending_owner boolean NOT NULL DEFAULT false,
  paused boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'Pending' CHECK (state IN ('Pending','Up','Down')),
  streak integer NOT NULL DEFAULT 0,
  streak_at timestamptz,
  streak_reason text,
  last_at timestamptz,
  latest_ok boolean,
  latest_code integer,
  latest_ms integer,
  latest_reason text,
  next_at timestamptz NOT NULL DEFAULT now(),
  lease_id uuid,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, url)
);
CREATE INDEX monitors_due ON monitors (next_at) WHERE NOT paused;

CREATE TABLE monitor_periods (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  monitor_id uuid NOT NULL REFERENCES monitors ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  paused boolean NOT NULL,
  interval_s integer NOT NULL,
  timeout_s integer NOT NULL
);
CREATE INDEX monitor_periods_range ON monitor_periods (monitor_id, starts_at);
CREATE UNIQUE INDEX monitor_periods_open ON monitor_periods (monitor_id) WHERE ends_at IS NULL;

CREATE TABLE checks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  monitor_id uuid NOT NULL REFERENCES monitors ON DELETE CASCADE,
  checked_at timestamptz NOT NULL,
  scheduled_at timestamptz NOT NULL,
  ok boolean NOT NULL,
  http_status integer,
  response_ms integer NOT NULL,
  reason text,
  state text NOT NULL CHECK (state IN ('Up','Down'))
);
CREATE INDEX checks_history ON checks (monitor_id, checked_at DESC, id DESC);
CREATE INDEX checks_schedule ON checks (monitor_id, scheduled_at, checked_at);
CREATE INDEX checks_retention ON checks (checked_at);

CREATE TABLE incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  monitor_id uuid NOT NULL REFERENCES monitors ON DELETE CASCADE,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  reason text NOT NULL,
  end_reason text CHECK (end_reason IN ('recovered','paused'))
);
CREATE UNIQUE INDEX incidents_open ON incidents (monitor_id) WHERE ended_at IS NULL;
CREATE INDEX incidents_history ON incidents (monitor_id, started_at DESC);

CREATE TABLE email_tokens (
  hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  monitor_id uuid REFERENCES monitors ON DELETE CASCADE,
  recipient text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('signin','onboard','alert')),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '15 minutes'
);

CREATE TABLE access_mail (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  monitor_id uuid REFERENCES monitors ON DELETE CASCADE,
  recipient text NOT NULL,
  purpose text NOT NULL DEFAULT 'signin' CHECK (purpose IN ('signin','onboard','alert')),
  attempts integer NOT NULL DEFAULT 0,
  next_at timestamptz NOT NULL DEFAULT now(),
  lease_id uuid,
  lease_until timestamptz,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '15 minutes'
);
CREATE INDEX access_mail_due ON access_mail (next_at);

CREATE TABLE sessions (
  hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '30 days'
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  monitor_id uuid REFERENCES monitors ON DELETE CASCADE,
  incident_id uuid REFERENCES incidents ON DELETE CASCADE,
  event text NOT NULL CHECK (event IN ('down','recovered')),
  recipient text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  next_at timestamptz NOT NULL DEFAULT now(),
  lease_id uuid,
  lease_until timestamptz,
  sent_at timestamptz,
  failed_at timestamptz,
  UNIQUE (incident_id, event)
);
CREATE INDEX notifications_due ON notifications (next_at) WHERE sent_at IS NULL AND failed_at IS NULL;

CREATE TABLE rate_limits (
  key text PRIMARY KEY,
  count integer NOT NULL,
  reset_at timestamptz NOT NULL
);

CREATE TABLE worker_heartbeats (
  id uuid PRIMARY KEY,
  seen_at timestamptz NOT NULL
);
