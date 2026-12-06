-- Agents' adopted signatures (owner decision 2026-12-06): an agent creates and adopts a signature once (My Account) and
-- authorizes it to be applied automatically to the service agreements of clients assigned to them. When the client
-- signs, the agent's signature is applied in the same moment and dated the same day, so the agreement completes at once.
-- Users may be platform-level accounts, so the table is reached only through the account routes (own row) and the
-- narrow definer function below (the company signer of a packet in the caller's tenant).
CREATE TABLE user_signatures (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  signature_name text,
  signature_image text CHECK (signature_image LIKE 'data:image/png;base64,%'),
  style text CHECK (style IN ('drawn','typed')),
  email_signature text CHECK (length(email_signature) <= 600),   -- closing block of emails sent to the agent's clients
  auto_sign boolean NOT NULL DEFAULT false,      -- standing authorization to apply it to assigned clients' agreements
  adopted_at timestamptz NOT NULL DEFAULT now(),
  auto_sign_authorized_at timestamptz
);
ALTER TABLE user_signatures ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_signatures FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_only ON user_signatures USING (app_platform()) WITH CHECK (app_platform());

-- The adopted signature of a packet's company signer, only for a packet in the caller's tenant.
CREATE OR REPLACE FUNCTION packet_agent_signature(p_packet uuid)
RETURNS TABLE (user_id uuid, signature_name text, signature_image text, auto_sign boolean, adopted_at timestamptz, auto_sign_authorized_at timestamptz, email_signature text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT us.user_id, us.signature_name, us.signature_image, us.auto_sign AND us.signature_image IS NOT NULL, us.adopted_at, us.auto_sign_authorized_at, us.email_signature
    FROM agreement_packets p
    JOIN agreement_signers s ON s.packet_id = p.id AND s.role = 'company'
    JOIN user_signatures us ON us.user_id = s.user_id
    JOIN users u ON u.id = us.user_id AND u.status = 'active'
   WHERE p.id = p_packet AND (app_platform() OR p.tenant_id = app_tenant())
$$;
REVOKE ALL ON FUNCTION packet_agent_signature(uuid) FROM PUBLIC;

-- Whether a lead's assigned agent has an adopted signature with automatic signing (Docs tab notice).
CREATE OR REPLACE FUNCTION lead_agent_autosign(p_lead uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT us.auto_sign FROM leads l JOIN user_signatures us ON us.user_id = l.owner_user_id
                    WHERE l.id = p_lead AND (app_platform() OR l.tenant_id = app_tenant())), false)
$$;
REVOKE ALL ON FUNCTION lead_agent_autosign(uuid) FROM PUBLIC;
