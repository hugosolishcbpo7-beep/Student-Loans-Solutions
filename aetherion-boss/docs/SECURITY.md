# Aetherion Sentinel — security model

| Control | Implementation |
|---|---|
| Passwords | Argon2id (64 MiB, t=3); constant-work verification for unknown users; lockout after 10 failures |
| Sessions | 256-bit random token in an httpOnly, SameSite=Strict cookie; only SHA-256 stored; revocable; 8 h expiry |
| PIN challenge | 6 digits, user picks **email or SMS** (schema forbids both), 3-minute expiry, 5 attempts, single use, HMAC-SHA256 with a separate key; message AES-GCM encrypted in the outbox |
| Rate limits | per IP+account and per IP on login; PIN, integration and signing endpoints limited |
| Authorization | permission catalogue enforced server-side on every route; tenants cannot grant platform permissions or permissions they do not hold |
| Tenant isolation | PostgreSQL RLS with FORCE on every tenant table; runtime role is not the owner and has NOBYPASSRLS; no tenant context means no rows |
| Encryption | AES-256-GCM with associated data (tenant/doc/packet binding); versioned key ring per purpose (`data`, `pin`, `file`) stored outside the DB and document store; rotation keeps old data readable |
| Audit | global hash chain computed inside PostgreSQL (SECURITY DEFINER); runtime role cannot UPDATE/DELETE/INSERT directly; `GET /api/sentinel/audit/verify` finds the first broken link |
| Ledger / events | journal, payment events, agreement events and signature marks are append-only (triggers) |
| Headers | Helmet, strict CSP (`script-src 'self'`, no CDNs), same-origin check on state-changing requests |
| AI | agents never exceed the requesting user; per-task capability tokens; approval-mode tools; full audit |
| Redaction | secrets redacted from audit detail and logs; request bodies never logged |

Known gaps (tracked): TLS termination when exposed beyond localhost (use a local reverse proxy), encrypted scheduled backups
of DB + key directory, MFA enrolment UI, distributed rate limiting if more than one node is run.

## Self-service account security (`/account`)
* MFA: users can turn MFA on (password re-entry); only an administrator can turn it off.
* Recovery codes: 10 one-time codes, stored as HMACs, issued after password re-entry; issuing new codes revokes the old ones;
  each use is a security event; usable at sign-in instead of a PIN.
* Phone enrollment: the new number receives a PIN and is saved only after that PIN is verified (3 min, 5 attempts, single use).
* Password change: requires the current password, enforces strength, signs out every other session.
* Foreign keys bypass RLS in PostgreSQL, so every referenced id in a write (account, owner, assignee, lead, business, campaign)
  is proven to belong to the caller's tenant first.
