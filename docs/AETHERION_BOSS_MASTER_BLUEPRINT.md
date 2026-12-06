# Aetherion BOSS — Master Blueprint

> **One System. Every Business. Unlimited Possibilities.**

> **Architecture decision (owner, 2026-12-05) — PocketBase retired.** PocketBase is a third-party system and is
> **removed** from Aetherion BOSS. The authoritative backend is Aetherion's own first-party server on self-hosted
> **PostgreSQL** (`aetherion-boss/`): identity and sessions (Sentinel), authorization, tenant isolation (row-level
> security), CRM and client files, Agreement Center and e-signature, finance ledger, portals, System Designer,
> audit chain and backups. Every statement below that names PocketBase as the application or CRM backend is
> **superseded** by this decision; the rest of this blueprint remains the requirements baseline.
> Status on branch `aetherion/boss-sunstudio-postgres`:
> - `apps/pocketbase` and all PocketBase client code in `apps/web` are deleted. The public website posts inquiries to
>   Aetherion's first-party intake API (`POST /api/public/intake/inquiries`, per-business intake keys stored hashed);
>   `/login`, `/crm` and `/sign/:token` forward to Aetherion (`AETHERION_PUBLIC_URL`).
> - **E-signature priority (2026-12-05):** the Student Loans Solutions workflow (website application → client record →
>   bound Service Agreement → email through the business's own mail server → public signing link → signature → preserved
>   PDF → CRM agreement status → administrator retrieval) is built and was run end to end live; see the compliance
>   matrix (BP-7.4g, 7.4j–l, Appendix E) for evidence and remaining gaps (reminders, SMS, legal source packet).
> - **Legal Entity and Portfolio Architecture (2026-12-05):** legal entities (separate from brands and units), explicit
>   brand → operating-entity assignment, ownership with effective dates, a separate book per entity (database-enforced),
>   payments attributed to entity books, and a derived consolidated view (per currency, intercompany not eliminated).
>   No entities are pre-created from business names. See the compliance matrix (BP-2.1, 2.2, 5.2, 5.4, 7.2, Appendix F).
> - The owner confirmed (2026-12-05) that the retired system held no real customer records, so no data migration is
>   required; the one-time import tooling has been removed. CI (`scripts/check-no-pocketbase.sh`) fails if it, its SDK,
>   a second database or a second migration system ever returns. Nothing is deployed from this branch without owner approval.

| Document control | Value |
|---|---|
| Product | **Aetherion BOSS — Business Operating System Superplatform** |
| Developer / parent company | Solis Software Development |
| Founder / Chief Architect | Hugo Solis |
| Canonical status | Authoritative master architecture and requirements baseline |
| Scope | Portfolio operations, external customers, business modules, platform services and integrations |
| Current engineering priority | Milestone 02 — Secure Authentication, Server-Managed Sessions and CRM Data Access Migration |
| Legacy source system | None. Aetherion BOSS on PostgreSQL is the only system of record (see the architecture decision above) |

This document is the single canonical master blueprint for Aetherion BOSS. It defines product-wide intent, boundaries, mandatory capabilities, security constraints, and the implementation roadmap. Detailed subsystem specifications remain in their supporting documents and are linked here rather than copied.

---

## 1. Product vision and identity

Aetherion BOSS is a unified, extensible, fully customizable business operating system—not merely a CRM. It is designed to support an expanding portfolio of businesses, external software customers, and external BPO operations through one secure platform.

The platform brings customer relationships, operations, people, communications, agreements, payments, financial management, automation, analytics, and configurable workspaces into a coherent operating environment. Each organization can use the modules and workflows it is authorized to use while preserving strict data, financial, and administrative boundaries.

**Approved identity**
- Parent company and developer: **Solis Software Development**.
- Product: **Aetherion BOSS**.
- Full expansion: **Business Operating System Superplatform**.
- Founder / Chief Architect: **Hugo Solis**.
- Tagline: **One System. Every Business. Unlimited Possibilities.**

The product must support both internal portfolio operations and external organizations purchasing software or BPO services. A shared platform does not mean shared ownership of data, money, merchant accounts, or legal obligations.

## 2. Portfolio, ownership and organization model

### 2.1 Initial portfolio and operating identities

The platform must be capable of supporting the following named businesses and operations:
- Solis Software Development.
- BPO Help Center.
- Student Loans Solutions.
- MCA financing operations.
- MCA debt-resolution operations.
- Panoramic Stone and Paint.
- Additional future portfolio businesses, brands, and operating units.

These names describe intended portfolio identities and operations. Their inclusion does **not** assert that each is a separately registered legal entity. Authorized administrators must configure the actual ownership, legal form, jurisdiction, and relationships.

### 2.2 Distinct organizational concepts

The data model and user experience must not conflate the following concepts:

1. **Legal entity** — the legally recognized entity that owns assets, incurs obligations, contracts, invoices, receives funds, and maintains its own books.
2. **Business identity / brand** — a market-facing identity that may be owned or operated by a legal entity.
3. **Business unit / vertical** — an operating division, service line, or functional area.
4. **Workspace / module** — a configurable operational environment and its capabilities.
5. **Campaign / project** — a bounded delivery, marketing, sales, or service initiative.
6. **External customer organization** — an independent organization purchasing software, BPO, or other services.
7. **Individual customer / contact** — a person associated with an organization, account, case, or transaction.

Relationships must be configurable and auditable. A brand may map to an entity, an entity may operate multiple brands or units, and a customer organization remains external unless an explicit, authorized ownership relationship says otherwise. Never infer legal ownership from a brand name, email domain, or workspace.

### 2.3 Portfolio and tenant boundaries

Aetherion BOSS must support:
- Portfolio-level administration for explicitly authorized platform operators.
- Independent legal-entity workspaces and financial books.
- Internal business-unit and campaign boundaries.
- External tenant organizations with independent administrators, staff, clients, and records.
- Explicit membership and delegated access across permitted organizational boundaries.
- Server-enforced isolation on every read, write, export, background job, webhook, and reporting path.

A platform administrator's visibility must be permissioned, purposeful, and audited. Tenant administrators must not gain portfolio-wide visibility or authority merely because they administer their own tenant.

## 3. BPO Help Center and external-client delivery model

BPO Help Center must be able to onboard independent external organizations that contract for BPO services. These clients are customers of BPO Help Center; they are not automatically owned by Solis Software Development, the founder, or another portfolio entity.

Each external client organization has its own client account and may have multiple campaigns. A campaign must support:
- Campaign configuration, objectives, status, service scope, and commercial terms.
- Assigned agents, supervisors, teams, schedules, and permissions.
- Versioned scripts, workflows, knowledge, and approved call dispositions.
- Campaign-scoped lead and customer records.
- KPIs, service-level measures, dashboards, and reporting.
- Workforce monitoring and attendance within disclosed policy boundaries.
- Call activity, recordings where lawful and authorized, QA, and evaluation records.
- Documents, agreements, approvals, and change history.
- Billable services, pricing rules, client invoices, and receivables.
- Campaign expenses, labor allocation, cost attribution, and profitability.

Client users must see only their own organization's permitted information and campaign scope. BPO staff access must be limited by assigned role, client, campaign, and operational need. Campaign data must not leak across clients, even where staff work on multiple campaigns. Reporting must preserve the distinction between client-owned operational data and BPO Help Center's own commercial, staffing, and financial records.

