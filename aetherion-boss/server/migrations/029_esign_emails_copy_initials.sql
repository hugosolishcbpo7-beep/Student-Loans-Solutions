-- E-signature like Forth's ClixSign (owner request 2026-12-06):
--  * designed HTML emails (company logo + slogan, Review & Sign button): an encrypted HTML body beside the text body;
--  * after signing, the client gets a "Document Successfully Signed" email with a link to their copy: a separate
--    one-time-purpose token (hash only), valid 30 days, read-only;
--  * initials: clients (and agents) adopt initials with their signature for "Initial Here" fields.
ALTER TABLE outbox_messages ADD COLUMN body_html_enc text;
ALTER TABLE agreement_signers
  ADD COLUMN copy_token_hash text UNIQUE,
  ADD COLUMN copy_token_expires_at timestamptz,
  ADD COLUMN initials_image text;
ALTER TABLE user_signatures ADD COLUMN initials_image text CHECK (initials_image LIKE 'data:image/png;base64,%');

DROP FUNCTION packet_agent_signature(uuid);   -- return columns change (adds initials_image); recreated below
CREATE FUNCTION packet_agent_signature(p_packet uuid)
RETURNS TABLE (user_id uuid, signature_name text, signature_image text, auto_sign boolean, adopted_at timestamptz, auto_sign_authorized_at timestamptz, email_signature text, initials_image text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT us.user_id, us.signature_name, us.signature_image, us.auto_sign AND us.signature_image IS NOT NULL, us.adopted_at, us.auto_sign_authorized_at, us.email_signature, us.initials_image
    FROM agreement_packets p
    JOIN agreement_signers s ON s.packet_id = p.id AND s.role = 'company'
    JOIN user_signatures us ON us.user_id = s.user_id
    JOIN users u ON u.id = us.user_id AND u.status = 'active'
   WHERE p.id = p_packet AND (app_platform() OR p.tenant_id = app_tenant())
$$;
REVOKE ALL ON FUNCTION packet_agent_signature(uuid) FROM PUBLIC;
