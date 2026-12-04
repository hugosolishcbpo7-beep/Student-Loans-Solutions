-- First-party authentication challenge lifecycle.
-- Additive migration: retains legacy PocketBase authentication source data intact.

ALTER TABLE identity.users
  ADD COLUMN IF NOT EXISTS phone varchar(40),
  ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz;

ALTER TABLE identity.users
  ADD CONSTRAINT users_phone_normalized_check
  CHECK (phone IS NULL OR (phone = btrim(phone) AND length(phone) BETWEEN 8 AND 40));

CREATE INDEX IF NOT EXISTS users_phone_verified_idx
  ON identity.users (phone)
  WHERE phone_verified_at IS NOT NULL AND phone IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS user_mfa_one_totp_per_user_uq
  ON identity.user_mfa_factors (user_id)
  WHERE factor_type = 'totp';

CREATE OR REPLACE FUNCTION identity.create_auth_challenge(
  p_user_id uuid,
  p_challenge_hash char(64),
  p_purpose varchar(32),
  p_delivery_channel varchar(12),
  p_delivery_target varchar(254),
  p_pin_hash char(64),
  p_expires_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, identity
AS $$
DECLARE
  challenge_id uuid;
  account_email varchar(254);
  account_phone varchar(40);
  phone_verified timestamptz;
BEGIN
  IF p_challenge_hash !~ '^[a-f0-9]{64}$'
     OR p_pin_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid authentication challenge material';
  END IF;
  IF p_purpose NOT IN ('login','phone_verification','email_verification','password_reset','account_recovery') THEN
    RAISE EXCEPTION 'Unsupported authentication challenge purpose';
  END IF;
  IF p_delivery_channel NOT IN ('email','sms') THEN
    RAISE EXCEPTION 'Authentication challenges require one delivery channel';
  END IF;
  IF p_delivery_target IS NULL OR length(btrim(p_delivery_target)) = 0 OR length(p_delivery_target) > 254 THEN
    RAISE EXCEPTION 'A valid challenge delivery target is required';
  END IF;
  IF p_expires_at <= now() OR p_expires_at > now() + interval '3 minutes' THEN
    RAISE EXCEPTION 'Authentication challenge expiry must be within three minutes';
  END IF;

  SELECT email, phone, phone_verified_at
    INTO account_email, account_phone, phone_verified
    FROM identity.users
   WHERE id = p_user_id AND account_status = 'active'
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account is not active';
  END IF;
  IF p_delivery_channel = 'email' AND lower(p_delivery_target) <> account_email THEN
    RAISE EXCEPTION 'Challenge email must match the account email';
  END IF;
  IF p_delivery_channel = 'sms'
     AND (phone_verified IS NULL OR account_phone IS DISTINCT FROM p_delivery_target) THEN
    RAISE EXCEPTION 'Challenge phone must be verified for this account';
  END IF;

  -- Serialize issuance per user and purpose. Prior live challenges are
  -- invalidated atomically with creation of the new challenge.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || p_purpose, 410234520001));
  UPDATE identity.auth_challenges
     SET consumed_at = now()
   WHERE user_id = p_user_id
     AND purpose = p_purpose
     AND consumed_at IS NULL;

  INSERT INTO identity.auth_challenges (
    user_id, challenge_hash, purpose, delivery_channel, delivery_target,
    pin_hash, failed_attempts, created_at, expires_at
  )
  VALUES (
    p_user_id, p_challenge_hash, p_purpose, p_delivery_channel, p_delivery_target,
    p_pin_hash, 0, now(), p_expires_at
  )
  RETURNING id INTO challenge_id;

  RETURN challenge_id;
END;
$$;

CREATE OR REPLACE FUNCTION identity.lookup_auth_challenge(p_challenge_hash char(64))
RETURNS TABLE (
  challenge_id uuid,
  user_id uuid,
  purpose varchar(32),
  delivery_channel varchar(12),
  delivery_target varchar(254),
  pin_hash char(64),
  failed_attempts smallint,
  created_at timestamptz,
  expires_at timestamptz,
  verified_at timestamptz,
  consumed_at timestamptz,
  account_email varchar(254),
  account_display_name varchar(160),
  account_status varchar(20),
  account_phone varchar(40),
  phone_verified_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, identity
AS $$
  SELECT c.id, c.user_id, c.purpose, c.delivery_channel, c.delivery_target,
         c.pin_hash, c.failed_attempts, c.created_at, c.expires_at,
         c.verified_at, c.consumed_at, u.email, u.display_name, u.account_status,
         u.phone, u.phone_verified_at
    FROM identity.auth_challenges c
    JOIN identity.users u ON u.id = c.user_id
   WHERE c.challenge_hash = p_challenge_hash
     AND c.expires_at > now()
     AND c.consumed_at IS NULL
     AND u.account_status = 'active'
   LIMIT 1
$$;

CREATE OR REPLACE FUNCTION identity.lookup_totp_for_verified_challenge(p_challenge_hash char(64))
RETURNS TABLE (
  factor_id uuid,
  user_id uuid,
  secret_ciphertext bytea,
  secret_nonce bytea,
  secret_auth_tag bytea,
  encryption_key_id varchar(80)
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, identity
AS $$
  SELECT f.id, f.user_id, f.secret_ciphertext, f.secret_nonce,
         f.secret_auth_tag, f.encryption_key_id
    FROM identity.auth_challenges c
    JOIN identity.user_mfa_factors f
      ON f.user_id = c.user_id
     AND f.factor_type = 'totp'
     AND f.enabled_at IS NOT NULL
   WHERE c.challenge_hash = p_challenge_hash
     AND c.purpose = 'login'
     AND c.verified_at IS NOT NULL
     AND c.consumed_at IS NULL
     AND c.expires_at > now()
   LIMIT 1
$$;

REVOKE ALL ON FUNCTION identity.create_auth_challenge(uuid,char(64),varchar(32),varchar(12),varchar(254),char(64),timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.lookup_auth_challenge(char(64)) FROM PUBLIC;
REVOKE ALL ON FUNCTION identity.lookup_totp_for_verified_challenge(char(64)) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION identity.create_auth_challenge(uuid,char(64),varchar(32),varchar(12),varchar(254),char(64),timestamptz) TO aetherion_runtime;
GRANT EXECUTE ON FUNCTION identity.lookup_auth_challenge(char(64)) TO aetherion_runtime;
GRANT EXECUTE ON FUNCTION identity.lookup_totp_for_verified_challenge(char(64)) TO aetherion_runtime;

COMMENT ON FUNCTION identity.create_auth_challenge(uuid,char(64),varchar(32),varchar(12),varchar(254),char(64),timestamptz) IS
  'Atomically invalidates prior challenges and creates one active, short-lived, user-bound challenge.';
COMMENT ON FUNCTION identity.lookup_totp_for_verified_challenge(char(64)) IS
  'Releases an enabled TOTP secret only after the user has passed the PIN stage of a live login challenge.';