## 4. Platform architecture and domain boundaries

### 4.1 Architectural principles

- **One coherent platform, bounded domains:** modules integrate through stable internal services and explicit contracts rather than duplicating business rules.
- **Authoritative backend:** Aetherion first-party domain services backed by self-hosted PostgreSQL are authoritative. There is no legacy or secondary backend.
- **Server-side trust:** authentication, authorization, tenant scoping, financial actions, provider credentials, webhook validation, and privileged configuration are enforced server-side.
- **Configuration over forks:** business-specific variation should be expressed through validated configuration, permissions, workflows, and versioned schemas where appropriate.
- **Additive evolution:** migrations are additive and reversible; existing data and legacy collections are preserved unless a separately approved migration explicitly defines safe transformation.
- **Auditability:** sensitive actions, financial state transitions, permission changes, and published configuration require traceable audit events.
- **Resilience:** background work, provider integrations, retries, backups, and recovery must tolerate partial failure.
- **Privacy by design:** collect only necessary data, enforce retention and disclosure policies, and keep secrets out of clients, logs, and source control.

### 4.2 Logical layers

1. **Experience layer** — responsive web workspaces, Client Portal, administrative interfaces, and separately installed desktop agent where approved.
2. **Identity and policy layer** — server-managed sessions, MFA, membership, roles, module permissions, record-level authorization, and audit.
3. **Domain services layer** — CRM, agreements, workforce, BPO, communications, payments, licensing, automation, and reporting services.
4. **Integration layer** — provider adapters, email/SMS/voice integrations, storage, approved exports, and external APIs.
5. **Persistence layer** — Aetherion-owned PostgreSQL schemas and checksummed migrations, a protected local object store, indexes, backups, and recovery.
6. **Operations layer** — monitoring, structured logs, job execution, health checks, deployment configuration, and incident response.

The diagram is conceptual; it does not claim that every layer or service is already implemented.

### 4.3 Data-domain boundaries

| Domain | Primary responsibility | Mandatory boundary |
|---|---|---|
| Identity | Users, sessions, MFA, membership | Server-managed opaque sessions; no browser-held bearer tokens |
| Organization | Legal entities, brands, units, tenants, campaigns | Explicit relationships and tenant scoping |
| CRM | Accounts, contacts, leads, activities | Tenant- and record-level authorization |
| Agreements | Templates, packets, signatures, audit | Immutable signing evidence and secure token handling |
| Payments | Merchant accounts, payment requests, transactions, ledger | Entity, tenant, merchant, and currency association |
| Finance | Invoices, expenses, receivables/payables, settlements | Separate books per legal entity |
| Workforce | Employees, schedules, attendance, monitoring | Disclosed, role-limited policy and campaign scope |
| Communications | Email, chat, SMS/MMS, calls | Consent, permissions, retention, and tenant separation |
| Automation | Workflows, runs, retries, events | Versioning, authorization, idempotency |
| Analytics | Operational and financial reporting | Source ownership and currency preserved |
| Configuration | Modules, layouts, fields, workflows, policies | Draft/publish controls and immutable version history |

Modules must call internal domain services rather than bypassing these boundaries with ad hoc provider API calls or unrestricted browser database access.

## 5. Legal-entity financial management

Independent financial management is a mandatory platform capability. Every legal entity must maintain separate financial records and a distinct reporting boundary. A shared platform database does not authorize combining books or treating portfolio entities as one merchant or accounting entity.

### 5.1 Required financial capabilities

Support, with entity ownership and audit metadata:
- Revenue and expense records.
- Invoices, credit notes where applicable, and receipts.
- Accounts receivable and accounts payable.
- Refunds, fees, settlements, and payout records.
- Tax-related classifications configurable by jurisdiction.
- Intercompany transactions with explicit counterparties and references.
- Campaign, project, business-unit, and vertical cost attribution.
- Profitability and margin reporting.
- Accountant and auditor access with scoped, read-appropriate permissions.
- Financial exports and controlled integrations.
- Audit history and supporting-document references.

### 5.2 Reporting levels

1. **Legal-entity reporting:** the entity's own books, balances, transactions, and reports.
2. **Business / vertical / campaign profitability:** attributed revenue, costs, expenses, and margins within the relevant entity and operating scope.
3. **Consolidated portfolio management reporting:** authorized cross-entity views for management.

Consolidated reporting is a derived view. It must not merge, rewrite, or transfer the underlying entity records. Intercompany entries must remain identifiable and must not be silently double-counted or eliminated. Consolidation rules require explicit accounting design and review.

### 5.3 Currency and tax

Every monetary record stores its original amount and ISO currency code. Do not silently convert, add, or compare amounts across currencies as if they were the same unit. Where cross-currency reporting is authorized, preserve the source amount, reporting amount, exchange rate, rate source, rate timestamp/date, and conversion method. Rounding rules must be explicit.

Tax rules and classifications must be configurable by jurisdiction and effective date. Do not hardcode legal or tax conclusions. Qualified accounting and legal professionals must review jurisdiction-specific treatment before production use.

### 5.4 Financial ownership distinctions

Keep these revenue and funds flows distinct:
- **A. Solis Software Development:** Aetherion BOSS subscriptions, software licensing, platform modules/add-ons, implementation, onboarding, professional services, and other authorized platform charges.
- **B. Independent portfolio businesses:** revenue and expenses belonging to the legal entity that operates each business.
- **C. BPO Help Center:** BPO service revenue and funds collected from its external client organizations.
- **D. Other tenant businesses:** each tenant's own sales, customer collections, refunds, fees, and financial records.

A payment must be associated with the appropriate legal entity, tenant/company, merchant account, customer, and business document. These flows must never be represented as one undifferentiated financial account.

## 6. Payment Gateway and Financial Transaction Management

<badge>Mandatory core subsystem — planned</badge>

Payment processing is a first-class platform capability. Aetherion owns a provider-independent Payment Core, internal transaction model, invoice/ledger services, reconciliation, permissions, and audit. The local platform must operate without a mandatory payment processor. Card networks, banks, acquiring, settlement, and regulated transfer rails remain external financial infrastructure; optional adapters may be added only after explicit approval and eligibility review.

### 6.1 Business models

**Platform payments:** Solis Software Development receives payments for Aetherion BOSS subscriptions, monthly/annual plans, software licenses, modules and add-ons, service fees, invoices, onboarding, implementation, professional services, and other authorized charges. These belong to the appropriate Solis Software Development legal entity and platform merchant account.

**Tenant payments:** each authorized tenant company maintains its own independently configured merchant, bank, and settlement relationships wherever external financial rails are used. Credentials, transactions, customers, configuration, refunds, disputes, reports, and settlement records remain isolated by tenant and legal entity. Manual and cash recording, invoicing, and reconciliation remain available without an external processor.

Do not assume that all providers support connected accounts, marketplace payouts, split payments, or the same merchant onboarding model. Verify official provider documentation, country availability, account eligibility, currency and settlement support, fees, legal terms, and regional restrictions before implementing a capability.

### 6.2 Provider-independent architecture

