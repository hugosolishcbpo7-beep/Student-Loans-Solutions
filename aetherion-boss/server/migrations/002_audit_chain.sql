-- Sentinel tamper-evident audit chain.
-- The chain is global (spans tenants), so hashing happens inside a SECURITY DEFINER
-- function owned by the schema owner. The runtime role can append but cannot read
-- other tenants' rows, cannot choose the hash, and cannot UPDATE/DELETE (trigger).
ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;  -- owner (definer) computes chain; app role still filtered by RLS

CREATE OR REPLACE FUNCTION audit_hash(prev text, tenant uuid, actor_type text, actor_id text, action text,
                                      target_type text, target_id text, detail jsonb, ts timestamptz)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(digest(concat_ws('|', prev, coalesce(tenant::text,'-'), actor_type, coalesce(actor_id,'-'), action,
         coalesce(target_type,'-'), coalesce(target_id,'-'), detail::text,
         to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')), 'sha256'), 'hex')
$$;

CREATE OR REPLACE FUNCTION audit_append(p_tenant uuid, p_actor_type text, p_actor_id text, p_action text,
                                        p_target_type text, p_target_id text, p_detail jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE prev text; ts timestamptz := clock_timestamp(); new_seq bigint;
BEGIN
  -- caller may only write audit rows for its own tenant (or any, in platform context)
  IF NOT app_platform() AND p_tenant IS DISTINCT FROM app_tenant() THEN
    RAISE EXCEPTION 'audit_append: tenant scope violation';
  END IF;
  PERFORM pg_advisory_xact_lock(724113);
  SELECT hash INTO prev FROM audit_log ORDER BY seq DESC LIMIT 1;
  prev := coalesce(prev, 'GENESIS');
  INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, detail, created_at, prev_hash, hash)
  VALUES (p_tenant, p_actor_type, p_actor_id, p_action, p_target_type, p_target_id, coalesce(p_detail,'{}'), ts, prev,
          audit_hash(prev, p_tenant, p_actor_type, p_actor_id, p_action, p_target_type, p_target_id, coalesce(p_detail,'{}'), ts))
  RETURNING seq INTO new_seq;
  RETURN new_seq;
END $$;

-- Returns (ok, checked, first_broken_seq). Platform-only.
CREATE OR REPLACE FUNCTION audit_verify(OUT ok boolean, OUT checked bigint, OUT first_broken bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; expected_prev text := 'GENESIS';
BEGIN
  IF NOT app_platform() THEN RAISE EXCEPTION 'audit_verify requires platform scope'; END IF;
  ok := true; checked := 0; first_broken := NULL;
  FOR r IN SELECT * FROM audit_log ORDER BY seq LOOP
    checked := checked + 1;
    IF r.prev_hash <> expected_prev OR r.hash <> audit_hash(r.prev_hash, r.tenant_id, r.actor_type, r.actor_id, r.action,
                                                             r.target_type, r.target_id, r.detail, r.created_at) THEN
      ok := false; first_broken := r.seq; RETURN;
    END IF;
    expected_prev := r.hash;
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION audit_append(uuid,text,text,text,text,text,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION audit_verify() FROM PUBLIC;
