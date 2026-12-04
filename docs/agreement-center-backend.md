# Agreement Center backend foundation

## Legacy source records

The earlier PocketBase implementation introduced agreement_packets, agreement_audit_events, agreement_email_outbox, client_activities, and the legacy agreements collection. These records and file assets are source data for controlled export and reconciliation. They are not the new secure signing store. The first-party PostgreSQL target is introduced by apps/web/db/migrations/0001_platform_core.sql; application services and the data importer still need completion.

## Security primitives

The existing agreement security utility generates 256-bit URL-safe tokens, hashes them with SHA-256 before persistence, uses constant-time digest comparison, and supplies canonical JSON hashing for the audit chain. Raw signing tokens are returned once to the delivery service and never stored.

## First-party service requirements

Agreement operations run through authenticated server-side domain services using a least-privilege PostgreSQL runtime role. Tenant and legal-entity scope is enforced in the service and by row-level security. Signing tokens are hashed before storage, short-lived, one-time, revocable, and checked against packet state. Signature evidence is encrypted at rest with versioned keys. Audit events are append-only and hash-linked.

Email templates, consent wording, queueing, retries, delivery attempts, and audit belong to Aetherion. A self-hosted SMTP transport may be used locally; delivery outside the controlled domain necessarily traverses external mail networks. No hosted mail vendor is a required platform dependency. Secrets remain server-side and are never committed to source control or browser code.

## Source-template discrepancy requiring resolution

The current source is a 24-page DOCX, not the named 25-page PDF. Conversion with LibreOffice produces a 24-page PDF. Its final physical page begins the Assurance Fee Agreement after the individual cancellation notice, rather than cleanly beginning a separate business packet on page 17. The correct 25-page PDF is required before final page splitting and signature-coordinate approval. The source DOCX remains the legal wording authority until that exact PDF is supplied.

The source includes an FSA password blank and a credit-card authorization section. The CRM must not collect or retain FSA passwords, full card numbers, or full bank-account numbers. Those legacy blanks are not mapped to CRM fields. Legal wording has not been edited; revised forms require owner and attorney approval.