The logical subsystem comprises:
- **Payment Core:** stable internal operations and normalized domain models.
- **Provider Registry:** approved adapters, capabilities, versions, health, and availability.
- **Provider Configuration:** validated platform- or tenant-scoped settings.
- **Merchant Account Management:** ownership, authorization, connection status, and credential references.
- **External Rail Adapters:** optional, separately approved connectors to regulated card, bank, and payment networks; no adapter is a prerequisite for the local Payment Core.
- **Payment Orchestration:** selects an explicitly authorized provider/account and coordinates payment requests.
- **Checkout and Payment Requests:** provider-hosted or provider-approved tokenized flows.
- **Webhook Processing:** signature verification, durable event intake, idempotency, ordering tolerance, and reconciliation.
- **Transaction and Ledger Services:** immutable financial event history and balanced, auditable internal records as defined by the accounting design.
- **Refund and Dispute Services:** permissioned actions and lifecycle tracking.
- **Reconciliation and Reporting:** provider-to-platform matching, settlement and fee tracking, and exception review.
- **Recurring Billing and Licensing:** subscription lifecycle and verified entitlement updates.

CRM, Client Portal, Agreement Center, invoicing, MCA, and other modules must use the internal Payment Core contract. They must not call external processors directly or embed provider-specific assumptions into business logic.

Provider selection must be explicit and visible in the authorized checkout flow. Never silently switch a payment to another provider. A fallback requires a clearly disclosed, authorized new payment flow and must not duplicate or charge an existing payment unintentionally.

### 6.3 Provider capabilities and regional availability

Adapters expose declared capabilities rather than pretending providers are interchangeable. Capability checks include countries, merchant eligibility, currencies, payment methods, authorization/capture behavior, refunds, disputes, recurring billing, connected accounts, settlement details, and webhook events.

Support the architecture for at least MXN and USD, plus additional currencies over time. Actual availability depends on merchant country, provider account, payment method, and product. Verify current official documentation and account eligibility before enabling a combination. Preserve transaction currency and amount exactly; no silent FX conversion.

### 6.4 Transaction lifecycle and ledger

A normalized transaction records:
- Internal transaction ID and tenant/company ID.
- Legal entity and merchant-account identity.
- Customer/account, invoice/order, and originating module references.
- Provider and provider account reference.
- Provider transaction/payment reference and original provider status.
- Amount, ISO currency, and any separately recorded conversion data.
- Payment method type and non-sensitive provider token/reference metadata.
- Normalized payment status and status-transition history.
- Creation, authorization, capture/completion, settlement, refund, and payout timestamps as distinct events.
- Refund totals/status, related dispute information, and audit history.

Normalized statuses include **Created, Pending, Requires Action, Processing, Authorized, Paid, Failed, Cancelled, Partially Refunded, Refunded, and Disputed**. Preserve the original provider status and event identifiers alongside normalized status.

Authorization, capture, payment completion, provider settlement, and bank payout are different events and must never be conflated. Historical financial records are not overwritten to disguise a state change. Use append-only ledger entries or documented, auditable state transitions. Corrections use compensating entries and references to the original record.

### 6.5 Webhooks and event integrity

Webhook processing is mandatory and must:
- Verify provider signatures using the provider's documented algorithm and the correct raw request body/secret.
- Validate endpoint, merchant-account association, event type, timestamp/replay window where supported, and payload structure.
- Persist verified event identity and processing state before acknowledging according to provider retry requirements.
- Enforce idempotency and duplicate-event prevention.
- Tolerate retries, duplicate delivery, and out-of-order events.
- Reconcile ambiguous or missing state with provider APIs rather than trusting event arrival order alone.
- Associate each event with the correct platform or tenant merchant account and legal entity.
- Retry transient failures with bounded backoff and dead-letter/manual review paths.
- Log safe diagnostic metadata without credentials, full payment data, or unnecessary personal information.
- Create auditable state transitions and preserve the original event reference.

Browser redirects, client-side callbacks, and success pages are not proof of payment. An invoice or subscription entitlement may be marked paid/active only after verified provider information and server-side business validation.

### 6.6 Refunds, disputes and reconciliation

Refund capabilities include full and partial refunds, reason, amount/currency, authorized employee, approval policy, provider reference, status, and audit history. Refunds must be bounded by refundable captured amounts and provider rules.

Dispute and chargeback management includes notifications, status, reason, evidence references, deadlines, responsible employee, submission history, and resolution. Access and evidence handling are permissioned and retained under applicable policy.

Reconciliation compares internal transactions with provider records, captures, refunds, fees, settlements, and payouts. It identifies missing, duplicate, mismatched, delayed, and unexplained records; records settlement gross, fees, net, currency, and dates; and routes exceptions for manual review. Provider settlement is not equivalent to bank payout.

### 6.7 Recurring billing and subscription licensing

Support monthly and annual subscriptions, authorized trials, upgrades, downgrades, cancellations, renewals, failed-renewal handling, retries, billing notifications, and subscription history. Provider events must be verified server-side. Licensing and access entitlements are updated only through validated server-side subscription state, not browser redirects or untrusted client claims.

### 6.8 Security, PCI boundary and credentials

- Never store CVV values in Aetherion BOSS (PCI DSS 3.3.1), in any form.
- **Owner decision (2026-12-06), Student Loans Solutions:** the client's full payment-card number is collected on the client
  file, stored encrypted (AES-256-GCM bound to the card record), shown masked, revealed only with `crm.pii` plus a recorded
  reason (audited), and printed on the signed service agreement's card authorization page; the card is also to be vaulted
  with the payment processor once one is connected. The owner accepted the resulting PCI DSS obligations (cardholder data is
  stored, so SAQ D–level controls, scans and assessment apply). The CVV is entered only with the processor at charge time.
- Outside that decision, do not collect card details through ordinary application forms.
- Use provider-hosted checkout or provider-approved tokenized components.
- Keep secret keys, webhook secrets, OAuth refresh tokens, and sensitive merchant credentials server-side and encrypted at rest with managed key rotation.
- Never expose secrets in browser bundles, localStorage, logs, Git, tests, or client-visible API responses.
- Apply least privilege, tenant isolation, role controls, audit, retention, and secure secret rotation.
- Minimize PCI scope through the provider's approved integration model.

Using a hosted or tokenized flow does not automatically make the platform or merchant PCI compliant. Solis Software Development and each merchant retain responsibilities determined by their actual payment flow, provider agreement, card-data exposure, and applicable standards. Obtain a qualified PCI assessment and follow the provider/acquirer instructions before live processing.

### 6.9 System Designer and module integration

Authorized configuration may include enabled providers, company-specific merchant connections, permitted currencies and methods, checkout branding, invoice settings, notifications, refund permissions, subscription rules, payment workflows, and dashboard widgets. Configuration changes require authorization, validation, draft/preview/publish controls, version history, audit, and rollback.

Payment Core integrates with CRM, Client Portal, Agreement Center, licensing/subscriptions, invoicing, BPO operations, MCA financing and debt-resolution workspaces, workflow automation, notifications, analytics, and System Designer. Business-specific pricing, financing calculations, and eligibility logic remain in their owning domains; Payment Core executes and records payment operations rather than replacing those calculations.

### 6.10 Provider approval gates

No external payment processor is pre-approved or required by the first-party architecture. Any future adapter requires owner approval and verification of country availability, merchant eligibility, currencies, payment methods, refunds, disputes, settlement, fees, webhook security, and compliance obligations. An available API is not sufficient reason to adopt a provider.

## 7. Core module catalog

