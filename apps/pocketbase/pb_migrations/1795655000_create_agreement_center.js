/// <reference path="../pb_data/types.d.ts" />

// Adds the server-managed Agreement Center without deleting or rewriting the
// legacy "agreements" collection. All signing-token operations run through the
// React Router server using PocketBase superuser credentials.
migrate((app) => {
  const users = app.findCollectionByNameOrId("users");
  const leads = app.findCollectionByNameOrId("leads");

  const adminRules = {
    listRule: "@request.auth.role = 'admin'",
    viewRule: "@request.auth.role = 'admin'",
    createRule: "@request.auth.role = 'admin'",
    updateRule: "@request.auth.role = 'admin'",
    deleteRule: "@request.auth.role = 'admin'",
  };

  const packets = new Collection({
    name: "agreement_packets",
    type: "base",
    ...adminRules,
    fields: [
      { name: "title", type: "text", required: true, max: 200 },
      { name: "agreement_type", type: "select", required: true, maxSelect: 1, values: ["individual_service", "business_assurance"] },
      { name: "lead", type: "relation", required: true, maxSelect: 1, collectionId: leads.id, cascadeDelete: false },
      { name: "case_id", type: "text", max: 64 },
      { name: "template_version", type: "text", required: true, max: 80 },
      { name: "template_sha256", type: "text", required: true, max: 64 },
      { name: "document_sha256", type: "text", max: 64 },
      { name: "draft_pdf", type: "file", maxSelect: 1, maxSize: 52428800, mimeTypes: ["application/pdf"] },
      { name: "signed_pdf", type: "file", maxSelect: 1, maxSize: 52428800, mimeTypes: ["application/pdf"] },
      { name: "field_values", type: "json" },
      { name: "signature_fields", type: "json" },
      { name: "status", type: "select", required: true, maxSelect: 1, values: ["draft", "ready_for_review", "sent", "viewed", "awaiting_signature", "partially_signed", "signed", "declined", "expired", "voided"] },
      { name: "signer_email", type: "email", required: true },
      { name: "signer_name", type: "text", max: 120 },
      { name: "signer_token_hash", type: "text", max: 64 },
      { name: "expires_at", type: "date" },
      { name: "revoked_at", type: "date" },
      { name: "sent_at", type: "date" },
      { name: "viewed_at", type: "date" },
      { name: "signed_at", type: "date" },
      { name: "consent_version", type: "text", max: 40 },
      { name: "consent_text", type: "text", max: 5000 },
      { name: "consent_accepted", type: "bool" },
      { name: "consent_at", type: "date" },
      { name: "signatures", type: "json" },
      { name: "prepared_by", type: "relation", maxSelect: 1, collectionId: users.id, cascadeDelete: false },
      { name: "created", type: "autodate", onCreate: true, onUpdate: false },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
    indexes: [
      "CREATE UNIQUE INDEX idx_agreement_packets_token_hash ON agreement_packets (signer_token_hash) WHERE signer_token_hash != ''",
      "CREATE INDEX idx_agreement_packets_lead ON agreement_packets (lead)",
      "CREATE INDEX idx_agreement_packets_status ON agreement_packets (status)",
      "CREATE INDEX idx_agreement_packets_expiry ON agreement_packets (expires_at)",
    ],
  });
  app.save(packets);

  const events = new Collection({
    name: "agreement_audit_events",
    type: "base",
    listRule: "@request.auth.role = 'admin'",
    viewRule: "@request.auth.role = 'admin'",
    createRule: null,
    updateRule: null,
    deleteRule: null,
    fields: [
      { name: "agreement", type: "relation", required: true, maxSelect: 1, collectionId: packets.id, cascadeDelete: false },
      { name: "lead", type: "relation", required: true, maxSelect: 1, collectionId: leads.id, cascadeDelete: false },
      { name: "event_type", type: "text", required: true, max: 80 },
      { name: "actor_type", type: "select", required: true, maxSelect: 1, values: ["employee", "signer", "system"] },
      { name: "actor_id", type: "text", max: 64 },
      { name: "occurred_at", type: "date", required: true },
      { name: "event_data", type: "json" },
      { name: "document_sha256", type: "text", max: 64 },
      { name: "previous_hash", type: "text", max: 64 },
      { name: "event_hash", type: "text", required: true, max: 64 },
      { name: "created", type: "autodate", onCreate: true, onUpdate: false },
    ],
    indexes: [
      "CREATE INDEX idx_agreement_audit_agreement ON agreement_audit_events (agreement, created)",
      "CREATE UNIQUE INDEX idx_agreement_audit_hash ON agreement_audit_events (event_hash)",
    ],
  });
  app.save(events);

  const outbox = new Collection({
    name: "agreement_email_outbox",
    type: "base",
    listRule: "@request.auth.role = 'admin'",
    viewRule: "@request.auth.role = 'admin'",
    createRule: null,
    updateRule: null,
    deleteRule: null,
    fields: [
      { name: "agreement", type: "relation", required: true, maxSelect: 1, collectionId: packets.id, cascadeDelete: false },
      { name: "recipient", type: "email", required: true },
      { name: "subject", type: "text", required: true, max: 200 },
      { name: "status", type: "select", required: true, maxSelect: 1, values: ["queued", "sending", "sent", "failed"] },
      { name: "attempts", type: "number", min: 0, max: 20 },
      { name: "provider_message_id", type: "text", max: 250 },
      { name: "last_error", type: "text", max: 1000 },
      { name: "sent_at", type: "date" },
      { name: "created", type: "autodate", onCreate: true, onUpdate: false },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
    indexes: ["CREATE INDEX idx_agreement_outbox_status ON agreement_email_outbox (status, created)"],
  });
  app.save(outbox);

  const activities = new Collection({
    name: "client_activities",
    type: "base",
    listRule: "@request.auth.role = 'admin'",
    viewRule: "@request.auth.role = 'admin'",
    createRule: null,
    updateRule: null,
    deleteRule: null,
    fields: [
      { name: "lead", type: "relation", required: true, maxSelect: 1, collectionId: leads.id, cascadeDelete: false },
      { name: "agreement", type: "relation", maxSelect: 1, collectionId: packets.id, cascadeDelete: false },
      { name: "event_type", type: "text", required: true, max: 80 },
      { name: "description", type: "text", required: true, max: 1000 },
      { name: "actor_id", type: "relation", maxSelect: 1, collectionId: users.id, cascadeDelete: false },
      { name: "occurred_at", type: "date", required: true },
      { name: "created", type: "autodate", onCreate: true, onUpdate: false },
    ],
    indexes: ["CREATE INDEX idx_client_activities_lead ON client_activities (lead, created)"],
  });
  app.save(activities);
}, (app) => {
  // Deliberately do not delete agreement records on rollback. This migration's
  // collections may contain signed legal records; an operator must archive
  // and export them before any manual rollback.
});
