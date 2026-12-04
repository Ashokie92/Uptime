ALTER TABLE account_challenges DROP CONSTRAINT account_challenges_purpose_check;
ALTER TABLE account_challenges ADD CHECK (purpose IN ('signin','register','onboard','register-demo'));