The following are product requirements. Their presence in this blueprint does not imply that each module is implemented or production-ready.

### 7.1 CRM and customer account management
Central customer, organization, contact, lead, opportunity, case, activity, and account identity. Support durable client identity across authorized modules while maintaining tenant scope, record ownership, assignment, consent, and audit.

### 7.2 Multi-company portfolio management
Manage legal entities, business identities, operating units, tenants, campaigns, projects, ownership relationships, delegated access, and portfolio-level reporting. Configuration must distinguish legal ownership from brand and operational grouping.

### 7.3 BPO client and campaign management
External client onboarding, campaign configuration, staffing, scripts, leads, customer data, workflows, KPIs, call activity, QA, documents, billable services, invoicing, expenses, and campaign profitability as specified in Section 3.

### 7.4 Agreement Center and in-house e-signature
Document templates, packet generation, signer identity and order, consent, signature capture, delivery, immutable evidence, audit events, and client-linked agreement history. Preserve the legacy `agreements` collection and existing records.

**Supporting specification:** [Agreement Center backend foundation](agreement-center-backend.md).

### 7.5 Client Portal
Secure external access to the client's own profile, permitted documents and agreements, invoices, payment history, service status, and approved communications. Portal permissions must be scoped to the correct customer organization and individual identity.

### 7.6 Workforce Assurance
A complete workforce assurance capability, not merely a timer. Requirements include attendance, schedules, time records, activity tracking, disclosed screenshots, authorized live monitoring, policy controls, supervisor review, workforce reporting, and audit history. Monitoring must be transparent, policy-governed, access-controlled, and subject to applicable employment and privacy laws. A separately installed desktop agent is a distinct software and security boundary; it must be explicitly installed, authenticated, managed, updateable, and governed by documented disclosure and consent/policy requirements. Do not imply hidden or covert monitoring.

### 7.7 Team communication and collaboration
Internal messaging, team channels, direct conversations, announcements, attachments, and operational collaboration with tenant and role boundaries.

### 7.8 Email and webmail
Email composition, inbox/workflow integration, templates, delivery status, approved mailbox connections, and audit. Credentials and mailbox tokens remain server-side.

### 7.9 SMS/MMS communications
Provider-backed messaging, templates, delivery tracking, consent/opt-out controls, country-specific rules, and tenant-scoped sender configuration. Do not assume global availability or lawful consent.

### 7.10 Global dialer and contact center
Outbound/inbound calling, routing, queues, dispositions, recordings where lawful, agent state, contact history, and campaign-aware operations. Country, carrier, number, recording, and consent restrictions must be validated.

### 7.11 Live call monitoring
Authorized supervisor monitoring, disclosed policy, access logs, campaign restrictions, and jurisdiction-specific controls. No covert monitoring.

### 7.12 QA and Call Intelligence Center
Quality scorecards, review workflows, evaluation calibration, call outcomes, coaching, evidence references, and analytics.

### 7.13 Local speech-to-text and call evaluation
Support local/self-hosted speech processing where feasible, configurable models, transcript access controls, retention, human review, evaluation criteria, and explainable QA outputs. Protect recordings and transcripts as sensitive data.

### 7.14 Workflow automation
Versioned triggers, conditions, actions, scheduling, execution history, retries, idempotency, permission checks, and safe failure handling. Workflows cannot bypass authorization or financial controls.

### 7.15 Analytics and reporting
Operational, workforce, customer, campaign, and financial reporting with role-based scope, reproducible definitions, data lineage, currency integrity, and export controls.

### 7.16 Licensing and subscription management
Plans, entitlements, limits, trials, renewals, add-ons, billing status, and access enforcement. Payment confirmation and entitlement changes are server-verified.

### 7.17 System Designer
A core configuration capability for actual business behavior and interface composition, described in Section 8.

### 7.18 Backup and recovery
Automated, monitored, encrypted backups; documented retention; tested restore procedures; recovery objectives; and protection against accidental deletion, corruption, and ransomware. Backups must include required legacy database data and file assets with integrity verification.

### 7.19 Integrations and offline capabilities
Secure integration contracts, provider adapters, import/export, approved synchronization, and carefully scoped offline support. Offline changes require conflict handling, identity, authorization revalidation, and audit before synchronization.

### 7.20 Security, privacy and audit management
Aetherion Sentinel is the mandatory shared security and information-protection subsystem described in Section 17; modules consume its common contracts rather than implementing incompatible security primitives.

Identity, MFA, server-managed sessions, authorization, secrets, encryption, audit trails, retention, incident response, access reviews, and privacy controls across all modules.

## 8. System Designer and platform customization

System Designer is a core platform capability. It must enable authorized administrators to configure real business behavior—not merely change colors or visual appearance.

Configuration domains include:
- Legal entities, business identities, tenants, and business units.
- Workspaces, modules, navigation, and role visibility.
- Custom fields, validation, sensitivity, and field-level permissions.
- Forms, record layouts, and dashboards.
- Pipelines, statuses, transition rules, and ownership.
- Workflow automation, triggers, conditions, actions, and schedules.
- Roles, permission matrices, and delegated administration.
- Reports, analytics, and dashboard widgets.
- Document templates, agreements, signer schemas, and notifications.
- Payment providers, merchant connections, currencies, methods, checkout, and refund policies.
- Workforce policies, monitoring disclosure, schedules, and permissions.
- Branding, themes, and tenant-specific presentation.

Configuration lifecycle must support **draft → validation → preview → publish → version history → rollback**. Published versions are immutable snapshots with actor, timestamp, change summary, and audit history. Publishing is permissioned and server-validated; the browser cannot write privileged configuration collections directly.

**Supporting specification:** [System Designer foundation](system-designer-foundation.md). This document remains the detailed technical reference for its existing collections and safety boundary.

## 9. Security, privacy and operational constraints

These are permanent constraints across the platform:

1. **First-party backend is authoritative.** Aetherion-owned server services and self-hosted PostgreSQL are the authoritative application and CRM foundation. No product feature may depend on a third-party backend. No mandatory paid hosted database or hosted SaaS business platform is permitted.
2. **Self-hosted and local-first support.** Preserve the ability to develop and deploy in self-hosted environments and avoid unnecessary hosted-service dependencies.
3. **Server-managed authentication.** Use secure opaque session identifiers, server-side validation, expiration, revocation, HttpOnly/Secure/SameSite cookies, CSRF and Origin protections, and MFA-ready flows. No bearer session token in localStorage, sessionStorage, or IndexedDB.
4. **Server-side authorization.** Enforce active session, user status, membership, legal entity/tenant, role, module permissions, record ownership/assignment, and requested operation on every protected server action.
5. **Tenant isolation.** Enforce company and campaign scoping in backend queries, mutations, files, realtime subscriptions, exports, background tasks, webhooks, and reports. Client-supplied tenant identifiers are not trusted authorization.
6. **Least privilege and audit.** Separate platform-level, entity-level, tenant-level, campaign-level, and client-portal permissions. Audit privileged changes, access to sensitive data, and financial actions.
7. **Encryption and secrets.** Encrypt sensitive data and provider credentials at rest and in transit. Secrets belong in managed server-side configuration, never source control or browser code. Rotate and revoke credentials.
8. **Additive, reversible migrations.** Preserve existing users, CRM records, agreements, and legacy collections. No destructive rewrites or irreversible production migration without explicit review and authorization.
9. **Data protection in development.** No real customer data, passwords, tokens, payment credentials, or secrets in source control, test fixtures, logs, or screenshots. Use synthetic test data.
10. **Backup and recovery.** Backups must be automated, encrypted, access-controlled, retained, and restore-tested.
11. **No production deployment without explicit authorization.** Engineering approval to change a feature branch is not production deployment approval.
12. **Local-first operations.** Local databases, encrypted local object storage, local job execution, and self-hosted communications services are the default. Optional external connectors are not required for core platform operation and require explicit approval.
13. **Card data.** Aetherion BOSS never stores CVV values. Raw card numbers are stored only under the owner decision recorded in §6.8 (2026-12-06: encrypted, masked, audited reveal, printed on the signed service agreement); everywhere else use provider-hosted or provider-approved tokenized collection.
14. **Privacy and workforce monitoring.** Employee monitoring, call recording, screenshots, and speech processing must be disclosed, policy-governed, access-controlled, and reviewed for applicable law.

