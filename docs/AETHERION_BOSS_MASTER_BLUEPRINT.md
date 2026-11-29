# Aetherion BOSS — Master Blueprint

> **One System. Every Business. Unlimited Possibilities.**

| Document control | Value |
|---|---|
| Product | **Aetherion BOSS — Business Operating System Superplatform** |
| Developer / parent company | Solis Software Development |
| Founder / Chief Architect | Hugo Solis |
| Canonical status | Authoritative master architecture and requirements baseline |
| Scope | Portfolio operations, external customers, business modules, platform services and integrations |
| Current engineering priority | Milestone 02 — Secure Authentication, Server-Managed Sessions and CRM Data Access Migration |
| PocketBase server version declared by repository | 0.42.3 in `apps/pocketbase/.pocketbase-version`; runtime binary verification remains required |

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
- **Authoritative backend:** PocketBase remains the authoritative application and CRM backend.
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
5. **Persistence layer** — PocketBase collections and files, additive migrations, indexes, backups, and recovery.
6. **Operations layer** — monitoring, structured logs, job execution, health checks, deployment configuration, and incident response.

The diagram is conceptual; it does not claim that every layer or service is already implemented.

### 4.3 Data-domain boundaries

| Domain | Primary responsibility | Mandatory boundary |
|---|---|---|
| Identity | Users, sessions, MFA, membership | Server-managed; no browser-held PocketBase auth token |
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

Payment processing is a first-class platform capability. The Payment Core is provider-independent and must support both platform-owned merchant accounts and independently connected tenant merchant accounts. The initial planned providers are **Stripe** and **Mercado Pago**. Additional providers may be approved after due diligence.

### 6.1 Business models

**Platform payments:** Solis Software Development receives payments for Aetherion BOSS subscriptions, monthly/annual plans, software licenses, modules and add-ons, service fees, invoices, onboarding, implementation, professional services, and other authorized charges. These belong to the appropriate Solis Software Development legal entity and platform merchant account.

**Tenant payments:** each authorized tenant company may connect its own provider account where the provider supports the required account model and the merchant is eligible. Company A's Stripe account and Company B's Mercado Pago account are separate merchant relationships. Credentials, transactions, customers, configuration, refunds, disputes, reports, and settlement records remain isolated.

Do not assume that all providers support connected accounts, marketplace payouts, split payments, or the same merchant onboarding model. Verify official provider documentation, country availability, account eligibility, currency and settlement support, fees, legal terms, and regional restrictions before implementing a capability.

### 6.2 Provider-independent architecture

The logical subsystem comprises:
- **Payment Core:** stable internal operations and normalized domain models.
- **Provider Registry:** approved adapters, capabilities, versions, health, and availability.
- **Provider Configuration:** validated platform- or tenant-scoped settings.
- **Merchant Account Management:** ownership, authorization, connection status, and credential references.
- **Provider Adapters:** separate Stripe, Mercado Pago, and future provider implementations.
- **Payment Orchestration:** selects an explicitly authorized provider/account and coordinates payment requests.
- **Checkout and Payment Requests:** provider-hosted or provider-approved tokenized flows.
- **Webhook Processing:** signature verification, durable event intake, idempotency, ordering tolerance, and reconciliation.
- **Transaction and Ledger Services:** immutable financial event history and balanced, auditable internal records as defined by the accounting design.
- **Refund and Dispute Services:** permissioned actions and lifecycle tracking.
- **Reconciliation and Reporting:** provider-to-platform matching, settlement and fee tracking, and exception review.
- **Recurring Billing and Licensing:** subscription lifecycle and verified entitlement updates.

CRM, Client Portal, Agreement Center, invoicing, MCA, and other modules must use the internal Payment Core contract. They must not call Stripe or Mercado Pago directly or embed provider-specific assumptions into business logic.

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

- Never store raw card numbers or CVV values in Aetherion BOSS.
- Do not collect card details through ordinary application forms.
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

Stripe and Mercado Pago are the initial planned adapters, not claims of implementation. Before enabling either provider, verify official current documentation for supported countries, merchant eligibility, currencies, payment methods, connected-account/marketplace features, recurring billing, refunds, disputes, settlement, fees, webhook security, and compliance obligations. Future candidates such as PayPal, regional gateways, and bank integrations require the same review and explicit approval. An API existing is not sufficient reason to adopt a provider.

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
Automated, monitored, encrypted backups; documented retention; tested restore procedures; recovery objectives; and protection against accidental deletion, corruption, and ransomware. Backups must include required PocketBase data and file assets with integrity verification.

### 7.19 Integrations and offline capabilities
Secure integration contracts, provider adapters, import/export, approved synchronization, and carefully scoped offline support. Offline changes require conflict handling, identity, authorization revalidation, and audit before synchronization.

### 7.20 Security, privacy and audit management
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

