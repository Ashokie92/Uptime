CREATE TABLE account_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('signin','register','onboard')),
  monitor_id uuid REFERENCES monitors ON DELETE CASCADE,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts BETWEEN 0 AND 5)
);
CREATE INDEX account_challenges_expiry ON account_challenges(expires_at);

ALTER TABLE access_mail ADD COLUMN challenge_id uuid REFERENCES account_challenges ON DELETE CASCADE;
ALTER TABLE access_mail ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE access_mail DROP CONSTRAINT access_mail_purpose_check;
ALTER TABLE access_mail ADD CHECK (purpose IN ('signin','onboard','alert','recipient','otp'));
ALTER TABLE access_mail ADD CHECK ((purpose='otp')=(challenge_id IS NOT NULL) AND (purpose='otp')=(user_id IS NULL));
CREATE INDEX access_mail_challenge ON access_mail(challenge_id) WHERE challenge_id IS NOT NULL;