## 10. Technology baseline and version verification

- **Primary database:** self-hosted PostgreSQL, with Aetherion-owned schemas, checksummed SQL migrations, server-side data access, and row-level security.
- **Server runtime:** Node.js for the existing React Router/Express application. Record the supported Node.js runtime and package-manager versions in release evidence.
- **Open-source dependencies:** permitted only after license, maintenance, security, and transitive dependency review. Database drivers and protocols are infrastructure libraries, not hosted database services.
- Verify the local PostgreSQL server version, migration checksums, least-privilege runtime role, and integration-test results in each environment before accepting a release.
- Record verified runtime versions and compatibility test results in release evidence.

## 11. Shared experience and design system

Establish a shared design system early so new modules inherit consistent navigation, typography, spacing, accessible controls, responsive behavior, feedback states, and interaction patterns. Aetherion BOSS should present as one coherent platform while allowing authorized tenant branding and module-specific workflows.

The visual language may use performance-aware 3D and motion to communicate depth and polish, but motion must be purposeful, accessible, and respectful of reduced-motion preferences. Core operations must remain fast, readable, keyboard-accessible, and usable on lower-powered devices. Do not let decorative effects compromise data density, accessibility, or performance.

## 12. Development roadmap and dependencies

The roadmap is ordered by foundational dependencies. Milestone 02 remains the active engineering priority. Payment work must not displace it. Sentinel is a cross-cutting security workstream: its design may proceed in parallel, but its implementation depends on trusted identity, tenant, and server-side authorization foundations. Apply its controls incrementally before each sensitive domain is released.

| Order | Milestone / workstream | Key dependency or exit condition |
|---:|---|---|
| 1 | **Secure authentication and server-managed sessions** (active Milestone 02) | Server-side sessions, MFA foundation, CSRF/Origin protection, expiry/revocation, secure login/logout |
| 2 | Multi-company and tenant architecture | Explicit legal-entity, brand, unit, tenant, campaign and membership relationships |
| 3 | Server-side authorization and data access | Central policy enforcement, tenant isolation, role and record-level checks |
| 4 | CRM foundation and permanent client account identity | Stable organization/contact identity and scoped records |
| 5 | Shared design system and performance-aware 3D/motion visual language | Accessible reusable UI foundation inherited by every module |
| 6 | System Designer | Validated, versioned configuration and controlled publishing |
| 7 | Agreement Center | Secure templates, signing, audit and client-linked evidence |
| 8 | Client Portal | Verified identity, tenant-scoped access to records and documents |
| 9 | Workforce Assurance foundation | Employee identity, policies, schedules, consent/disclosure, audit boundaries |
| 10 | Payment Core and provider integrations | Tenant/legal-entity boundaries, authorization, secure integration services, provider due diligence |
| 11 | BPO operations and campaign management | External-client isolation, campaign staffing, delivery, billing and profitability |
| 12 | Email, chat, SMS/MMS and communications | Consent, provider configuration, delivery and retention controls |
| 13 | Contact Center and global dialer | Communications foundation, telephony provider and regional compliance |
| 14 | QA and Call Intelligence | Call data controls, review workflows, speech processing and human oversight |
| 15 | Full Workforce Assurance implementation | Desktop-agent boundary, disclosed monitoring, activity and reporting |
| 16 | Automation and analytics | Stable domain events, permissions, definitions and data lineage |
| 17 | Backup, licensing, integrations, documentation and release | Restore-tested operations, verified entitlements, compatibility and release evidence |

Payment Core is deliberately placed after the identity, tenant, authorization, and integration foundations, and must consume Sentinel's secrets, classification, encryption, audit, and integrity contracts. Its implementation sequence is: first-party local Payment Core and internal ledger; invoices and receipts; cash/manual payment recording and reconciliation; optional adapter contracts for external financial rails; verified external events only where an adapter is approved; refunds, disputes and reconciliation; recurring billing/licensing; then module and System Designer integration.

No milestone is accepted merely because documentation or a schema exists. Each milestone requires implementation evidence, relevant automated tests, security review, and explicit acceptance criteria.

## 13. Acceptance and evidence principles

Every capability must be classified honestly:

- **Planned:** approved in product requirements but not yet designed or built.
- **Designed:** architecture and interfaces are documented; implementation may not exist.
- **Implemented:** code or configuration exists in the repository/environment.
- **Tested:** specified tests have passed against the implementation in a stated environment.
- **Production-verified:** deployed and verified in the intended production environment with authorization.

A document, mockup, collection, or provider account alone does not prove a working subsystem. Claims must cite commits, files, test results, deployment evidence, or provider verification as appropriate.

Minimum acceptance principles:
- No cross-tenant or cross-campaign data access.
- Financial records remain associated with the correct legal entity and merchant account.
- Consolidated reporting does not mutate underlying entity books.
- Currency and exchange-rate provenance remain explicit.
- Payment confirmation comes from verified provider information, not browser redirects.
- Webhooks are authenticated, idempotent, retry-safe, and auditable.
- Sensitive credentials and card data are never exposed or stored improperly.
- Configuration publishing and privileged actions are authorized and reversible.
- Existing data and supporting specifications are preserved.
- Production changes require explicit authorization.

## 14. Supporting architecture specifications

These documents are supporting technical specifications, not competing master blueprints:

- [Agreement Center backend foundation](agreement-center-backend.md) — Agreement Center data model, security primitives, legacy-data preservation, and source-template constraints.
- [System Designer foundation](system-designer-foundation.md) — existing System Designer collections, server-only security boundary, and implementation boundary.

The canonical master blueprint is `docs/AETHERION_BOSS_MASTER_BLUEPRINT.md`. Product-wide requirements belong here; subsystem-specific implementation detail belongs in the relevant supporting specification. Extend an existing supporting specification where it is the correct home for detailed technical requirements rather than creating duplicate competing documents.

---

## 15. Current baseline and implementation status

This blueprint establishes approved requirements; it does not certify implementation.

