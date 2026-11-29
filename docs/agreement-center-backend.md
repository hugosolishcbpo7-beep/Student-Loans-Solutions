# Agreement Center backend foundation

## Data model

This migration adds server-managed collections alongside the existing CRM collections:

- `agreement_packets`: a frozen, client-linked document and its signing lifecycle.
- `agreement_audit_events`: append-only events with a SHA-256 hash chain.
- `agreement_email_outbox`: durable mail-attempt records; "sent" is only set after the configured SMTP transport accepts the message.
- `client_activities`: immutable activity items linked to the client and agreement.

The legacy `agreements` collection is retained and is not used as the secure signing store. This avoids deleting or silently rewriting existing records.

## Security primitives

`agreement-security.server.ts` generates 256-bit URL-safe tokens, hashes them with SHA-256 before persistence, uses constant-time digest comparison, and supplies canonical JSON hashing for the audit chain. The raw token is intended to be returned once to the email sender and never stored.

## Required server configuration

The full workflow must use PocketBase superuser credentials only on the server. Email delivery requires SMTP configuration held in environment variables or the PocketBase mail settings. No SMTP password, signing token, or other secret belongs in GitHub or browser code.

## Source-template discrepancy requiring resolution

The currently attached source is a 24-page DOCX, not the named 25-page PDF. Converting it with LibreOffice produces a 24-page PDF. Its final physical page begins the Assurance Fee Agreement after the individual cancellation notice, rather than cleanly beginning a separate business packet on page 17. The correct 25-page PDF is required before final page splitting and signature-coordinate approval. The source DOCX must remain the legal wording authority until that exact PDF is supplied.

The source includes an FSA password blank and a credit-card authorization section. The CRM must not collect or retain FSA passwords, full card numbers, or full bank-account numbers. Those legacy blanks are not mapped to CRM fields. Legal wording has not been edited; any revised forms require owner and attorney approval.