1. **PocketBase is authoritative.** PocketBase remains the authoritative CRM and application backend. No Supabase, Firebase, AWS, DocuSign, or mandatory paid hosted database is to be introduced as a replacement or required foundation.
2. **Self-hosted and local-first support.** Preserve the ability to develop and deploy in self-hosted environments and avoid unnecessary hosted-service dependencies.
3. **Server-managed authentication.** Replace browser-persisted PocketBase authentication with secure server-managed sessions. No PocketBase auth token in localStorage, sessionStorage, IndexedDB, or browser caches. Use secure opaque session identifiers, server-side validation, expiration, revocation, HttpOnly/Secure/SameSite cookies, CSRF and Origin protections, and MFA-ready flows.
4. **Server-side authorization.** Enforce active session, user status, membership, legal entity/tenant, role, module permissions, record ownership/assignment, and requested operation on every protected server action.
5. **Tenant isolation.** Enforce company and campaign scoping in backend queries, mutations, files, realtime subscriptions, exports, background tasks, webhooks, and reports. Client-supplied tenant identifiers are not trusted authorization.
6. **Least privilege and audit.** Separate platform-level, entity-level, tenant-level, campaign-level, and client-portal permissions. Audit privileged changes, access to sensitive data, and financial actions.
7. **Encryption and secrets.** Encrypt sensitive data and provider credentials at rest and in transit. Secrets belong in managed server-side configuration, never source control or browser code. Rotate and revoke credentials.
8. **Additive, reversible migrations.** Preserve existing users, CRM records, agreements, and legacy collections. No destructive rewrites or irreversible production migration without explicit review and authorization.
9. **Data protection in development.** No real customer data, passwords, tokens, payment credentials, or secrets in source control, test fixtures, logs, or screenshots. Use synthetic test data.
10. **Backup and recovery.** Backups must be automated, encrypted, access-controlled, retained, and restore-tested.
11. **No production deployment without explicit authorization.** Engineering approval to change a feature branch is not production deployment approval.
12. **Approved Google tools.** Google Apps Script and Google Sheets may support authorized backup, export, or synchronization workflows. They must not silently replace PocketBase as the authoritative CRM database.
13. **No card data storage.** Aetherion BOSS must not store raw card numbers or CVV values; use provider-hosted or provider-approved tokenized collection.
14. **Privacy and workforce monitoring.** Employee monitoring, call recording, screenshots, and speech processing must be disclosed, policy-governed, access-controlled, and reviewed for applicable law.

## 10. Technology baseline and version verification

- PocketBase remains the authoritative backend.
- The repository file `apps/pocketbase/.pocketbase-version` declares **0.42.3**.
- This repository declaration is not proof of the version of a currently running development or production binary.
- Verify actual binaries in each environment and confirm compatibility with the installed PocketBase JavaScript SDK before deployment or schema/API changes.
- Record verified runtime versions and compatibility test results in release evidence.
- Do not infer server version from the JavaScript SDK package version.

## 11. Shared experience and design system

Establish a shared design system early so new modules inherit consistent navigation, typography, spacing, accessible controls, responsive behavior, feedback states, and interaction patterns. Aetherion BOSS should present as one coherent platform while allowing authorized tenant branding and module-specific workflows.

The visual language may use performance-aware 3D and motion to communicate depth and polish, but motion must be purposeful, accessible, and respectful of reduced-motion preferences. Core operations must remain fast, readable, keyboard-accessible, and usable on lower-powered devices. Do not let decorative effects compromise data density, accessibility, or performance.

## 12. Development roadmap and dependencies

The roadmap is ordered by foundational dependencies. Milestone 02 remains the active engineering priority. Payment work must not displace it.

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

Payment Core is deliberately placed after the identity, tenant, authorization, and integration foundations. Its implementation sequence is: provider-independent Payment Core and registry; Stripe adapter; Mercado Pago adapter; verified webhooks; transaction/ledger records; refunds, disputes and reconciliation; recurring billing/licensing; module and System Designer integration; then additional approved providers.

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
| Payment Core | Mandatory; planned | Stripe and Mercado Pago are planned providers; no payment implementation is claimed |
| Financial management and consolidation | Mandatory; planned | No complete accounting or consolidation implementation is claimed |
| BPO external-client campaign management | Required; planned | No complete campaign-management implementation is claimed |
| Workforce Assurance | Required; planned in phases | No full workforce-monitoring implementation is claimed |

The repository-declared PocketBase version is 0.42.3; actual runtime binaries remain to be verified. No provider capability is considered available until verified against current official documentation and the relevant merchant account.

## 16. Change control

This is the single authoritative product-wide blueprint. Changes must preserve prior approved requirements and be made deliberately:
- Update this document when product-wide architecture, boundaries, or roadmap decisions change.
- Update the relevant supporting specification for detailed subsystem contracts.
- Link new supporting specifications here; do not create another master blueprint.
- Record material decisions, rationale, compatibility impact, migration safety, and acceptance evidence.
- Preserve existing requirements unless an explicit owner-approved change supersedes them.
- Keep implementation status factual and tied to repository/test/deployment evidence.

**End of canonical master blueprint.**