| Capability | Blueprint status | Implementation statement |
|---|---|---|
| Master architecture | Established by this document | Documentation baseline only |
| Agreement Center | Supporting specification exists | Consult the linked specification and repository evidence; do not infer full workflow completion |
| System Designer | Supporting foundation specification exists | The supporting document explicitly describes a persistent schema foundation and lists unimplemented components |
| Secure authentication / server-managed sessions | Active Milestone 02 | Work remains active; do not mark complete without code and test evidence |
| Multi-company / tenant architecture | Required; roadmap item | Not claimed implemented by this blueprint |
| Payment Core | Mandatory; planned | Aetherion-owned internal core is planned; no external processor or payment rail is pre-approved or claimed as implemented |
| Aetherion Sentinel | Mandatory; designed/planned by Section 17 | No platform-wide Sentinel implementation or security certification is claimed |
| Financial management and consolidation | Mandatory; planned | No complete accounting or consolidation implementation is claimed |
| BPO external-client campaign management | Required; planned | No complete campaign-management implementation is claimed |
| Workforce Assurance | Required; planned in phases | No full workforce-monitoring implementation is claimed |

PostgreSQL runtime, migrations, backup and restore are verified by automated tests in CI; production cut-over still requires owner approval. No external financial or communications rail is pre-approved or considered available until explicitly approved and tested.

## 16. Change control

This is the single authoritative product-wide blueprint. Changes must preserve prior approved requirements and be made deliberately:
- Update this document when product-wide architecture, boundaries, or roadmap decisions change.
- Update the relevant supporting specification for detailed subsystem contracts.
- Link new supporting specifications here; do not create another master blueprint.
- Record material decisions, rationale, compatibility impact, migration safety, and acceptance evidence.
- Preserve existing requirements unless an explicit owner-approved change supersedes them.
- Keep implementation status factual and tied to repository/test/deployment evidence.


## 17. Aetherion Sentinel — unified security and information protection

<badge>Mandatory platform-wide subsystem — designed / planned</badge>

Aetherion Sentinel is the shared security and information-protection architecture for the entire Aetherion BOSS ecosystem. It is not a second identity system and not a database-encryption toggle. Sentinel provides common security services and enforceable policies to every module, tenant, legal entity, integration, background process, and operational workflow. It complements the central Identity and Policy layer established by Milestone 02; it does not replace or fork that architecture.

This blueprint establishes Sentinel as an approved architectural requirement. It does not claim that Sentinel services, a key vault, encryption migration, document vault, threat center, or audit-integrity engine have been implemented or tested.

### 17.1 Service boundaries and shared interfaces

Sentinel is a logical platform capability with explicit contracts. Services may initially run in-process on the trusted server and later be separated behind stable interfaces when isolation or scale requires it. Modules must use these shared services instead of inventing incompatible cryptography, key storage, authorization, or audit mechanisms.

| Service | Responsibility and boundary |
|---|---|
| Encryption Service | Versioned authenticated encryption/decryption for fields and files, authenticated metadata, and safe format migration. It does not decide business-record authorization. |
| Key Management Vault | Key generation, custody, wrapping, versioning, rotation, revocation, recovery, environment separation, and key-use audit. Master keys never reach browsers. |
| Classification and Policy Service | Classification labels, handling rules, retention, export/download policy, and server-enforced controls. |
| Identity/Authorization Integration | Reuses central sessions, MFA, membership, roles, tenant, campaign, and record authorization. No competing login or role store. |
| Secure Document Vault | Authorized document ingestion, encryption, integrity verification, storage, download, retention, recovery, and access audit. |
| Secrets Broker | Server-side retrieval and rotation of integration credentials, scoped to service identity and purpose. |
| Audit Integrity Engine | Canonical event encoding, cryptographic hashes, protected sequencing, verification, checkpoints, and append-only correction evidence. |
| Data Exposure Prevention | Redaction, export controls, download policy, logging safeguards, and controls for analytics, AI prompts, support tools, and browser errors. |
| Threat Detection / Security Center | Security-event correlation, anomaly signals, incident records, investigation history, alerts, and human-authorized response. |
| Backup Protection and Recovery | Backup encryption, integrity checks, key recovery coordination, versioned snapshots, restore tests, and recovery objectives. |

Every service identifies the requesting principal or service identity, tenant, legal entity, campaign/record scope where relevant, requested action, and purpose. Authorization occurs before privileged reads, writes, decryption, export, key use, or document delivery. Background jobs and webhooks use narrowly scoped service identities and preserve originating tenant/entity context.

### 17.2 Threat model and trust boundaries

The threat model includes compromised browser sessions, malicious or compromised tenant users, compromised application processes, database-only compromise, backup theft, leaked integration credentials, malicious insiders, compromised service credentials, accidental exports, replayed events, ransomware, and loss or compromise of cryptographic keys.

Encryption at rest helps protect stolen disks, database files, and backups when keys remain separate. It does not protect plaintext while an authorized application process is using it, nor prevent a compromised application process with legitimate decrypt permissions from reading data. Tenant isolation requires authorization and cryptographic controls together; attaching a company ID to a shared key is not cryptographic isolation.

Trust boundaries include browser-to-server, tenant-to-tenant, campaign-to-campaign, legal-entity-to-legal-entity, application-to-PostgreSQL, application-to-key-vault, application-to-provider, primary storage-to-backup, and operational administrator-to-production. Each requires authentication, authorization, least privilege, audit, and documented data flows.

### 17.3 Encryption Engine and ciphertext format

Use established cryptographic implementations and standards; never invent ciphers, modes, key derivation schemes, or proprietary algorithms. Node.js built-in `crypto` is an acceptable initial server-side implementation where it meets operational requirements; maintained, reviewed libraries may be selected for specific integrations.

Mandatory sensitive-data baseline:

- AES-256-GCM authenticated encryption.
- A fresh cryptographically random 96-bit nonce for each encryption under a key. Enforce nonce uniqueness operationally and define GCM usage limits and key rotation thresholds; random generation alone is not a complete nonce-management policy.
- A versioned ciphertext envelope containing format version, algorithm, key identifier/version, nonce, ciphertext, authentication tag, and only necessary metadata.
- Authenticated additional data (AAD) binding immutable context such as record type, field name, tenant/legal-entity scope, and envelope version where appropriate. Verify AAD during decryption to prevent ciphertext transplantation across contexts.
- Randomness from the operating-system cryptographic source. Never use timestamps, `Math.random`, user input, or counters without durable uniqueness guarantees.
- Decryption only inside trusted server-side services after authorization. Do not expose plaintext to unauthorized clients or logs, and minimize plaintext lifetime.
- Versioned envelopes and key identifiers to permit controlled rotation and migration.

Use field-level encryption for selected high-sensitivity fields where plaintext search/sort is not required. Searchable sensitive attributes need a separately reviewed design (for example, keyed blind indexes with explicit leakage analysis); never silently retain plaintext copies. Database-volume encryption is useful defense in depth but does not replace field-level protection where required. Files use per-object or per-version DEKs, authenticated metadata, integrity verification, and encrypted storage. Encrypt sensitive backups before they leave the protected backup boundary.

### 17.4 Key Management Vault and envelope encryption

Use envelope encryption: a randomly generated data-encryption key (DEK) encrypts a data object or bounded group of fields; a key-encryption key (KEK) wraps the DEK. Wrapped DEKs and key identifiers may accompany ciphertext, but KEKs and root custody material remain separate from business data.

Requirements:

- Separate development, test, staging, and production key hierarchies. Never reuse production keys in development or tests.
- Generate independent keys using approved cryptographic randomness. Track key IDs, versions, creation time, intended use, algorithm, status, owner/scope, and rotation metadata.
- Enforce legal-entity and, where required by risk/contract, tenant key separation through independently generated KEKs or independently wrapped DEK hierarchies with policy-enforced access separation. A tenant ID in metadata alone is insufficient.
- Keep KEKs in an independently protected vault or key-custody facility. Evaluate self-hostable established options such as OpenBao, OS-protected secret facilities, or an appropriately managed HSM. Selection requires threat, operational, licensing, recovery, and availability review; no external service is mandated here.
- Never store root wrapping keys in PostgreSQL, the same backup archive, source code, committed environment files, or beside ciphertext. Runtime injection is acceptable only from protected secret custody with restricted host access, rotation, and audit.
- Restrict key operations by service identity and purpose. Prefer vault-side wrapping/unwrapping without exporting KEKs to application processes.
- Rotate in stages: create a new version, use it for new writes, rewrap DEKs or re-encrypt data in bounded batches, verify integrity/decryptability, retain old versions for an approved recovery period, and revoke only after verification.
- Support emergency revocation, impact assessment, and re-encryption after suspected compromise. Audit generation, use, unwrap, rotation, revocation, recovery, and administration without logging key material.

Recovery is a first-class requirement. Define split administrative duties or equivalent dual control for critical recovery, protected offline recovery material where appropriate, documented custody, periodic drills, and independently secured key metadata. A backup is not recoverable until both ciphertext and its authorized key-recovery path are tested. KEK loss can make intact data permanently unreadable; key loss and key compromise require different response procedures.

### 17.5 Information classification and handling

Every data domain and sensitive field/document receives a classification or inherits a documented domain default. Classification is enforced server-side, not merely displayed.

| Classification | Examples | Minimum handling |
|---|---|---|
| Public | Approved website content and published marketing material | Approved publication and change control. |
| Internal | Routine operational notes, non-sensitive configuration, internal procedures | Authenticated access, least privilege, controlled sharing, normal audit. |
| Confidential | Customer contact details, business records, employee information, BPO operational data, ordinary contracts | Tenant/entity authorization, protected transport, restricted exports, retention, access audit. |
| Restricted | Financial details, identity documents, banking information, signed agreements, sensitive employee records, provider credentials | Strong role/purpose restrictions, field/object encryption where appropriate, audited decryption/download/export, redaction, enhanced retention controls. |
| Highly restricted | Authentication secrets, private cryptographic keys, recovery material, privileged service credentials, security incident evidence | Dedicated custody, narrow service identities, no browser exposure or ordinary logs, dual control for critical operations, heightened monitoring. |

Classification must support jurisdictional and contractual requirements without allowing tenant administrators to weaken platform minimums. Classification changes, bulk reclassification, retention overrides, exports, and deletion require authorization and audit. Data owners and qualified privacy/legal reviewers define rules for regulated or contractually restricted categories.

### 17.6 Identity, authorization and privileged operations

Sentinel reuses the single central Identity and Policy layer and Milestone 02: server-managed sessions, MFA, session revocation, CSRF/Origin checks, user status, explicit membership, legal-entity and campaign scope, roles, module permissions, and record authorization. Sentinel creates no competing authentication system.

Sensitive actions may require step-up verification using the established MFA mechanism—for example, changing key custody settings, revealing a secret to an approved server-side integration, exporting restricted records, downloading identity documents, changing retention, publishing security policy, or making financial adjustments. Step-up verification never replaces role/scope authorization. Privileged access is attributable, audited, and time-bounded where feasible.

Platform Super Admin, company administrators, managers, members, clients, accountants, and service identities receive only explicitly assigned scope. Cross-company/campaign access is denied unless an explicit approved relationship and permission authorizes it. Browser-supplied tenant, entity, campaign, role, or permission values are never authority.

### 17.7 Secure Document Vault

The shared Document Vault protects CRM attachments, identity documents, contracts, Agreement Center packets and signed evidence, employee files, BPO client material, financial attachments, and supporting records.

- Store sensitive files in a protected server-side boundary; public legacy file URLs or hidden browser links are not authorization.
- Authorize every upload, metadata change, preview, download, share, retention change, and deletion against session, tenant, legal entity, campaign, record, classification, and action.
- Encrypt file content with envelope encryption and authenticated metadata, using fresh DEKs/nonces under the approved policy.
- Verify file integrity. Validate file type, size, and content; filenames and MIME types are untrusted.
- Use short-lived, narrowly scoped download grants or server-proxied streaming after authorization. Grants are unguessable, expire quickly, and bind to the object and operation; never expose reusable storage credentials.
- Audit restricted/highly restricted document access without copying document contents into logs.
- Define retention, legal hold, authorized deletion, key destruction, backup retention, and recovery. Primary deletion does not imply immediate deletion from retained backups.

### 17.8 Secrets Management

All provider/integration credentials use a server-side Secrets Broker backed by the Key Management Vault or approved independent custody facility. This includes payment, email/SMS/voice, database/service, internal authentication, and future integration credentials.

Secrets are encrypted at rest, scoped by environment and service identity, retrieved only for a documented purpose, rotatable/revocable, and access-audited. Prefer handles/references over copying plaintext secrets through domain modules. Never expose credentials in browser code/storage, URLs, analytics, ordinary logs, test fixtures, screenshots, or source control. Redact secret-bearing headers and provider error payloads. Rotation includes any required credential overlap and verified revocation of old credentials.

### 17.9 Payment and financial integrity protection

Sentinel protects Payment Core and financial domains without replacing accounting controls. Provider secrets and merchant configuration use the Secrets Broker/Key Vault. Transaction events, refunds, disputes, settlements, payout references, reconciliation results, and financial audit history receive classification, access controls, integrity checks, and immutable correction history.

Use provider-hosted checkout or provider-approved tokenized components. Aetherion BOSS never collects or stores raw card numbers or CVV. Verify webhook signatures using the provider's documented method, correct raw request body, and correct secret; processing is durable, idempotent, replay-aware where supported, and reconciled against provider state. A browser redirect or client-submitted success flag is never proof of payment.

Keep distinct event types and timestamps for: (1) payment authorization, (2) capture, (3) provider settlement, (4) merchant bank payout, and (5) internal reconciliation. Provider transaction status is not proof of settlement or bank receipt. Record fees, gross amount, net settlement, payout references, currency, and discrepancy resolution independently.

The financial ledger must be a transactional double-entry ledger with balanced debit/credit postings, account and legal-entity boundaries, currency-specific balancing, posting rules, period controls, and reconciliation. Encryption, hashes, and hash chains do not establish accounting correctness and never replace ledger controls. Correct posted history with documented reversing/adjustment entries linked to the original; never silently rewrite historical entries.

### 17.10 Tamper-evident Audit and Integrity Engine

Sensitive access, authentication/authorization decisions, key use, document access, configuration publication, exports, security events, and financial state changes generate canonical audit events. Capture stable event ID/type, actor or service identity, tenant/legal entity, campaign/record references where relevant, action/outcome, timestamp, correlation/causation IDs, and privacy-safe description.

Serialize events canonically and link them using cryptographic hashes and protected sequence numbers. Verification detects missing, duplicated, reordered, or modified events within the verified chain. Financial event history additionally relies on ledger constraints and compensating entries; the audit chain is supporting evidence, not the ledger.

