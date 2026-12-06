-- Student Loans Solutions e-signature workflow: real email delivery tracking, client decline, and the CRM agreement
-- status kept on the client record.

-- A client may decline to sign.
ALTER TABLE agreement_packets DROP CONSTRAINT agreement_packets_status_check;
ALTER TABLE agreement_packets ADD CONSTRAINT agreement_packets_status_check
  CHECK (status IN ('draft','sent','viewed','partially_signed','completed','voided','expired','declined'));
ALTER TABLE agreement_packets ADD COLUMN declined_at timestamptz, ADD COLUMN decline_reason text;

-- Outbox delivery evidence. 'delivered' means the configured SMTP server accepted the message for the recipient;
-- 'failed' records the provider's error. Nothing is marked delivered without a provider response.
ALTER TABLE outbox_messages
  ADD COLUMN packet_id uuid REFERENCES agreement_packets(id),
  ADD COLUMN attempts int NOT NULL DEFAULT 0,
  ADD COLUMN last_attempt_at timestamptz,
  ADD COLUMN last_error text,
  ADD COLUMN provider_message_id text,
  ADD COLUMN provider_response text,
  ADD COLUMN delivered_at timestamptz;
CREATE INDEX outbox_messages_queued_idx ON outbox_messages (created_at) WHERE delivery_status = 'queued_external';
CREATE INDEX outbox_messages_packet_idx ON outbox_messages (packet_id) WHERE packet_id IS NOT NULL;

-- CRM agreement status on the client record, maintained by the Agreement Center on every transition.
ALTER TABLE leads
  ADD COLUMN agreement_status text CHECK (agreement_status IN ('draft','pending_signature','sent','signed','declined','expired','voided')),
  ADD COLUMN agreement_status_at timestamptz,
  ADD COLUMN agreement_packet_id uuid REFERENCES agreement_packets(id);