A hash chain is not tamper-proof if an attacker can rewrite the database and recompute the entire chain. Strengthen it with separate append-only write identities, restrictive database permissions, independently controlled signing/checkpoint keys, signed periodic checkpoints, and external/offline retention of checkpoint digests. Where the threat model requires stronger non-repudiation, evaluate digital signatures and independently administered timestamp/checkpoint anchoring. Signing-key custody is separate from ordinary database administration.

Integrity verification must be repeatable, alert on broken sequences, preserve evidence, and record verifier version/checkpoint provenance. Audit payloads exclude unnecessary personal data, secrets, PINs, access tokens, document contents, and card data. Corrections are new attributable events, not silent edits.

### 17.11 Data Exposure Prevention and privacy controls

Provide structured redaction, sensitive-field masking, controlled exports, download restrictions, access anomaly signals, retention, deletion, and authorized portability. Logs/telemetry use allowlisted fields and redact passwords, PINs, session IDs, cookies, authorization headers, provider secrets, encryption material, and sensitive document contents. Browser errors never disclose stack traces, database details, secrets, or cross-tenant record existence.

Analytics, AI prompts, support tools, and diagnostics receive only minimum authorized data. Restricted data is not forwarded to an AI or third-party processor unless an approved integration, purpose, data-processing arrangement, and policy permit it. Prefer local processing for sensitive workloads where feasible. Export jobs authorize scope before generation, classify outputs, protect temporary files, expire downloads, and audit requester, filters, row counts, and outcome without logging contents.

Retention/deletion accounts for legal holds, contracts, backup expiry, key destruction, and jurisdictional requirements. Data portability is authenticated, scoped, logged, and delivered through protected channels.

### 17.12 Threat Detection and Sentinel Security Center

The Security Center consolidates signals and incident workflows: suspicious logins, excessive failed authentication, unusual access volume, unexpected tenant/campaign access, privileged activity, key/secret anomalies, bulk exports, repeated denied downloads, webhook integrity failures, audit-chain failures, and backup/restore anomalies.

Use deterministic rules and optionally AI-assisted anomaly analysis. An anomaly is a review signal, not proof of misconduct. AI must not independently accuse employees/users, impose punitive action, or bypass human review. Automated containment is limited to pre-approved proportionate controls (such as temporary rate limiting or policy-based session revocation), with audit and recovery path.

Incident records cover severity, affected entities/tenants, timeline, indicators, evidence references, investigator/owner, containment, remediation, notifications, approvals, lessons, and closure. Preserve evidence chain of custody. Runbooks define credential revocation, session invalidation, key rotation, impact assessment, restoration, legal/privacy escalation, and post-incident review.

### 17.13 Encrypted Backup and Recovery

Encrypt backups before transfer to a separate protected boundary; integrity-verify, version, restrict access, retain by policy, and monitor. Coverage includes legacy database data, required files/documents, configuration, audit checkpoints, and metadata needed to recover key versions and wrapped DEKs. Root KEKs/recovery material are never in the same backup archive as ciphertext.

Define RPO/RTO by service tier, backup frequency, retention, immutable/offline copies where feasible, restore roles, dual-control approvals, and escalation. Scheduled restore drills must verify both restored encrypted data and the authorized key-recovery path. An archive/checksum alone is not proof of recoverability.

### 17.14 Integration contract for every BOSS module

CRM, Portfolio Management, System Designer, Payment Core, Financial Management, Agreement Center, Client Portal, Workforce Assurance, BPO operations, Contact Center, Communications, Analytics, Licensing, Backup/Recovery, and future modules use shared Sentinel contracts for applicable encryption, key access, classification, secrets, document handling, audit, and exposure prevention.

Each module must declare classification and ownership for collections, fields, files, events, and exports; call central authorization before reads, mutations, decryption, export, and delivery; use shared Encryption/Key Vault contracts; use Secrets Broker references; protect documents through Document Vault; emit canonical audit events; preserve tenant/entity/campaign context across jobs, webhooks, and exports; apply redaction/retention before data reaches logs, analytics, AI, or support; and include Sentinel in threat models, tests, backups, and incident procedures.

### 17.15 Dependencies and implementation sequence

Milestone 02 remains the active engineering priority: server-managed identity, sessions, MFA integration, central authorization, and migration of all CRM data access—including files and realtime. Sentinel must not displace it.

Milestone 02 establishes the trusted identity/authorization contracts Sentinel consumes. Before Sentinel-controlled decryption or privileged data services are enabled for a module, that module's server-side authorization and tenant boundaries must be implemented and tested. Milestone 02 may adopt narrowly scoped immediate safeguards (such as server-only MFA key protection and authentication-secret redaction) without expanding into a platform-wide Sentinel rollout.

Future implementation sequence after relevant identity/tenant foundations:

1. Define Sentinel threat model, data inventory, classification policy, service contracts, key custody, and operational ownership.
2. Establish Key Management Vault integration and environment-separated key hierarchy, including recovery/rotation drills.
3. Implement versioned Encryption Service and migrate selected high-sensitivity fields through additive, reversible, verified migrations.
4. Implement Document Vault and protected file delivery; migrate sensitive documents without breaking legacy references.
5. Implement Secrets Broker and migrate provider/integration credentials out of module-specific configuration.
6. Implement canonical audit events, hash-linked sequencing, signed checkpoints, and integrity verification.
7. Integrate Payment Core and double-entry ledger controls, verified webhook integrity, and settlement/reconciliation evidence.
8. Add Data Exposure Prevention, security monitoring, incident workflows, encrypted backups, and recovery drills.
9. Integrate remaining modules incrementally with security tests and documented residual risks.

Do not perform bulk encryption migration, key rotation, production key provisioning, production backup changes, or production schema changes without a separately approved rollout, tested recovery, and explicit production authorization.

### 17.16 Sentinel acceptance criteria

Sentinel is not accepted as implemented until evidence demonstrates:

- Documented threat model, data inventory, classification owners, and approved handling policy.
- Versioned AES-256-GCM envelopes with unique nonce handling, authenticated metadata, test vectors, and key-version support.
- Separate KEK custody and tenant/legal-entity key separation with tested cross-scope denial.
- Verified key generation, rotation, revocation, backup, and recovery, including successful decrypt/restore drills.
- Server-side authorization before sensitive decryption, key operations, document actions, exports, and secret retrieval.
- No master keys, provider secrets, session secrets, PINs, raw card numbers, or CVV in browser storage, source control, or ordinary logs.
- Encrypted/access-controlled documents with integrity checks, short-lived authorized downloads, retention, and audit.
- Canonical audit events, chain verification, protected checkpoints, and demonstrated detection of event modification, deletion, and reordering within the threat model.
- Double-entry ledger with balanced postings, immutable correction history, and distinct authorization, capture, settlement, payout, and reconciliation records.
- Verified webhook signatures, idempotency, replay handling where supported, and provider-to-ledger reconciliation.
- Redaction/export controls tested against sensitive fields, browser errors, logs, analytics, AI prompts, and support workflows.
- Security Center alerts and incident workflows with human oversight for consequential actions.
- Encrypted backup restoration proving data integrity and key recoverability.
- Module-by-module integration evidence, automated security tests, operational runbooks, and documented residual risks.

Until these criteria are implemented and tested, Sentinel remains a mandatory designed/planned subsystem—not an operational security certification or a claim that the platform is fully encrypted or tamper-proof.


**End of canonical master blueprint.**
